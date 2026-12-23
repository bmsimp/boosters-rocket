// Showing it's you again on Your account, before a change to how you sign in (the staff sign-in spec, section 4): what
// counts, for how long, and the two ways to do it. A proof is a time on the session it was made in (`proved_at`), so it
// counts for that session alone. It makes no session and sets no session cookie: that is the one finish's
// (src/lib/auth/staff-signin-finish.ts), which nothing here calls. Server only.
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { staffAuthAccount, staffAuthPasskey, staffAuthSession, staffAuthenticator, staffUser } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import type { VerifiedAssertion } from "@/lib/auth/staff-passkey-check";
import { readSecondStepCode } from "@/lib/parents/backup-codes";
import { giveBackRateLimit, takeRateLimitPlace } from "@/lib/parents/rate-limit";
import { env } from "@/env";
import { STAFF_ACCOUNT_COPY as COPY } from "./account-copy";
import { takeStaffAppCode, takeStaffBackupCode } from "./authenticator";
import { MOST_STAFF_CODE, MOST_STAFF_PASSWORD, passwordInTurn } from "./password-signin";
import { passwordStands } from "./signin-stands";
import { holdSwitch, isPortalAccount, portalSigninOn } from "./state";
import { presentAndVerified, readStaffAssertion, type StaffAssertion } from "./webauthn-input";

/** How long a sign-in, or showing it's you again, counts for a change. */
export const PROOF_LIFE_MS = 10 * 60 * 1000;

/** Who is asking, from the session alone (the guard's ctx). */
export type Asker = { staffUserId: string; sessionId?: string; email: string; ip: string | null };
/** The person as their row says now, under its lock. */
export type Me = { id: string; name: string; email: string; authUserId: string; sessionId: string };
/** `prove`: the page is to ask them to show it's them again. */
export type No = { ok: false; errors: string[]; prove?: true };
export type Answer = { ok: true; message: string } | No;
export const no = (error: string): No => ({ ok: false, errors: [error] });

export type MyRow = { action: string; after: Record<string, unknown>; before?: Record<string, unknown> };
/** An audit row of the person's own, about themself. Never given a password, a code, a key or a hash of one. */
export const auditMine = (who: Asker, row: MyRow, tx?: Tx) =>
  quietly(() => writeAudit({ actor: { door: "staff", id: who.staffUserId, label: who.email }, ...row, targetType: "staff_user", targetId: who.staffUserId, ip: who.ip }, tx), "staff_audit_failed");

/** A failed query's error carries its parameters, a code's hash among them: it is thrown again as a short code, for the server's log. */
export async function quietly<T>(work: () => Promise<T>, code: string): Promise<T> {
  try { return await work(); } catch { throw new Error(code); }
}

/**
 * The person of this session, held: the switch shared, then their row (the order in ./state.ts). Refused when portal
 * sign-in is off, they aren't active, their account is Microsoft's or Google's, or the session has ended.
 */
export async function holdMe(tx: Tx, who: Asker, now: Date): Promise<{ me: Me } | { reason: string }> {
  const on = await holdSwitch(tx, "share");
  const [p] = await tx.select().from(staffUser).where(eq(staffUser.id, who.staffUserId)).for("update");
  if (!on) return { reason: "portal_signin_off" };
  if (!p || p.status !== "active" || !p.authUserId) return { reason: "not_active" };
  const [portal] = await tx.select({ id: staffUser.id }).from(staffUser).where(and(eq(staffUser.id, p.id), isPortalAccount(staffUser.authUserId)));
  if (!portal) return { reason: "outside_account" };
  const [s] = who.sessionId ? await tx.select({ id: staffAuthSession.id }).from(staffAuthSession)
    .where(and(eq(staffAuthSession.id, who.sessionId), eq(staffAuthSession.userId, p.authUserId), sql`${staffAuthSession.expiresAt} > ${now.toISOString()}::timestamptz`)) : [];
  if (!s) return { reason: "session_ended" };
  return { me: { id: p.id, name: p.name, email: p.email, authUserId: p.authUserId, sessionId: s.id } };
}

/**
 * Whether the session has shown it's this person within PROOF_LIFE_MS: by the sign-in that made it, or since. A proof older
 * than their newest passkey or authenticator app doesn't count: it was made without the way in they have now.
 */
export async function proved(q: Pick<typeof db, "select">, me: { authUserId: string; sessionId: string }, now: Date): Promise<boolean> {
  const at = sql`greatest(${staffAuthSession.createdAt}, ${staffAuthSession.provedAt})`;
  const [row] = await q.select({ id: staffAuthSession.id }).from(staffAuthSession).where(and(
    eq(staffAuthSession.id, me.sessionId), eq(staffAuthSession.userId, me.authUserId),
    sql`${at} > ${new Date(now.getTime() - PROOF_LIFE_MS).toISOString()}::timestamptz`,
    sql`NOT EXISTS (SELECT 1 FROM ${staffAuthPasskey} WHERE ${staffAuthPasskey.userId} = ${me.authUserId} AND ${staffAuthPasskey.createdAt} > ${at})`,
    sql`NOT EXISTS (SELECT 1 FROM ${staffAuthenticator} WHERE ${staffAuthenticator.userId} = ${me.authUserId} AND ${staffAuthenticator.createdAt} > ${at})`));
  return row !== undefined;
}

/* ---- A new passkey's challenge, for one session ---- */

/** What a new passkey's challenge is made for on Your account: the session, signed, so it can't be made up, nor read as a link's hash. */
export const contextOfSession = (sessionId: string): string =>
  `${sessionId}.${createHmac("sha256", env.BETTER_AUTH_SECRET).update(`staff-account-passkey:${sessionId}`).digest("hex")}`;

async function mayAdd(sessionId: string, now: Date): Promise<{ authUserId: string; name: string } | null> {
  const [p] = await db.select({ authUserId: staffAuthSession.userId, name: staffUser.name }).from(staffAuthSession).innerJoin(staffUser, eq(staffUser.authUserId, staffAuthSession.userId))
    .where(and(eq(staffAuthSession.id, sessionId), eq(staffUser.status, "active"), isPortalAccount(staffAuthSession.userId)));
  return p && (await portalSigninOn()) && (await proved(db, { authUserId: p.authUserId, sessionId }, now)) ? p : null;
}

/** The context for a session whose person may add a passkey now, or null. The add itself checks everything again (./account.ts). */
export const accountContext = async (sessionId: string | null, now = new Date()): Promise<string | null> =>
  sessionId !== null && (await mayAdd(sessionId, now)) ? contextOfSession(sessionId) : null;

/** The person a context names, for the passkey library's options, or null: a link's hash, made up, or no longer allowed. */
export async function accountOfContext(context: string | null | undefined, now = new Date()): Promise<{ authUserId: string; name: string } | null> {
  const dot = context?.lastIndexOf(".") ?? -1;
  if (!context || dot < 1) return null;
  const sessionId = context.slice(0, dot), given = Buffer.from(context), made = Buffer.from(contextOfSession(sessionId));
  return given.length === made.length && timingSafeEqual(given, made) ? mayAdd(sessionId, now) : null;
}

/* ---- Showing it's you ---- */

type VerifyAssertion = (assertion: StaffAssertion) => Promise<{ ok: true; passkey: VerifiedAssertion } | { ok: false; reason: string }>;
type Factor = "passkey" | "password";

/** The try's place, counted for the person whatever they send, before anything is checked. */
async function takeTry(who: Asker, factor: Factor, now: Date): Promise<{ place: number | null } | No> {
  const place = await takeRateLimitPlace("staff_prove_again", who.staffUserId, now);
  if (place.take === "taken") return { place: place.placeId };
  if (place.take === "first_refusal") await auditMine(who, { action: "staff.signin.prove_refused", after: { reason: "rate_limited", factor } });
  return no(COPY.tooManyTries);
}

/**
 * What a right answer writes, in one transaction holding the person: what it spent (`spend`, which answers why it can't),
 * the time on this session, and the audit row. A refusal writes its row alone.
 */
async function prove(who: Asker, factor: Factor, now: Date, spend: (tx: Tx, me: Me) => Promise<{ reason: string } | { after: Record<string, unknown> }>): Promise<{ reason: string } | null> {
  return quietly(() => db.transaction(async (tx) => {
    const held = await holdMe(tx, who, now);
    const spent = "reason" in held ? held : await spend(tx, held.me);
    if ("reason" in held || "reason" in spent) {
      const reason = "reason" in held ? held.reason : (spent as { reason: string }).reason;
      await auditMine(who, { action: "staff.signin.prove_refused", after: { reason, factor } }, tx);
      return { reason };
    }
    await tx.update(staffAuthSession).set({ provedAt: now }).where(and(eq(staffAuthSession.id, held.me.sessionId), eq(staffAuthSession.userId, held.me.authUserId)));
    await auditMine(who, { action: "staff.signin.proved_again", after: { factor, ...spent.after } }, tx);
    return null;
  }), "staff_prove_failed");
}

/**
 * One of the person's own passkeys: the answer read bounded, the person seen and verified by their device, the library's
 * check of the challenge, the address, the signature and the counter, and the passkey found among this person's alone, so
 * another staff member's proves nothing. A parent's is in another table.
 */
export async function proveWithPasskey(who: Asker, raw: unknown, verify: VerifyAssertion, now = new Date()): Promise<Answer> {
  const tried = await takeTry(who, "passkey", now);
  if (!("place" in tried)) return tried;
  const refuse = async (reason: string) => { await auditMine(who, { action: "staff.signin.prove_refused", after: { reason, factor: "passkey" } }); return no(COPY.passkeyRejected); };
  const assertion = readStaffAssertion(raw);
  if (!assertion) return refuse("not_an_assertion");
  if (!presentAndVerified(assertion.response.authenticatorData)) return refuse("not_verified");
  const verified = await verify(assertion);
  if (!verified.ok || verified.passkey.credentialId !== assertion.id) return refuse(verified.ok ? "passkey_failed" : verified.reason);
  const refused = await prove(who, "passkey", now, async (tx, me) => {
    const [used] = await tx.update(staffAuthPasskey).set({ lastUsedAt: now, counter: sql`greatest(${staffAuthPasskey.counter}, ${verified.passkey.counter})` })
      .where(and(eq(staffAuthPasskey.credentialID, assertion.id), eq(staffAuthPasskey.userId, me.authUserId))).returning({ id: staffAuthPasskey.id });
    return used ? { after: { passkeyId: used.id } } : { reason: "not_theirs" };
  });
  if (refused) return no(COPY.passkeyRejected);
  await giveBackRateLimit(tried.place);
  return { ok: true, message: COPY.proved };
}

/**
 * The person's password, and then a code from their app or a backup code, both at once: a password with no second step
 * proves nothing. One answer whichever was wrong. The code's place, the sign-in page's own count for the
 * person, is taken before the password is checked, so a full count answers a right password as it does a wrong one; a
 * password that was wrong gives it back, since no code was tried. A code is spent only when everything stands.
 */
export async function proveWithPassword(who: Asker, password: unknown, typed: unknown, now = new Date()): Promise<Answer> {
  const tried = await takeTry(who, "password", now);
  if (!("place" in tried)) return tried;
  const refuse = async (reason: string) => { await auditMine(who, { action: "staff.signin.prove_refused", after: { reason, factor: "password" } }); return no(COPY.passwordRejected); };
  if (typeof password !== "string" || password.length > MOST_STAFF_PASSWORD || typeof typed !== "string" || typed.length > MOST_STAFF_CODE) return refuse("not_a_password");
  const [row] = await quietly(async () => db.select({ id: staffAuthAccount.id, hash: staffAuthAccount.password, updatedAt: sql<Date>`${staffAuthAccount.updatedAt}`.mapWith(staffAuthAccount.updatedAt) })
    .from(staffUser).innerJoin(staffAuthAccount, and(eq(staffAuthAccount.userId, staffUser.authUserId), eq(staffAuthAccount.providerId, "credential")))
    .where(eq(staffUser.id, who.staffUserId)), "staff_password_read_failed");
  const step = await takeRateLimitPlace("staff_second_step", who.staffUserId, now);
  if (step.take !== "taken") return step.take === "first_refusal" ? refuse("rate_limited").then(() => no(COPY.tooManyTries)) : no(COPY.tooManyTries);
  const right = await passwordInTurn(row?.hash ?? null, password);
  if (right !== true || !row?.hash) await giveBackRateLimit(step.placeId);
  if (right === "busy" || right === "gone") { await giveBackRateLimit(tried.place); return no(COPY.busy); }
  if (!row?.hash) return refuse("no_password");
  if (!right) return refuse("wrong_password");
  const code = readSecondStepCode(typed);
  const refused = await prove(who, "password", now, async (tx, me) => {
    if (!(await passwordStands(tx, me.authUserId, { credentialId: row.id, credentialUpdatedAt: row.updatedAt }))) return { reason: "password_changed" };
    if (code.kind === "neither") return { reason: "wrong_code" };
    const taken = code.kind === "app" ? await takeStaffAppCode(tx, me.authUserId, code.code, now) : await takeStaffBackupCode(tx, me.authUserId, code.code, now);
    if ("miss" in taken) return { reason: taken.miss === "wrong" ? "wrong_code" : taken.miss };
    return { after: "left" in taken ? { with: "backup_code", left: taken.left } : { with: "authenticator" } };
  });
  // Nothing was guessed when the app's secret can't be opened.
  if (!refused || refused.reason === "unreadable") await giveBackRateLimit(step.placeId);
  if (refused) return no(COPY.passwordRejected);
  await giveBackRateLimit(tried.place);
  return { ok: true, message: COPY.proved };
}
