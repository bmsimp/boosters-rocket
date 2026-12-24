// The `store.checkout` slot for Square (docs/superpowers/specs/2026-11-29-store-plugin-design.md, sections 2 and 4):
// one payment link for the whole order, made by Square's Checkout API with an order at the connected location: each
// line by its variation's id (so Square prices it), its quantity, and "For" as the line's note; the taxes the club set
// on each item in Square, asked for (docs/superpowers/specs/2026-12-22-store-sales-tax-design.md, section 4); the portal's reference as the order's `reference_id`; and the order's own page as the way back.
// Square is told nothing else: no email, no family name. The page is Square's: no card reaches the portal.
//
// The link is checked before it is used: its order must be at this location, carry this reference, and price every
// line as the portal does, or it is deleted and the family told that a price changed. Shipping that isn't the portal's
// (./shipping.ts) deletes it too, with the words for any other failure. Called by the core's checkout
// (src/lib/store/bag.ts) after its own transaction has made the order and held its stock.
import "server-only";
import { db } from "@/lib/db/client";
import { squarePaymentLink } from "@/lib/db/schema";
import type { StoreCheckoutAnswer, StoreCheckoutOrder } from "@/plugins/types";
import { field, list, squareCall, SquareError, squareId, usdCents } from "./api";
import { markSquareFailure, squareSession, type SquareSession } from "./connection";
import { shippingAsAsked, shippingFields, shippingToAsk, type AskedShipping } from "./shipping";

const NOT_NOW = "Square isn't taking orders just now. Try again in a few minutes.";
const NOT_CONNECTED = "The club's store can't take payments right now. Please check back later.";

/** Only a page on Square's own hosts is handed back: square.link, or squareup.com and its sandbox. */
export function squarePayPage(url: unknown): string | null {
  if (typeof url !== "string" || url.length > 2000) return null;
  try {
    const u = new URL(url);
    const host = u.hostname;
    const ours = host === "square.link" || host === "checkout.square.site" || host.endsWith(".squareup.com") || host === "squareup.com"
      || host.endsWith(".squareupsandbox.com") || host === "sandbox.square.link";
    return u.protocol === "https:" && ours && u.username === "" && u.password === "" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** The note Square shows on a line: whom it is for, as the core named it (a first name, or "The family"). */
const noteFor = (forName: string) => (forName === "The family" ? "For the family" : `For ${forName}`).slice(0, 120);

export async function beginSquareCheckout(order: StoreCheckoutOrder): Promise<StoreCheckoutAnswer> {
  if (order.lines.length === 0 || order.lines.some((l) => !l.optionSourceId || !squareId(l.optionSourceId))) return { ok: false, words: NOT_NOW };
  let s: SquareSession;
  try { s = await squareSession(); } catch (e) { return { ok: false, words: e instanceof SquareError && e.code === "not_connected" ? NOT_CONNECTED : NOT_NOW }; }
  let body: unknown, shipping: AskedShipping;
  try {
    shipping = await shippingToAsk(order, s);
    body = await squareCall({ environment: s.environment, token: s.token, verb: "POST", path: "/v2/online-checkout/payment-links", body: {
      // The order's own id: a retry of the same order can never make a second page.
      idempotency_key: `br-${order.reference}`.slice(0, 192),
      order: {
        location_id: s.locationId, reference_id: order.reference.slice(0, 40),
        line_items: order.lines.map((l) => ({ catalog_object_id: l.optionSourceId, quantity: String(l.quantity), note: noteFor(l.forName) })),
        // Asked for, not assumed: Square's guide to orders says so, and what a payment link does without it isn't documented.
        pricing_options: { auto_apply_taxes: true },
        ...shippingFields(shipping),
      },
      checkout_options: { redirect_url: order.returnUrl, ask_for_shipping_address: false, allow_tipping: false },
    } });
  } catch (e) {
    if (e instanceof SquareError) await markSquareFailure(`checkout_${e.code}`);
    return { ok: false, words: NOT_NOW };
  }
  const link = field(body, "payment_link");
  const linkId = squareId(field(link, "id")), orderId = squareId(field(link, "order_id")), page = squarePayPage(field(link, "url"));
  if (!linkId || !orderId || !page) {
    if (linkId) await deleteLink(s, linkId);
    return { ok: false, words: NOT_NOW };
  }
  const made = list(field(field(body, "related_resources"), "orders")).find((o) => field(o, "id") === orderId);
  const why = madeAsAsked(made, order, s, shipping);
  if (why) {
    await deleteLink(s, linkId);
    return { ok: false, words: why === "price" ? "A price just changed in Square. Try again in a few minutes." : NOT_NOW };
  }
  try {
    await db.insert(squarePaymentLink).values({ squareOrderId: orderId, paymentLinkId: linkId, orderId: order.reference, merchantId: s.merchantId, locationId: s.locationId });
  } catch {
    // Not kept, so it could never be read back: closed at Square, so nothing can be paid on it.
    await deleteLink(s, linkId);
    return { ok: false, words: NOT_NOW };
  }
  return { ok: true, url: page, providerRef: orderId };
}

/**
 * Whether Square's order is the one asked for: at this location, with this reference, and every line the variation,
 * quantity and price the portal charged (a price Square changed since the last read would charge another amount). The
 * price checked is the line's before tax, so a tax Square adds never reads as a changed price. Its shipping, when it has
 * any, is checked apart from the lines (./shipping.ts).
 */
export function madeAsAsked(made: unknown, order: StoreCheckoutOrder, s: { locationId: string }, shipping: AskedShipping = null): "price" | "other" | null {
  if (!made || field(made, "location_id") !== s.locationId || field(made, "reference_id") !== order.reference.slice(0, 40)) return "other";
  const lines = list(field(made, "line_items"));
  if (lines.length !== order.lines.length) return "other";
  for (let i = 0; i < lines.length; i++) {
    const got = lines[i], want = order.lines[i]!;
    if (field(got, "catalog_object_id") !== want.optionSourceId || field(got, "quantity") !== String(want.quantity)) return "other";
    if (usdCents(field(got, "base_price_money")) !== want.priceCents) return "price";
  }
  return shippingAsAsked(made, shipping) ? null : "other";
}

async function deleteLink(s: SquareSession, linkId: string): Promise<void> {
  await squareCall({ environment: s.environment, token: s.token, verb: "DELETE", path: `/v2/online-checkout/payment-links/${encodeURIComponent(linkId)}` }).catch(() => {});
}
