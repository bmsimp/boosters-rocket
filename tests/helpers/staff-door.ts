import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { setting, staffAuthAccount, staffAuthenticator, staffAuthPasskey, staffAuthUser, staffSigninToken, staffUser } from "@/lib/db/schema";
import { env } from "@/env";
import { GET, POST } from "@/app/api/auth/staff/[...all]/route";
import { hashPassword } from "better-auth/crypto";
import { base32Encode } from "@/lib/parents/totp";
import { makeStaffBackupCodes, sealStaffAppSecret } from "@/lib/staff/signin/authenticator";
import { hashStaffLink, type StaffLinkPurpose } from "@/lib/staff/signin/links";
import { PORTAL_SIGNIN_SETTING } from "@/lib/staff/signin/state";
import { cookiesSetBy } from "./page-request";
import { unknownToken } from "./signin-links";
import { assertionFor, makePasskeyKey, type PasskeyKey } from "./passkey-keys";

/**
 * Staff portal sign-in in a test (slice 1, issue #312): the switch stored as an installation holds it once an Admin
 * has turned it on (src/lib/staff/signin/switch.ts); a set-up link and a passkey seeded as the portal stores
 * them; and the staff door's own requests, through its route handler.
 */
export const STAFF_ORIGIN = new URL(env.APP_URL).origin;
export const STAFF_RP_ID = new URL(env.APP_URL).hostname;
export const STAFF_IP = "203.0.113.77";

export async function storePortalSignin(on: boolean): Promise<void> {
  await db.insert(setting).values({ key: PORTAL_SIGNIN_SETTING, value: { on } }).onConflictDoUpdate({ target: setting.key, set: { value: { on } } });
}

/** A live link for the person, to set up unless `purpose` says otherwise: its token. */
export async function seedStaffLink(staffUserId: string, o: { expiresAt?: Date; usedAt?: Date; purpose?: StaffLinkPurpose } = {}): Promise<string> {
  const purpose = o.purpose ?? "setup";
  const token = unknownToken();
  await db.insert(staffSigninToken).values({ purpose, staffUserId, tokenHash: hashStaffLink(token, purpose), createdAt: new Date(), expiresAt: o.expiresAt ?? new Date(Date.now() + 86_400_000), usedAt: o.usedAt ?? null });
  return token;
}

/** The person set up with a passkey, as setUpStaffPasskey() leaves them: a sign-in account of its own, bound, active. */
export async function seedStaffPasskey(staffUserId: string, o: { counter?: number; origin?: string } = {}): Promise<PasskeyKey & { rowId: string; authUserId: string }> {
  const key = makePasskeyKey();
  const [p] = await db.select().from(staffUser).where(eq(staffUser.id, staffUserId));
  const authUserId = randomUUID(), rowId = randomUUID();
  await db.insert(staffAuthUser).values({ id: authUserId, name: p!.name, email: p!.email, emailVerified: false });
  await db.insert(staffAuthPasskey).values({ id: rowId, userId: authUserId, credentialID: key.id, publicKey: key.publicKey, counter: o.counter ?? 0,
    deviceType: "multiDevice", backedUp: true, transports: "internal", origin: o.origin ?? STAFF_ORIGIN, createdAt: new Date() });
  await db.update(staffUser).set({ authUserId, status: "active" }).where(eq(staffUser.id, staffUserId));
  return { ...key, rowId, authUserId };
}

/** One more passkey on a sign-in account, made at the portal's address unless `origin` says another, or none recorded: its row's id. */
export async function addStaffPasskey(authUserId: string, origin: string | null = STAFF_ORIGIN): Promise<string> {
  const key = makePasskeyKey(), id = randomUUID();
  await db.insert(staffAuthPasskey).values({ id, userId: authUserId, credentialID: key.id, publicKey: key.publicKey, counter: 0, deviceType: "multiDevice", backedUp: true, transports: "internal", origin, createdAt: new Date() });
  return id;
}

export const STAFF_PASSWORD = "four plain words here";
const hashed = new Map<string, Promise<string>>();
/** The person set up with a password and an app, as finishStaffPassword() leaves them: the app's secret and the backup codes as shown. */
export async function seedStaffPassword(staffUserId: string, o: { password?: string } = {}): Promise<{ authUserId: string; credentialId: string; appId: string; secret: string; codes: string[] }> {
  const password = o.password ?? STAFF_PASSWORD;
  if (!hashed.has(password)) hashed.set(password, hashPassword(password));
  const hash = await hashed.get(password)!;
  const [p] = await db.select().from(staffUser).where(eq(staffUser.id, staffUserId));
  const authUserId = randomUUID(), credentialId = randomUUID(), appId = randomUUID(), secret = base32Encode(randomBytes(20)), now = new Date();
  const sealed = sealStaffAppSecret(appId, authUserId, secret);
  await db.insert(staffAuthUser).values({ id: authUserId, name: p!.name, email: p!.email, emailVerified: false });
  await db.insert(staffAuthAccount).values({ id: credentialId, accountId: authUserId, providerId: "credential", userId: authUserId, password: hash, createdAt: now, updatedAt: now });
  await db.insert(staffAuthenticator).values({ id: appId, userId: authUserId, secretCiphertext: sealed.ciphertext, secretKeyId: sealed.keyId, lastUsedStep: 0, createdAt: now });
  const codes = await db.transaction((tx) => makeStaffBackupCodes(tx, authUserId, now));
  await db.update(staffUser).set({ authUserId, status: "active" }).where(eq(staffUser.id, staffUserId));
  return { authUserId, credentialId, appId, secret, codes };
}

const base = `${env.APP_URL}/api/auth/staff`;
const headersOf = (o: { cookie?: string; ip?: string }) => ({ "cf-connecting-ip": o.ip ?? STAFF_IP, ...(o.cookie ? { cookie: o.cookie } : {}) });
export const getStaffDoor = (path: string, o: { cookie?: string; ip?: string } = {}) => GET(new Request(`${base}${path}`, { headers: headersOf(o) }));
export const postStaffDoor = (path: string, body: unknown, o: { cookie?: string; ip?: string } = {}) =>
  POST(new Request(`${base}${path}`, { method: "POST", headers: { ...headersOf(o), "content-type": "application/json", origin: STAFF_ORIGIN }, body: JSON.stringify(body) }));

/** The registration options for a link's hash, as its page asks for them: the challenge and the cookie that carries it. */
export async function staffRegisterOptions(link: string, o: { cookie?: string } = {}) {
  const res = await getStaffDoor(`/passkey/generate-register-options?context=${link}`, o);
  const body = res.status === 200 ? (await res.json()) as { challenge: string; user: { name: string; displayName: string }; rp: { id: string } } : null;
  return { res, body, cookie: cookiesSetBy(res, "br_staff.better-auth-passkey") };
}

export type StaffTry = { flags?: number; origin?: string; rpId?: string; counter?: number; signWith?: PasskeyKey; id?: string };
/** A sign-in with a passkey, as the button makes one: the challenge, an answer signed by `key`, and the portal's check. */
export async function staffPasskeySignin(key: PasskeyKey, o: StaffTry & { cookie?: string; ip?: string } = {}) {
  const asked = await getStaffDoor("/passkey/generate-authenticate-options", o);
  const { challenge } = (await asked.json()) as { challenge: string };
  const assertion = assertionFor(key, challenge, { origin: STAFF_ORIGIN, rpId: STAFF_RP_ID, ...o });
  const cookie = [o.cookie, cookiesSetBy(asked, "br_staff.better-auth-passkey")].filter(Boolean).join("; ");
  return { ...(await postStaffAssertion(assertion, { cookie, ip: o.ip })), assertion, cookie };
}
export async function postStaffAssertion(assertion: unknown, o: { cookie?: string; ip?: string } = {}) {
  const res = await postStaffDoor("/portal-passkey/check", { response: assertion }, o);
  const text = await res.text();
  return { res, status: res.status, body: (() => { try { return JSON.parse(text) as unknown; } catch { return text; } })(), session: cookiesSetBy(res, "br_staff.session_token") };
}

/** The door's two steps: the answer, the pending step's cookie after the first, and the session's after the second. */
export async function staffPasswordStep(email: string, password = STAFF_PASSWORD, o: { cookie?: string; ip?: string } = {}) {
  const res = await postStaffDoor("/portal-password/check", { email, password }, o);
  return { res, status: res.status, body: (await res.json().catch(() => null)) as unknown, step: cookiesSetBy(res, "br_staff.signin_step"), session: cookiesSetBy(res, "br_staff.session_token") };
}
export async function staffCodeStep(code: string, o: { cookie?: string; ip?: string } = {}) {
  const res = await postStaffDoor("/portal-code/check", { code }, o);
  return { res, status: res.status, body: (await res.json().catch(() => null)) as unknown, step: cookiesSetBy(res, "br_staff.signin_step"), session: cookiesSetBy(res, "br_staff.session_token") };
}
