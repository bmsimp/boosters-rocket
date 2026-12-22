// Setting up a staff sign-in from its link (the staff sign-in spec, section 2): the passkey library makes and checks the
// browser's answer (src/lib/auth/staff-passkey-check.ts), and everything it leads to is written here, at once or not at
// all. It signs nobody in: the person signs in with the passkey next, through the one staff finish. Server only.
import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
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
const no = (error: string): SetUpResult => ({ ok: false, errors: [error] });

/**
 * Adds a person's first passkey from their link. In this order: the limits, per IP address (skipped with none) and per
 * link, by its hash; the link (staffLinkVerdict()); the browser's answer, read bounded; the library's check, for a
 * challenge made for this link; then one transaction holding the switch, the person's row and the link: the link still
 * good, the credential nobody's, a new sign-in account made (never an old one, which may hold a Microsoft or Google
 * account) with the passkey, the person bound to it and active, the link spent, and the audit row. Every refusal of a
 * link is one sentence; its reason is in its row.
 */
export async function setUpStaffPasskey(token: unknown, response: unknown, verify: VerifyRegistration, o: { ip: string | null; now?: Date }): Promise<SetUpResult> {
  const now = o.now ?? new Date();
  const refuse = async (reason: string, who: { id: string; email: string } | null, said: string): Promise<SetUpResult> => {
    await writeAudit({ actor: who ? { door: "staff", id: who.id, label: who.email } : NOBODY, action: "staff.signin.set_up_refused",
      ...(who ? { targetType: "staff_user", targetId: who.id } : {}), after: { reason }, ip: o.ip });
    return no(said);
  };
  const hash = isStaffLinkToken(token) ? hashStaffLink(token) : null;
  for (const [kind, subject] of [["staff_link_ip", o.ip], ["staff_link_token", hash]] as const) {
    const take = subject === null ? "taken" : await takeRateLimit(kind, subject, now);
    if (take === "first_refusal") return refuse("rate_limited", null, COPY.tooManyTries);
    if (take === "refused") return no(COPY.tooManyTries);
  }
  const verdict = await staffLinkVerdict(hash, { now });
  if (!verdict.ok) return refuse(verdict.reason, verdict.who, COPY.linkNoGood);
  const who = { id: verdict.link.staffUserId, email: verdict.link.email };
  const answer = readStaffRegistration(response);
  if (!answer) return refuse("not_a_registration", who, COPY.addFailed);
  const verified = await verify(answer, hash!);
  if (!verified.ok) return refuse(verified.reason, who, COPY.addFailed);

  const refused = await db.transaction(async (tx): Promise<{ reason: string; said: string } | null> => {
    await holdSwitch(tx, "share");
    await tx.select({ id: staffUser.id }).from(staffUser).where(eq(staffUser.id, who.id)).for("update");
    const live = await staffLinkVerdict(hash, { now, tx, lock: true });
    if (!live.ok) return { reason: live.reason, said: COPY.linkNoGood };
    const p = verified.passkey;
    const [taken] = await tx.select({ id: staffAuthPasskey.id }).from(staffAuthPasskey).where(eq(staffAuthPasskey.credentialID, p.credentialId));
    if (taken) return { reason: "already_added", said: COPY.addFailed };
    const userId = randomUUID(), passkeyId = randomUUID();
    // Its email is never marked verified, so resolveStaff() could never bind it to anyone by address.
    await tx.insert(staffAuthUser).values({ id: userId, name: live.link.name, email: live.link.email, emailVerified: false });
    await tx.insert(staffAuthPasskey).values({ id: passkeyId, userId, credentialID: p.credentialId, publicKey: p.publicKey, counter: p.counter, deviceType: p.deviceType,
      backedUp: p.backedUp, aaguid: p.aaguid, transports: answer.response.transports?.join(",") ?? null, createdAt: now, origin: passkeyOrigin() });
    await tx.update(staffUser).set({ authUserId: userId, status: "active", updatedAt: now }).where(and(eq(staffUser.id, who.id), isNull(staffUser.authUserId)));
    await tx.update(staffSigninToken).set({ usedAt: now }).where(eq(staffSigninToken.id, live.link.id));
    await dropUnusedStaffLinks(tx, who.id);
    await writeAudit({ actor: { door: "staff", id: who.id, label: live.link.email }, action: "staff.signin.set_up", targetType: "staff_user", targetId: who.id,
      after: { with: "passkey", passkeyId }, ip: o.ip }, tx);
    return null;
  });
  return refused ? refuse(refused.reason, who, refused.said) : { ok: true, message: COPY.done };
}
