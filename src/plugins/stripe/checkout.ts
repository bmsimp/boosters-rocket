// Paying for an order on Stripe (slot `store.checkout`, the store spec's section 4): one Checkout Session for the whole
// order, made on the club's account, with the portal's reference as `client_reference_id`, a line for each Price and
// quantity, and the family's order page as where Stripe sends them back, paid or not. Stripe's hosted page takes the
// card: no card data ever reaches the portal. Stripe is told the reference, the lines and the students' first names
// ("For"), never a family's name or an email: the family types its own there. A discount code is a coupon made for this
// order alone (./coupon.ts); with no coupon there is no Session, never one at full price. The Session's subtotal must be
// the order's items before any discount, what came off it the code's cents (nothing, with no code), and its shipping the
// order's (./shipping.ts), or it is closed again at once and the checkout refused, so a family never pays a price it
// wasn't shown. None of these figures has any tax in it.
// With the club's choice of Stripe Tax on (the store sales tax spec, section 4), Stripe is asked to add sales tax on that
// page, and asks there for the address it needs. A Session that wouldn't is closed or never made, and the checkout
// refused: it is never tried again without tax. An order to ship is then taxed by where the parcel goes, never by the
// card's address: its Session is given a customer with the parcel's name and address (./customer.ts), or there is no
// Session. With the choice off, nothing of tax is sent, and no address.
import "server-only";
import type { StoreCheckoutAnswer, StoreCheckoutOrder } from "@/plugins/types";
import { field, int, str, stripeCall, StripeError, STRIPE_ID } from "./api";
import { cameOff, makeOrderCoupon } from "./coupon";
import { deleteParcelCustomer, makeParcelCustomer } from "./customer";
import { stripeKey } from "./keys";
import { shippingAsAsked, shippingFields, subtotalDue } from "./shipping";
import { taxSettings } from "./tax-setup";

/** How long the payment page can be used, unless the core says (`holdMs`): a little under Stripe's limit of a day, so it closes before the core's day is up. Stripe takes 30 minutes at least. */
export const PAGE_MS = 23 * 3_600_000;
/** Whoever is buying is waiting for the answer, so the second look at the tax setup is a short one. */
const TAX_WAIT_MS = 5000;
const SORRY = "Stripe couldn't open a payment page just now. Your bag is as it was: try again in a few minutes.";
const PRICES_MOVED = "Stripe's prices have changed since this page was drawn. Your bag is as it was: try again in a few minutes.";
const NOT_NOW = "The club's store can't take payments right now. Please check back later.";

/**
 * The hosted page's address as Stripe answered it, over its own API: https with no credentials in it. Its host is
 * checkout.stripe.com, or the club's own custom domain for Checkout if it set one up at Stripe.
 */
export const isStripePage = (url: string | null): url is string => {
  if (!url || url.length > 2000) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.username === "" && u.password === "";
  } catch {
    return false;
  }
};

export async function beginStripeCheckout(order: StoreCheckoutOrder, now = Date.now()): Promise<StoreCheckoutAnswer> {
  // One line a Price: Stripe sums quantities, so two lines of one size for two students are one line there.
  const byPrice = new Map<string, number>();
  for (const l of order.lines) {
    if (!l.optionSourceId || !STRIPE_ID.price.test(l.optionSourceId) || !Number.isInteger(l.quantity) || l.quantity < 1) return { ok: false, words: SORRY };
    byPrice.set(l.optionSourceId, (byPrice.get(l.optionSourceId) ?? 0) + l.quantity);
  }
  if (byPrice.size === 0 || byPrice.size > 100) return { ok: false, words: SORRY };
  // The page charges the lines, less the code, and the shipping: an order whose total is anything else has no page here.
  if (order.lines.reduce((n, l) => n + l.priceCents * l.quantity, 0) !== subtotalDue(order)) return { ok: false, words: SORRY };
  // Whom it is for, for a family's order; a buyer's in the public shop names nobody.
  const forNames = [...new Set(order.lines.flatMap((l) => (l.forName === null ? [] : [l.forName])))].join(", ").slice(0, 450);
  let key: string, salesTax: boolean;
  try { ({ key, salesTax } = await stripeKey()); } catch { return { ok: false, words: SORRY }; }
  // Shipped, with tax on, and no address to tax it by (the choice was turned on as this began): never by the card's.
  if (salesTax && order.shipCents !== null && !order.shipTo) return { ok: false, words: SORRY };
  const coupon = await makeOrderCoupon(key, order);
  if (!coupon.ok) return { ok: false, words: SORRY, because: coupon.because };
  let customer: string | null = null;
  if (salesTax && order.shipCents !== null && order.shipTo) {
    try {
      customer = await makeParcelCustomer(key, order.reference, order.shipTo);
      if (!customer) return { ok: false, words: SORRY };
    } catch (e) {
      if (e instanceof StripeError && e.code === "permission") return { ok: false, words: SORRY, because: "key_cannot_make_customers" };
      // Refused for its address, or because the tax setup isn't finished.
      const setup = e instanceof StripeError && e.code === "refused" ? await taxSettings(key, TAX_WAIT_MS) : "active";
      return { ok: false, words: setup === "pending" ? NOT_NOW : SORRY };
    }
  }
  let s: unknown;
  try {
    s = await stripeCall(key, "POST", "/v1/checkout/sessions", {
      idempotencyKey: `br-order-${order.reference}`,
      form: {
        mode: "payment", client_reference_id: order.reference, success_url: order.returnUrl, cancel_url: order.returnUrl, submit_type: "pay",
        expires_at: Math.floor((now + (order.holdMs ?? PAGE_MS)) / 1000),
        line_items: [...byPrice].map(([price, quantity]) => ({ price, quantity })),
        ...(coupon.id ? { discounts: [{ coupon: coupon.id }] } : {}),
        metadata: { portal_order: order.reference, ...(forNames ? { for: forNames } : {}) },
        payment_intent_data: { metadata: { portal_order: order.reference } },
        ...shippingFields(order),
        ...(salesTax ? { automatic_tax: { enabled: true } } : {}),
        ...(customer ? { customer } : {}),
      },
    });
  } catch (e) {
    await deleteParcelCustomer(key, customer);
    // A key that made the coupon but may not put it on a Session is one that can't make discounts.
    if (!(e instanceof StripeError && e.code === "refused")) return { ok: false, words: SORRY, ...(coupon.id && e instanceof StripeError && e.code === "permission" ? { because: "key_cannot_make_discounts" as const } : {}) };
    // Stripe also refuses while its tax setup isn't finished, so with tax on that is asked before the prices are blamed.
    // With a coupon on it, a refusal may be the coupon's: never said to be the prices'.
    const setup = salesTax ? await taxSettings(key, TAX_WAIT_MS) : "active";
    return { ok: false, words: setup === "pending" ? NOT_NOW : setup === "active" && !coupon.id ? PRICES_MOVED : SORRY };
  }
  const id = str(s, "id"), url = str(s, "url");
  if (!id || !STRIPE_ID.session.test(id)) {
    await deleteParcelCustomer(key, customer);
    return { ok: false, words: SORRY };
  }
  const itemsRight = int(s, "amount_subtotal") === subtotalDue(order);
  const right = str(s, "client_reference_id") === order.reference && str(s, "currency") === "usd" && itemsRight && cameOff(s) === (order.discount?.cents ?? 0)
    && shippingAsAsked(s, order) && str(s, "status") === "open" && isStripePage(url)
    && (!salesTax || field(field(s, "automatic_tax"), "enabled") === true) && (!customer || str(s, "customer") === customer);
  if (!right) {
    // Never left open to be paid: a page that isn't the order's is closed at once.
    await stripeCall(key, "POST", `/v1/checkout/sessions/${id}/expire`).catch(() => {});
    await deleteParcelCustomer(key, customer);
    return { ok: false, words: itemsRight ? SORRY : PRICES_MOVED };
  }
  return { ok: true, url, providerRef: id };
}
