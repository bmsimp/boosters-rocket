// The Square store plugin's signed calls to Boosters Rocket Connect, the relay, which holds the shared Boosters Rocket
// Square app's secret (the owner's answer 2 in docs/superpowers/specs/2026-11-29-store-plugin-design.md): start a
// connect, redeem its return, refresh the tokens and revoke them. Signed exactly as the QuickBooks plugin signs its own
// relay calls (src/plugins/quickbooks/connection/relay-sign.ts, the relay's SPEC.md section 4), with the portal's one
// registration with Boosters Rocket Connect (the `qbo_relay` row: its portal id and sealed Ed25519 key, made on
// QuickBooks settings), sent to QBO_RELAY_URL only, never following a redirect, giving up after 15 seconds. The
// relay's answers are untrusted: the go address must be its own, the ids are Square's shape, the tokens are checked.
// The relay's side of these calls is not built yet: docs/agents/store.md ("What Boosters Rocket Connect needs").
//
// It also checks the relay's signature on a notice it passes on from Square (relayNoticeSigned()).
//
// Staff and worker code only (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it opens the portal's
// private key to sign, and carries the club's refresh token.
import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { db } from "@/lib/db/client";
import { qboRelay } from "@/lib/db/schema";
import { secretBox } from "@/lib/crypto/secret-box";
import { qboRelayUrl } from "@/plugins/quickbooks/connection/relay-address";
import { field, squareId, SquareError, type SquareEnvironment } from "./api";
import { tokensFrom, type SquareTokens } from "./tokens";

const TIMEOUT_MS = 15_000;
/** The seal the portal's relay key is kept under: the registration's own (src/plugins/quickbooks/connection/client.ts, QBO_AAD.relayKey). */
const RELAY_KEY_AAD = "qbo:relay-key";
export const SQUARE_RELAY_PATHS = {
  start: "/v1/square/connect/start", redeem: "/v1/square/connect/redeem", refresh: "/v1/square/token/refresh", revoke: "/v1/square/token/revoke",
} as const;
const GO_PATH = "/v1/square/connect/go/";

/** The relay's signature format, the same for its requests and the notices it passes on. */
const VERSION = "BRC1";
export function canonical(verb: string, path: string, timestamp: string, nonce: string, body: string): string {
  return [VERSION, verb.toUpperCase(), path, timestamp, nonce, createHash("sha256").update(body, "utf8").digest("hex")].join("\n");
}

/** This portal's id with Boosters Rocket Connect, or null while it isn't registered. */
export async function relayPortalId(): Promise<string | null> {
  const [r] = await db.select({ portalId: qboRelay.portalId }).from(qboRelay);
  return r?.portalId ?? null;
}

/** Whether this portal is registered with Boosters Rocket Connect: a portal id saved beside its key. */
export const relayRegistered = async (): Promise<boolean> => (await relayPortalId()) !== null;

/**
 * What the relay signs when it passes a notice on: its own version, the portal it is for (so a notice for one portal
 * can't be replayed at another), the request line, the time, the nonce and the body's digest.
 */
export function forwardCanonical(portalId: string, path: string, timestamp: string, nonce: string, body: string): string {
  return ["BRC1-FWD", portalId, "POST", path, timestamp, nonce, createHash("sha256").update(body, "utf8").digest("hex")].join("\n");
}

async function signer(): Promise<{ portalId: string; key: CryptoKey }> {
  const [r] = await db.select().from(qboRelay);
  if (!r?.portalId) throw new SquareError("not_connected");
  try {
    const pkcs8 = secretBox().open({ ciphertext: r.privateKeyCiphertext, keyId: r.privateKeyKeyId }, RELAY_KEY_AAD);
    return { portalId: r.portalId, key: await crypto.subtle.importKey("pkcs8", Buffer.from(pkcs8, "base64"), { name: "Ed25519" }, false, ["sign"]) };
  } catch {
    throw new SquareError("unreadable");
  }
}

/** One signed POST. Answers the body of a 200 and the status of a 400 (the call decides what it means); throws otherwise. */
async function signedPost(path: string, payload: Record<string, unknown>): Promise<{ status: 200 | 400; body: unknown }> {
  const s = await signer();
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000)), nonce = randomBytes(18).toString("base64url");
  const signature = Buffer.from(await crypto.subtle.sign({ name: "Ed25519" }, s.key, new TextEncoder().encode(canonical("POST", path, timestamp, nonce, body)))).toString("base64url");
  let res: Response;
  try {
    res = await fetch(`${qboRelayUrl()}${path}`, {
      method: "POST", body, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store",
      headers: { "x-brc-portal": s.portalId, "x-brc-timestamp": timestamp, "x-brc-nonce": nonce, "x-brc-signature": signature, "content-type": "application/json", accept: "application/json" },
    });
  } catch {
    throw new SquareError("unreachable");
  }
  if (res.status === 200 || res.status === 400) {
    try { return { status: res.status, body: await res.json() }; } catch { throw new SquareError("unreadable"); }
  }
  await res.body?.cancel().catch(() => {});
  if (res.status === 401) throw new SquareError("unauthorized");
  if (res.status === 429) throw new SquareError("busy");
  throw new SquareError(res.status >= 500 ? "unreachable" : "refused");
}

/** The address to send an Admin's browser to, if it is one of the relay's own one-time Square go addresses; else null. */
export function relayGoAddress(url: unknown): string | null {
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

/** Connect, step 1: a one-time address on the relay, which sends the Admin on to Square's own sign-in. */
export async function relayStart(environment: SquareEnvironment, portalState: string): Promise<string> {
  const r = await signedPost(SQUARE_RELAY_PATHS.start, { environment, portal_state: portalState });
  const go = r.status === 200 ? relayGoAddress(field(r.body, "url")) : null;
  if (!go) throw new SquareError("refused");
  return go;
}

/** Base64url of 32 raw bytes: an Ed25519 public key as the relay writes one. */
const RAW_KEY = /^[A-Za-z0-9_-]{43}$/;

export type Redeemed = { tokens: SquareTokens; merchantId: string; forwardKey: string };

/**
 * Connect, the return: the seller's tokens for a redemption code, once, with the seller's id and the relay's key for
 * the notices it will pass on. The answer must be for this attempt (its `portal_state` the state just spent) and this
 * Square; anything else is refused.
 */
export async function relayRedeem(code: string, expect: { portalState: string; environment: SquareEnvironment }): Promise<Redeemed> {
  if (!/^[A-Za-z0-9_-]{16,200}$/.test(code)) throw new SquareError("refused");
  const r = await signedPost(SQUARE_RELAY_PATHS.redeem, { code });
  if (r.status !== 200) throw new SquareError("refused");
  if (field(r.body, "portal_state") !== expect.portalState || field(r.body, "environment") !== expect.environment) throw new SquareError("refused");
  const merchantId = squareId(field(r.body, "merchant_id")), forwardKey = field(r.body, "forward_key");
  const tokens = tokensFrom(r.body);
  if (!merchantId || !tokens || typeof forwardKey !== "string" || !RAW_KEY.test(forwardKey)) throw new SquareError("unreadable");
  return { tokens, merchantId, forwardKey };
}

/** A refresh through the relay, which adds the shared app's secret: new tokens, or `unauthorized` when Square refused the refresh token. */
export async function relayRefresh(environment: SquareEnvironment, refreshToken: string): Promise<SquareTokens> {
  const r = await signedPost(SQUARE_RELAY_PATHS.refresh, { environment, refresh_token: refreshToken });
  if (r.status === 400) throw new SquareError("unauthorized");
  const tokens = tokensFrom(r.body);
  if (!tokens) throw new SquareError("unreadable");
  return tokens;
}

/**
 * Asks the relay to revoke the shared app's access to this seller at Square and to stop passing its notices to this
 * portal. Best effort: true only when the relay says Square confirmed it; it never throws.
 */
export async function relayRevoke(environment: SquareEnvironment, merchantId: string): Promise<boolean> {
  try {
    const r = await signedPost(SQUARE_RELAY_PATHS.revoke, { environment, merchant_id: merchantId });
    return r.status === 200 && field(r.body, "revoked") === true;
  } catch {
    return false;
  }
}

/** How far a notice's time may be from the portal's clock, either way. */
export const NOTICE_SKEW_S = 300;

/**
 * Whether a notice the relay passed on from Square is signed by the relay's forwarding key the portal was given at
 * connect: its Ed25519 signature, base64url, over forwardCanonical() for this portal, this path and the exact body, at
 * a time within five minutes. A repeated notice is harmless (it only names orders to read again), so nonces aren't kept.
 */
export async function relayNoticeSigned(o: { forwardKey: string; portalId: string; path: string; body: string; headers: Headers; now?: Date }): Promise<boolean> {
  const ts = o.headers.get("x-brc-timestamp") ?? "", nonce = o.headers.get("x-brc-nonce") ?? "", sig = o.headers.get("x-brc-signature") ?? "";
  if (!/^\d{1,12}$/.test(ts) || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce) || !/^[A-Za-z0-9_-]{86}$/.test(sig) || !RAW_KEY.test(o.forwardKey)) return false;
  const now = Math.floor((o.now ?? new Date()).getTime() / 1000);
  if (Math.abs(now - Number(ts)) > NOTICE_SKEW_S) return false;
  try {
    const key = await crypto.subtle.importKey("raw", Buffer.from(o.forwardKey, "base64url"), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, Buffer.from(sig, "base64url"), new TextEncoder().encode(forwardCanonical(o.portalId, o.path, ts, nonce, o.body)));
  } catch {
    return false;
  }
}
