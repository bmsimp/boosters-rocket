// Stripe's notices (slot `store.webhook`, the store spec's section 5), served by the core's /api/store/webhook/stripe.
// The signature is checked first, on the raw body, as Stripe signs it (https://docs.stripe.com/webhooks#verify-manually):
// the `Stripe-Signature` header's time `t` and its `v1` signatures, each an HMAC-SHA256 in hex of `t.body` under the
// endpoint's signing secret, compared in constant time, and refused more than five minutes from this server's clock.
// Only then is the body read, and only to name Checkout Sessions to read again: the core reads each back from Stripe
// (`store.orders`) before it changes a row, so nothing in the notice is believed. An event of the other mode (test or
// live) than the connection's names nothing. Nothing of the body is kept, logged or echoed.
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { field, str, stripeCall, STRIPE_ID } from "./api";
import { stripeKey, webhookSecret } from "./connection";

/** How far a notice's time may be from this server's clock: Stripe's own libraries' tolerance. */
export const TOLERANCE_S = 300;
const SESSION_EVENTS = new Set(["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed", "checkout.session.expired"]);

/** The header's time and its v1 signatures, or null when it isn't one Stripe would send. */
function parseHeader(header: string | null): { t: number; v1: Buffer[] } | null {
  if (!header || header.length > 2000) return null;
  let t: number | null = null;
  const v1: Buffer[] = [];
  for (const part of header.split(",")) {
    const at = part.indexOf("=");
    if (at < 1) continue;
    const k = part.slice(0, at).trim(), v = part.slice(at + 1).trim();
    if (k === "t" && /^\d{1,12}$/.test(v)) t = Number(v);
    else if (k === "v1" && /^[0-9a-f]{64}$/.test(v)) v1.push(Buffer.from(v, "hex"));
  }
  return t !== null && v1.length > 0 && v1.length <= 8 ? { t, v1 } : null;
}

/** Whether the body was signed with this secret within the tolerance. */
export function signatureHolds(body: string, header: string | null, secret: string, nowMs = Date.now()): boolean {
  const h = parseHeader(header);
  if (!h || Math.abs(Math.floor(nowMs / 1000) - h.t) > TOLERANCE_S) return false;
  const expected = createHmac("sha256", secret).update(`${h.t}.${body}`, "utf8").digest();
  let any = false;
  for (const sig of h.v1) if (sig.length === expected.length && timingSafeEqual(sig, expected)) any = true;
  return any;
}

/**
 * The Sessions a signed notice names, or null when it isn't signed by the portal's endpoint on the account. A refund's
 * charge is found back to its Session through its payment (asked of Stripe); a notice of any other kind names none.
 */
export async function verifyStripeNotice(body: string, headers: Headers, nowMs = Date.now()): Promise<string[] | null> {
  const hook = await webhookSecret();
  if (!hook || !signatureHolds(body, headers.get("stripe-signature"), hook.secret, nowMs)) return null;
  let event: unknown;
  try { event = JSON.parse(body); } catch { return []; }
  if (field(event, "livemode") !== hook.livemode) return [];
  const type = str(event, "type"), object = field(field(event, "data"), "object");
  if (type && SESSION_EVENTS.has(type)) {
    const id = str(object, "id");
    return id && STRIPE_ID.session.test(id) ? [id] : [];
  }
  if (type === "charge.refunded") {
    const pi = str(object, "payment_intent");
    if (!pi || !STRIPE_ID.paymentIntent.test(pi)) return [];
    try {
      const { key } = await stripeKey();
      const list = field(await stripeCall(key, "GET", "/v1/checkout/sessions", { query: { payment_intent: pi, limit: "3" } }), "data");
      return Array.isArray(list) ? list.map((s) => str(s, "id")).filter((id): id is string => Boolean(id && STRIPE_ID.session.test(id))) : [];
    } catch {
      // The worker reads paid orders back for refunds every 15 minutes.
      return [];
    }
  }
  return [];
}
