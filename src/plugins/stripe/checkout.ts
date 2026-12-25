// Paying for an order on Stripe (slot `store.checkout`, the store spec's section 4): one Checkout Session for the whole
// order, made on the club's account, with the portal's reference as `client_reference_id`, a line for each Price and
// quantity, and the family's order page as where Stripe sends them back, paid or not. Stripe's hosted page takes the
// card: no card data ever reaches the portal. Stripe is told the reference, the lines and the students' first names
// ("For"), never a family's name or an email: the family types its own there. The Session's subtotal must be the
// order's total, or it is closed again at once and the checkout refused, so a family never pays a price it wasn't shown.
import "server-only";
import type { StoreCheckoutAnswer, StoreCheckoutOrder } from "@/plugins/types";
import { int, str, stripeCall, StripeError, STRIPE_ID } from "./api";
import { stripeKey } from "./keys";

/** How long the payment page can be used, unless the core says (`holdMs`): a little under Stripe's limit of a day, so it closes before the core's day is up. Stripe takes 30 minutes at least. */
const PAGE_MS = 23 * 3_600_000;
const SORRY = "Stripe couldn't open a payment page just now. Your bag is as it was: try again in a few minutes.";
const PRICES_MOVED = "Stripe's prices have changed since this page was drawn. Your bag is as it was: try again in a few minutes.";

/**
 * The hosted page's address as Stripe answered it, over its own API: https with no credentials in it. Its host is
 * checkout.stripe.com, or the club's own custom domain for Checkout if it set one up at Stripe.
 */
const isStripePage = (url: string | null): url is string => {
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
  // Whom it is for, for a family's order; a buyer's in the public shop names nobody.
  const forNames = [...new Set(order.lines.flatMap((l) => (l.forName === null ? [] : [l.forName])))].join(", ").slice(0, 450);
  let key: string;
  try { key = (await stripeKey()).key; } catch { return { ok: false, words: SORRY }; }
  let s: unknown;
  try {
    s = await stripeCall(key, "POST", "/v1/checkout/sessions", {
      idempotencyKey: `br-order-${order.reference}`,
      form: {
        mode: "payment", client_reference_id: order.reference, success_url: order.returnUrl, cancel_url: order.returnUrl, submit_type: "pay",
        expires_at: Math.floor((now + (order.holdMs ?? PAGE_MS)) / 1000),
        line_items: [...byPrice].map(([price, quantity]) => ({ price, quantity })),
        metadata: { portal_order: order.reference, ...(forNames ? { for: forNames } : {}) },
        payment_intent_data: { metadata: { portal_order: order.reference } },
      },
    });
  } catch (e) {
    return { ok: false, words: e instanceof StripeError && e.code === "refused" ? PRICES_MOVED : SORRY };
  }
  const id = str(s, "id"), url = str(s, "url");
  if (!id || !STRIPE_ID.session.test(id)) return { ok: false, words: SORRY };
  const right = str(s, "client_reference_id") === order.reference && str(s, "currency") === "usd" && int(s, "amount_subtotal") === order.totalCents
    && str(s, "status") === "open" && isStripePage(url);
  if (!right) {
    // Never left open to be paid: a page that isn't the order's is closed at once.
    await stripeCall(key, "POST", `/v1/checkout/sessions/${id}/expire`).catch(() => {});
    return { ok: false, words: int(s, "amount_subtotal") !== order.totalCents ? PRICES_MOVED : SORRY };
  }
  return { ok: true, url, providerRef: id };
}
