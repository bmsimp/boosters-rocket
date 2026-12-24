// The emailed code: since the sign-in release's slice SI-3b, a sign-in's second step on a device the portal doesn't
// remember, and never a way in by itself. A code is sent only after the right password (/portal-password/check), or
// again for a pending step (/portal-code/resend), and checked only for the person a pending step names
// (/portal-code/check): src/lib/auth/parent-code-plugin.ts and parent-signin-step.ts. Its own rules stay as spec §1 made
// them: 6 digits, 10 minutes, 5 tries, one code a minute, and the limits per address and per IP address. Since slice
// SI-6a it is the second step only for a person with no authenticator app in force (open question 24): one who has an
// app is asked for its code or a backup code instead (verifySecondFactor(), below, at /portal-app/check), is sent no
// code, and a code mailed before the app was in force signs them in nowhere (signinStands()). Since slice SI-7a the same
// holds at the door for a person with a passkey (/portal-passkey/check, passkey-signin.ts), and since slice SI-7b in
// asking again too (`use: "change"`): a passkey holder is never emailed a code anywhere, and is asked again with the
// passkey (/portal-passkey/again, asking-again.ts) or, beside an app, the app's code or a backup code.
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, parent, parentAuthAccount, parentAuthUser, parentConnectedAccount, parentDevice, parentSigninToken, signinCode } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { normalizeEmail } from "@/lib/setup/state";
import { env } from "@/env";
import { mailWorking } from "@/lib/mail/settings";
import { sendMail, currentBrand } from "@/lib/mail/send";
import { changeCodeMessage, signinCodeMessage } from "@/lib/mail/messages";
import { giveBackRateLimit, takeRateLimit, takeRateLimitPlace, type RateLimitTake } from "./rate-limit";
import { enterableGuardianRows, lockedPerson, parentActor } from "./sessions";
import { getParentSettings, parentDoorClosed, type ParentSettings } from "./settings";
import { secondStepFor } from "./second-step-rule";
import { authenticatorStands, backupCodeStands, hasAuthenticator, takeAuthenticatorCode, takeBackupCode, unspentBackupCodes } from "./authenticator";
import { readSecondStepCode } from "./backup-codes";
import { hasPasskey, hasSecondFactor, passkeyStands } from "./passkeys";
import { accountsOn } from "./accounts-on";
import type { AccountProvider } from "./account-providers";

export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_MAX_TRIES = 5;
export const RESEND_AFTER_MS = 60 * 1000;
/**
 * The least of its pending step's life a code is sent for. A code never outlives its pending step (sendSecondStepCode()),
 * so one asked for in the step's last minute would be dead before its mail could be read: none is sent.
 */
export const LEAST_CODE_LIFE_MS = 60 * 1000;

export const generateSigninCode = () => String(randomInt(0, 1_000_000)).padStart(6, "0");
/** Keyed with the server secret, so a copy of the database alone can't be searched for the 1,000,000 possible codes. */
export const hashSigninCode = (parentId: string, code: string) =>
  createHmac("sha256", env.BETTER_AUTH_SECRET).update(`signin-code:${parentId}:${code}`).digest("hex");

/**
 * The password a sign-in was proved with: the person's `credential` row of `parent_auth_account` that the password was
 * checked against, by its id and its `updated_at`. The last check reads it again (signinStands()): a password set or
 * reset since refuses the sign-in (`password_changed`). It never reaches the browser but inside the signed pending step.
 */
export type PasswordProof = { credentialId: string; credentialUpdatedAt: Date };

/**
 * The connected Google or Microsoft account a sign-in was proved with, in the password's place (the spec of 2026-12-21,
 * slice 3; checkAccountSignin(), account-signin.ts): its row of `parent_connected_account`, and `signedOutSeen`, the
 * person's newest "Sign out everywhere" as the return read it. Connected again since, it is another row.
 */
export type AccountProof = { connectionId: string; signedOutSeen: number };
/** What a second step follows: a password or an account, never both. */
export type FirstProof = { password: PasswordProof } | { account: AccountProof };

/**
 * What a set-up link's sign-in spent, as the transaction that set its password read and wrote it under the person's
 * lock (choosePasswordFromLink(), password-set.ts): the link's own row, now spent, and the `credential` row the set
 * wrote, by its id and the `updated_at` it was given. It never reaches the browser.
 */
export type LinkSigninProof = { linkId: string; credentialId: string; credentialUpdatedAt: Date };

/**
 * What a sign-in proved, and the only ways in (the sign-in release, slices SI-3b, SI-6a and SI-7a): a password and an
 * emailed code (the code's row id, verifySigninCode()), a password and the person's authenticator app (the app's row id)
 * or one of their backup codes (the spent code's row id, verifySecondFactor()), a password and a passkey of theirs, or
 * a passkey alone (the passkey's row id, checkPasskeySignin(), passkey-signin.ts: a passkey is two steps in one, open
 * question 35), a password and a device the portal remembers for the person (the device's row id), or a set-up link
 * (choosePasswordFromLink()). There is no proof of a code alone, an app's code alone or a backup code alone: none of
 * them signs anybody in. A connected account takes the password's place before an app's code, a backup code or a passkey,
 * and on a remembered device; it never goes with an emailed code, and at Standard, for a person with neither a passkey nor
 * an app, it stands alone (`alone`).
 */
export type SigninProof = { password: PasswordProof; codeId: string } | (FirstProof & SecondFactorProof)
  | PasskeyProof | (FirstProof & { deviceId: string }) | { account: AccountProof; alone: true } | { link: LinkSigninProof } | EnrolmentProof;

/**
 * Strict's enrolment (the sign-in release, slice SI-10a; open questions 21 and 22): a password or a connected account
 * alone, at the door, or a password chosen from a set-up link, of a person with no second factor in force while the club is at Strict. It makes a session
 * that reaches only /one-more-step, where the person adds a passkey or an authenticator app (the one finish,
 * src/lib/auth/parent-signin-finish.ts, marks it `enrol_until`): no device is remembered and nothing is proved strong.
 */
export type EnrolmentProof = (FirstProof & { enrol: true }) | { link: LinkSigninProof; enrol: true };

/**
 * What an authenticator app's code or a backup code spent (verifySecondFactor()): the app's row or the spent code's,
 * and `signedOutSeen`, the person's newest "Sign out everywhere" (its `parent.sessions.end_all` audit row's id, 0 for
 * none) as the try read it under the person's row. The sign-in's last check refuses the proof when a later one has come
 * (signinStands(), `signed_out_everywhere`): the press keeps the app and the backup codes, so nothing else it changes
 * would stop a sign-in whose code was taken before it and whose session is made after it.
 */
export type SecondFactorProof = { authenticatorId: string; signedOutSeen: number } | { backupCodeId: string; signedOutSeen: number } | PasskeyProof;

/**
 * What a passkey spent (slice SI-7a; checkPasskeySignin(), passkey-signin.ts): the passkey's row and, as for the app,
 * `signedOutSeen`, the person's newest "Sign out everywhere" as the check read it under the person's row. Alone it is a
 * whole sign-in; after a password, the second step (`{ password } & PasskeyProof`, a SecondFactorProof).
 */
export type PasskeyProof = { passkeyId: string; signedOutSeen: number };

/** The id of the person's newest row of an action, or 0; with no person, the newest of anyone. */
async function newestRowOf(action: string, q: Pick<typeof db, "select">, parentId: string | null): Promise<number> {
  const [row] = await q.select({ id: sql<number>`coalesce(max(${auditLog.id}), 0)`.mapWith(Number) }).from(auditLog)
    .where(and(eq(auditLog.action, action), ...(parentId === null ? [] : [eq(auditLog.targetType, "parent"), eq(auditLog.targetId, parentId)])));
  return row?.id ?? 0;
}
/** "Sign out everywhere" (signin-settings.ts), and an Admin's reset (signin-reset.ts). */
export const newestSignOutEverywhere = (q: Pick<typeof db, "select">, parentId: string | null) => newestRowOf("parent.sessions.end_all", q, parentId);
export const newestSigninReset = (q: Pick<typeof db, "select">, parentId: string | null) => newestRowOf("parent.signin.reset", q, parentId);

/**
 * Who a pending step names (src/lib/auth/parent-signin-step.ts): the person, the address the password was proved with,
 * that password, and when the step ends (`endsAt`: CODE_TTL_MS after the right password, never extended). A code sent
 * for the step never outlives it; with no `endsAt`, the step is the one about to be set, which ends CODE_TTL_MS from now.
 */
export type StepPerson = { parentId: string; email: string; password: PasswordProof; endsAt?: Date };
/**
 * What a second step's code is for (sendSecondStepCode(), verifySigninCode(), signinStands()): a sign-in at the door,
 * or a change asked again for in a session. Which second factors stand in for the code is the same for both since
 * slice SI-7b (secondFactorFor()): an authenticator app in force or a passkey; the use says only what the mail says.
 */
export type CodeUse = "sign_in" | "change";

/**
 * Whether the person has a second factor that stands in for the emailed code: an authenticator app in force or a
 * passkey (hasSecondFactor(), passkeys.ts: open question 24), at the door (`sign_in`) and, since slice SI-7b, in asking
 * again (`change`) alike (open question 28's "or a passkey"), so a passkey holder is never emailed a code anywhere and
 * a code mailed before their first passkey is never taken. `use` is kept for the callers that name it.
 */
const secondFactorFor = (parentId: string, use: CodeUse, q: Pick<typeof db, "select"> = db): Promise<boolean> => {
  void use;
  return hasSecondFactor(parentId, q);
};

type Refusal = "blocked" | "no_enabled_guardian" | "rate_limited" | "mail_failed" | "signins_off" | "address_changed" | "password_changed"
  | "strict_no_factor" | "step_ending" | "has_second_factor";
const ANON: Actor = { door: "parent", id: null, label: null };
/**
 * The per-IP limit, or "taken" when the visitor's address is unknown. With no address (CLIENT_IP_HEADER is none, or the
 * proxy doesn't send the header) every visitor would share one count, and one visitor could use up the whole club's
 * sign-ins. The limits per email address and per code still hold.
 */
export const takeIpLimit = (kind: "code_send_ip" | "code_check_ip" | "password_try_ip" | "password_link_ip", ip: string | null, now: Date): Promise<RateLimitTake> =>
  ip === null ? Promise.resolve("taken") : takeRateLimit(kind, ip, now);
/**
 * Why the emailed code can't be this person's second step now, or null: sign-ins off; a level whose second step for
 * them is none (under Strict an emailed code is never a second step, secondStepFor(), so a pending step made at Standard
 * goes no further once an Admin stores Strict: `strict_no_factor`); or, since slice SI-6a, an authenticator app of their
 * own in force (`hasSecondFactor`, which the caller reads: hasAuthenticator()), whose code or a backup code is their
 * second step at either level (open question 24), so the emailed code is never theirs (`has_second_factor`: the pending
 * step goes on, to /portal-app/check); since slice SI-7a at the door a passkey too (secondFactorFor()), whose step is
 * /portal-passkey/check.
 */
function doorStops(settings: ParentSettings, hasSecondFactor: boolean): "signins_off" | "strict_no_factor" | "has_second_factor" | null {
  if (parentDoorClosed(settings)) return "signins_off";
  const step = secondStepFor({ level: settings.level, hasSecondFactor }).step;
  return step === null ? "strict_no_factor" : step === "second_factor" ? "has_second_factor" : null;
}
/**
 * What sendSecondStepCode() answers its caller: the mail on its way (never awaited by the caller), whether the pending
 * step has ended, and, when nothing was sent because the person has a second factor that stands in for the code
 * (secondFactorFor()), which: `app` for an authenticator app in force (slice SI-6a), `passkey` at the door for a passkey
 * (slice SI-7a, with `app` beside it when they have both, and since slice SI-7b `backup` beside a passkey alone when
 * they hold unspent backup codes), so the caller asks for it instead, even when it came into force after the caller
 * chose the step.
 */
export type CodeSend = { delivery: Promise<void>; ended: boolean; app?: true; passkey?: true; backup?: true };
const DONE: CodeSend = { delivery: Promise.resolve(), ended: false };
const ENDED: CodeSend = { delivery: Promise.resolve(), ended: true };
/** Nothing sent, for a person whose second factor stands in for the code: which one they have, read for the answer. */
async function factorInstead(parentId: string, use: CodeUse): Promise<CodeSend> {
  void use;
  const [app, passkey, backupLeft] = await Promise.all([hasAuthenticator(parentId), hasPasskey(parentId), unspentBackupCodes(parentId)]);
  // Neither read now (turned off again just after the read that stopped the send): the app's step, as SI-6a answered.
  return { delivery: Promise.resolve(), ended: false, ...(app || !passkey ? { app: true as const } : {}), ...(passkey ? { passkey: true as const } : {}),
    ...(passkey && !app && backupLeft > 0 ? { backup: true as const } : {}) };
}


/** One `signin.code_refused` row: against the person, or, over a limit per IP address, naming nobody. */
async function refuse(reason: Refusal, who: { id: string; email: string } | null, ip: string | null, extra: Record<string, unknown> = {}) {
  await writeAudit({ actor: who ? parentActor(who) : ANON, action: "signin.code_refused", targetType: who ? "parent" : undefined,
    targetId: who?.id, after: { reason, ...extra }, ip });
}

/** The `credential` row of the person by its id, as it stands: its `updated_at`, or null when it is gone. */
export async function credentialNow(q: Pick<typeof db, "select">, parentId: string, credentialId: string): Promise<Date | null> {
  // The column is read through sql<Date>: the Better Auth tables are built by one generic function (schema.ts), and
  // drizzle's inferred type of this column comes out as never.
  const rows = await q.select({ updatedAt: sql<Date>`${parentAuthAccount.updatedAt}`.mapWith(parentAuthAccount.updatedAt) }).from(parentAuthAccount)
    .where(and(eq(parentAuthAccount.id, credentialId), eq(parentAuthAccount.providerId, "credential"),
      inArray(parentAuthAccount.userId, q.select({ id: parentAuthUser.id }).from(parentAuthUser).where(eq(parentAuthUser.parentId, parentId)))));
  return rows[0]?.updatedAt ?? null;
}
export const samePassword = (stored: Date | null, proof: PasswordProof) => stored !== null && stored.getTime() === proof.credentialUpdatedAt.getTime();

/**
 * Why what a sign-in began with no longer stands, or null: the password replaced since; or the account disconnected (or
 * connected again), its provider turned off, or a "Sign out everywhere" since its return. Read at each second step and by
 * the last check, there under the person's lock.
 */
export async function firstProofGone(q: Pick<typeof db, "select">, parentId: string, first: FirstProof): Promise<"password_changed" | "account_gone" | "provider_off" | "signed_out_everywhere" | null> {
  if ("password" in first) return samePassword(await credentialNow(q, parentId, first.password.credentialId), first.password) ? null : "password_changed";
  const [held] = await q.select({ provider: parentConnectedAccount.provider }).from(parentConnectedAccount)
    .where(and(eq(parentConnectedAccount.id, first.account.connectionId), eq(parentConnectedAccount.parentId, parentId)));
  if (!held) return "account_gone";
  if (!(await accountsOn(q))[held.provider as AccountProvider]) return "provider_off";
  return (await newestSignOutEverywhere(q, parentId)) > first.account.signedOutSeen ? "signed_out_everywhere" : null;
}

/**
 * The second step's code, for the person a right password or a pending step names (never a typed address): decided,
 * stored, and mailed in `delivery`, which the caller must not await; its answer to the browser never says what happened
 * here. In order: the limit per IP address (skipped with no address), the limit per address (`code_send_email`,
 * counted under the person's own address), mail working, the door open, the person not blocked and with a row that
 * counts; then, under the person's lock (lockedPerson()), their address still the one the password was proved with and
 * their password still the one it was checked against, and the resend wait (one code a minute); then the code, which
 * replaces their unused one. The code never outlives the pending step it is sent for (`person.endsAt`): it expires at
 * the step's end or CODE_TTL_MS from now, whichever is sooner, and its mail says how many whole minutes that is; with
 * less than LEAST_CODE_LIFE_MS of the step left none is sent (`step_ending`), since it would be dead before it was read.
 * `ended` says the step can't go on (blocked, the address or the password changed, no row that counts, sign-ins off,
 * Strict), and the caller clears the pending step. A person with an authenticator app in force (since slice SI-6a) is
 * sent nothing (`has_second_factor`, not ended, `app`: their second step is the app's, /portal-app/check), and at the
 * door (`use: "sign_in"`) neither is one with a passkey (since slice SI-7a, `passkey`: /portal-passkey/check; in asking
 * again too since slice SI-7b), read before the lock and again under it, before the code is stored, where a set-up's
 * confirm (SI-6b, which takes the person's row first) is seen. Each refusal is `signin.code_refused` with its reason (over a limit,
 * once per full window); a code mailed is `signin.code_sent`. `use` is what the code is for, which its mail says: a
 * sign-in on a device the portal doesn't know (`sign_in`, the door's: signinCodeMessage()), or a change to how the
 * person signs in, asked for in a session already signed in (`change`, asking again's: changeCodeMessage(), which says
 * nothing of a device). Everything else is the same for both.
 */
export async function sendSecondStepCode(person: StepPerson, ip: string | null, now = new Date(), use: CodeUse = "sign_in"): Promise<CodeSend> {
  const email = person.email;
  const who = { id: person.parentId, email };
  // The IP limit comes first, so no refusal below it (mail not working included) can be repeated without limit.
  const byIp = await takeIpLimit("code_send_ip", ip, now);
  if (byIp !== "taken") { if (byIp === "first_refusal") await refuse("rate_limited", null, ip, { limit: "ip" }); return DONE; }
  const byEmail = await takeRateLimit("code_send_email", email, now);
  if (byEmail !== "taken") { if (byEmail === "first_refusal") await refuse("rate_limited", who, ip, { limit: "email" }); return DONE; }
  const expiresAt = new Date(Math.min(now.getTime() + CODE_TTL_MS, person.endsAt?.getTime() ?? Infinity));
  if (expiresAt.getTime() - now.getTime() < LEAST_CODE_LIFE_MS) { await refuse("step_ending", who, ip); return DONE; }
  if (!(await mailWorking())) { await refuse("mail_failed", who, ip, { detail: "mail_not_working" }); return DONE; }
  const stops = doorStops(await getParentSettings(), await secondFactorFor(person.parentId, use));
  if (stops) { await refuse(stops, who, ip); return stops === "has_second_factor" ? factorInstead(person.parentId, use) : ENDED; }
  const [p] = await db.select().from(parent).where(eq(parent.id, person.parentId));
  if (!p || p.email !== email) { await refuse("address_changed", who, ip); return ENDED; }
  if (p.blocked) { await refuse("blocked", who, ip); return ENDED; }
  if ((await enterableGuardianRows(p.id)).length === 0) { await refuse("no_enabled_guardian", who, ip); return ENDED; }

  const code = generateSigninCode();
  const stored = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`booster.signin_code:${p.id}`}))`);
    // `p` was read before this transaction, and staff or the parent may be changing the person's address right now.
    // The address is read again under a lock (lockedPerson): a change under way finishes first and is seen here, and one
    // that starts later waits for this code to be stored and then deletes it. The code is mailed to the address read
    // here and to no other, so it can never go to an address the person no longer has.
    const live = await lockedPerson(tx, p.id);
    if (!live || live.email !== email) return "moved" as const;
    if (live.blocked) return "blocked" as const;
    if (!samePassword(await credentialNow(tx, p.id, person.password.credentialId), person.password)) return "password" as const;
    if (await secondFactorFor(p.id, use, tx)) return "app" as const;
    const [last] = await tx.select({ createdAt: signinCode.createdAt }).from(signinCode).where(eq(signinCode.parentId, p.id))
      .orderBy(desc(signinCode.createdAt)).limit(1);
    if (last && now.getTime() - last.createdAt.getTime() < RESEND_AFTER_MS) return "resend" as const;
    await tx.delete(signinCode).where(and(eq(signinCode.parentId, p.id), isNull(signinCode.usedAt)));
    const [row] = await tx.insert(signinCode).values({ parentId: p.id, codeHash: hashSigninCode(p.id, code), expiresAt, createdAt: now })
      .returning({ id: signinCode.id });
    return { id: row!.id, to: live.email };
  });
  if (stored === "moved") { await refuse("address_changed", who, ip); return ENDED; }
  if (stored === "blocked") { await refuse("blocked", who, ip); return ENDED; }
  if (stored === "password") { await refuse("password_changed", who, ip); return ENDED; }
  if (stored === "resend") { await refuse("rate_limited", who, ip, { limit: "resend" }); return DONE; }
  if (stored === "app") { await refuse("has_second_factor", who, ip); return factorInstead(p.id, use); }

  const appUrl = env.APP_URL.replace(/\/+$/, "");
  // Whole minutes, rounded down, so the mail never promises more than the code has.
  const minutes = Math.max(1, Math.floor((expiresAt.getTime() - now.getTime()) / 60_000));
  const delivery = (async () => {
    const brand = await currentBrand();
    const message = use === "change" ? changeCodeMessage(brand, stored.to, code, { settingsPage: `${appUrl}/family/sign-in`, minutes })
      : signinCodeMessage(brand, stored.to, code, { passwordPage: `${appUrl}/sign-in/password`, minutes });
    const r = await sendMail(message, { purpose: "signin_code", actor: parentActor(p), ip });
    if (r.ok) {
      await writeAudit({ actor: parentActor(p), action: "signin.code_sent", targetType: "parent", targetId: p.id,
        after: { expiresAt: expiresAt.toISOString() }, ip });
    } else {
      await db.delete(signinCode).where(eq(signinCode.id, stored.id)); // nobody got it, so nobody may use it
      await refuse("mail_failed", who, ip);
    }
  })().catch(() => undefined); // every failure above is already audited; nothing here may surface to the caller
  return { delivery, ended: false };
}

/**
 * A right code, spent: the code's own row, which the last check of the sign-in reads again (signinStands()). A refusal
 * says whether the pending step has ended (`ended`: its code's tries used up, the person blocked or gone from their
 * address, their password changed, sign-ins off, Strict), so the caller clears it.
 */
export type VerifyResult = { ok: true; codeId: string } | { ok: false; reason: "rejected" | "rate_limited"; ended: boolean };
const REJECTED: VerifyResult = { ok: false, reason: "rejected", ended: false };
const REJECTED_ENDED: VerifyResult = { ok: false, reason: "rejected", ended: true };

/**
 * Spec §1, for the person a pending step names (never a typed address). Single use, 10 minutes, 5 wrong tries, 180
 * checks per IP address per 15 minutes. Before the code is looked at, the step must still be able to go on: the person
 * still at the address and not blocked, and, when the step's password is given (the door always gives it), their
 * `credential` row still the one it proved. A block and a reset delete the person's codes too, so without this their
 * step would be refused only as a missing code and linger to its end. Since slice SI-6a, too, the person has no
 * authenticator app in force (`has_second_factor`: their step is the app's, and the step goes on), and since slice
 * SI-7a, at the door (`use`, `sign_in` unless asking again says `change`), no passkey either. Each refusal is audited (`signin.code_expired`,
 * `signin.code_wrong`, `signin.refused`), and the caller answers it as one refusal.
 */
export async function verifySigninCode(step: { parentId: string; email: string; password?: PasswordProof }, rawCode: string, ip: string | null, now = new Date(),
  use: CodeUse = "sign_in"): Promise<VerifyResult> {
  const byIp = await takeIpLimit("code_check_ip", ip, now);
  if (byIp !== "taken") {
    if (byIp === "first_refusal") await refuse("rate_limited", null, ip, { limit: "check_ip" });
    return { ok: false, reason: "rate_limited", ended: false };
  }
  const who = { id: step.parentId, email: step.email };
  const [p] = await db.select().from(parent).where(eq(parent.id, step.parentId));
  if (!p || p.email !== normalizeEmail(step.email)) {
    await writeAudit({ actor: parentActor(who), action: "signin.refused", targetType: "parent", targetId: step.parentId, after: { reason: "address_changed" }, ip });
    return REJECTED_ENDED;
  }
  if (p.blocked) {
    await writeAudit({ actor: parentActor(p), action: "signin.refused", targetType: "parent", targetId: p.id, after: { reason: "blocked" }, ip });
    return REJECTED_ENDED;
  }
  // A person with an authenticator app in force (slice SI-6a), or at the door a passkey (slice SI-7a), is never signed in
  // by an emailed code, one mailed before it included: it is not looked at, and so not spent, and their pending step
  // goes on to that factor (not ended); in asking again too since SI-7b (secondFactorFor()).
  if (await secondFactorFor(p.id, use)) {
    await writeAudit({ actor: parentActor(p), action: "signin.refused", targetType: "parent", targetId: p.id, after: { reason: "has_second_factor" }, ip });
    return REJECTED;
  }
  const code = rawCode.replace(/[\s-]/g, "");

  const outcome = await db.transaction(async (tx) => {
    if (step.password && !samePassword(await credentialNow(tx, p.id, step.password.credentialId), step.password)) return "password_changed" as const;
    const [row] = await tx.select().from(signinCode).where(and(eq(signinCode.parentId, p.id), isNull(signinCode.usedAt))).for("update");
    if (!row) return "no_code" as const;
    if (row.expiresAt.getTime() <= now.getTime()) return "expired" as const;
    if (row.tries >= CODE_MAX_TRIES) return "too_many_tries" as const;
    const want = Buffer.from(row.codeHash, "hex");
    const got = Buffer.from(hashSigninCode(p.id, /^\d{6}$/.test(code) ? code : "invalid"), "hex");
    if (want.length !== got.length || !timingSafeEqual(want, got)) {
      await tx.update(signinCode).set({ tries: row.tries + 1 }).where(eq(signinCode.id, row.id));
      return { wrong: row.tries + 1 } as const;
    }
    await tx.update(signinCode).set({ usedAt: now }).where(eq(signinCode.id, row.id));
    return { spent: row.id } as const;
  });
  if (outcome === "password_changed") {
    await writeAudit({ actor: parentActor(p), action: "signin.refused", targetType: "parent", targetId: p.id, after: { reason: outcome }, ip });
    return REJECTED_ENDED;
  }
  if (outcome === "no_code" || outcome === "expired" || outcome === "too_many_tries") {
    await writeAudit({ actor: parentActor(p), action: "signin.code_expired", targetType: "parent", targetId: p.id, after: { reason: outcome }, ip });
    return outcome === "too_many_tries" ? REJECTED_ENDED : REJECTED;
  }
  if ("wrong" in outcome) {
    await writeAudit({ actor: parentActor(p), action: "signin.code_wrong", targetType: "parent", targetId: p.id, after: { try: outcome.wrong }, ip });
    return (outcome.wrong ?? 0) >= CODE_MAX_TRIES ? REJECTED_ENDED : REJECTED;
  }
  // The code was right; the person must still be allowed in now (they may have been blocked or removed since it was
  // sent). Whether the address and the password are still theirs is settled last of all, once the session exists
  // (signinStands).
  // A person whose authenticator app came into force while the code was being checked (slice SI-6a) is not signed in by
  // it either: the code is spent, and their pending step goes on to the app (`has_second_factor`, not ended); one that
  // comes into force after this is caught by signinStands() (`second_factor_in_force`).
  const [fresh] = await db.select().from(parent).where(eq(parent.id, p.id));
  const reason = doorStops(await getParentSettings(), await secondFactorFor(p.id, use))
    ?? (!fresh || fresh.blocked ? "blocked" : (await enterableGuardianRows(p.id)).length === 0 ? "no_enabled_guardian" : null);
  if (reason) {
    await writeAudit({ actor: parentActor(p), action: "signin.refused", targetType: "parent", targetId: p.id, after: { reason }, ip });
    return reason === "has_second_factor" ? REJECTED : REJECTED_ENDED;
  }
  return { ok: true, codeId: outcome.spent };
}

/** Which of the person's second steps a try was: their authenticator app's code, or one of their backup codes. */
export type SecondFactor = "authenticator" | "backup_code";
/**
 * A right second step, spent: the app's row (its code taken for its step) or the backup code's row (spent), which the
 * last check of the sign-in reads again (signinStands()). A refusal says whether the pending step has ended, as
 * verifySigninCode()'s does.
 */
export type SecondFactorResult = { ok: true; factor: SecondFactor; proof: SecondFactorProof }
  | { ok: false; reason: "rejected" | "rate_limited"; ended: boolean };
const FACTOR_REJECTED: SecondFactorResult = { ok: false, reason: "rejected", ended: false };
const FACTOR_REJECTED_ENDED: SecondFactorResult = { ok: false, reason: "rejected", ended: true };
const FACTOR_LIMITED: SecondFactorResult = { ok: false, reason: "rate_limited", ended: false };

/**
 * The second step of a person with an authenticator app in force (the sign-in release, slice SI-6a; open question 24),
 * at the door (/portal-app/check) and in asking again (askAgainCode(), asking-again.ts), for the person a pending step
 * or a stamp names (never a typed address), in this order:
 * (a) the check's limit per IP address (`code_check_ip`, takeIpLimit(): skipped with no address), its first refusal
 *     audited naming nobody;
 * (b) the try's place under the person (`second_step_parent`, 5 wrong in 15 minutes, keyed by the person's id), taken
 *     before their app or codes are read, so tries sent at once can't slip past; its first refusal audited
 *     `signin.refused` (`rate_limited`, `limit: "second_step"`); a right code gives the place back, and so does a try
 *     whose app's secret won't open, against which no guess was possible, so it never shuts the person out of their
 *     backup codes;
 * (c) as verifySigninCode() does before it looks at a code: the person still at the address, not blocked, and their
 *     `credential` row still the one the step proved, or the account it began with still standing (firstProofGone(); each
 *     ends the step), the last read in the try's transaction under
 *     the person's row (lockedPerson()), where their newest "Sign out everywhere" is read too, for the proof
 *     (SecondFactorProof.signedOutSeen): a press waits for the try, or the try for the press;
 * (d) the code by its shape (readSecondStepCode(), backup-codes.ts: spaces and dashes dropped, so "123 456" and
 *     "123-456" are the app's code as the apps show it): six digits is the app's, read against its sealed secret for the step now
 *     and the one before and after, and taken only for a step newer than the newest taken (takeAuthenticatorCode(),
 *     authenticator.ts: no replay, and two tries at once take it once); ten characters of the backup codes' alphabet,
 *     with or without their dash and in any case, is a backup code, found by its keyed hash among the person's unspent
 *     ones and spent (takeBackupCode(): it works once, and only beside an app in force or, since slice SI-7b, a passkey); anything else is a wrong try.
 *     Each in one transaction with its row: `signin.second_step` (`factor`, and for a backup code how many are `left`),
 *     or `signin.second_step_wrong` (`factor`, the try's number among the window's live tries, `try`, counted under
 *     the limit's lock as its place was taken, and why, `reason`: `wrong`,
 *     `replayed` or `no_app`: since slice SI-6b, a person with no app in force (and since SI-7b no passkey), whatever was typed, the app turned off
 *     since the password asked for it, a try still counted that ends the step, so the parent starts again with their
 *     password and is asked for the emailed code), or, for an app whose secret won't open, `signin.refused` (`second_factor_unreadable`),
 *     answered as the one refusal with its place given back; a backup code is still taken then, as it opens no secret;
 * (e) the door's own checks again (sign-ins on, not blocked, a row that counts), each `signin.refused` ending the step.
 * Every refusal is one answer to the browser, over a limit the over-limit one; the reasons are in the rows alone, and
 * no row holds the code, the secret or a hash.
 */
export async function verifySecondFactor(step: { parentId: string; email: string } & FirstProof, rawCode: string, ip: string | null, now = new Date()): Promise<SecondFactorResult> {
  const byIp = await takeIpLimit("code_check_ip", ip, now);
  if (byIp !== "taken") {
    if (byIp === "first_refusal") await refuse("rate_limited", null, ip, { limit: "check_ip" });
    return FACTOR_LIMITED;
  }
  const who = { id: step.parentId, email: step.email };
  const place = await takeRateLimitPlace("second_step_parent", step.parentId, now);
  if (place.take !== "taken") {
    if (place.take === "first_refusal") {
      await writeAudit({ actor: parentActor(who), action: "signin.refused", targetType: "parent", targetId: step.parentId,
        after: { reason: "rate_limited", limit: "second_step" }, ip });
    }
    return FACTOR_LIMITED;
  }
  const [p] = await db.select().from(parent).where(eq(parent.id, step.parentId));
  if (!p || p.email !== normalizeEmail(step.email)) {
    await writeAudit({ actor: parentActor(who), action: "signin.refused", targetType: "parent", targetId: step.parentId, after: { reason: "address_changed" }, ip });
    return FACTOR_REJECTED_ENDED;
  }
  if (p.blocked) {
    await writeAudit({ actor: parentActor(p), action: "signin.refused", targetType: "parent", targetId: p.id, after: { reason: "blocked" }, ip });
    return FACTOR_REJECTED_ENDED;
  }
  const typed = readSecondStepCode(rawCode);
  const factor: SecondFactor = typed.kind === "backup" ? "backup_code" : "authenticator";

  const outcome = await db.transaction(async (tx) => {
    await lockedPerson(tx, p.id);
    const gone = await firstProofGone(tx, p.id, step);
    if (gone) return { gone };
    const signedOutSeen = await newestSignOutEverywhere(tx, p.id);
    // No app in force (turned off since the password asked for it, slice SI-6b): the step can't go on, whatever was
    // typed; since slice SI-7b a backup code stands beside a passkey too (made with a first passkey), so the step ends
    // only with neither an app nor a passkey, and for a passkey holder with no app (whose field takes a backup code
    // alone) anything else typed is a wrong try that keeps the step, as a wrong backup code is.
    const standing = await hasSecondFactor(p.id, tx);
    const took = !standing ? { miss: "no_app" as const }
      : typed.kind === "backup" ? await takeBackupCode(tx, p.id, typed.code, now)
      : typed.kind === "app" && await hasAuthenticator(p.id, tx) ? await takeAuthenticatorCode(tx, p.id, typed.code, now) : { miss: "wrong" as const };
    if ("miss" in took) {
      if (took.miss === "unreadable") {
        // No guess against the secret was possible: the try gives its place back (below), so a secret that won't open
        // never shuts the person out of their backup codes.
        await writeAudit({ actor: parentActor(p), action: "signin.refused", targetType: "parent", targetId: p.id, after: { reason: "second_factor_unreadable" }, ip }, tx);
        return "unreadable" as const;
      }
      // `try` is the place's own number among the window's live tries, counted when it was taken (takeRateLimitPlace()).
      await writeAudit({ actor: parentActor(p), action: "signin.second_step_wrong", targetType: "parent", targetId: p.id,
        after: { factor, try: place.number ?? 0, reason: took.miss }, ip }, tx);
      return took.miss === "no_app" ? "no_app" as const : "missed" as const;
    }
    await writeAudit({ actor: parentActor(p), action: "signin.second_step", targetType: "parent", targetId: p.id,
      after: "left" in took ? { factor, left: took.left } : { factor }, ip }, tx);
    return "backupCodeId" in took ? { backupCodeId: took.backupCodeId, signedOutSeen } : { authenticatorId: took.authenticatorId, signedOutSeen };
  });
  if (typeof outcome === "object" && "gone" in outcome) {
    await writeAudit({ actor: parentActor(p), action: "signin.refused", targetType: "parent", targetId: p.id, after: { reason: outcome.gone }, ip });
    return FACTOR_REJECTED_ENDED;
  }
  if (outcome === "missed") return FACTOR_REJECTED;
  // Still counted, and the step ends: every try after it would be refused too, and the parent starts again with their
  // password, which then asks for the emailed code (slice SI-6b, decision 10).
  if (outcome === "no_app") return FACTOR_REJECTED_ENDED;
  // A right code is never counted against the parent, nor a try whose app's secret wouldn't open (still the one refusal).
  await giveBackRateLimit(place.placeId);
  if (outcome === "unreadable") return FACTOR_REJECTED;
  // The person must still be allowed in now; whether the address, the password and what was spent still stand is
  // settled last of all, once the session exists (signinStands()). Under Strict the app is a second step (question 35).
  const [fresh] = await db.select().from(parent).where(eq(parent.id, p.id));
  const reason = parentDoorClosed(await getParentSettings()) ? "signins_off"
    : !fresh || fresh.blocked ? "blocked" : (await enterableGuardianRows(p.id)).length === 0 ? "no_enabled_guardian" : null;
  if (reason) {
    await writeAudit({ actor: parentActor(p), action: "signin.refused", targetType: "parent", targetId: p.id, after: { reason }, ip });
    return FACTOR_REJECTED_ENDED;
  }
  return { ok: true, factor, proof: outcome };
}

/**
 * A code posted with no pending step this server signed (or one past its end): it signs nobody in, whatever the code.
 * Counted against the check's limit per IP address, as a check is, so it can't be repeated without limit, and audited
 * `signin.refused` (`no_pending_step`), naming nobody, at most once per full window when over the limit.
 */
export async function refuseCodeWithoutStep(ip: string | null, now = new Date()): Promise<"rejected" | "rate_limited"> {
  const byIp = await takeIpLimit("code_check_ip", ip, now);
  if (byIp !== "taken") {
    if (byIp === "first_refusal") await refuse("rate_limited", null, ip, { limit: "check_ip" });
    return "rate_limited";
  }
  await writeAudit({ actor: ANON, action: "signin.refused", after: { reason: "no_pending_step" }, ip });
  return "rejected";
}

/**
 * The last check of a sign-in, made once the session row exists: the address the sign-in was proved with is still the
 * person's, they are not blocked, and what the sign-in proved still stands. Read under the lock an address change, a
 * block or a password reset waits for (lockedPerson), and after the session is stored, so there is no moment in which a
 * session proved with a replaced address, or before a reset, can slip through. A change that committed first is seen
 * here and the caller removes the session; a change that comes later ends the person's sessions itself, and by then
 * this one is stored where it can see it. For every kind of proof, the person's `credential` row is still the one the
 * password was checked against, or the set-up link wrote, by its id and its `updated_at` (`password_changed`
 * otherwise): a reset, or a staff reset, that committed since has replaced the password. Then what else it spent:
 * - a code (from verifySigninCode()): the person has no authenticator app in force, and at the door (`use`) no passkey
 *   (`second_factor_in_force` otherwise, since slices SI-6a and SI-7a: a code mailed before the factor came into force,
 *   for a pending step made before it in another tab, never gets in; in asking again too since SI-7b),
 *   and its row is still there (`code_gone` otherwise). A reset that committed first is
 *   caught above as `password_changed`, since it replaces the `credential` row; it also deletes the person's codes
 *   spent within a code's life (choosePasswordFromLink(), password-set.ts), so `code_gone` is a second line behind it.
 *   "Sign out everywhere" (signOutEverywhere(), signin-settings.ts) replaces no password and deletes those codes too, so
 *   a sign-in whose code was spent before the press and whose session is made after it is refused here as `code_gone`.
 *   The daily clean-up keeps a spent code until a code's life has passed since it was spent (cleanUp(), cleanup.ts), so
 *   it never takes one this soon.
 * - an authenticator app's code (from verifySecondFactor(), since SI-6a): the app's row is still there, the person's
 *   and in force (`second_factor_gone` otherwise: turned off, SI-6b, or removed by the staff reset, SI-9, since).
 * - a backup code (from verifySecondFactor()): its row is still there, the person's and spent (`backup_code_gone`
 *   otherwise: made again since, SI-6b, or removed by the staff reset); the clean-up keeps a spent one a code's life.
 * - for both, no "Sign out everywhere" since the try took its code (`signed_out_everywhere` otherwise): the press keeps
 *   the app and the backup codes, so this is what refuses a sign-in whose code was taken before the press and whose
 *   session is made after it, as `code_gone` does for an emailed code.
 * - a passkey, after a password or alone (from checkPasskeySignin(), since SI-7a): its row is still there and the
 *   person's (`passkey_gone` otherwise: removed since, SI-7b, by the staff reset, SI-9a, or as one from an earlier address, SI-9b), and no "Sign out everywhere"
 *   since its check (`signed_out_everywhere`, as for the app: the press keeps passkeys). A passkey alone proved no
 *   password, so no `credential` row is read for it (a reset keeps passkeys); `rawEmail` is then the address the
 *   passkey's check read for its person, which must still be theirs.
 * - a remembered device: its row is still there, the person's and unexpired (`device_gone` otherwise: a block, a reset
 *   or anything else that ends all of a person's sign-in forgets every device).
 * - a set-up link: the person has no second factor in force (`second_factor_in_force` otherwise: they are asked for it at
 *   /sign-in), and the link's row is still there and spent (`link_gone` otherwise).
 * - a connected account, in the password's place: its row is still there and the person's, its provider still on, and no
 *   "Sign out everywhere" since its return (firstProofGone()), and no `credential` row is read for it. Alone or on a
 *   remembered device, the club is still at Standard (`strict_needs_factor` otherwise), and alone the person still has
 *   neither a passkey nor an app (`second_factor_in_force`).
 * - Strict's enrolment (since SI-10a), by a password or a set-up link: as for either, and then the club still at Strict
 *   and the person still with no second factor in force (`enrol_not_strict` and `second_factor_in_force` otherwise:
 *   they sign in again by whatever now applies).
 * Every refusal is audited `signin.refused` with its short reason, and the caller answers it as one refusal.
 */
export async function signinStands(parentId: string, rawEmail: string, ip: string | null, proof: SigninProof, now = new Date(),
  use: CodeUse = "sign_in"): Promise<boolean> {
  const email = normalizeEmail(rawEmail);
  const seen = await db.transaction(async (tx) => {
    const live = await lockedPerson(tx, parentId);
    // A passkey alone proved no password: a person whose password was reset keeps their passkeys, so no `credential`
    // row is read for it (slice SI-7a).
    if ("passkeyId" in proof && !("password" in proof) && !("account" in proof)) return { live, spent: await passkeyGoneOrSignedOut(tx, parentId, proof) };
    const gone = await firstProofGone(tx, parentId, "link" in proof ? { password: proof.link } : proof);
    if (gone) return { live, spent: gone };
    // An account with no second step of its own: only at Standard, and alone only for a person with neither factor.
    if ("account" in proof && ("alone" in proof || "deviceId" in proof)) {
      if ((await getParentSettings(tx)).level !== "standard") return { live, spent: "strict_needs_factor" as const };
      if ("alone" in proof) return { live, spent: (await hasSecondFactor(parentId, tx)) ? "second_factor_in_force" as const : null };
    }
    if ("enrol" in proof) {
      if ((await getParentSettings(tx)).level !== "strict") return { live, spent: "enrol_not_strict" as const };
      if (await hasSecondFactor(parentId, tx)) return { live, spent: "second_factor_in_force" as const };
    }
    if ("codeId" in proof) {
      if (await secondFactorFor(parentId, use, tx)) return { live, spent: "second_factor_in_force" as const };
      const [code] = await tx.select({ id: signinCode.id }).from(signinCode).where(and(eq(signinCode.id, proof.codeId), eq(signinCode.parentId, parentId)));
      return { live, spent: code !== undefined ? null : "code_gone" as const };
    }
    if ("authenticatorId" in proof) {
      if (!(await authenticatorStands(tx, parentId, proof.authenticatorId))) return { live, spent: "second_factor_gone" as const };
      return { live, spent: (await newestSignOutEverywhere(tx, parentId)) > proof.signedOutSeen ? "signed_out_everywhere" as const : null };
    }
    if ("backupCodeId" in proof) {
      if (!(await backupCodeStands(tx, parentId, proof.backupCodeId))) return { live, spent: "backup_code_gone" as const };
      return { live, spent: (await newestSignOutEverywhere(tx, parentId)) > proof.signedOutSeen ? "signed_out_everywhere" as const : null };
    }
    if ("passkeyId" in proof) return { live, spent: await passkeyGoneOrSignedOut(tx, parentId, proof) };
    if ("deviceId" in proof) {
      const [device] = await tx.select({ id: parentDevice.id }).from(parentDevice)
        .where(and(eq(parentDevice.id, proof.deviceId), eq(parentDevice.parentId, parentId), gt(parentDevice.expiresAt, now)));
      return { live, spent: device !== undefined ? null : "device_gone" as const };
    }
    // An enrolment by a password or an account spent nothing else: what it needs was read above.
    if (!("link" in proof)) return { live, spent: null };
    if (await hasSecondFactor(parentId, tx)) return { live, spent: "second_factor_in_force" as const };
    const [link] = await tx.select({ usedAt: parentSigninToken.usedAt }).from(parentSigninToken)
      .where(and(eq(parentSigninToken.id, proof.link.linkId), eq(parentSigninToken.parentId, parentId)));
    return { live, spent: !link || link.usedAt === null ? "link_gone" as const : null };
  });
  const { live } = seen;
  if (live && email && live.email === email && !live.blocked && seen.spent === null) return true;
  await writeAudit({ actor: { door: "parent", id: parentId, label: email }, action: "signin.refused", targetType: "parent", targetId: parentId,
    after: { reason: live?.blocked ? "blocked" : !live || !email || live.email !== email ? "address_changed" : seen.spent }, ip });
  return false;
}

/** A passkey's proof, under the person's row: `passkey_gone` when its row is no longer theirs, `signed_out_everywhere` when a press came since, else null. */
async function passkeyGoneOrSignedOut(tx: Pick<typeof db, "select">, parentId: string, proof: PasskeyProof): Promise<"passkey_gone" | "signed_out_everywhere" | null> {
  if (!(await passkeyStands(tx, parentId, proof.passkeyId))) return "passkey_gone";
  return (await newestSignOutEverywhere(tx, parentId)) > proof.signedOutSeen ? "signed_out_everywhere" : null;
}
