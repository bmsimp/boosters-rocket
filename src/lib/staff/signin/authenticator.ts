// A staff member's authenticator app and backup codes (the staff sign-in spec, sections 1 to 3 and 8): sealing the app's
// secret, hashing the codes, and taking one of either, once, inside the caller's transaction, which writes the audit row.
// Written for the staff door: a parent's secret is sealed under another name and their codes hashed under another
// purpose, so neither opens here. Server only.
import "server-only";
import { createHmac } from "node:crypto";
import { and, count, eq, isNull, lt } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { staffAuthenticator, staffBackupCode } from "@/lib/db/schema";
import { SecretBoxError, secretBox, type SealedSecret } from "@/lib/crypto/secret-box";
import { BACKUP_CODE_COUNT, newBackupCode, showBackupCode } from "@/lib/parents/backup-codes";
import { base32Decode, matchTotp } from "@/lib/parents/totp";
import { env } from "@/env";

/** What binds a sealed secret to its row: the table, the row and the sign-in account. */
const aadOf = (id: string, userId: string) => `staff_authenticator:${id}:${userId}`;
export const sealStaffAppSecret = (id: string, userId: string, secretBase32: string): SealedSecret => secretBox().seal(secretBase32, aadOf(id, userId));
/** The one form of a backup code the database holds, naming the staff door and the account; `code` as readSecondStepCode() reads it. */
export const hashStaffBackupCode = (userId: string, code: string): string =>
  createHmac("sha256", env.BETTER_AUTH_SECRET).update(`staff-backup-code:${userId}:${code}`).digest("hex");

/** Which step a typed code is this secret's code for, or null. The opened bytes are cleared. */
export function matchStaffAppCode(secretBase32: string, code: string, now: Date): number | null {
  const secret = base32Decode(secretBase32);
  if (!secret || secret.length === 0) return null;
  const step = matchTotp(secret, code, now);
  secret.fill(0);
  return step;
}

/** A new account's ten backup codes, stored hashed, and answered as shown, once. */
export async function makeStaffBackupCodes(tx: Tx, userId: string, now: Date): Promise<string[]> {
  const codes = Array.from({ length: BACKUP_CODE_COUNT }, () => newBackupCode());
  await tx.insert(staffBackupCode).values(codes.map((code) => ({ userId, codeHash: hashStaffBackupCode(userId, code), createdAt: now })));
  return codes.map(showBackupCode);
}

/** Why a code wasn't taken, for the try's audit row alone. */
export type CodeMiss = { miss: "no_app" | "unreadable" | "wrong" | "replayed" };

/**
 * The app's code, for the step now or one either way, taken by one conditional update only for a step newer than the last
 * one taken, so it works once, with two tries at once too. A secret sealed under a key since replaced is sealed again.
 */
export async function takeStaffAppCode(tx: Tx, userId: string, code: string, now: Date): Promise<{ authenticatorId: string } | CodeMiss> {
  const [row] = await tx.select().from(staffAuthenticator).where(eq(staffAuthenticator.userId, userId));
  if (!row) return { miss: "no_app" };
  let opened: string;
  try {
    opened = secretBox().open({ ciphertext: row.secretCiphertext, keyId: row.secretKeyId }, aadOf(row.id, userId));
  } catch (e) {
    if (e instanceof SecretBoxError) return { miss: "unreadable" };
    throw e;
  }
  const step = matchStaffAppCode(opened, code, now);
  if (step === null) return { miss: "wrong" };
  const again = row.secretKeyId === secretBox().currentKeyId ? null : sealStaffAppSecret(row.id, userId, opened);
  const taken = await tx.update(staffAuthenticator).set({ lastUsedStep: step, ...(again ? { secretCiphertext: again.ciphertext, secretKeyId: again.keyId } : {}) })
    .where(and(eq(staffAuthenticator.id, row.id), lt(staffAuthenticator.lastUsedStep, step))).returning({ id: staffAuthenticator.id });
  return taken[0] ? { authenticatorId: taken[0].id } : { miss: "replayed" };
}

/** A backup code, spent by one conditional update, so it works once. It stands only beside an app. Answers how many are left. */
export async function takeStaffBackupCode(tx: Tx, userId: string, code: string, now: Date): Promise<{ backupCodeId: string; left: number } | CodeMiss> {
  const [app] = await tx.select({ id: staffAuthenticator.id }).from(staffAuthenticator).where(eq(staffAuthenticator.userId, userId));
  if (!app) return { miss: "no_app" };
  const [spent] = await tx.update(staffBackupCode).set({ usedAt: now })
    .where(and(eq(staffBackupCode.userId, userId), eq(staffBackupCode.codeHash, hashStaffBackupCode(userId, code)), isNull(staffBackupCode.usedAt)))
    .returning({ id: staffBackupCode.id });
  if (!spent) return { miss: "wrong" };
  const [n] = await tx.select({ n: count() }).from(staffBackupCode).where(and(eq(staffBackupCode.userId, userId), isNull(staffBackupCode.usedAt)));
  return { backupCodeId: spent.id, left: Number(n?.n ?? 0) };
}
