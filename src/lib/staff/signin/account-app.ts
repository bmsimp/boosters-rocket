// A new authenticator app in place of the old, on a staff member's own Your account (the staff sign-in spec, section 4),
// in two presses. The first makes the new app's secret, which waits sealed in a cookie of the account page alone, in no
// row; the old app works on. The second takes the new app's first code, and only then do the new app and ten new backup
// codes take the place of the old, at once. Server only.
import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { env } from "@/env";
import { secretBox } from "@/lib/crypto/secret-box";
import { db } from "@/lib/db/client";
import { staffAuthenticator, staffUser } from "@/lib/db/schema";
import { authenticatorKeyUri, qrSquares } from "@/lib/parents/authenticator-qr";
import { readSecondStepCode } from "@/lib/parents/backup-codes";
import { base32Encode } from "@/lib/parents/totp";
import { clubToday, getClubSettings } from "@/lib/settings/club";
import { changing, mayChange, refuseChange, replaceCodes, takeChange, type CodesAnswer } from "./account";
import { STAFF_ACCOUNT_COPY as COPY } from "./account-copy";
import { matchStaffAppCode, sealStaffAppSecret } from "./authenticator";
import { STAFF_SIGNIN_COPY } from "./copy";
import { MOST_STAFF_CODE } from "./password-signin";
import type { Asker, No } from "./proof";
import type { AppShown } from "./setup-password";

/** How long the new app may take, from the first press, which asks for a proof that lasts at least as long. */
export const NEW_APP_LIFE_MS = 5 * 60 * 1000;
const MOST_STORED = 2048;
const secure = () => env.APP_URL.startsWith("https://");
const nameOf = () => `${secure() ? "__Secure-" : ""}br_staff.new_app`;
const attributes = (maxAge: number) => ({ httpOnly: true, secure: secure(), sameSite: "strict" as const, path: "/staff/account", maxAge });
/** Opens only for the person, in the session, it was made for. */
const aadOf = (who: Asker) => `staff-new-app:${who.staffUserId}:${who.sessionId ?? ""}`;

/** The new secret, and the app it is to replace: once that has been replaced, the cookie is worth nothing. */
type Waiting = { secret: string; replaces: string };
async function keep(who: Asker, w: Waiting, now: Date): Promise<void> {
  const sealed = secretBox().seal(JSON.stringify({ s: w.secret, r: w.replaces, x: now.getTime() + NEW_APP_LIFE_MS }), aadOf(who));
  (await cookies()).set(nameOf(), `${sealed.keyId}.${Buffer.from(sealed.ciphertext, "base64").toString("base64url")}`, attributes(NEW_APP_LIFE_MS / 1000));
}
async function open(who: Asker, now: Date): Promise<Waiting | null> {
  const value = (await cookies()).get(nameOf())?.value;
  const [keyId, body] = value && value.length <= MOST_STORED ? value.split(".") : [];
  if (!keyId || !body) return null;
  try {
    const v = JSON.parse(secretBox().open({ keyId, ciphertext: Buffer.from(body, "base64url").toString("base64") }, aadOf(who))) as { s: string; r: string; x: number };
    return v.x > now.getTime() ? { secret: v.s, replaces: v.r } : null;
  } catch { return null; }
}

/**
 * The first press: a new secret, shown as a key and a QR code this once. Nothing is saved and nothing stops working. Its
 * entry is named with the day, so an authenticator app keeps it beside the old one, which works until the second press.
 */
export async function startMyNewApp(who: Asker, now = new Date()): Promise<{ ok: true; app: AppShown } | No> {
  const stop = (await takeChange(who, "app_replace", now)) ?? (await mayChange(who, "app_replace", now, NEW_APP_LIFE_MS));
  if (stop) return stop;
  const [old] = await db.select({ id: staffAuthenticator.id }).from(staffAuthenticator).innerJoin(staffUser, eq(staffUser.authUserId, staffAuthenticator.userId)).where(eq(staffUser.id, who.staffUserId));
  if (!old) return refuseChange(who, "app_replace", "no_app", COPY.notHere);
  const secret = base32Encode(randomBytes(20)), [club, today] = await Promise.all([getClubSettings(), clubToday(now)]);
  await keep(who, { secret, replaces: old.id }, now);
  return { ok: true, app: { key: secret.replace(/(.{4})(?=.)/g, "$1 "), qr: qrSquares(authenticatorKeyUri(club.name, `Staff sign-in ${today}`, secret)) } };
}

/** The second press: the new app's first code, then the new app, that code's step already used, and ten new codes. */
export async function finishMyNewApp(who: Asker, code: unknown, now = new Date()): Promise<CodesAnswer> {
  const change = "app_replace";
  const limited = await takeChange(who, change, now);
  if (limited) return limited;
  const waiting = await open(who, now);
  if (!waiting) return refuseChange(who, change, "set_up_ended", COPY.newAppGone);
  const typed = typeof code === "string" && code.length <= MOST_STAFF_CODE ? readSecondStepCode(code) : null;
  const step = typed?.kind === "app" ? matchStaffAppCode(waiting.secret, typed.code, now) : null;
  if (step === null) return refuseChange(who, change, "wrong_code", STAFF_SIGNIN_COPY.appCodeRejected);
  const r = await changing<string[]>(who, change, { now }, async (tx, me) => {
    const [old] = await tx.select({ id: staffAuthenticator.id }).from(staffAuthenticator).where(eq(staffAuthenticator.userId, me.authUserId));
    if (old?.id !== waiting.replaces) return { refused: "app_changed", said: COPY.newAppGone };
    await tx.delete(staffAuthenticator).where(eq(staffAuthenticator.id, old.id));
    const id = randomUUID(), sealed = sealStaffAppSecret(id, me.authUserId, waiting.secret);
    await tx.insert(staffAuthenticator).values({ id, userId: me.authUserId, secretCiphertext: sealed.ciphertext, secretKeyId: sealed.keyId, lastUsedStep: step, createdAt: now });
    return { made: await replaceCodes(tx, me.authUserId, now), row: { action: "staff.signin.app_replace", after: { authenticatorId: id } } };
  });
  if (!r.ok) return r;
  (await cookies()).set(nameOf(), "", attributes(0));
  return { ok: true, message: COPY.newAppDone, codes: r.made };
}
