// The Stripe plugin's signed calls to Boosters Rocket Connect, the relay, which holds Boosters Rocket's shared Stripe
// app (a Stripe Connect platform) and its secret: start a connect, redeem its return, and deauthorize an account. Each
// is one signed POST through the core's signer (src/lib/connect/relay.ts), with the portal's one registration (one per
// portal, whichever service it connects, made on Settings, Boosters Rocket Connect), sent to the relay's address only,
// never following a redirect and giving up after 15 seconds. What the relay needs to answer them is in
// src/plugins/stripe/RELAY.md. The relay's answers are untrusted: the go address must be the relay's own, the
// account an account id, the key a Stripe key of the account's mode.
//
// Staff code only (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it carries the account's key.
import "server-only";
import { ConnectRelayError, connectRegistered, relayGoAddress, signedRelayPost, type SignedAs } from "@/lib/connect/relay";
import { field, STRIPE_ID } from "./api";

export const STRIPE_RELAY_PATHS = { start: "/v1/stripe/connect/start", redeem: "/v1/stripe/connect/redeem", deauthorize: "/v1/stripe/deauthorize" } as const;
const GO_PATH = "/v1/stripe/connect/go/";

/** Why a relay call didn't give what was asked, in a fixed word. */
export type StripeRelayFail = "not_registered" | "unreachable" | "refused" | "code";
export class StripeRelayError extends Error {
  constructor(readonly code: StripeRelayFail) { super(`Boosters Rocket: ${code}`); }
}

/** Whether the portal is registered with the relay (a portal id saved beside its key), so a connect through it can start. */
export const relayRegistered = connectRegistered;

/** The core's fixed word for a call that gave no answer to read, in Stripe's. */
const CODE_OF = {
  not_registered: "not_registered", unreadable: "not_registered", unreachable: "unreachable", bad_answer: "unreachable", server: "unreachable",
  busy: "unreachable", unauthorized: "refused", status: "refused",
} as const;

async function signedPost(path: string, payload: Record<string, unknown>): Promise<{ status: number; body: unknown; signedAs: SignedAs }> {
  try {
    return await signedRelayPost(path, payload, { mark: "none" });
  } catch (e) {
    if (e instanceof ConnectRelayError) throw new StripeRelayError(CODE_OF[e.code]);
    throw e;
  }
}

/** The relay's one-time go address for this connect, if its answer is one: its origin, its go path and a ticket, nothing else. */
export const stripeGoAddress = (url: unknown): string | null => relayGoAddress(url, GO_PATH);

/** Connect, step 1: the relay's one-time address that sends the Admin on to Stripe's own sign-in. `portalState` is the portal's single-use state. */
export async function stripeRelayStart(portalState: string): Promise<string> {
  const r = await signedPost(STRIPE_RELAY_PATHS.start, { portal_state: portalState });
  const go = r.status === 200 ? stripeGoAddress(field(r.body, "url")) : null;
  if (!go) throw new StripeRelayError("refused");
  return go;
}

/** A Stripe key the account answers to, of the mode it is in: a secret or restricted key, or a Connect access token (a secret key). */
export const STRIPE_KEY = /^(?:sk|rk)_(live|test)_[A-Za-z0-9]{10,247}$/;

/** `signedAs`: the registration the redemption was signed under, which the store checks is still the portal's. */
export type StripeRedeemed = { accountId: string; key: string; livemode: boolean; signedAs: SignedAs };

/**
 * Connect, the return: the account and its key for a redemption code, once. The answer must be for this attempt (its
 * `portal_state` the state just spent); its key's mode must be the mode it says. Anything else is `code`.
 */
export async function stripeRelayRedeem(code: string, expect: { portalState: string }): Promise<StripeRedeemed> {
  if (!/^[A-Za-z0-9_-]{16,200}$/.test(code)) throw new StripeRelayError("code");
  const r = await signedPost(STRIPE_RELAY_PATHS.redeem, { code });
  if (r.status !== 200) throw new StripeRelayError("code");
  const state = field(r.body, "portal_state"), accountId = field(r.body, "stripe_user_id"), key = field(r.body, "access_token"), livemode = field(r.body, "livemode");
  if (state !== expect.portalState) throw new StripeRelayError("code");
  if (typeof accountId !== "string" || !STRIPE_ID.account.test(accountId) || typeof key !== "string" || typeof livemode !== "boolean") throw new StripeRelayError("code");
  const mode = STRIPE_KEY.exec(key)?.[1];
  if (!mode || (mode === "live") !== livemode) throw new StripeRelayError("code");
  return { accountId, key, livemode, signedAs: r.signedAs };
}

/**
 * Asks the relay to deauthorize the account from Boosters Rocket's Stripe app (Disconnect), which only the app's
 * secret can do. Best effort: true only when the relay says Stripe confirmed it; it never throws.
 */
export async function stripeRelayDeauthorize(accountId: string): Promise<boolean> {
  if (!STRIPE_ID.account.test(accountId)) return false;
  try {
    const r = await signedPost(STRIPE_RELAY_PATHS.deauthorize, { stripe_user_id: accountId });
    return r.status === 200 && field(r.body, "status") === "ok";
  } catch {
    return false;
  }
}
