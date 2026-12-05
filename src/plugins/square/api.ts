// Square's API as the Square store plugin calls it (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section
// 4, "Square"): its hosts for the real Square and its sandbox, one request with a bearer token, and the OAuth token
// endpoint for the club's own Square app. Every request goes to Square's own hosts only (squareHosts()), never follows a
// redirect, gives up after 15 seconds, and keeps nothing of a failed answer but a fixed code: Square's text is never
// shown, logged or stored. Its answers are untrusted: each reader checks what it takes (./catalog.ts, ./checkout.ts,
// ./orders.ts). Staff and worker code only, with the store's parent checkout (src/lib/store/bag.ts) reaching it only
// through the plugin's slots.
import "server-only";

import { squareHosts, type SquareEnvironment } from "./hosts";

export { squareHosts, type SquareEnvironment };

/** The API version every request names, so a change at Square never changes an answer under the portal. */
export const SQUARE_VERSION = "2026-11-18";

/**
 * What the portal asks a seller for: its name and locations, its items, images and stock, and to make orders with
 * payment links and read them back with their payments. Nothing else: no customers, no bank, no payouts.
 */
export const SQUARE_SCOPES = ["MERCHANT_PROFILE_READ", "ITEMS_READ", "INVENTORY_READ", "ORDERS_READ", "ORDERS_WRITE", "PAYMENTS_READ", "PAYMENTS_WRITE"] as const;

const TIMEOUT_MS = 15_000;

/** Why a call to Square failed, as a fixed code: the only thing of a failure that is kept. */
export type SquareFailure = "unreachable" | "unauthorized" | "forbidden" | "not_found" | "busy" | "refused" | "unreadable" | "not_connected";

export class SquareError extends Error {
  constructor(readonly code: SquareFailure) { super(`Square: ${code}`); this.name = "SquareError"; }
}

/**
 * One request to Square's API: `path` is the API's own (`/v2/...`), `token` the seller's access token. Answers the JSON
 * body of a 2xx; throws a SquareError otherwise, keeping only its code (401 `unauthorized`, 403 `forbidden`, 404
 * `not_found`, 429 `busy`, another 4xx `refused`, a 5xx or no answer `unreachable`, a body that isn't JSON `unreadable`).
 */
export async function squareCall(o: { environment: SquareEnvironment; token: string; verb: "GET" | "POST" | "DELETE"; path: string; body?: unknown }): Promise<unknown> {
  return send(o.environment, o.verb, o.path, { authorization: `Bearer ${o.token}` }, o.body);
}

/** One request to Square's OAuth endpoints (`/oauth2/token`, `/oauth2/revoke`), with the headers they need. */
export async function squareOauth(environment: SquareEnvironment, path: "/oauth2/token" | "/oauth2/revoke", body: unknown, headers: Record<string, string> = {}): Promise<unknown> {
  return send(environment, "POST", path, headers, body);
}

async function send(environment: SquareEnvironment, verb: "GET" | "POST" | "DELETE", path: string, headers: Record<string, string>, body?: unknown): Promise<unknown> {
  if (!path.startsWith("/") || path.includes("//") || path.includes("..")) throw new SquareError("refused");
  let res: Response;
  try {
    res = await fetch(`${squareHosts(environment).api}${path}`, {
      method: verb, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store",
      headers: { ...headers, accept: "application/json", "square-version": SQUARE_VERSION, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new SquareError("unreachable");
  }
  if (res.status >= 200 && res.status < 300) {
    try { return await res.json(); } catch { throw new SquareError("unreadable"); }
  }
  await res.body?.cancel().catch(() => {});
  if (res.status === 401) throw new SquareError("unauthorized");
  if (res.status === 403) throw new SquareError("forbidden");
  if (res.status === 404) throw new SquareError("not_found");
  if (res.status === 429) throw new SquareError("busy");
  throw new SquareError(res.status >= 500 ? "unreachable" : "refused");
}

/** A field of an answer read as an object, or undefined: nothing Square sends is trusted to have the shape it should. */
export const field = (v: unknown, key: string): unknown => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>)[key] : undefined);
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** One of Square's ids: letters, digits, dashes and underscores, at most 192 (Square's own are under 40). */
export const squareId = (v: unknown): string | null => (typeof v === "string" && /^[A-Za-z0-9_-]{1,192}$/.test(v) ? v : null);

/** A Money object in whole cents of US dollars, or null for any other currency, a fraction or a negative. */
export function usdCents(money: unknown): number | null {
  const amount = field(money, "amount"), currency = field(money, "currency");
  return currency === "USD" && typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
}
