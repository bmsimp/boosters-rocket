// Setting up a staff sign-in from its link (the staff sign-in spec, section 2): taking the link and writing everything it
// leads to, at once or not at all, for either way; and the passkey's way, whose browser's answer the passkey library
// makes and checks (src/lib/auth/staff-passkey-check.ts). The password's is ./setup-password.ts. It signs nobody in: the
// person signs in next, through the one staff finish. Server only.
import "server-only";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { staffAuthPasskey, staffAuthUser, staffSigninToken, staffUser } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { passkeyOrigin } from "@/lib/auth/passkey-origin";
import type { VerifiedRegistration } from "@/lib/auth/staff-passkey-check";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { STAFF_SIGNIN_COPY as COPY } from "./copy";
import { dropUnusedStaffLinks, hashStaffLink, isStaffLinkToken, staffLinkVerdict, staffResetVerdict, type StaffLinkPurpose } from "./links";
import { holdSwitch } from "./state";
import { readStaffRegistration, type StaffRegistration } from "./webauthn-input";

export type SetUpResult = { ok: true; message: string } | { ok: false; errors: string[] };
/** The library's check of the browser's answer, for one link's hash, given by the action, which holds the request's headers. */
export type VerifyRegistration = (answer: StaffRegistration, link: string) => Promise<{ ok: true; passkey: VerifiedRegistration } | { ok: false; reason: string }>;

const NOBODY: Actor = { door: "staff", id: null, label: null };
type No = { ok: false; errors: string[] };
type Who = { id: string; email: string };
const no = (error: string): No => ({ ok: false, errors: [error] });
type Refused = { refused: { reason: string; said: string } };
type Wrote<T> = { after: Record<string, unknown>; made: T };
type WriteWay<T> = (tx: Tx, userId: string) => Promise<Refused | Wrote<T>>;

/**
 * What lets a set-up's presses through, and ends it: a set-up link (BY_LINK, below), or setup's own session letting an
 * Admin back in (./back-in.ts). `hash` is what the passkey's challenge and the waiting password are made for.
 */
export type SetUpWay = {
  take: (given: unknown, o: { ip: string | null; now: Date }) => Promise<{ ok: true; hash: string; who: Who } | No>;
  refuse: (reason: string, who: Who | null, said: string, ip: string | null, extra?: Record<string, unknown>) => Promise<No>;
  complete: <T>(link: { hash: string; who: Who }, o: { ip: string | null; now: Date; extra?: Record<string, unknown> }, write: WriteWay<T>) => Promise<{ ok: true; made: T } | No>;
};

/** A refusal: its reason in an audit row alone, naming the person only when a link did, and its words. */
export async function refuseSetUp(reason: string, who: Who | null, said: string, ip: string | null, extra: Record<string, unknown> = {}, purpose: StaffLinkPurpose = "setup"): Promise<No> {
  await writeAudit({ actor: who ? { door: "staff", id: who.id, label: who.email } : NOBODY, action: purpose === "reset" ? "staff.signin.password_reset_refused" : "staff.signin.set_up_refused",
    ...(who ? { targetType: "staff_user", targetId: who.id } : {}), after: { reason, ...extra }, ip });
  return no(said);
}

/**
 * The start of every press on a link's page: the limits, per IP address (skipped with none) and per link, by its hash;
 * then the link (staffLinkVerdict(), or for a reset link staffResetVerdict()). Every refusal of a link is one sentence.
 */
export async function takeStaffLink(token: unknown, o: { ip: string | null; now: Date }, purpose: StaffLinkPurpose = "setup"): Promise<{ ok: true; hash: string; who: Who } | No> {
  const hash = isStaffLinkToken(token) ? hashStaffLink(token, purpose) : null;
  for (const [kind, subject] of [["staff_link_ip", o.ip], ["staff_link_token", hash]] as const) {
    const take = subject === null ? "taken" : await takeRateLimit(kind, subject, o.now);
    if (take === "first_refusal") return refuseSetUp("rate_limited", null, COPY.tooManyTries, o.ip, {}, purpose);
    if (take === "refused") return no(COPY.tooManyTries);
  }
  const verdict = await (purpose === "reset" ? staffResetVerdict : staffLinkVerdict)(hash, { now: o.now });
  if (!verdict.ok) return refuseSetUp(verdict.reason, verdict.who, purpose === "reset" ? COPY.resetNoGood : COPY.linkNoGood, o.ip, {}, purpose);
  return { ok: true, hash: hash!, who: { id: verdict.link.staffUserId, email: verdict.link.email } };
}

/**
 * A new sign-in account (never an old one, which may hold a Microsoft or Google account) with what `write` adds to it,
 * and the person bound to it and active, in a transaction that holds their row. A refusal by `write` comes before it
 * writes anything, and changes nothing.
 */
export async function bindNewAccount<T>(tx: Tx, p: { id: string; name: string; email: string }, now: Date, write: WriteWay<T>): Promise<Refused | Wrote<T>> {
  const userId = randomUUID();
  // Its email is never marked verified, so resolveStaff() could never bind it to anyone by address.
  await tx.insert(staffAuthUser).values({ id: userId, name: p.name, email: p.email, emailVerified: false });
  const wrote = await write(tx, userId);
  if ("refused" in wrote) { await tx.delete(staffAuthUser).where(eq(staffAuthUser.id, userId)); return wrote; }
  await tx.update(staffUser).set({ authUserId: userId, status: "active", updatedAt: now }).where(eq(staffUser.id, p.id));
  return wrote;
}

/**
 * The end of either way: one transaction holding the switch, the person's row and the link. The link still good, the new
 * account made and bound (bindNewAccount()), the link spent, their other unused links gone, and the audit row, whose
 * words `write` gives.
 */
async function completeStaffSetUp<T>(link: { hash: string; who: Who }, o: { ip: string | null; now: Date; extra?: Record<string, unknown> },
  write: WriteWay<T>): Promise<{ ok: true; made: T } | No> {
  const { who } = link, { now } = o;
  const out = await db.transaction(async (tx) => {
    await holdSwitch(tx, "share");
    await tx.select({ id: staffUser.id }).from(staffUser).where(eq(staffUser.id, who.id)).for("update");
    const live = await staffLinkVerdict(link.hash, { now, tx, lock: true });
    if (!live.ok) return { refused: { reason: live.reason as string, said: COPY.linkNoGood as string } };
    const wrote = await bindNewAccount(tx, { id: who.id, name: live.link.name, email: live.link.email }, now, write);
    if ("refused" in wrote) return wrote;
    await tx.update(staffSigninToken).set({ usedAt: now }).where(eq(staffSigninToken.id, live.link.id));
    await dropUnusedStaffLinks(tx, who.id);
    await writeAudit({ actor: { door: "staff", id: who.id, label: live.link.email }, action: "staff.signin.set_up", targetType: "staff_user", targetId: who.id,
      after: wrote.after, ip: o.ip }, tx);
    return wrote;
  });
  return "refused" in out ? refuseSetUp(out.refused.reason, who, out.refused.said, o.ip, o.extra) : { ok: true, made: out.made };
}

export const BY_LINK: SetUpWay = { take: (token, o) => takeStaffLink(token, o), refuse: (...a) => refuseSetUp(...a), complete: completeStaffSetUp };

/**
 * Adds a person's first passkey from their link, or an Admin's new one from setup. In this order: the limits and the link (takeStaffLink()); the browser's
 * answer, read bounded; the library's check, for a challenge made for this link; then everything written at once
 * (completeStaffSetUp()), for a credential that is nobody's.
 */
export async function setUpStaffPasskey(token: unknown, response: unknown, verify: VerifyRegistration, o: { ip: string | null; now?: Date }, by: SetUpWay = BY_LINK): Promise<SetUpResult> {
  const now = o.now ?? new Date();
  const link = await by.take(token, { ip: o.ip, now });
  if (!link.ok) return link;
  const answer = readStaffRegistration(response);
  if (!answer) return by.refuse("not_a_registration", link.who, COPY.addFailed, o.ip);
  const verified = await verify(answer, link.hash);
  if (!verified.ok) return by.refuse(verified.reason, link.who, COPY.addFailed, o.ip);
  const p = verified.passkey;
  const done = await by.complete(link, { ip: o.ip, now }, async (tx, userId) => {
    const [taken] = await tx.select({ id: staffAuthPasskey.id }).from(staffAuthPasskey).where(eq(staffAuthPasskey.credentialID, p.credentialId));
    if (taken) return { refused: { reason: "already_added", said: COPY.addFailed } };
    const passkeyId = randomUUID();
    await tx.insert(staffAuthPasskey).values({ id: passkeyId, userId, credentialID: p.credentialId, publicKey: p.publicKey, counter: p.counter, deviceType: p.deviceType,
      backedUp: p.backedUp, aaguid: p.aaguid, transports: answer.response.transports?.join(",") ?? null, createdAt: now, origin: passkeyOrigin() });
    return { after: { with: "passkey", passkeyId }, made: null };
  });
  return done.ok ? { ok: true, message: COPY.done } : done;
}
