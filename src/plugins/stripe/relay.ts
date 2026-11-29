// The Stripe plugin's signed calls to Boosters Rocket Connect, the relay, which holds Boosters Rocket's shared Stripe
// app (a Stripe Connect platform) and its secret: start a connect, redeem its return, and deauthorize an account. They
// are signed as every call to the relay is (src/plugins/quickbooks/connection/relay-sign.ts), with the portal's own
// registration (qbo_relay: one registration per portal, whichever service it connects), sent to QBO_RELAY_URL only,
// never follow a redirect and give up after 15 seconds. What the relay needs to answer them is in
// src/plugins/stripe/RELAY.md. The relay's answers are untrusted: the go address must be the relay's own, the
// account an account id, the key a Stripe key of the account's mode.
//
// Staff code only (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it opens the portal's private key to
// sign, and carries the account's key.
import "server-only";
import { db } from "@/lib/db/client";
import { qboRelay } from "@/lib/db/schema";
import { secretBox } from "@/lib/crypto/secret-box";
import { qboRelayUrl } from "@/plugins/quickbooks/connection/relay-address";
import { importRelayKey, signedHeaders } from "@/plugins/quickbooks/connection/relay-sign";
import { field, STRIPE_ID } from "./api";

const TIMEOUT_MS = 15_000;
/** The label the portal's registration key is sealed under in qbo_relay (QBO_AAD.relayKey; tests/integration/store-stripe.test.ts holds the two together). */
export const RELAY_KEY_AAD = "qbo:relay-key";
export const STRIPE_RELAY_PATHS = { start: "/v1/stripe/connect/start", redeem: "/v1/stripe/connect/redeem", deauthorize: "/v1/stripe/deauthorize" } as const;
const GO_PATH = "/v1/stripe/connect/go/";

/** Why a relay call didn't give what was asked, in a fixed word. */
export type StripeRelayFail = "not_registered" | "unreachable" | "refused" | "code";
export class StripeRelayError extends Error {
  constructor(readonly code: StripeRelayFail) { super(`Boosters Rocket: ${code}`); }
}

/** Whether the portal is registered with the relay (a portal id saved beside its key), so a connect through it can start. */
export async function relayRegistered(): Promise<boolean> {
  const [r] = await db.select({ portalId: qboRelay.portalId }).from(qboRelay);
  return Boolean(r?.portalId);
}

async function signedPost(path: string, payload: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const [r] = await db.select().from(qboRelay);
  if (!r?.portalId) throw new StripeRelayError("not_registered");
  let key: CryptoKey;
  try {
    key = await importRelayKey(secretBox().open({ ciphertext: r.privateKeyCiphertext, keyId: r.privateKeyKeyId }, RELAY_KEY_AAD));
  } catch {
    throw new StripeRelayError("not_registered");
  }
  const body = JSON.stringify(payload);
  let res: Response;
  try {
    res = await fetch(`${qboRelayUrl()}${path}`, {
      method: "POST", body, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store",
      headers: { ...(await signedHeaders({ portalId: r.portalId, privateKey: key, verb: "POST", path, body })), accept: "application/json" },
    });
  } catch {
    throw new StripeRelayError("unreachable");
  }
  if (res.status !== 200 && res.status !== 400) {
    await res.body?.cancel().catch(() => {});
    throw new StripeRelayError(res.status >= 500 || res.status === 429 ? "unreachable" : "refused");
  }
  try { return { status: res.status, body: await res.json() }; } catch { throw new StripeRelayError("unreachable"); }
}

/** The relay's one-time go address for this connect, if its answer is one: its origin, its go path and a ticket, nothing else. */
export function stripeGoAddress(url: unknown): string | null {
  if (typeof url !== "string" || url.length > 500) return null;
  const prefix = `${qboRelayUrl()}${GO_PATH}`;
  if (!url.startsWith(prefix) || !/^[A-Za-z0-9_-]{16,200}$/.test(url.slice(prefix.length))) return null;
  try {
    const u = new URL(url);
    return u.origin === qboRelayUrl() && u.search === "" && u.hash === "" && u.username === "" && u.password === "" ? url : null;
  } catch {
    return null;
  }
}

/** Connect, step 1: the relay's one-time address that sends the Admin on to Stripe's own sign-in. `portalState` is the portal's single-use state. */
export async function stripeRelayStart(portalState: string): Promise<string> {
  const r = await signedPost(STRIPE_RELAY_PATHS.start, { portal_state: portalState });
  const go = r.status === 200 ? stripeGoAddress(field(r.body, "url")) : null;
  if (!go) throw new StripeRelayError("refused");
  return go;
}

/** A Stripe key the account answers to, of the mode it is in: a secret or restricted key, or a Connect access token (a secret key). */
export const STRIPE_KEY = /^(?:sk|rk)_(live|test)_[A-Za-z0-9]{10,247}$/;

export type StripeRedeemed = { accountId: string; key: string; livemode: boolean };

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
  return { accountId, key, livemode };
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
