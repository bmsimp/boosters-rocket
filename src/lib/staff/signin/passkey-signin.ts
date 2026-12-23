// Signing in to the staff side with a passkey (the staff sign-in spec, sections 3 and 8): what is checked before the one
// staff finish (src/lib/auth/staff-signin-finish.ts), whose last check is ./signin-stands.ts. A passkey alone is a whole
// sign-in: it needs the device and its face, fingerprint or PIN. Server only.
import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { staffAuthPasskey, staffUser } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import type { VerifiedAssertion } from "@/lib/auth/staff-passkey-check";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { newestSignedOut, type PasskeyProof } from "./signin-stands";
import { presentAndVerified, readStaffAssertion, type StaffAssertion } from "./webauthn-input";

export type StaffPasskeyCheck = { ok: true; proof: PasskeyProof } | { ok: false; error: "rejected" | "rate_limited" };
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
  const signedOutSeen = named ? await newestSignedOut(db, named.id) : 0;
  const verified = await verify(assertion);
  if (!named) { await refused("passkey_unknown", null, ip); return REJECTED; }
  if (!verified.ok || verified.passkey.credentialId !== assertion.id) { await refused(verified.ok ? "passkey_failed" : verified.reason, named, ip); return REJECTED; }
  return { ok: true, proof: { staffUserId: named.id, authUserId: named.authUserId, passkeyId: named.passkeyId, counter: verified.passkey.counter, signedOutSeen } };
}
