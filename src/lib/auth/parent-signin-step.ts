// The three cookies of a parent's password sign-in (the sign-in release, slice SI-3b), set, read and cleared here and
// nowhere else but through the one finish (parent-signin-finish.ts), which calls this module for them. Server only.
//
// - The pending step: the state between a right password, or a connected account that came back, and the second step. A signed, HttpOnly cookie of the
//   portal's own (never a session, never a row), naming the person, the address the password was proved with, the
//   `credential` row it was checked against (its id and `updated_at`), or in its place the connection's row and the "Sign
//   out everywhere" its return saw, never both, and when it ends (CODE_TTL_MS after the right
//   password, never extended). It is made only after a right password (/portal-password/check) or a proved account
//   (/portal-account/google), so a stranger who knows
//   only an address can never make the portal mail a code; /portal-code/resend and /portal-code/check take the person
//   and the address from it and from nothing the browser sends. A value that is unsigned, mis-signed, malformed or past
//   its end is no pending step. It is cleared by a sign-in that finishes and by a refusal that ends the step.
// - The device: a remembered device's token (src/lib/parents/devices.ts holds only its keyed hash), set when a sign-in that
//   proved a password and a second step, or a set-up link, finishes, and set again with the same token when a password
//   sign-in on the device renews it; for the longest life browsers allow (setDeviceCookie()), since the row, renewed by
//   use, is the authority. One per browser: a second person signing in on a shared
//   browser replaces it with their own, and the first person's row stays until it expires (or is forgotten).
// - The round trip to Google or Microsoft (the spec of 2026-12-21, section 6): what a press of "Connect Google" went out
//   with, so that only its own return is believed: the state, the nonce, the PKCE verifier, why (to connect an account, for
//   the session it names, or to sign in, for none), and where it goes back to. Signed, ten minutes, cleared by the return whatever the return says.
//
// All are made by Better Auth's createAuthCookie() (so `br_parent.` plus the name, with the `__Secure-` prefix and
// Secure when APP_URL is https, HttpOnly, SameSite=Lax), on the path of the door's endpoints alone, so no page request
// carries them.
import "server-only";
import type { GenericEndpointContext } from "better-auth";
import { CODE_TTL_MS, type FirstProof } from "@/lib/parents/signin-codes";
import { isDeviceToken, type DeviceCookie } from "@/lib/parents/devices";
import { PARENT_SESSION_COOKIE_SECONDS } from "@/lib/parents/sessions";
import { ACCOUNT_TRIP_MS, isAccountProvider, type AccountProvider } from "@/lib/parents/account-providers";
import { isLinkToken } from "@/lib/parents/signin-links";
import { landingPath } from "./return-path";

const PENDING = "signin_step";
const DEVICE = "device";
const TRIP = "account_trip";
/** Only the door's endpoints read these cookies (parent-auth.ts's basePath). */
const DOOR_PATH = "/api/auth/parent";
const MOST_STORED = 2048;

/** A pending step as the server signed it. */
export type PendingStep = { parentId: string; email: string; endsAt: Date } & FirstProof;

const seconds = (ms: number) => Math.max(0, Math.floor(ms / 1000));
const cookieOf = (ctx: GenericEndpointContext, name: string, maxAge?: number) => {
  const c = ctx.context.createAuthCookie(name, maxAge === undefined ? {} : { maxAge });
  return { name: c.name, attributes: { ...c.attributes, path: DOOR_PATH, httpOnly: true, sameSite: "lax" as const } };
};

/** When a pending step made by a right password at `now` ends: CODE_TTL_MS on, never extended. */
export const pendingStepEnd = (now: Date): Date => new Date(now.getTime() + CODE_TTL_MS);

/**
 * Sets the pending step after a right password, ending at `s.endsAt` (pendingStepEnd(), the end the code just sent for
 * it was given too, so the two end together), and its cookie with it.
 */
export async function setPendingStep(ctx: GenericEndpointContext, s: PendingStep, now: Date): Promise<void> {
  const endsAt = Math.min(s.endsAt.getTime(), now.getTime() + CODE_TTL_MS);
  const value = Buffer.from(JSON.stringify({ p: s.parentId, e: s.email, ...("password" in s
    ? { c: s.password.credentialId, u: s.password.credentialUpdatedAt.getTime() } : { a: s.account.connectionId, o: s.account.signedOutSeen }), x: endsAt })).toString("base64url");
  const c = cookieOf(ctx, PENDING, seconds(endsAt - now.getTime()));
  await ctx.setSignedCookie(c.name, value, ctx.context.secret, c.attributes);
}

/** The pending step the request carries, signed by this server and not yet ended, or null. */
export async function readPendingStep(ctx: GenericEndpointContext, now: Date): Promise<PendingStep | null> {
  const c = cookieOf(ctx, PENDING);
  const value = await ctx.getSignedCookie(c.name, ctx.context.secret);
  if (typeof value !== "string" || value.length === 0 || value.length > MOST_STORED) return null;
  try {
    const v = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<string, unknown> | null;
    const str = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 320;
    const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
    if (!v || !str(v.p) || !str(v.e) || !num(v.x)) return null;
    // A password or an account, never both, and never neither.
    const first: FirstProof | null = str(v.c) && num(v.u) && v.a === undefined && v.o === undefined ? { password: { credentialId: v.c, credentialUpdatedAt: new Date(v.u) } }
      : str(v.a) && num(v.o) && v.c === undefined && v.u === undefined ? { account: { connectionId: v.a, signedOutSeen: v.o } } : null;
    if (!first) return null;
    // Never longer than a code's life from now, whatever the value says, and nothing past its end.
    if (v.x <= now.getTime() || v.x > now.getTime() + CODE_TTL_MS) return null;
    return { parentId: v.p, email: v.e, ...first, endsAt: new Date(v.x) };
  } catch {
    return null;
  }
}

/** Ends the pending step, when the request carries one (so a sign-in that never had one sets no cookie for it). */
export function clearPendingStep(ctx: GenericEndpointContext): void {
  const c = cookieOf(ctx, PENDING, 0);
  if (ctx.getCookie(c.name) !== null) ctx.setCookie(c.name, "", c.attributes);
}

/** The remembered device's token the request carries, of a device token's shape, or null. */
export function readDeviceToken(ctx: GenericEndpointContext): string | null {
  const token = ctx.getCookie(cookieOf(ctx, DEVICE).name);
  return isDeviceToken(token) ? token : null;
}

/**
 * Sets the device's cookie. Since slice SI-5b the device's row is renewed while a session made on it is used
 * (renewParentSession(), src/lib/parents/sessions.ts), which runs while a page renders, where no cookie can be set, so
 * the row outlives any life the cookie was given at sign-in: the cookie gets the longest life browsers allow, as the
 * session's does (PARENT_SESSION_COOKIE_SECONDS, 400 days), whatever `d.expiresAt` and `now` say. The row is the
 * authority: a device is known only while its row is unexpired (rememberedDevice(), deviceOfAddress()).
 */
export function setDeviceCookie(ctx: GenericEndpointContext, d: DeviceCookie, now: Date): void {
  void now; // the cookie's life no longer follows the row's end (above); the finish still passes it
  const c = cookieOf(ctx, DEVICE, PARENT_SESSION_COOKIE_SECONDS);
  ctx.setCookie(c.name, d.token, c.attributes);
}

/** A round trip to a provider as the server signed it. */
export type AccountTrip = { provider: AccountProvider; state: string; nonce: string; verifier: string; next: string; endsAt: Date }
  & ({ reason: "connect"; sessionId: string } | { reason: "sign_in" } | { reason: "set_up"; link: string });

/**
 * Sets the round trip's cookie, over any earlier one: an earlier press's return is refused, and since any return clears the
 * cookie, one that comes back late ends the newer press too. The parent presses again.
 */
export async function setAccountTrip(ctx: GenericEndpointContext, t: AccountTrip, now: Date): Promise<void> {
  const value = Buffer.from(JSON.stringify({ a: t.provider, s: t.state, n: t.nonce, v: t.verifier, r: t.reason, ...(t.reason === "connect" ? { i: t.sessionId } : t.reason === "set_up" ? { l: t.link } : {}), g: t.next, x: t.endsAt.getTime() })).toString("base64url");
  const c = cookieOf(ctx, TRIP, seconds(t.endsAt.getTime() - now.getTime()));
  await ctx.setSignedCookie(c.name, value, ctx.context.secret, c.attributes);
}

/** The round trip the request carries, signed by this server and not yet ended, or null; its cookie is cleared either way. */
export async function takeAccountTrip(ctx: GenericEndpointContext, now: Date): Promise<AccountTrip | null> {
  const c = cookieOf(ctx, TRIP, 0);
  if (ctx.getCookie(c.name) === null) return null;
  const value = await ctx.getSignedCookie(c.name, ctx.context.secret);
  ctx.setCookie(c.name, "", c.attributes);
  if (typeof value !== "string" || value.length === 0 || value.length > MOST_STORED) return null;
  try {
    const v = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<string, unknown> | null;
    const str = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 200;
    if (!v || !isAccountProvider(v.a) || !str(v.s) || !str(v.n) || !str(v.v)) return null;
    // Each reason carries its own field and no other's, so none of the three can be taken for another.
    const why = v.r === "connect" && str(v.i) && v.l === undefined ? { reason: "connect" as const, sessionId: v.i }
      : v.r === "set_up" && isLinkToken(v.l) && v.i === undefined ? { reason: "set_up" as const, link: v.l }
        : v.r === "sign_in" && v.i === undefined && v.l === undefined ? { reason: "sign_in" as const } : null;
    if (!why) return null;
    if (typeof v.x !== "number" || !Number.isFinite(v.x) || v.x <= now.getTime() || v.x > now.getTime() + ACCOUNT_TRIP_MS) return null;
    return { provider: v.a, state: v.s, nonce: v.n, verifier: v.v, ...why, next: landingPath(v.g), endsAt: new Date(v.x) };
  } catch {
    return null;
  }
}
