// The Stripe plugin's calls to Stripe's REST API (https://docs.stripe.com/api), with fetch and no library: a form body,
// the key as a bearer token, Stripe's version pinned, never a redirect, and given up after 15 seconds (or sooner, for a page someone is waiting for). Stripe's answers
// are untrusted: each caller reads only the fields it needs, by their types. A failure keeps a fixed word of ours,
// never Stripe's text, and never the key. Server code only.
import "server-only";
import { stripeApiBase } from "./api-base";

/** The API version every call is made under, so the shapes read here don't move under the portal. */
export const STRIPE_VERSION = "2024-06-20";
const TIMEOUT_MS = 15_000;

/** Why a call failed, in a word of ours: Stripe not connected, the key refused, not allowed, no such thing, refused as asked, busy, no answer, an answer we can't read. */
export type StripeFail = "not_connected" | "unauthorized" | "permission" | "not_found" | "refused" | "busy" | "unreachable" | "unreadable";
export class StripeError extends Error {
  constructor(readonly code: StripeFail) { super(`Stripe: ${code}`); }
}

type Value = string | number | boolean | null | undefined | readonly Value[] | { readonly [k: string]: Value };

/**
 * Stripe's form encoding: nested keys in brackets (`line_items[0][price]`), arrays by index, nothing for null or
 * undefined. Every value is a string the encoder escapes, so nothing in it can add a field.
 */
export function stripeForm(params: Record<string, Value>): URLSearchParams {
  const out = new URLSearchParams();
  const put = (key: string, v: Value) => {
    if (v === null || v === undefined) return;
    if (Array.isArray(v)) { (v as readonly Value[]).forEach((x, i) => put(`${key}[${i}]`, x)); return; }
    if (typeof v === "object") { for (const [k, x] of Object.entries(v)) put(`${key}[${k}]`, x); return; }
    out.append(key, String(v));
  };
  for (const [k, v] of Object.entries(params)) put(k, v);
  return out;
}

/**
 * One call to Stripe. `query` goes on the address of a GET; `form` is a POST's body. `idempotencyKey` makes a retried
 * create the same one; `timeoutMs`, when to give up. Answers the parsed JSON of a 2xx; throws a StripeError for anything else.
 */
export async function stripeCall(key: string, verb: "GET" | "POST" | "DELETE", path: string,
  o: { query?: Record<string, Value>; form?: Record<string, Value>; idempotencyKey?: string; timeoutMs?: number } = {}): Promise<unknown> {
  if (!path.startsWith("/v1/") || /[?#\s]/.test(path)) throw new StripeError("refused");
  const q = o.query ? stripeForm(o.query).toString() : "";
  let res: Response;
  try {
    res = await fetch(`${stripeApiBase()}${path}${q ? `?${q}` : ""}`, {
      method: verb, redirect: "error", signal: AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS), cache: "no-store",
      headers: {
        authorization: `Bearer ${key}`, "stripe-version": STRIPE_VERSION, accept: "application/json",
        ...(o.form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        ...(o.idempotencyKey ? { "idempotency-key": o.idempotencyKey } : {}),
      },
      body: o.form ? stripeForm(o.form).toString() : undefined,
    });
  } catch {
    throw new StripeError("unreachable");
  }
  if (res.status >= 200 && res.status < 300) {
    try { return await res.json(); } catch { throw new StripeError("unreadable"); }
  }
  await res.body?.cancel().catch(() => {});
  if (res.status === 401) throw new StripeError("unauthorized");
  if (res.status === 403) throw new StripeError("permission");
  if (res.status === 404) throw new StripeError("not_found");
  if (res.status === 429) throw new StripeError("busy");
  if (res.status >= 500) throw new StripeError("unreachable");
  throw new StripeError("refused");
}

/** A field of an answer, or undefined. */
export const field = (o: unknown, k: string): unknown => (typeof o === "object" && o !== null && !Array.isArray(o) ? (o as Record<string, unknown>)[k] : undefined);
export const str = (o: unknown, k: string): string | null => { const v = field(o, k); return typeof v === "string" ? v : null; };
export const int = (o: unknown, k: string): number | null => { const v = field(o, k); return typeof v === "number" && Number.isSafeInteger(v) ? v : null; };

/** Stripe's ids, by kind: letters, digits and underscores after the kind's prefix. */
export const STRIPE_ID = {
  account: /^acct_[A-Za-z0-9]{1,64}$/,
  product: /^prod_[A-Za-z0-9]{1,64}$/,
  customer: /^cus_[A-Za-z0-9]{1,64}$/,
  price: /^price_[A-Za-z0-9]{1,64}$/,
  session: /^cs_(?:test|live)_[A-Za-z0-9]{1,200}$/,
  paymentIntent: /^pi_[A-Za-z0-9]{1,64}$/,
  webhook: /^we_[A-Za-z0-9]{1,64}$/,
} as const;
