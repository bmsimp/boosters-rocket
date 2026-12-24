// "Reset my password" on Staff sign in (the staff sign-in spec, section 5): a visitor with no session types an address and
// is always answered the same. Only an active person who signs in here with a password is mailed a link to choose a new
// one, and only while portal sign-in is on; nobody else is mailed. Server only.
import "server-only";
import { createHmac } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { staffAuthAccount, staffSigninToken, staffUser } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { normalizeEmail } from "@/lib/email";
import { mailWorking } from "@/lib/mail/settings";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { env } from "@/env";
import { dropUnusedStaffLinks, hashStaffLink, mailStaffLink, newStaffLinkToken, STAFF_RESET_LIFE_MS } from "./links";
import { MOST_STAFF_ADDRESS } from "./password-signin";
import { holdSwitch, portalSigninOn } from "./state";

/** After a link is made, how long before another is mailed to the same person. */
export const STAFF_RESEND_AFTER_MS = 60 * 1000;
/** What an address's asks are counted under: a keyed hash, whatever the address names, never the address. */
export const hashStaffAskedAddress = (address: string): string => createHmac("sha256", env.BETTER_AUTH_SECRET).update(`staff-password-ask:${address}`).digest("hex");

/** No person has this id: the links of an address nobody holds are read for it, so every ask makes the same reads. */
const NOBODY = "00000000-0000-0000-0000-000000000000";
const ANON: Actor = { door: "staff", id: null, label: null };
const DONE: { delivery: Promise<void> } = { delivery: Promise.resolve() };

type Person = { id: string; email: string; status: string; credentialId: string | null; changedAt: Date | null };
async function personWith(q: Pick<typeof db, "select">, email: string): Promise<Person | null> {
  const [p] = await q.select({ id: staffUser.id, email: staffUser.email, status: staffUser.status, credentialId: staffAuthAccount.id,
    changedAt: sql<Date | null>`${staffAuthAccount.updatedAt}`.mapWith(staffAuthAccount.updatedAt) }).from(staffUser)
    .leftJoin(staffAuthAccount, and(eq(staffAuthAccount.userId, staffUser.authUserId), eq(staffAuthAccount.providerId, "credential")))
    .where(eq(staffUser.email, email));
  return p ?? null;
}
async function sentJustNow(q: Pick<typeof db, "select">, staffUserId: string, now: Date): Promise<boolean> {
  const [l] = await q.select({ id: staffSigninToken.id }).from(staffSigninToken).where(and(eq(staffSigninToken.staffUserId, staffUserId), eq(staffSigninToken.purpose, "reset"),
    isNull(staffSigninToken.usedAt), gt(staffSigninToken.createdAt, new Date(now.getTime() - STAFF_RESEND_AFTER_MS)))).limit(1);
  return l !== undefined;
}

type Who = { id: string; email: string };
async function audit(who: Who | null, action: "staff.signin.reset_asked" | "staff.signin.reset_link_made" | "staff.signin.reset_link_not_sent", after: Record<string, unknown>, ip: string | null, tx?: Tx) {
  await writeAudit({ actor: who ? { door: "staff", id: who.id, label: who.email } : ANON, action, ...(who ? { targetType: "staff_user", targetId: who.id } : {}), after, ip }, tx);
}

/**
 * An ask, decided and recorded; the mail goes out in `delivery`, which the caller must not await, and the caller answers
 * with one sentence whatever happened. In this order: the argument, bounded (anything else is answered and nothing
 * more); the limit per IP address (skipped with none), then per address under its keyed hash, not counted while the IP
 * address is over; the same reads whoever the address names; and one keyed hash and one transaction with one audit row,
 * which names a person only when the address is theirs, or nobody and no address. Over a limit only the first refusal of
 * a full window is recorded. A mailed person's link is put in place only once its mail has been handed over (deliver()).
 */
export async function askForStaffReset(raw: unknown, ip: string | null, now = new Date()): Promise<{ delivery: Promise<void> }> {
  if (typeof raw !== "string" || raw.length > MOST_STAFF_ADDRESS) return DONE;
  const byIp = ip === null ? "taken" : await takeRateLimit("staff_ask_ip", ip, now);
  const email = normalizeEmail(raw);
  const byAddress = byIp === "taken" ? await takeRateLimit("staff_ask_email", hashStaffAskedAddress(email ?? raw.trim().toLowerCase()), now) : "refused";
  const [on, mail, p] = await Promise.all([portalSigninOn(), mailWorking(), personWith(db, email ?? "")]);
  const waiting = await sentJustNow(db, p?.id ?? NOBODY, now);
  const token = newStaffLinkToken(), hash = hashStaffLink(token, "reset");
  const over = byIp !== "taken" ? { take: byIp, limit: "ip" } : byAddress !== "taken" ? { take: byAddress, limit: "email" } : null;
  if (over) {
    if (over.take === "first_refusal") await db.transaction((tx) => audit(null, "staff.signin.reset_asked", { outcome: "none", reason: "rate_limited", limit: over.limit }, ip, tx));
    return DONE;
  }
  const reason = !email ? "not_an_address" : !on ? "portal_signin_off" : !mail ? "mail_not_working" : !p ? "unknown_email" : p.status !== "active" ? "not_active"
    : !p.credentialId ? "no_password" : waiting ? "resend_wait" : null;
  await db.transaction((tx) => audit(p, "staff.signin.reset_asked", reason ? { outcome: "none", reason } : { outcome: "reset", link: "on_its_way" }, ip, tx));
  if (reason || !p) return DONE;
  // Every outcome is audited; nothing may surface to the caller, and a query's error would carry the link's hash.
  return { delivery: deliver(p, token, hash, ip, now).catch(() => undefined) };
}

/**
 * The mail, then the link: stored under the switch and the person's row in place of any unused one, if they may still be
 * mailed it: the same address, active, and the password the one they asked about. A mail that fails, or a person changed
 * meanwhile, leaves the link they already have as it was.
 */
async function deliver(p: Person, token: string, hash: string, ip: string | null, now: Date): Promise<void> {
  const actor: Actor = { door: "staff", id: p.id, label: p.email };
  const sent = await mailStaffLink("password", p.email, token, { actor, ip });
  if (!sent.ok) { await audit(p, "staff.signin.reset_link_not_sent", { reason: "mail_failed" }, ip); return; }
  await db.transaction(async (tx) => {
    const on = await holdSwitch(tx, "share");
    await tx.select({ id: staffUser.id }).from(staffUser).where(eq(staffUser.id, p.id)).for("update");
    const live = await personWith(tx, p.email);
    const same = on && live?.id === p.id && live.status === "active" && live.credentialId === p.credentialId && live.changedAt?.getTime() === p.changedAt?.getTime();
    if (!same) { await audit(p, "staff.signin.reset_link_not_sent", { reason: on ? "changed_while_mailing" : "portal_signin_off" }, ip, tx); return; }
    const expiresAt = new Date(now.getTime() + STAFF_RESET_LIFE_MS);
    const replaced = await dropUnusedStaffLinks(tx, p.id);
    await tx.insert(staffSigninToken).values({ purpose: "reset", staffUserId: p.id, tokenHash: hash, createdAt: now, expiresAt });
    await audit(p, "staff.signin.reset_link_made", { expiresAt: expiresAt.toISOString(), replaced }, ip, tx);
  });
}
