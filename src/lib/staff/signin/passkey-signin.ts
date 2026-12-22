// Signing in to the staff side with a passkey (the staff sign-in spec, sections 3 and 8): what is checked before the one
// staff finish (src/lib/auth/staff-signin-finish.ts), and the last check the finish makes. A passkey alone is a whole
// sign-in: it needs the device and its face, fingerprint or PIN. Server only.
import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { staffAuthPasskey, staffAuthSession, staffUser } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import type { VerifiedAssertion } from "@/lib/auth/staff-passkey-check";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { holdSwitch } from "./state";
import { presentAndVerified, readStaffAssertion, type StaffAssertion } from "./webauthn-input";

/** What a sign-in proved: whose passkey, and the counter it has now. Read again by staffSigninStands(). */
export type StaffProof = { staffUserId: string; authUserId: string; passkeyId: string; counter: number };
export type StaffPasskeyCheck = { ok: true; proof: StaffProof } | { ok: false; error: "rejected" | "rate_limited" };
type VerifyAssertion = (assertion: StaffAssertion) => Promise<{ ok: true; passkey: VerifiedAssertion } | { ok: false; reason: "challenge_used" | "passkey_failed" }>;

const REJECTED = { ok: false, error: "rejected" } as const;
type Who = { id: string; email: string };

async function refused(reason: string, who: Who | null, ip: string | null) {
  await writeAudit({ actor: { door: "staff", id: who?.id ?? null, label: who?.email ?? null }, action: "signin.refused",
    ...(who ? { targetType: "staff_user", targetId: who.id } : {}), after: { reason, factor: "passkey" }, ip });
}

/**
 * Checks a passkey's answer: the limit per IP address (a flood stop, skipped with none); the answer, read bounded; the
 * person seen and verified by their device, read by the portal itself; a staff passkey by its credential id, never a
 * typed address (a parent's is in another table, so it is unknown here); then the library's check of the challenge, the
 * address, the signature and the counter. Every refusal is one answer, its reason in its row alone.
 */
export async function checkStaffPasskey(raw: unknown, verify: VerifyAssertion, ip: string | null, now = new Date()): Promise<StaffPasskeyCheck> {
  const take = ip === null ? "taken" : await takeRateLimit("staff_passkey_ip", ip, now);
  if (take !== "taken") {
    if (take === "first_refusal") await refused("rate_limited", null, ip);
    return { ok: false, error: "rate_limited" };
  }
  const assertion = readStaffAssertion(raw);
  if (!assertion) { await refused("not_an_assertion", null, ip); return REJECTED; }
  const [named] = await db.select({ passkeyId: staffAuthPasskey.id, authUserId: staffAuthPasskey.userId, id: staffUser.id, email: staffUser.email })
    .from(staffAuthPasskey).innerJoin(staffUser, eq(staffUser.authUserId, staffAuthPasskey.userId)).where(eq(staffAuthPasskey.credentialID, assertion.id));
  if (!presentAndVerified(assertion.response.authenticatorData)) { await refused("not_verified", named ?? null, ip); return REJECTED; }
  const verified = await verify(assertion);
  if (!named) { await refused("passkey_unknown", null, ip); return REJECTED; }
  if (!verified.ok || verified.passkey.credentialId !== assertion.id) { await refused(verified.ok ? "passkey_failed" : verified.reason, named, ip); return REJECTED; }
  return { ok: true, proof: { staffUserId: named.id, authUserId: named.authUserId, passkeyId: named.passkeyId, counter: verified.passkey.counter } };
}

/** The finish's refusal when the sign-in account has gone since its passkey was checked: its row, and false. */
export async function refuseGoneAccount(proof: StaffProof, ip: string | null): Promise<false> {
  const [p] = await db.select({ id: staffUser.id, email: staffUser.email }).from(staffUser).where(eq(staffUser.id, proof.staffUserId));
  await refused("account_gone", p ?? null, ip);
  return false;
}

/**
 * The last check of the one staff finish, once the session exists and before its cookie: portal sign-in is on, the
 * person is active and still bound to this sign-in account, the passkey is still theirs and the session still there. In the same
 * transaction the passkey's counter and last use are written and the sign-in audited; refused, only the refusal is.
 */
export async function staffSigninStands(proof: StaffProof, sessionId: string, ip: string | null, now = new Date()): Promise<boolean> {
  return db.transaction(async (tx) => {
    const on = await holdSwitch(tx, "share");
    const [p] = await tx.select().from(staffUser).where(eq(staffUser.id, proof.staffUserId)).for("update");
    const actor = { door: "staff" as const, id: proof.staffUserId, label: p?.email ?? null };
    const say = async (reason: string | null) => {
      await writeAudit({ actor, action: reason ? "signin.refused" : "signin", targetType: "staff_user", targetId: proof.staffUserId,
        after: reason ? { reason, factor: "passkey" } : { factor: "passkey" }, ip }, tx);
      return reason === null;
    };
    if (!on) return say("portal_signin_off");
    if (!p || p.status !== "active" || p.authUserId !== proof.authUserId) return say("not_active");
    const [session] = await tx.select({ id: staffAuthSession.id }).from(staffAuthSession).where(and(eq(staffAuthSession.id, sessionId), eq(staffAuthSession.userId, proof.authUserId)));
    if (!session) return say("session_ended");
    const used = await tx.update(staffAuthPasskey).set({ lastUsedAt: now, counter: sql`greatest(${staffAuthPasskey.counter}, ${proof.counter})` })
      .where(and(eq(staffAuthPasskey.id, proof.passkeyId), eq(staffAuthPasskey.userId, proof.authUserId))).returning({ id: staffAuthPasskey.id });
    return say(used.length === 0 ? "passkey_gone" : null);
  });
}
