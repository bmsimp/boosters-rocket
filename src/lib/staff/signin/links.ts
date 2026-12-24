// A staff member's one-time links (the staff sign-in spec, sections 1, 2, 3 and 8): one to set their sign-in up, and one
// to choose a new password. Each address carries a random
// token; the portal keeps only a keyed hash of it (`staff_signin_token`). The token is returned once, to the sender that
// mails it, and is never stored, logged or audited. A hash is keyed by the link's purpose, so neither kind opens the
// other's page, nor does a parent's link, hashed under another name and kept in another table. This is the one module of
// staff sign-in that sends mail (tests/unit/staff-one-way-in.test.ts). Server only.
import "server-only";
import { createHmac, randomBytes } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { staffAuthAccount, staffSigninToken, staffUser } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { currentBrand, sendMail, type SendOutcome } from "@/lib/mail/send";
import { mailWorking } from "@/lib/mail/settings";
import { staffPasswordResetMessage, staffSetupMessage, staffSigninResetMessage } from "@/lib/mail/messages";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { env } from "@/env";
import { lockAdmins } from "@/lib/auth/bootstrap";
import { holdsAdminRole } from "../roles";
import { holdSwitch, portalSigninOn } from "./state";

/** How long a set-up link works (the owner's answer 3: 3 days, since a staff account sees every family). */
export const STAFF_LINK_LIFE_MS = 3 * 24 * 60 * 60 * 1000;
const LIFE_WORDS = "3 days";
/** How long a password reset link works, as the parents' does. */
export const STAFF_RESET_LIFE_MS = 60 * 60 * 1000;
export type StaffLinkPurpose = "setup" | "reset";
const PERMISSION = "Staff.Users.ReadWrite";

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
const HASH_SHAPE = /^[0-9a-f]{64}$/;
/** Whether a value from the browser has a token's shape: 32 random bytes, base64url. */
export const isStaffLinkToken = (v: unknown): v is string => typeof v === "string" && TOKEN_SHAPE.test(v);
/** What is stored for a token, what its tries are counted under, and what names it to the passkey library (./setup.ts). */
export const hashStaffLink = (token: string, purpose: StaffLinkPurpose = "setup"): string =>
  createHmac("sha256", env.BETTER_AUTH_SECRET).update(`staff-signin-link:${purpose}:${token}`).digest("hex");
export const newStaffLinkToken = (): string => randomBytes(32).toString("base64url");

export type StaffLinkRefusal = "unknown" | "used" | "expired" | "has_sign_in" | "turned_off" | "portal_signin_off" | "not_active" | "no_password" | "password_changed";
export type UsableStaffLink = { id: string; staffUserId: string; name: string; email: string };
/** A refusal's reason and person are for its audit row only: every refusal is shown as one sentence. */
export type StaffLinkVerdict = { ok: true; link: UsableStaffLink } | { ok: false; reason: StaffLinkRefusal; who: { id: string; email: string } | null };

/**
 * The one decision whether a set-up link may be used, which its page, the passkey library's options and the set-up
 * itself all go through: it names a link that is unused and not past its expiry, its person has no sign-in and isn't
 * turned off, and portal sign-in is on. It writes nothing. `hash` is hashStaffLink()'s; with `lock`, in a transaction
 * that holds the switch and the person's row, the link's row is read FOR UPDATE, so a second use waits and finds it used.
 */
export async function staffLinkVerdict(hash: unknown, o: { now?: Date; tx?: Tx; lock?: boolean } = {}): Promise<StaffLinkVerdict> {
  if (typeof hash !== "string" || !HASH_SHAPE.test(hash)) return { ok: false, reason: "unknown", who: null };
  const q = o.tx ?? db;
  const on = await portalSigninOn(q);
  const read = q.select({ id: staffSigninToken.id, expiresAt: staffSigninToken.expiresAt, usedAt: staffSigninToken.usedAt,
    staffUserId: staffUser.id, name: staffUser.name, email: staffUser.email, status: staffUser.status, authUserId: staffUser.authUserId })
    .from(staffSigninToken).innerJoin(staffUser, eq(staffUser.id, staffSigninToken.staffUserId)).where(and(eq(staffSigninToken.tokenHash, hash), eq(staffSigninToken.purpose, "setup")));
  const [row] = o.lock ? await read.for("update", { of: staffSigninToken }) : await read;
  if (!row) return { ok: false, reason: "unknown", who: null };
  const reason: StaffLinkRefusal | null = row.usedAt !== null ? "used"
    : row.expiresAt.getTime() <= (o.now ?? new Date()).getTime() ? "expired"
      : row.authUserId !== null ? "has_sign_in"
        : row.status === "disabled" ? "turned_off"
          : !on ? "portal_signin_off" : null;
  if (reason) return { ok: false, reason, who: { id: row.staffUserId, email: row.email } };
  return { ok: true, link: { id: row.id, staffUserId: row.staffUserId, name: row.name, email: row.email } };
}

/**
 * The same for a link to choose a new password: unused and not past its expiry, its person active and still with a
 * portal password, that password not changed since the link was made, and portal sign-in on. It writes nothing.
 */
export async function staffResetVerdict(hash: unknown, o: { now?: Date; tx?: Tx; lock?: boolean } = {}): Promise<StaffLinkVerdict> {
  if (typeof hash !== "string" || !HASH_SHAPE.test(hash)) return { ok: false, reason: "unknown", who: null };
  const q = o.tx ?? db;
  const on = await portalSigninOn(q);
  const read = q.select({ id: staffSigninToken.id, expiresAt: staffSigninToken.expiresAt, usedAt: staffSigninToken.usedAt, staffUserId: staffUser.id, name: staffUser.name,
    email: staffUser.email, status: staffUser.status, credentialId: staffAuthAccount.id, changed: sql<boolean>`${staffAuthAccount.updatedAt} > ${staffSigninToken.createdAt}` })
    .from(staffSigninToken).innerJoin(staffUser, eq(staffUser.id, staffSigninToken.staffUserId))
    .leftJoin(staffAuthAccount, and(eq(staffAuthAccount.userId, staffUser.authUserId), eq(staffAuthAccount.providerId, "credential")))
    .where(and(eq(staffSigninToken.tokenHash, hash), eq(staffSigninToken.purpose, "reset")));
  const [row] = o.lock ? await read.for("update", { of: staffSigninToken }) : await read;
  if (!row) return { ok: false, reason: "unknown", who: null };
  const reason: StaffLinkRefusal | null = row.usedAt !== null ? "used"
    : row.expiresAt.getTime() <= (o.now ?? new Date()).getTime() ? "expired"
      : row.status !== "active" ? "not_active"
        : row.credentialId === null ? "no_password"
          : row.changed ? "password_changed"
            : !on ? "portal_signin_off" : null;
  if (reason) return { ok: false, reason, who: { id: row.staffUserId, email: row.email } };
  return { ok: true, link: { id: row.id, staffUserId: row.staffUserId, name: row.name, email: row.email } };
}

/** A person's unused links deleted, of either purpose, in the caller's transaction: they signed in another way, their sign-in was reset, or portal sign-in was turned off. */
export async function dropUnusedStaffLinks(tx: Tx, staffUserId: string): Promise<number> {
  return (await tx.delete(staffSigninToken).where(and(eq(staffSigninToken.staffUserId, staffUserId), isNull(staffSigninToken.usedAt)))
    .returning({ id: staffSigninToken.id })).length;
}

/** The link's mail: to set a sign-in up, the same after an Admin's reset, or to choose a new password. */
type LinkMail = "setup" | "after_reset" | "password";
export async function mailStaffLink(kind: LinkMail, to: string, token: string, o: { actor: Actor; ip: string | null }): Promise<SendOutcome> {
  const link = `${env.APP_URL.replace(/\/+$/, "")}/staff/sign-in/${kind === "password" ? "reset" : "set-up"}/${token}`;
  const brand = await currentBrand();
  const [message, purpose] = kind === "password" ? [staffPasswordResetMessage(brand, to, { link, life: "1 hour" }), "staff_password_reset" as const]
    : kind === "after_reset" ? [staffSigninResetMessage(brand, to, { link, life: LIFE_WORDS }), "staff_signin_reset" as const]
      : [staffSetupMessage(brand, to, { link, life: LIFE_WORDS }), "staff_setup" as const];
  return sendMail(message, { purpose, actor: o.actor, ip: o.ip });
}

export type LinkOutcome = { ok: true; message: string } | { ok: false; errors: string[] };
type SendRefusal = "not_admin" | "portal_signin_off" | "gone" | "has_sign_in" | "turned_off";
const SAID: Record<SendRefusal, string> = {
  not_admin: "Only an Admin can email a set-up link.",
  portal_signin_off: "Portal sign-in is off, so there is no sign-in to set up.",
  gone: "That person is no longer on the staff list.",
  has_sign_in: "They already have a way to sign in.",
  turned_off: "Their sign-in is turned off. Turn it back on first.",
};
export const NO_MAIL = "Outgoing mail isn't working, so a link can't be emailed. Set it up in Settings, Outgoing mail first.";

/** Whether this Admin may email this person a link now, read under the locks its sending holds. */
async function maySend(tx: Tx, staffUserId: string, actor: Actor): Promise<{ name: string; email: string } | SendRefusal> {
  await lockAdmins(tx);
  const on = await holdSwitch(tx, "share");
  if (!actor.id || !(await holdsAdminRole(tx, actor.id))) return "not_admin";
  if (!on) return "portal_signin_off";
  const [p] = await tx.select().from(staffUser).where(eq(staffUser.id, staffUserId)).for("update");
  if (!p) return "gone";
  if (p.authUserId !== null) return "has_sign_in";
  return p.status === "disabled" ? "turned_off" : { name: p.name, email: p.email };
}

/**
 * Emails a person their set-up link (an Admin's press on Settings, Staff). The mail goes first and the link is stored
 * once it has been handed over, in the transaction that deletes their last unused one and writes the audit row, so a
 * mail that fails leaves the link they already have working. Everything is checked before the mail and again after it.
 * Five an hour for one person, so a mailbox can't be flooded; the one an Admin's reset sends (`afterReset`) says so in
 * its words and is counted by the reset instead (./admin-reset.ts). No row or answer holds the link.
 */
export async function emailStaffSetupLink(staffUserId: string, o: { actor: Actor; ip: string | null; now?: Date; afterReset?: true }): Promise<LinkOutcome> {
  const refuse = async (reason: SendRefusal | "rate_limited" | "mail_failed", error: string, tx?: Tx): Promise<LinkOutcome> => {
    await writeAudit({ actor: o.actor, action: "staff.signin_link.refused", permission: PERMISSION, targetType: "staff_user", targetId: staffUserId, after: { reason }, ip: o.ip }, tx);
    return { ok: false, errors: [error] };
  };
  const before = await db.transaction(async (tx) => {
    const p = await maySend(tx, staffUserId, o.actor);
    return typeof p === "string" ? refuse(p, SAID[p], tx) : p;
  });
  if ("ok" in before) return before;
  if (!(await mailWorking())) return refuse("mail_failed", NO_MAIL);
  const take = o.afterReset ? "taken" : await takeRateLimit("staff_link_person", staffUserId, o.now);
  if (take !== "taken") {
    const error = "They've been emailed several links in the last hour. Try again later.";
    return take === "first_refusal" ? refuse("rate_limited", error) : { ok: false, errors: [error] };
  }
  const token = newStaffLinkToken();
  const sent = await mailStaffLink(o.afterReset ? "after_reset" : "setup", before.email, token, o);
  if (!sent.ok) return refuse("mail_failed", `The email couldn't be sent: ${sent.error}`);
  return db.transaction(async (tx): Promise<LinkOutcome> => {
    const p = await maySend(tx, staffUserId, o.actor);
    if (typeof p === "string") return refuse(p, SAID[p], tx);
    const now = o.now ?? new Date();
    const expiresAt = new Date(now.getTime() + STAFF_LINK_LIFE_MS);
    const replaced = await dropUnusedStaffLinks(tx, staffUserId);
    await tx.insert(staffSigninToken).values({ purpose: "setup", staffUserId, tokenHash: hashStaffLink(token), createdAt: now, expiresAt });
    await writeAudit({ actor: o.actor, action: "staff.signin_link.send", permission: PERMISSION, targetType: "staff_user", targetId: staffUserId,
      after: { expiresAt: expiresAt.toISOString(), replaced }, ip: o.ip }, tx);
    return { ok: true, message: `Set-up link emailed to ${p.email}. It works for ${LIFE_WORDS}.` };
  });
}
