// Setting up a staff sign-in from its link (the staff sign-in spec, section 2): taking the link and writing everything it
// leads to, at once or not at all, for either way; and the passkey's way, whose browser's answer the passkey library
// makes and checks (src/lib/auth/staff-passkey-check.ts). The password's is ./setup-password.ts. It signs nobody in: the
// person signs in next, through the one staff finish. Server only.
import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { staffAuthPasskey, staffAuthUser, staffSigninToken, staffUser } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { passkeyOrigin } from "@/lib/auth/passkey-origin";
import type { VerifiedRegistration } from "@/lib/auth/staff-passkey-check";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { STAFF_SIGNIN_COPY as COPY } from "./copy";
import { dropUnusedStaffLinks, hashStaffLink, isStaffLinkToken, staffLinkVerdict } from "./links";
import { holdSwitch } from "./state";
import { readStaffRegistration, type StaffRegistration } from "./webauthn-input";

export type SetUpResult = { ok: true; message: string } | { ok: false; errors: string[] };
/** The library's check of the browser's answer, for one link's hash, given by the action, which holds the request's headers. */
export type VerifyRegistration = (answer: StaffRegistration, link: string) => Promise<{ ok: true; passkey: VerifiedRegistration } | { ok: false; reason: string }>;

const NOBODY: Actor = { door: "staff", id: null, label: null };
type No = { ok: false; errors: string[] };
type Who = { id: string; email: string };
const no = (error: string): No => ({ ok: false, errors: [error] });

/** A refusal: its reason in an audit row alone, naming the person only when a link did, and its words. */
export async function refuseSetUp(reason: string, who: Who | null, said: string, ip: string | null, extra: Record<string, unknown> = {}): Promise<No> {
  await writeAudit({ actor: who ? { door: "staff", id: who.id, label: who.email } : NOBODY, action: "staff.signin.set_up_refused",
    ...(who ? { targetType: "staff_user", targetId: who.id } : {}), after: { reason, ...extra }, ip });
  return no(said);
}

/**
 * The start of every press on a link's page: the limits, per IP address (skipped with none) and per link, by its hash;
 * then the link (staffLinkVerdict()). Every refusal of a link is one sentence.
 */
export async function takeStaffLink(token: unknown, o: { ip: string | null; now: Date }): Promise<{ ok: true; hash: string; who: Who } | No> {
  const hash = isStaffLinkToken(token) ? hashStaffLink(token) : null;
  for (const [kind, subject] of [["staff_link_ip", o.ip], ["staff_link_token", hash]] as const) {
    const take = subject === null ? "taken" : await takeRateLimit(kind, subject, o.now);
    if (take === "first_refusal") return refuseSetUp("rate_limited", null, COPY.tooManyTries, o.ip);
    if (take === "refused") return no(COPY.tooManyTries);
  }
  const verdict = await staffLinkVerdict(hash, { now: o.now });
  if (!verdict.ok) return refuseSetUp(verdict.reason, verdict.who, COPY.linkNoGood, o.ip);
  return { ok: true, hash: hash!, who: { id: verdict.link.staffUserId, email: verdict.link.email } };
}

/**
 * The end of either way: one transaction holding the switch, the person's row and the link. The link still good, a new
 * sign-in account made (never an old one, which may hold a Microsoft or Google account) with what `write` adds to it,
 * the person bound to it and active, the link spent, their other unused links gone, and the audit row, whose words
 * `write` gives. A refusal by `write` comes before it writes anything, and changes nothing.
 */
export async function completeStaffSetUp<T>(link: { hash: string; who: Who }, o: { ip: string | null; now: Date; extra?: Record<string, unknown> },
  write: (tx: Tx, userId: string) => Promise<{ refused: { reason: string; said: string } } | { after: Record<string, unknown>; made: T }>): Promise<{ ok: true; made: T } | No> {
  const { who } = link, { now } = o;
  const out = await db.transaction(async (tx) => {
    await holdSwitch(tx, "share");
    await tx.select({ id: staffUser.id }).from(staffUser).where(eq(staffUser.id, who.id)).for("update");
    const live = await staffLinkVerdict(link.hash, { now, tx, lock: true });
    if (!live.ok) return { refused: { reason: live.reason as string, said: COPY.linkNoGood as string } };
    const userId = randomUUID();
    // Its email is never marked verified, so resolveStaff() could never bind it to anyone by address.
    await tx.insert(staffAuthUser).values({ id: userId, name: live.link.name, email: live.link.email, emailVerified: false });
    const wrote = await write(tx, userId);
    if ("refused" in wrote) { await tx.delete(staffAuthUser).where(eq(staffAuthUser.id, userId)); return wrote; }
    await tx.update(staffUser).set({ authUserId: userId, status: "active", updatedAt: now }).where(and(eq(staffUser.id, who.id), isNull(staffUser.authUserId)));
    await tx.update(staffSigninToken).set({ usedAt: now }).where(eq(staffSigninToken.id, live.link.id));
    await dropUnusedStaffLinks(tx, who.id);
    await writeAudit({ actor: { door: "staff", id: who.id, label: live.link.email }, action: "staff.signin.set_up", targetType: "staff_user", targetId: who.id,
      after: wrote.after, ip: o.ip }, tx);
    return wrote;
  });
  return "refused" in out ? refuseSetUp(out.refused.reason, who, out.refused.said, o.ip, o.extra) : { ok: true, made: out.made };
}

/**
 * Adds a person's first passkey from their link. In this order: the limits and the link (takeStaffLink()); the browser's
 * answer, read bounded; the library's check, for a challenge made for this link; then everything written at once
 * (completeStaffSetUp()), for a credential that is nobody's.
 */
export async function setUpStaffPasskey(token: unknown, response: unknown, verify: VerifyRegistration, o: { ip: string | null; now?: Date }): Promise<SetUpResult> {
  const now = o.now ?? new Date();
  const link = await takeStaffLink(token, { ip: o.ip, now });
  if (!link.ok) return link;
  const answer = readStaffRegistration(response);
  if (!answer) return refuseSetUp("not_a_registration", link.who, COPY.addFailed, o.ip);
  const verified = await verify(answer, link.hash);
  if (!verified.ok) return refuseSetUp(verified.reason, link.who, COPY.addFailed, o.ip);
  const p = verified.passkey;
  const done = await completeStaffSetUp(link, { ip: o.ip, now }, async (tx, userId) => {
    const [taken] = await tx.select({ id: staffAuthPasskey.id }).from(staffAuthPasskey).where(eq(staffAuthPasskey.credentialID, p.credentialId));
    if (taken) return { refused: { reason: "already_added", said: COPY.addFailed } };
    const passkeyId = randomUUID();
    await tx.insert(staffAuthPasskey).values({ id: passkeyId, userId, credentialID: p.credentialId, publicKey: p.publicKey, counter: p.counter, deviceType: p.deviceType,
      backedUp: p.backedUp, aaguid: p.aaguid, transports: answer.response.transports?.join(",") ?? null, createdAt: now, origin: passkeyOrigin() });
    return { after: { with: "passkey", passkeyId }, made: null };
  });
  return done.ok ? { ok: true, message: COPY.done } : done;
}
