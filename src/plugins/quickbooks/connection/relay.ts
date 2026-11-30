// QuickBooks' signed calls to Boosters Rocket Connect, the relay (its SPEC.md sections 2 and 4; the portal's half is
// docs/superpowers/specs/2026-11-24-connect-through-boosters-rocket-design.md): start a connect, redeem its return,
// refresh the tokens, revoke them, and forget a connect the portal refused. Each is one signed POST through the core's
// signer (src/lib/connect/relay.ts, the portal's one registration with the relay), which marks every answer, or the lack
// of one, for Health (RELAY_MARK). The relay's answers are untrusted: the go address must be the relay's own, the
// company is digits, the tokens are read as Intuit's are, and nothing it says is kept or shown but a fixed word.
//
// Staff and worker code only (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it carries the club's
// refresh token.
import type { QboEnvironment } from "@/lib/db/schema";
import { ConnectRelayError, relayField as field, relayGoAddress as goAddress, signedRelayPost, type ConnectFailure, type SignedAs } from "@/lib/connect/relay";
import { QboError } from "./endpoints";
import { intuitRefusal, tokenSetFrom, type TokenSet } from "./client";

export const RELAY_PATHS = {
  start: "/v1/connect/start", redeem: "/v1/connect/redeem", refresh: "/v1/token/refresh", revoke: "/v1/token/revoke",
  check: "/v1/portal/check", forget: "/v1/connection/forget",
} as const;
const GO_PATH = "/v1/connect/go/";

// The Health mark and the registration's check are the core's now; read from here as before.
export { readRelayMark, RELAY_MARK, RELAY_FAIL_WORDS, relayCheck, type RelayFailWord, type RelayMark, type RelayCheck, type SignedAs } from "@/lib/connect/relay";

/** The words of each failure that isn't Intuit's own. The code goes in `last_error` and decides what Health says. */
const FAILURES = {
  relay_unauthorized: "Boosters Rocket didn't accept this portal's request. Check that the server's clock is right, then email support@boostersrocket.com.",
  relay_busy: "Boosters Rocket is busy just now. The portal will try again.",
  relay_unreachable: "Couldn't reach Boosters Rocket.",
  relay_error: "Boosters Rocket's answer couldn't be read.",
  relay_refused: "Boosters Rocket didn't start the connection. Check the portal id, then email support@boostersrocket.com.",
  relay_code: "That connection took too long to finish. Press Connect again.",
  relay_not_registered: "This portal isn't registered with Boosters Rocket yet.",
  // The relay's own 400s, before it asks Intuit anything: not Intuit's refusal of the connection.
  relay_environment_not_allowed: "Boosters Rocket doesn't allow this portal to connect to this QuickBooks. Email support@boostersrocket.com.",
  relay_bad_request: "Boosters Rocket couldn't read the portal's request. Email support@boostersrocket.com.",
} as const;
export type RelayFailureCode = keyof typeof FAILURES;
const failure = (code: RelayFailureCode) => new QboError(FAILURES[code], code);

/** The core's fixed word for a call that gave no answer to read, in QuickBooks' codes, as the calls always threw them. */
const CODE_OF: Record<Exclude<ConnectFailure, "unreadable">, RelayFailureCode> = {
  not_registered: "relay_not_registered", unreachable: "relay_unreachable", server: "relay_unreachable", bad_answer: "relay_error",
  status: "relay_error", unauthorized: "relay_unauthorized", busy: "relay_busy",
};

/**
 * One signed POST through the core's signer, every outcome marked for Health. Answers the relay's status and JSON body
 * for a 200 or a 400 (the call decides what a 400 means); throws a QboError for anything else: no answer
 * (`relay_unreachable`), a 401 (`relay_unauthorized`), a 429 (`relay_busy`), a 5xx (`relay_unreachable`) and any other
 * status or an unreadable answer (`relay_error`).
 */
async function signedPost(path: string, payload: Record<string, unknown>, o: { as?: SignedAs } = {}): Promise<{ status: 200 | 400; body: unknown; signedAs: SignedAs }> {
  try {
    return await signedRelayPost(path, payload, { as: o.as, mark: "all" });
  } catch (e) {
    if (!(e instanceof ConnectRelayError)) throw e;
    if (e.code === "unreadable") throw new QboError("The portal's Boosters Rocket key can't be read with this server's encryption key.", "unreadable");
    throw failure(CODE_OF[e.code]);
  }
}

/**
 * The address to send an Admin's browser to, if the relay's answer is one of its own one-time go addresses: the relay's
 * origin, its go path and a ticket of URL-safe characters, nothing else. Null for anything else.
 */
export const relayGoAddress = (url: unknown): string | null => goAddress(url, GO_PATH);

/** Connect, step 1: a one-time address on the relay for this attempt. `portalState` is the portal's own single-use state. */
export async function relayStart(environment: QboEnvironment, portalState: string): Promise<string> {
  const r = await signedPost(RELAY_PATHS.start, { environment, portal_state: portalState });
  const go = r.status === 200 ? relayGoAddress(field(r.body, "url")) : null;
  if (!go) throw failure("relay_refused");
  return go;
}

/** `signedAs`: the registration the redemption was signed under, which the store checks is still the portal's. */
export type Redeemed = { tokens: TokenSet; realmId: string; environment: QboEnvironment; signedAs: SignedAs };

/**
 * Connect, the return: the tokens for a redemption code, once. The relay's answer must be for this attempt (its
 * `portal_state` the state just spent) and this environment; its `realm_id` is the company. Anything else, a refused
 * code or a late one, is `relay_code`.
 */
export async function relayRedeem(code: string, expect: { portalState: string; environment: QboEnvironment }): Promise<Redeemed> {
  if (!/^[A-Za-z0-9_-]{16,200}$/.test(code)) throw failure("relay_code");
  const r = await signedPost(RELAY_PATHS.redeem, { code });
  if (r.status !== 200) throw failure("relay_code");
  const realmId = field(r.body, "realm_id"), environment = field(r.body, "environment"), portalState = field(r.body, "portal_state");
  if (portalState !== expect.portalState || environment !== expect.environment) throw failure("relay_code");
  if (typeof realmId !== "string" || !/^\d{1,32}$/.test(realmId)) throw failure("relay_error");
  const tokens = tokenSetFrom(r.body);
  if (!tokens) throw failure("relay_error");
  return { tokens, realmId, environment: expect.environment, signedAs: r.signedAs };
}

/**
 * A refresh through the relay, which adds its secret and passes Intuit's answer back: new tokens, or Intuit's own
 * refusal (`invalid_grant` and the like, a 400) as the portal reads Intuit's. The relay's own 400s, an environment it
 * doesn't allow this portal or a request it couldn't read, are the relay's (`relay_environment_not_allowed`,
 * `relay_bad_request`), for support to look at, not for an Admin to connect again. The caller stores the new refresh token
 * before it does anything else with the answer.
 */
export async function relayRefresh(environment: QboEnvironment, refreshToken: string): Promise<TokenSet> {
  const r = await signedPost(RELAY_PATHS.refresh, { environment, refresh_token: refreshToken });
  if (r.status === 400) {
    // The relay refuses some requests itself, in words of its own; everything else in a 400 is Intuit's, passed on.
    const own = field(r.body, "error");
    if (own === "environment_not_allowed") throw failure("relay_environment_not_allowed");
    if (own === "bad_request") throw failure("relay_bad_request");
    throw intuitRefusal(r.body, 400, null);
  }
  const tokens = tokenSetFrom(r.body);
  if (!tokens) throw failure("relay_error");
  return tokens;
}

/**
 * Asks the relay to revoke the refresh token at Intuit and to end its record of this portal's connection to the
 * company. Best effort, as revokeAtIntuit() is: true only when the relay says Intuit confirmed it; it never throws.
 */
export async function relayRevoke(environment: QboEnvironment, refreshToken: string, realmId: string): Promise<boolean> {
  try {
    const r = await signedPost(RELAY_PATHS.revoke, { environment, token: refreshToken, realm_id: realmId });
    return r.status === 200 && field(r.body, "revoked") === true;
  } catch {
    return false;
  }
}

/**
 * A refused connect (another company, no switch asked for, a store that failed): asks the relay to end its record that
 * this portal holds the company, without revoking anything at Intuit, since the grant may be another portal's too (the
 * spec's section 3). The relay answers 200 `{"status":"ok"}` whether it had a record or not. Best effort: true only for
 * that answer; it never throws. `as` sends it under the registration that redeemed the connect, when the portal's has
 * changed since: under its id, if this portal's key is still the one registered for it; with a new key nothing is sent,
 * since nothing here can sign for the old one.
 */
export async function relayForget(environment: QboEnvironment, realmId: string, as?: SignedAs): Promise<boolean> {
  if (!/^\d{1,32}$/.test(realmId)) return false;
  try {
    const r = await signedPost(RELAY_PATHS.forget, { environment, realm_id: realmId }, { as });
    return r.status === 200 && field(r.body, "status") === "ok";
  } catch {
    return false;
  }
}
