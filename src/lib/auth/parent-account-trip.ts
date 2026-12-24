// The round trip to a parent's own Google or Microsoft account (the spec of 2026-12-21, sections 2, 3, 5 and 6): out from a
// press in sign-in settings, to connect it, on /sign-in, to sign in with it, or on a set-up link's page, to set up with it,
// and back to the parent code plugin's one return. Everything the return believes is in the cookie the press set, why it went out included: a trip that connects
// signs nobody in, one that signs in connects only an account whose address Google vouches for, and one that sets up acts for
// the link's person alone, whoever is signed in there. Everything that lets it act is read
// again when it comes back. A refusal's reason is only in its `signin.refused` row. Server only; parent code.
import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { GenericEndpointContext } from "better-auth";
import { env } from "@/env";
import { db } from "@/lib/db/client";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { ACCOUNT_TRIP_MS, SIGNIN_RETURN_PARAM, type AccountOutcome, type AccountProvider, type SetupReturn, type SigninReturn } from "@/lib/parents/account-providers";
import { connectFromLink } from "@/lib/parents/account-first-time";
import { accountDoorStops, checkAccountSignin, refusedAccount, type AccountCheck } from "@/lib/parents/account-signin";
import { connectMyAccount, connectingStops } from "@/lib/parents/connected-accounts";
import type { Adder } from "@/lib/parents/passkey-settings";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { parentActor } from "@/lib/parents/sessions";
import { newestSignOutEverywhere, newestSigninReset, takeIpLimit } from "@/lib/parents/signin-codes";
import { hashLinkToken, isLinkToken, linkVerdict } from "@/lib/parents/signin-links";
import { accountAddress, accountThatCameBack } from "./parent-account-provider";
import { landingPath, withReturnPath } from "./return-path";
import { setAccountTrip, takeAccountTrip, type AccountTrip } from "./parent-signin-step";

const SETTINGS = "/family/sign-in";
const ANON: Actor = { door: "parent", id: null, label: null };
const random = () => randomBytes(32).toString("base64url");
const hash = (v: string) => createHash("sha256").update(v).digest();
const sameText = (a: string, b: string) => timingSafeEqual(hash(a), hash(b));

const refused = (who: Adder | null, provider: AccountProvider, reason: string, ip: string | null) =>
  writeAudit({ actor: who ? parentActor({ id: who.parentId, email: who.email }) : ANON, action: "signin.refused", targetType: who ? "parent" : undefined,
    targetId: who?.parentId, after: { reason, connecting: provider }, ip });

export type StartAnswer = { ok: true; url: string } | { ok: false; error: "rejected" | "rate_limited" | "prove_again" | "link" };

/**
 * A press of "Connect Google": the limit per IP address, a live session, the settings' limit per person, what connecting
 * needs (connectingStops()), then the round trip's cookie and the address to go to. With no session it writes nothing.
 */
export async function startAccountTrip(ctx: GenericEndpointContext, who: Adder | null, provider: AccountProvider, ip: string | null, now = new Date()): Promise<StartAnswer> {
  const byIp = await takeIpLimit("code_check_ip", ip, now);
  if (byIp !== "taken") {
    if (byIp === "first_refusal") await refused(null, provider, "rate_limited", ip);
    return { ok: false, error: "rate_limited" };
  }
  if (!who) return { ok: false, error: "rejected" };
  if ((await takeRateLimit("signin_settings_parent", who.parentId, now)) !== "taken") return { ok: false, error: "rate_limited" };
  const stops = await connectingStops(who, provider, now);
  if (stops) {
    await refused(who, provider, stops, ip);
    return { ok: false, error: stops === "not_proved" ? "prove_again" : "rejected" };
  }
  const trip = { state: random(), nonce: random(), verifier: random() };
  const url = await accountAddress(provider, trip);
  if (!url) {
    await refused(who, provider, "provider_unreadable", ip);
    return { ok: false, error: "rejected" };
  }
  await setAccountTrip(ctx, { provider, ...trip, reason: "connect", sessionId: who.sessionId, next: SETTINGS, endsAt: new Date(now.getTime() + ACCOUNT_TRIP_MS) }, now);
  return { ok: true, url };
}

/**
 * A press of "Sign in with Google" on /sign-in: the limit per IP address, whether the club has it on, then the cookie and
 * the address to go to. It needs no session, reads none and names nobody, and writes no row but a refusal's.
 */
export async function startAccountSignin(ctx: GenericEndpointContext, provider: AccountProvider, next: unknown, ip: string | null, now = new Date()): Promise<StartAnswer> {
  const byIp = await takeIpLimit("code_check_ip", ip, now);
  if (byIp !== "taken") {
    if (byIp === "first_refusal") await refusedAccount(null, provider, "rate_limited", ip);
    return { ok: false, error: "rate_limited" };
  }
  const trip = { state: random(), nonce: random(), verifier: random() };
  const stops = await accountDoorStops(provider);
  const url = stops ? null : await accountAddress(provider, trip);
  if (!url) {
    await refusedAccount(null, provider, stops ?? "provider_unreadable", ip);
    return { ok: false, error: "rejected" };
  }
  await setAccountTrip(ctx, { provider, ...trip, reason: "sign_in", next: landingPath(next), endsAt: new Date(now.getTime() + ACCOUNT_TRIP_MS) }, now);
  return { ok: true, url };
}

/** One `signin.refused` row for a set-up with an account, naming the person the link named when it named one. */
const refusedSetup = (who: { id: string; email: string } | null, provider: AccountProvider, reason: string, ip: string | null) =>
  writeAudit({ actor: who ? parentActor(who) : ANON, action: "signin.refused", targetType: who ? "parent" : undefined, targetId: who?.id,
    after: { reason, settingUp: provider }, ip });

/**
 * A press of "Continue with Google" on a set-up link's page. No session is read: the link is the guard. The page's own
 * limits, per IP address and then per link (counted under the token's hash), then whether the link works, read over a limit
 * too with its answer thrown away, as the password's form does; then whether the club has the provider on, the cookie, which
 * alone carries the token from here, and the address to go to. Nothing is written but the counts and a refusal's row.
 */
export async function startAccountSetup(ctx: GenericEndpointContext, provider: AccountProvider, token: unknown, ip: string | null, now = new Date()): Promise<StartAnswer> {
  if (!isLinkToken(token)) return { ok: false, error: "rejected" };
  const byIp = await takeIpLimit("password_link_ip", ip, now);
  const byLink = byIp === "taken" ? await takeRateLimit("password_link_token", hashLinkToken("setup", token), now) : "refused";
  const verdict = await linkVerdict("setup", token, { now });
  if (byIp !== "taken" || byLink !== "taken") {
    if (byIp === "first_refusal" || byLink === "first_refusal") await refusedSetup(null, provider, "rate_limited", ip);
    return { ok: false, error: "rate_limited" };
  }
  if (!verdict.ok) {
    await refusedSetup(verdict.who, provider, verdict.reason, ip);
    return { ok: false, error: "link" };
  }
  const trip = { state: random(), nonce: random(), verifier: random() };
  const stops = await accountDoorStops(provider);
  const url = stops ? null : await accountAddress(provider, trip);
  if (!url) {
    await refusedSetup({ id: verdict.link.parentId, email: verdict.link.email }, provider, stops ?? "provider_unreadable", ip);
    return { ok: false, error: "rejected" };
  }
  await setAccountTrip(ctx, { provider, ...trip, reason: "set_up", link: token, next: landingPath(undefined), endsAt: new Date(now.getTime() + ACCOUNT_TRIP_MS) }, now);
  return { ok: true, url };
}

/** The set-up page the trip left from, with one fixed word of how it went. The token goes only where it already was: that page's address. */
function setUpAddress(token: string, word: SetupReturn): string {
  const to = new URL(`/sign-in/set-up/${token}`, env.APP_URL);
  to.searchParams.set(SIGNIN_RETURN_PARAM, word);
  return to.href;
}

/** /sign-in with one fixed word of how the return went, or which step to draw, and the page asked for. */
export function signInAddress(word: SigninReturn, next: unknown): string {
  const to = new URL(withReturnPath("/sign-in", next), env.APP_URL);
  to.searchParams.set(SIGNIN_RETURN_PARAM, word);
  return to.href;
}

/** What a return came to: where to send the browser, or an account that signs its person in, for the plugin to finish. */
export type TripEnd = { to: string } | { signIn: Extract<AccountCheck, { ok: true }>; next: string };

const address = (path: string, provider: AccountProvider, outcome: AccountOutcome) => {
  const to = new URL(path, env.APP_URL);
  to.searchParams.set(provider, outcome);
  return to.href;
};

/**
 * The return: where to send the browser, or who signs in. The cookie is taken and cleared first, whatever follows. Then the limit per IP
 * address; the cookie's provider and state against this return's; the session it was made for still the one signed in; the
 * state spent (one return per state, so a second, or two at once, is refused); a Cancel at the provider; the proof and the
 * rest read again, before the provider is asked; the code exchanged and the ID token checked; and the account recorded
 * (connectMyAccount(), which reads all of it once more under the person's lock). A trip that was signing in goes the same
 * way, whoever is signed in there (`who` is not asked of it) and nobody named, and ends in whose account it is
 * (checkAccountSignin()), refused for a "Sign out everywhere" of theirs since before the provider was asked. One that was setting up connects the
 * account to its link's person and spends the link first (connectFromLink()), then goes on the same way. A return with no
 * cookie says it was refused where the browser is: sign-in settings when someone is signed in, else /sign-in.
 */
export async function finishAccountTrip(ctx: GenericEndpointContext, who: Adder | null, provider: AccountProvider, query: Record<string, unknown>,
  deviceToken: string | null, ip: string | null, now = new Date()): Promise<TripEnd> {
  const trip = await takeAccountTrip(ctx, now);
  if (trip?.reason === "set_up") return finishSettingUp(trip, provider, query, deviceToken, ip, now);
  if (trip ? trip.reason === "sign_in" : !who) return finishSigningIn(trip, provider, query, deviceToken, ip, now);
  return { to: await finishConnecting(trip, who, provider, query, ip, now) };
}

async function finishSigningIn(trip: AccountTrip | null, provider: AccountProvider, query: Record<string, unknown>, deviceToken: string | null, ip: string | null, now: Date): Promise<TripEnd> {
  const refuse = async (reason: string): Promise<TripEnd> => {
    await refusedAccount(null, provider, reason, ip);
    return { to: signInAddress("refused", trip?.next) };
  };
  const byIp = await takeIpLimit("code_check_ip", ip, now);
  if (byIp !== "taken") {
    if (byIp === "first_refusal") await refusedAccount(null, provider, "rate_limited", ip);
    return { to: signInAddress("busy", trip?.next) };
  }
  if (!trip) return refuse("no_round_trip");
  if (trip.provider !== provider || typeof query.state !== "string" || !sameText(query.state, trip.state)) return refuse("state_mismatch");
  if ((await takeRateLimit("account_trip_state", hash(trip.state).toString("hex"), now)) !== "taken") return refuse("round_trip_used");
  if (query.error !== undefined) return query.error === "access_denied" ? { to: signInAddress("cancelled", trip.next) } : refuse("provider_error");
  if (typeof query.code !== "string" || query.code.length === 0 || query.code.length > 4096) return refuse("no_code");
  const stops = await accountDoorStops(provider);
  if (stops) return refuse(stops);
  const [signedOutBefore, resetBefore] = await Promise.all([newestSignOutEverywhere(db, null), newestSigninReset(db, null)]);
  const account = await accountThatCameBack(provider, { code: query.code, nonce: trip.nonce, verifier: trip.verifier });
  if (!account) return refuse("not_verified");
  // A read or write that failed is refused like the rest: its error quotes the account's id, so it goes no further.
  const check = await checkAccountSignin(provider, account, deviceToken, ip, signedOutBefore, resetBefore).catch(() => null);
  if (check === null) return refuse("not_read");
  return check.ok ? { signIn: check, next: trip.next } : { to: signInAddress("refused", trip.next) };
}

/**
 * The return of a set-up. Until the link is spent, every refusal and a Cancel go back to its page, where the link still
 * works (or the page says it doesn't); once it is spent the account is connected, so a sign-in refused after that goes to
 * /sign-in, where the same account signs them in.
 */
async function finishSettingUp(trip: Extract<AccountTrip, { reason: "set_up" }>, provider: AccountProvider, query: Record<string, unknown>, deviceToken: string | null, ip: string | null, now: Date): Promise<TripEnd> {
  const refuse = async (reason: string, who: { id: string; email: string } | null = null): Promise<TripEnd> => {
    await refusedSetup(who, provider, reason, ip);
    return { to: setUpAddress(trip.link, "refused") };
  };
  const byIp = await takeIpLimit("code_check_ip", ip, now);
  if (byIp !== "taken") {
    if (byIp === "first_refusal") await refusedSetup(null, provider, "rate_limited", ip);
    return { to: setUpAddress(trip.link, "busy") };
  }
  if (trip.provider !== provider || typeof query.state !== "string" || !sameText(query.state, trip.state)) return refuse("state_mismatch");
  if ((await takeRateLimit("account_trip_state", hash(trip.state).toString("hex"), now)) !== "taken") return refuse("round_trip_used");
  if (query.error !== undefined) return query.error === "access_denied" ? { to: setUpAddress(trip.link, "cancelled") } : refuse("provider_error");
  if (typeof query.code !== "string" || query.code.length === 0 || query.code.length > 4096) return refuse("no_code");
  const stops = await accountDoorStops(provider);
  if (stops) return refuse(stops);
  const signedOutBefore = await newestSignOutEverywhere(db, null);
  const account = await accountThatCameBack(provider, { code: query.code, nonce: trip.nonce, verifier: trip.verifier });
  if (!account) return refuse("not_verified");
  // A write that failed is refused like the rest: its error quotes the account's id and address, so it goes no further.
  const connected = await connectFromLink(provider, trip.link, account, ip).catch(() => ({ ok: false, reason: "not_recorded", who: null } as const));
  if (!connected.ok) return refuse(connected.reason, connected.who);
  const check = await checkAccountSignin(provider, account, deviceToken, ip, signedOutBefore).catch(() => null);
  if (check === null) await refusedAccount(null, provider, "not_read", ip);
  return check?.ok ? { signIn: check, next: trip.next } : { to: signInAddress("refused", trip.next) };
}

async function finishConnecting(trip: AccountTrip | null, who: Adder | null, provider: AccountProvider, query: Record<string, unknown>, ip: string | null, now: Date): Promise<string> {
  const back = trip?.next ?? SETTINGS;
  const refuse = async (reason: string, outcome: AccountOutcome = "refused") => {
    await refused(who, provider, reason, ip);
    return address(back, provider, outcome);
  };
  const byIp = await takeIpLimit("code_check_ip", ip, now);
  if (byIp !== "taken") {
    if (byIp === "first_refusal") await refused(null, provider, "rate_limited", ip);
    return address(back, provider, "refused");
  }
  if (!trip || trip.reason !== "connect") return refuse("no_round_trip");
  if (trip.provider !== provider || typeof query.state !== "string" || !sameText(query.state, trip.state)) return refuse("state_mismatch");
  if (!who || who.sessionId !== trip.sessionId) return refuse("session_changed");
  if ((await takeRateLimit("account_trip_state", hash(trip.state).toString("hex"), now)) !== "taken") return refuse("round_trip_used");
  if (query.error !== undefined) return query.error === "access_denied" ? address(back, provider, "cancelled") : refuse("provider_error");
  if (typeof query.code !== "string" || query.code.length === 0 || query.code.length > 4096) return refuse("no_code");
  const stops = await connectingStops(who, provider, now);
  if (stops) return refuse(stops, stops === "not_proved" ? "again" : "refused");
  const account = await accountThatCameBack(provider, { code: query.code, nonce: trip.nonce, verifier: trip.verifier });
  if (!account) return refuse("not_verified");
  // A write that failed is refused like the rest: its error quotes the account's id and address, so it goes no further.
  const done = await connectMyAccount({ ...who, ip }, provider, account).catch(() => ({ ok: false, reason: "not_recorded" } as const));
  return done.ok ? address(back, provider, "connected") : refuse(done.reason, done.reason === "not_proved" ? "again" : "refused");
}
