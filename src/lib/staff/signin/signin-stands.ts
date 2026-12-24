// What a portal sign-in to the staff side proved, and the last check of it (the staff sign-in spec, section 8), which the
// one staff finish (src/lib/auth/staff-signin-finish.ts) makes once the session exists and before its cookie. Server only.
import "server-only";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { auditLog, staffAuthAccount, staffAuthPasskey, staffAuthSession, staffAuthenticator, staffBackupCode, staffUser } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { holdSwitch } from "./state";

/** `signedOutSeen`: what newestSignedOut() said when the proof began. */
type Who = { staffUserId: string; authUserId: string; signedOutSeen: number };
/** The password's row, as it was when the password was checked against it: a new password makes another `updatedAt`. */
export type PasswordRow = { credentialId: string; credentialUpdatedAt: Date };
/** A passkey, and the counter it has now. */
export type PasskeyProof = Who & { passkeyId: string; counter: number };
/** A password, and the app whose code, or the backup code, was then taken. */
export type PasswordProof = Who & PasswordRow & { spent: { authenticatorId: string } | { backupCodeId: string } };
export type StaffProof = PasskeyProof | PasswordProof;

const factorOf = (p: StaffProof) => ("passkeyId" in p ? "passkey" : "authenticatorId" in p.spent ? "authenticator" : "backup_code");

/**
 * The newest time the person's own press ended every session of theirs (Sign out everywhere, or a new password, on Your account or from an emailed link), as its
 * audit row's id; 0 for none. A sign-in under way carries the one it saw, and is refused by its last check after a newer
 * one: that session didn't exist yet for the press to end.
 */
export async function newestSignedOut(q: Pick<typeof db, "select">, staffUserId: string): Promise<number> {
  const [row] = await q.select({ id: sql<number>`coalesce(max(${auditLog.id}), 0)`.mapWith(Number) }).from(auditLog)
    .where(and(eq(auditLog.targetType, "staff_user"), eq(auditLog.targetId, staffUserId), inArray(auditLog.action, ["staff.signin.sign_out_everywhere", "staff.signin.password_change", "staff.signin.password_reset"])));
  return row?.id ?? 0;
}

/** The finish's refusal when the sign-in account has gone since it was checked: its row, and false. */
export async function refuseGoneAccount(proof: StaffProof, ip: string | null): Promise<false> {
  const [p] = await db.select({ id: staffUser.id, email: staffUser.email }).from(staffUser).where(eq(staffUser.id, proof.staffUserId));
  await writeAudit({ actor: { door: "staff", id: p?.id ?? null, label: p?.email ?? null }, action: "signin.refused",
    ...(p ? { targetType: "staff_user", targetId: p.id } : {}), after: { reason: "account_gone", factor: factorOf(proof) }, ip });
  return false;
}

/** Whether the account's password is still the row it was checked against. */
export async function passwordStands(tx: Tx, authUserId: string, row: PasswordRow): Promise<boolean> {
  // Read through sql<Date>, as the type of a Better Auth table's date comes out as never (schema.ts).
  const [now] = await tx.select({ updatedAt: sql<Date>`${staffAuthAccount.updatedAt}`.mapWith(staffAuthAccount.updatedAt) }).from(staffAuthAccount)
    .where(and(eq(staffAuthAccount.id, row.credentialId), eq(staffAuthAccount.userId, authUserId), eq(staffAuthAccount.providerId, "credential"), isNotNull(staffAuthAccount.password)));
  return now !== undefined && now.updatedAt.getTime() === row.credentialUpdatedAt.getTime();
}

/** Why what was proved no longer stands, or null. A passkey's counter and last use are written here. */
async function gone(tx: Tx, proof: StaffProof, now: Date): Promise<string | null> {
  if ("passkeyId" in proof) {
    const used = await tx.update(staffAuthPasskey).set({ lastUsedAt: now, counter: sql`greatest(${staffAuthPasskey.counter}, ${proof.counter})` })
      .where(and(eq(staffAuthPasskey.id, proof.passkeyId), eq(staffAuthPasskey.userId, proof.authUserId))).returning({ id: staffAuthPasskey.id });
    return used.length === 0 ? "passkey_gone" : null;
  }
  if (!(await passwordStands(tx, proof.authUserId, proof))) return "password_changed";
  // A backup code stands only beside an app, so the app is read for either.
  const [app] = await tx.select({ id: staffAuthenticator.id }).from(staffAuthenticator).where(eq(staffAuthenticator.userId, proof.authUserId));
  if (!app || ("authenticatorId" in proof.spent && app.id !== proof.spent.authenticatorId)) return "app_gone";
  if ("authenticatorId" in proof.spent) return null;
  const [code] = await tx.select({ id: staffBackupCode.id }).from(staffBackupCode)
    .where(and(eq(staffBackupCode.id, proof.spent.backupCodeId), eq(staffBackupCode.userId, proof.authUserId), isNotNull(staffBackupCode.usedAt)));
  return code ? null : "backup_code_gone";
}

/**
 * The last check of the one staff finish: portal sign-in is on, the person is active and still bound to this sign-in
 * account, the session is still there, they haven't signed out everywhere since, and what they proved still stands: the passkey is theirs, or the password is the
 * one that was typed and the app, or the spent backup code, is theirs. The sign-in is audited in the same transaction;
 * refused, only the refusal is.
 */
export async function staffSigninStands(proof: StaffProof, sessionId: string, ip: string | null, now = new Date()): Promise<boolean> {
  return db.transaction(async (tx) => {
    const on = await holdSwitch(tx, "share");
    const [p] = await tx.select().from(staffUser).where(eq(staffUser.id, proof.staffUserId)).for("update");
    const say = async (reason: string | null) => {
      await writeAudit({ actor: { door: "staff", id: proof.staffUserId, label: p?.email ?? null }, action: reason ? "signin.refused" : "signin", targetType: "staff_user", targetId: proof.staffUserId,
        after: { ...(reason ? { reason } : {}), factor: factorOf(proof) }, ip }, tx);
      return reason === null;
    };
    if (!on) return say("portal_signin_off");
    if (!p || p.status !== "active" || p.authUserId !== proof.authUserId) return say("not_active");
    const [session] = await tx.select({ id: staffAuthSession.id }).from(staffAuthSession).where(and(eq(staffAuthSession.id, sessionId), eq(staffAuthSession.userId, proof.authUserId)));
    if (!session) return say("session_ended");
    if ((await newestSignedOut(tx, p.id)) > proof.signedOutSeen) return say("signed_out_everywhere");
    return say(await gone(tx, proof, now));
  });
}
