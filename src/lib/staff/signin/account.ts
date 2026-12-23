// How a staff member signs in, on their own Your account (the staff sign-in spec, section 4): what the card shows, and
// each change to it. The person comes from the session alone; the one id a press gives, a passkey's, is looked up among
// that person's own. Every change is refused for a Microsoft or Google account, since a person has one kind of sign-in,
// and reads the proof again under the person's row, in the transaction that writes it and its audit row. A new
// authenticator app is ./account-app.ts. Server only.
import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, count, eq, isNull, sql } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { db, type Tx } from "@/lib/db/client";
import { staffAuthAccount, staffAuthPasskey, staffAuthSession, staffAuthenticator, staffBackupCode, staffUser } from "@/lib/db/schema";
import { passkeyOrigin } from "@/lib/auth/passkey-origin";
import type { VerifiedRegistration } from "@/lib/auth/staff-passkey-check";
import { secretBox } from "@/lib/crypto/secret-box";
import { checkBreach } from "@/lib/parents/breach-check";
import { checkPasswordRule } from "@/lib/parents/password-rule";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { STAFF_ACCOUNT_COPY as COPY } from "./account-copy";
import { makeStaffBackupCodes } from "./authenticator";
import { STAFF_SIGNIN_COPY } from "./copy";
import { MOST_STAFF_PASSWORD } from "./password-signin";
import { auditMine, contextOfSession, holdMe, no, proved, quietly, type Answer, type Asker, type Me, type MyRow, type No } from "./proof";
import { isPortalAccount } from "./state";
import { readStaffRegistration, type StaffRegistration } from "./webauthn-input";

/* ---- What the card shows ---- */

/** A passkey as the page is given it: its row's id, its name and two times. Never the credential's id or its key. */
export type MyPasskey = { id: string; name: string | null; createdAt: string; lastUsedAt: string | null };
export type MySignin = { kind: "outside"; provider: "Microsoft" | "Google" }
  | { kind: "portal"; proved: boolean; passkeys: MyPasskey[]; password: boolean; app: { createdAt: string } | null; codesLeft: number;
    /** The passkeys' rows that can't go: nothing else would let the person in. */ stay: string[] };

/** How the person of this session signs in, or null when they have neither kind (which no signed-in person has). */
export async function mySignin(who: Asker, now = new Date()): Promise<MySignin | null> {
  const [p] = await db.select({ authUserId: staffUser.authUserId, portal: isPortalAccount(staffUser.authUserId) }).from(staffUser).where(eq(staffUser.id, who.staffUserId));
  if (!p?.authUserId) return null;
  const accounts = await db.select({ provider: staffAuthAccount.providerId }).from(staffAuthAccount).where(eq(staffAuthAccount.userId, p.authUserId));
  if (!p.portal) {
    const outside = accounts.find((a) => a.provider === "microsoft" || a.provider === "google");
    return outside ? { kind: "outside", provider: outside.provider === "google" ? "Google" : "Microsoft" } : null;
  }
  const [passkeys, [app], [codes], recent, working] = await Promise.all([
    db.select({ id: staffAuthPasskey.id, name: staffAuthPasskey.name, createdAt: sql<Date>`${staffAuthPasskey.createdAt}`.mapWith(staffAuthPasskey.createdAt), lastUsedAt: staffAuthPasskey.lastUsedAt })
      .from(staffAuthPasskey).where(eq(staffAuthPasskey.userId, p.authUserId)).orderBy(asc(staffAuthPasskey.createdAt), asc(staffAuthPasskey.id)),
    db.select({ createdAt: staffAuthenticator.createdAt }).from(staffAuthenticator).where(eq(staffAuthenticator.userId, p.authUserId)),
    db.select({ n: count() }).from(staffBackupCode).where(and(eq(staffBackupCode.userId, p.authUserId), isNull(staffBackupCode.usedAt))),
    who.sessionId ? proved(db, { authUserId: p.authUserId, sessionId: who.sessionId }, now) : false,
    waysIn(db, p.authUserId),
  ]);
  return { kind: "portal", proved: recent, passkeys: passkeys.map((k) => ({ id: k.id, name: k.name, createdAt: k.createdAt.toISOString(), lastUsedAt: k.lastUsedAt?.toISOString() ?? null })),
    password: accounts.some((a) => a.provider === "credential"), app: app ? { createdAt: app.createdAt.toISOString() } : null, codesLeft: Number(codes?.n ?? 0),
    stay: passkeys.filter((k) => !anotherThan(working, k.id)).map((k) => k.id) };
}

/* ---- One change ---- */

export type Change = "passkey_add" | "passkey_rename" | "passkey_remove" | "password_change" | "app_replace" | "backup_codes_make" | "sign_out_everywhere";
type Refusal = { refused: string; said: string };
/** What a change wrote: its answer for the page, and its audit row. */
type Wrote<T> = { made: T; row: MyRow };

/** A refusal's audit row, and its words. */
export async function refuseChange(who: Asker, change: Change, reason: string, said: string, tx?: Tx): Promise<No> {
  await auditMine(who, { action: "staff.signin.change_refused", after: { change, reason } }, tx);
  return no(said);
}

/** The person's place among their changes in an hour, taken before anything slow. */
export async function takeChange(who: Asker, change: Change, now: Date): Promise<No | null> {
  const take = await takeRateLimit("staff_signin_settings", who.staffUserId, now);
  if (take === "taken") return null;
  return take === "first_refusal" ? refuseChange(who, change, "rate_limited", COPY.tooManyChanges) : no(COPY.tooManyChanges);
}

/** The person held (holdMe()) and, unless `unproved`, their proof read under that hold, good for `lasting` more; or the refusal, with its row. */
async function letThrough(tx: Tx, who: Asker, change: Change, o: { now: Date; unproved?: true; lasting?: number }): Promise<{ me: Me } | No> {
  const held = await holdMe(tx, who, o.now);
  if ("reason" in held) return refuseChange(who, change, held.reason, held.reason === "outside_account" ? COPY.notHere : COPY.failed, tx);
  if (o.unproved || (await proved(tx, held.me, new Date(o.now.getTime() + (o.lasting ?? 0))))) return held;
  return { ...(await refuseChange(who, change, "not_proved", COPY.proveAgain, tx)), prove: true };
}

/**
 * One change, in one transaction: the person held (holdMe()), the proof read again (unless `unproved`, for a passkey's
 * name and signing out everywhere), then `work`, which refuses before it writes anything, and the audit row. A refusal
 * writes its own row alone.
 */
export async function changing<T>(who: Asker, change: Change, o: { now: Date; unproved?: true }, work: (tx: Tx, me: Me) => Promise<Refusal | Wrote<T>>): Promise<{ ok: true; made: T } | No> {
  return quietly(() => db.transaction(async (tx) => {
    const through = await letThrough(tx, who, change, o);
    if (!("me" in through)) return through;
    const r = await work(tx, through.me);
    if ("refused" in r) return refuseChange(who, change, r.refused, r.said, tx);
    await auditMine(who, r.row, tx);
    return { ok: true as const, made: r.made };
  }), `staff_${change}_failed`);
}

/** Whether a change would be let through now, and for `lasting` more, asked before slow work outside the transaction, which asks again. */
export async function mayChange(who: Asker, change: Change, now: Date, lasting = 0): Promise<No | null> {
  const through = await quietly(() => db.transaction((tx) => letThrough(tx, who, change, { now, lasting })), `staff_${change}_failed`);
  return "me" in through ? null : through;
}

const said = (r: { ok: true } | No, message: string): Answer => (r.ok ? { ok: true, message } : r);

/* ---- Passkeys ---- */

const MOST_NAME = 50;
/** A passkey's name as typed: up to 50 characters on one line; null for none; undefined for anything else. */
function readName(raw: unknown): string | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" || raw.length > 1000) return undefined;
  const name = raw.trim();
  return name === "" ? null : [...name].length > MOST_NAME || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name) ? undefined : name;
}
/** A passkey's row id as a press gives it: looked up among the person's own, never trusted. */
const readId = (raw: unknown): string => (typeof raw === "string" && raw.length <= 64 ? raw : "");

/** The library's check of the browser's answer, for a challenge made for `context`, given by the action, which holds the request's headers. */
type VerifyRegistration = (answer: StaffRegistration, context: string) => Promise<{ ok: true; passkey: VerifiedRegistration } | { ok: false; reason: string }>;

/** Adds a passkey for this session's person, from a challenge made for this same session (contextOfSession()): a link's, or another session's, is refused. */
export async function addMyPasskey(who: Asker, rawName: unknown, response: unknown, verify: VerifyRegistration, now = new Date()): Promise<Answer> {
  const limited = await takeChange(who, "passkey_add", now);
  if (limited) return limited;
  const name = readName(rawName);
  if (name === undefined) return refuseChange(who, "passkey_add", "bad_name", COPY.badName);
  const answer = readStaffRegistration(response);
  if (!answer || !who.sessionId) return refuseChange(who, "passkey_add", "not_a_registration", COPY.addFailed);
  const verified = await verify(answer, contextOfSession(who.sessionId));
  if (!verified.ok) return refuseChange(who, "passkey_add", verified.reason, COPY.addFailed);
  const p = verified.passkey;
  const r = await changing(who, "passkey_add", { now }, async (tx, me) => {
    const [taken] = await tx.select({ id: staffAuthPasskey.id }).from(staffAuthPasskey).where(eq(staffAuthPasskey.credentialID, p.credentialId));
    if (taken) return { refused: "already_added", said: COPY.addFailed };
    const passkeyId = randomUUID();
    await tx.insert(staffAuthPasskey).values({ id: passkeyId, userId: me.authUserId, name, credentialID: p.credentialId, publicKey: p.publicKey, counter: p.counter, deviceType: p.deviceType,
      backedUp: p.backedUp, aaguid: p.aaguid, transports: answer.response.transports?.join(",") ?? null, createdAt: now, origin: passkeyOrigin() });
    return { made: null, row: { action: "staff.signin.passkey_add", after: { passkeyId, name } } };
  });
  return said(r, COPY.passkeyAdded);
}

/** Renames one of the person's own passkeys. Nothing about signing in changes, so it doesn't ask them to show it's them. */
export async function renameMyPasskey(who: Asker, id: unknown, rawName: unknown, now = new Date()): Promise<Answer> {
  const limited = await takeChange(who, "passkey_rename", now);
  if (limited) return limited;
  const name = readName(rawName);
  if (name === undefined) return refuseChange(who, "passkey_rename", "bad_name", COPY.badName);
  const r = await changing(who, "passkey_rename", { now, unproved: true }, async (tx, me) => {
    const mine = and(eq(staffAuthPasskey.id, readId(id)), eq(staffAuthPasskey.userId, me.authUserId));
    const [was] = await tx.select({ id: staffAuthPasskey.id, name: staffAuthPasskey.name }).from(staffAuthPasskey).where(mine);
    if (!was) return { refused: "not_theirs", said: COPY.notYours };
    await tx.update(staffAuthPasskey).set({ name }).where(mine);
    return { made: null, row: { action: "staff.signin.passkey_rename", before: { name: was.name }, after: { passkeyId: was.id, name } } };
  });
  return said(r, COPY.renamed);
}

/**
 * What lets the person in now, as anAdminCouldGetIn() counts it (./ways-in.ts): their passkeys made at the portal's
 * address, and whether they have a password with an app whose secret the portal can open.
 */
type WaysIn = { passkeys: string[]; password: boolean };
async function waysIn(q: Pick<typeof db, "select">, authUserId: string): Promise<WaysIn> {
  const keys = await q.select({ id: staffAuthPasskey.id }).from(staffAuthPasskey).where(and(eq(staffAuthPasskey.userId, authUserId), eq(staffAuthPasskey.origin, passkeyOrigin())));
  const [app] = await q.select({ keyId: staffAuthenticator.secretKeyId }).from(staffAuthenticator).innerJoin(staffAuthAccount, and(eq(staffAuthAccount.userId, staffAuthenticator.userId),
    eq(staffAuthAccount.providerId, "credential"), sql`${staffAuthAccount.password} IS NOT NULL`)).where(eq(staffAuthenticator.userId, authUserId));
  return { passkeys: keys.map((k) => k.id), password: app !== undefined && secretBox().hasKey(app.keyId) };
}
/** Whether they could still sign in without this passkey. */
const anotherThan = (w: WaysIn, passkey: string): boolean => w.password || w.passkeys.some((id) => id !== passkey);

/** Removes one of the person's own passkeys, never their last way in: two removes at once wait for each other on the person's row. */
export async function removeMyPasskey(who: Asker, id: unknown, now = new Date()): Promise<Answer> {
  const limited = await takeChange(who, "passkey_remove", now);
  if (limited) return limited;
  const r = await changing(who, "passkey_remove", { now }, async (tx, me) => {
    const [k] = await tx.select({ id: staffAuthPasskey.id, name: staffAuthPasskey.name }).from(staffAuthPasskey).where(and(eq(staffAuthPasskey.id, readId(id)), eq(staffAuthPasskey.userId, me.authUserId)));
    if (!k) return { refused: "not_theirs", said: COPY.notYours };
    if (!anotherThan(await waysIn(tx, me.authUserId), k.id)) return { refused: "last_way_in", said: COPY.lastWay };
    await tx.delete(staffAuthPasskey).where(and(eq(staffAuthPasskey.id, k.id), eq(staffAuthPasskey.userId, me.authUserId)));
    return { made: null, row: { action: "staff.signin.passkey_remove", after: { passkeyId: k.id, name: k.name } } };
  });
  return said(r, COPY.removed);
}

/* ---- The password, the backup codes, and every session ---- */

const endSessions = async (tx: Tx, authUserId: string): Promise<number> =>
  (await tx.delete(staffAuthSession).where(eq(staffAuthSession.userId, authUserId)).returning({ id: staffAuthSession.id })).length;

/**
 * A new password, for someone who has one: the set-up's rule and breach check, then the new hash in the old one's row,
 * whose new time refuses a sign-in waiting on the old one, and every session ended, this one too. The app, the codes and
 * the passkeys stay.
 */
export async function changeMyPassword(who: Asker, password: unknown, again: unknown, now = new Date()): Promise<Answer> {
  const change = "password_change";
  const stop = (await takeChange(who, change, now)) ?? (await mayChange(who, change, now));
  if (stop) return stop;
  const refuse = (reason: string, words: string) => refuseChange(who, change, reason, words);
  if (typeof password !== "string" || typeof again !== "string" || password.length > MOST_STAFF_PASSWORD || again.length > MOST_STAFF_PASSWORD) return refuse("not_a_password", COPY.failed);
  if (password !== again) return refuse("mismatch", STAFF_SIGNIN_COPY.mismatch);
  const rule = checkPasswordRule(password);
  if (!rule.ok) return rule.problem === "too_long" ? refuse("too_long", STAFF_SIGNIN_COPY.tooLong) : refuse("too_short", STAFF_SIGNIN_COPY.tooShort);
  const breach = await checkBreach(password);
  if (breach.outcome === "found") return refuse("breached", STAFF_SIGNIN_COPY.breached);
  const hash = await hashPassword(password);
  const r = await changing(who, change, { now }, async (tx, me) => {
    const [row] = await tx.update(staffAuthAccount).set({ password: hash, updatedAt: now }).where(and(eq(staffAuthAccount.userId, me.authUserId), eq(staffAuthAccount.providerId, "credential")))
      .returning({ id: staffAuthAccount.id });
    if (!row) return { refused: "no_password", said: COPY.notHere };
    const sessionsEnded = await endSessions(tx, me.authUserId);
    return { made: null, row: { action: "staff.signin.password_change", after: { breachChecked: breach.outcome !== "not_checked", ...(breach.outcome === "not_checked" ? { breachNotChecked: breach.why } : {}), sessionsEnded } } };
  });
  return said(r, COPY.passwordChanged);
}

/** Takes away every backup code and makes ten new ones, answered this once. */
export async function replaceCodes(tx: Tx, authUserId: string, now: Date): Promise<string[]> {
  await tx.delete(staffBackupCode).where(eq(staffBackupCode.userId, authUserId));
  return makeStaffBackupCodes(tx, authUserId, now);
}
export type CodesAnswer = { ok: true; message: string; codes: string[] } | No;

/** Ten new backup codes in place of the old, for someone with an app: a code stands only beside one. */
export async function newMyBackupCodes(who: Asker, now = new Date()): Promise<CodesAnswer> {
  const limited = await takeChange(who, "backup_codes_make", now);
  if (limited) return limited;
  const r = await changing<string[]>(who, "backup_codes_make", { now }, async (tx, me) => {
    const [app] = await tx.select({ id: staffAuthenticator.id }).from(staffAuthenticator).where(eq(staffAuthenticator.userId, me.authUserId));
    return app ? { made: await replaceCodes(tx, me.authUserId, now), row: { action: "staff.signin.backup_codes_make", after: {} } } : { refused: "no_app", said: COPY.notHere };
  });
  return r.ok ? { ok: true, message: COPY.codesMade, codes: r.made } : r;
}

/**
 * Ends every session of the person's, this one too. Its audit row is what a sign-in under way is checked against
 * (newestSignedOut(), ./signin-stands.ts), so a right password waiting for its code, and a sign-in finishing at that
 * moment, don't survive it. It is never limited and doesn't ask them to show it's them.
 */
export async function signOutEverywhere(who: Asker, now = new Date()): Promise<Answer> {
  const r = await changing(who, "sign_out_everywhere", { now, unproved: true }, async (tx, me) =>
    ({ made: null, row: { action: "staff.signin.sign_out_everywhere", after: { sessionsEnded: await endSessions(tx, me.authUserId) } } }));
  return said(r, COPY.signedOut);
}
