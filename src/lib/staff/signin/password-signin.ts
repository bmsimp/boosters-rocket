// Signing in to the staff side with a password, then always the authenticator app's code or a backup code (the staff
// sign-in spec, sections 1, 3 and 8): what is checked before the one staff finish. No device is remembered and no code is
// emailed. Every refusal of a step is one answer; its reason is in its audit row alone. Server only.
import "server-only";
import { createHmac, randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { db, type Tx } from "@/lib/db/client";
import { staffAuthAccount, staffAuthenticator, staffUser } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { normalizeEmail } from "@/lib/email";
import { readSecondStepCode } from "@/lib/parents/backup-codes";
import { RATE_LIMITS, giveBackRateLimit, takeRateLimit, takeRateLimitPlace } from "@/lib/parents/rate-limit";
import { env } from "@/env";
import { takeStaffAppCode, takeStaffBackupCode } from "./authenticator";
import { newestSignedOut, passwordStands, type PasswordProof, type PasswordRow } from "./signin-stands";
import { holdSwitch } from "./state";

/** The most an address, a password and a code may hold as sent. */
export const MOST_STAFF_ADDRESS = 320, MOST_STAFF_PASSWORD = 1024, MOST_STAFF_CODE = 40;
/** How long the second step may take after the right password; never extended. */
export const STAFF_STEP_LIFE_MS = 10 * 60 * 1000;
/** A right password, waiting for its second step (src/lib/auth/staff-signin-step.ts keeps it in the browser, sealed). Not a session. */
export type StaffStep = PasswordRow & { staffUserId: string; authUserId: string; signedOutSeen: number; endsAt: Date };

type Refused = { ok: false; error: "rejected" | "rate_limited" };
const REJECTED: Refused = { ok: false, error: "rejected" };
const LIMITED: Refused = { ok: false, error: "rate_limited" };

/** What a typed address's tries are counted under: a keyed hash, whatever the address names, never the address. */
export const hashStaffTriedAddress = (address: string): string => createHmac("sha256", env.BETTER_AUTH_SECRET).update(`staff-password-try:${address}`).digest("hex");

/** A password nobody knows, hashed: what a try is checked against when the address has none, so every try does one check. */
const NOBODYS_HASH = hashPassword(randomBytes(32).toString("base64url"));
NOBODYS_HASH.catch(() => undefined);

/**
 * One password check at a time here, since each takes 32 MiB and one of Node's four pool threads (the parents' door keeps
 * two of its own), and at most MOST_WAITING behind it. A try that finds the wait full is turned away, whatever it typed:
 * before anything is counted or read, and again as it joins, in the one synchronous step that takes its turn, so tries
 * sent at once can't all slip past the first look. A try whose browser has given up is not checked.
 */
const MOST_WAITING = 20;
let waiting = 0, last: Promise<unknown> = Promise.resolve(), busyAuditedAt = Number.NEGATIVE_INFINITY;
function inTurn(work: () => Promise<boolean>, signal: AbortSignal | undefined): Promise<boolean | "gone"> | "busy" {
  if (waiting > MOST_WAITING) return "busy";
  waiting++;
  const mine = last.then(async () => (signal?.aborted ? "gone" as const : work())).finally(() => { waiting--; });
  last = mine.catch(() => undefined);
  return mine;
}

/** One password check, in its turn behind the door's own, for a change on Your account (./proof.ts). With no hash, one nobody knows. */
export const passwordInTurn = async (hash: string | null, password: string): Promise<boolean | "gone" | "busy"> => {
  const against = hash ?? await NOBODYS_HASH;
  return inTurn(() => verifyPassword({ hash: against, password }).catch(() => false), undefined);
};

/** The refusal of a full wait, audited at most once in a limit's window. */
async function refuseBusy(ip: string | null, now: Date): Promise<Refused> {
  if (now.getTime() - busyAuditedAt >= RATE_LIMITS.staff_password_email.windowMs) { busyAuditedAt = now.getTime(); await refused("rate_limited", "password", null, ip, { limit: "busy" }); }
  return LIMITED;
}
/** A failed query's error carries its parameters (an address, a code's hash): it is thrown again as a short code, so none reaches the server's log. */
async function quietly<T>(work: () => PromiseLike<T>, code: string): Promise<T> {
  try { return await work(); } catch { throw new Error(code); }
}

type Who = { id: string; email: string };
async function refused(reason: string, factor: string, who: Who | null, ip: string | null, extra: Record<string, unknown> = {}, tx?: Tx) {
  await writeAudit({ actor: { door: "staff", id: who?.id ?? null, label: who?.email ?? null }, action: "signin.refused",
    ...(who ? { targetType: "staff_user", targetId: who.id } : {}), after: { reason, factor, ...extra }, ip }, tx);
}

/**
 * The email and the password. In this order: a full wait; the limit per IP address (skipped with none); the try's place
 * under the typed address, before anything is read, so tries sent at once can't slip past; then, whoever the address
 * names, one read of the person with their password and app, and one password check, against a hash nobody knows when
 * there is none to check. A refusal keeps its place; a right password gives it back, so the person's own sign-ins never
 * use the count up. A right password answers with the step to wait in, and signs nobody in.
 */
export async function checkStaffPassword(rawEmail: string, password: string, ip: string | null, now = new Date(), signal?: AbortSignal): Promise<{ ok: true; step: StaffStep } | Refused> {
  if (rawEmail.length > MOST_STAFF_ADDRESS || password.length > MOST_STAFF_PASSWORD) return REJECTED;
  if (waiting > MOST_WAITING) return refuseBusy(ip, now);
  const byIp = ip === null ? "taken" : await takeRateLimit("staff_password_ip", ip, now);
  if (byIp !== "taken") {
    if (byIp === "first_refusal") await refused("rate_limited", "password", null, ip, { limit: "ip" });
    return LIMITED;
  }
  const email = normalizeEmail(rawEmail);
  const place = await takeRateLimitPlace("staff_password_email", hashStaffTriedAddress(email ?? rawEmail.trim().toLowerCase()), now);
  if (place.take !== "taken") {
    if (place.take === "first_refusal") await refused("rate_limited", "password", null, ip, { limit: "email" });
    return LIMITED;
  }
  const [p] = await quietly(() => db.select({ id: staffUser.id, email: staffUser.email, status: staffUser.status, authUserId: staffUser.authUserId,
    credentialId: staffAuthAccount.id, hash: staffAuthAccount.password, appId: staffAuthenticator.id,
    updatedAt: sql<Date | null>`${staffAuthAccount.updatedAt}`.mapWith(staffAuthAccount.updatedAt) }).from(staffUser)
    .leftJoin(staffAuthAccount, and(eq(staffAuthAccount.userId, staffUser.authUserId), eq(staffAuthAccount.providerId, "credential")))
    .leftJoin(staffAuthenticator, eq(staffAuthenticator.userId, staffUser.authUserId))
    .where(eq(staffUser.email, email ?? "")), "staff_password_read_failed");
  const signedOutSeen = await newestSignedOut(db, p?.id ?? "");
  const against = p?.hash ?? await NOBODYS_HASH;
  const right = await inTurn(() => verifyPassword({ hash: against, password }).catch(() => false), signal);
  // Nothing was checked, so nothing was guessed: the place goes back.
  if (right === "busy" || right === "gone") {
    await giveBackRateLimit(place.placeId);
    return right === "busy" ? refuseBusy(ip, now) : REJECTED;
  }
  const at = new Date(Math.max(Date.now(), now.getTime())); // the step is timed from here, not from before the wait
  const reason = !email ? "not_an_address" : !p ? "unknown_email" : !p.hash ? "no_password" : !right ? "wrong_password"
    : p.status !== "active" ? "not_active" : !p.appId ? "no_app" : null;
  if (reason || !p?.authUserId || !p.credentialId || !p.updatedAt) { await refused(reason ?? "no_password", "password", p ?? null, ip); return REJECTED; }
  await giveBackRateLimit(place.placeId);
  await writeAudit({ actor: { door: "staff", id: p.id, label: p.email }, action: "staff.signin.second_step_asked", targetType: "staff_user", targetId: p.id, ip });
  return { ok: true, step: { staffUserId: p.id, authUserId: p.authUserId, credentialId: p.credentialId, credentialUpdatedAt: p.updatedAt, signedOutSeen, endsAt: new Date(at.getTime() + STAFF_STEP_LIFE_MS) } };
}

/**
 * The second step, for the person of the waiting step alone: the app's six digits, or a backup code. In this order: the
 * limit per IP address (skipped with none); a step at all (without one nothing typed is looked at); the try's place under
 * the person; then one transaction holding the switch and the person's row: portal sign-in on, the person active, the
 * password still the one typed, and the code taken, once, with its row. A right code gives its place back, and so does an
 * app whose secret won't open, since nothing was guessed. `ended` says the step can go no further, for the caller to
 * clear it; the visitor is told nothing of that.
 */
export async function checkStaffSecondStep(step: StaffStep | null, typed: string, ip: string | null, now = new Date()): Promise<{ ok: true; proof: PasswordProof } | (Refused & { ended?: true })> {
  const byIp = ip === null ? "taken" : await takeRateLimit("staff_code_ip", ip, now);
  if (byIp !== "taken") {
    if (byIp === "first_refusal") await refused("rate_limited", "second_step", null, ip, { limit: "ip" });
    return LIMITED;
  }
  if (!step) { await refused("no_pending_step", "second_step", null, ip); return REJECTED; }
  const place = await takeRateLimitPlace("staff_second_step", step.staffUserId, now);
  if (place.take !== "taken") {
    if (place.take === "first_refusal") {
      const [p] = await db.select({ id: staffUser.id, email: staffUser.email }).from(staffUser).where(eq(staffUser.id, step.staffUserId));
      await refused("rate_limited", "second_step", p ?? null, ip, { limit: "second_step" });
    }
    return LIMITED;
  }
  const code = readSecondStepCode(typed.slice(0, MOST_STAFF_CODE));
  const factor = code.kind === "app" ? "authenticator" : code.kind === "backup" ? "backup_code" : "second_step";
  const out = await quietly(() => db.transaction(async (tx): Promise<{ proof: PasswordProof } | { reason: string; ended?: true }> => {
    const on = await holdSwitch(tx, "share");
    const [p] = await tx.select().from(staffUser).where(eq(staffUser.id, step.staffUserId)).for("update");
    const no = async (reason: string, ended?: true) => { await refused(reason, factor, p ?? null, ip, {}, tx); return { reason, ended }; };
    if (!on) return no("portal_signin_off", true);
    if (!p || p.status !== "active" || p.authUserId !== step.authUserId) return no("not_active", true);
    if (!(await passwordStands(tx, step.authUserId, step))) return no("password_changed", true);
    if ((await newestSignedOut(tx, p.id)) > step.signedOutSeen) return no("signed_out_everywhere", true);
    if (code.kind === "neither") return no("wrong");
    const taken = code.kind === "app" ? await takeStaffAppCode(tx, step.authUserId, code.code, now) : await takeStaffBackupCode(tx, step.authUserId, code.code, now);
    if ("miss" in taken) return taken.miss === "no_app" ? no("no_app", true) : no(taken.miss);
    await writeAudit({ actor: { door: "staff", id: p.id, label: p.email }, action: "staff.signin.second_step", targetType: "staff_user", targetId: p.id,
      after: { factor, ...("left" in taken ? { left: taken.left } : {}) }, ip }, tx);
    return { proof: { staffUserId: step.staffUserId, authUserId: step.authUserId, credentialId: step.credentialId, credentialUpdatedAt: step.credentialUpdatedAt, signedOutSeen: step.signedOutSeen, spent: "authenticatorId" in taken ? { authenticatorId: taken.authenticatorId } : { backupCodeId: taken.backupCodeId } } };
  }), "staff_second_step_failed");
  if ("proof" in out || out.reason === "unreadable") await giveBackRateLimit(place.placeId);
  if ("proof" in out) return { ok: true, proof: out.proof };
  return out.ended ? { ...REJECTED, ended: true } : REJECTED;
}
