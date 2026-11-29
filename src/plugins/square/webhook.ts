// The `store.webhook` slot for Square (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 5): the check
// of a notice's signature on the raw body, made before anything of it is read, then the Square order ids it names. Served
// by the store's one route, /api/store/webhook/square, which reads each order back from Square (./orders.ts) before it
// changes a row: nothing in a notice is believed but which orders to ask about.
//
// Two ways a notice can come, as the club connected:
// - With the club's own Square app, from Square: `x-square-hmacsha256-signature`, the base64 HMAC-SHA256 of the
//   subscription's notification URL followed by the body, keyed by its signature key (saved sealed, typed by an Admin).
// - Through Boosters Rocket Connect, passed on by the relay, which checked Square's signature with the shared app's key
//   and signs what it passes on with its own forwarding key, given to the portal at connect (./relay.ts).
// Either way the notice must be for the seller connected now. Worker and route code only.
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { field, squareId } from "./api";
import { ownWebhookKey, squareRow, WEBHOOK_PATH, webhookUrl } from "./connection";
import { relayNoticeSigned, relayPortalId } from "./relay";

/** The notices that can move an order: a payment or a refund made or changed, or the order itself. */
const EVENTS = new Set(["payment.created", "payment.updated", "refund.created", "refund.updated", "order.updated"]);

/** Whether Square's own signature fits: HMAC-SHA256 of the notification URL and the body, compared in constant time. */
export function squareSignatureFits(o: { key: string; url: string; body: string; signature: string | null }): boolean {
  if (!o.signature || o.signature.length > 200) return false;
  const want = createHmac("sha256", o.key).update(o.url + o.body, "utf8").digest();
  const got = Buffer.from(o.signature, "base64");
  return got.length === want.length && timingSafeEqual(got, want);
}

/** The Square order a notice is about, from where each event keeps it; null for none. */
export function orderIdOf(event: unknown): string | null {
  const o = field(field(event, "data"), "object");
  return squareId(field(field(o, "payment"), "order_id")) ?? squareId(field(field(o, "refund"), "order_id")) ?? squareId(field(field(o, "order_updated"), "order_id"));
}

/**
 * The slot's check. Null, for the route to answer 404, unless the notice is signed the way the club connected and is for
 * the seller connected now; then the one Square order it names, or none for a notice about something else (answered
 * 200, so Square doesn't send it again).
 */
export async function verifySquareNotice(body: string, headers: Headers): Promise<string[] | null> {
  const r = await squareRow();
  if (!r?.tokenMode || !r.merchantId) return null;
  if (r.tokenMode === "own_app") {
    const key = ownWebhookKey(r);
    if (!key || !squareSignatureFits({ key, url: webhookUrl(), body, signature: headers.get("x-square-hmacsha256-signature") })) return null;
  } else {
    const portalId = await relayPortalId();
    if (!r.relayForwardKey || !portalId || !(await relayNoticeSigned({ forwardKey: r.relayForwardKey, portalId, path: WEBHOOK_PATH, body, headers }))) return null;
  }
  let event: unknown;
  try { event = JSON.parse(body); } catch { return null; }
  if (field(event, "merchant_id") !== r.merchantId) return null;
  const type = field(event, "type");
  if (typeof type !== "string" || !EVENTS.has(type)) return [];
  const id = orderIdOf(event);
  return id ? [id] : [];
}
