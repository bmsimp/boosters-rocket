// A discount code's money off, on Stripe (docs/superpowers/specs/2026-12-22-store-discount-codes-design.md, section 6):
// one coupon made for one order alone, for its cents, used once at most, named with the code's word (what the family
// reads on Stripe's page) and tied to the products the code is for. Stripe is told the word, the products and the cents:
// never the code's id, its rules or whose order it is. Deleted once the order is over; one left behind can take money
// off nothing but that order's own page. Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts):
// a family's checkout makes it.
import "server-only";
import type { StoreCheckoutOrder } from "@/plugins/types";
import { field, int, str, stripeCall, StripeError, STRIPE_ID } from "./api";
import { stripeKey } from "./keys";

/** The coupon's id, made from the order's reference (a uuid), so it can be found again to delete; null for anything else. */
const couponId = (reference: string): string | null => (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(reference) ? `br-order-${reference}` : null);

/** The order's coupon, ready for its Session: its id, or null for an order with no code. Not ok: no coupon, so no Session. */
export type OrderCoupon = { ok: true; id: string | null } | { ok: false; because?: "key_cannot_make_discounts" };

export async function makeOrderCoupon(key: string, order: Pick<StoreCheckoutOrder, "reference" | "lines" | "discount">): Promise<OrderCoupon> {
  const d = order.discount;
  if (!d) return { ok: true, id: null };
  const id = couponId(order.reference);
  // For every line: tied to nothing, so it comes off the whole page. For some: tied to their products.
  const products = d.on.length === order.lines.length ? null : [...new Set(d.on.map((o) => o.itemSourceId ?? ""))];
  if (!id || products?.length === 0 || products?.some((p) => !STRIPE_ID.product.test(p))) return { ok: false };
  try {
    const c = await stripeCall(key, "POST", "/v1/coupons", {
      idempotencyKey: `br-coupon-${order.reference}`,
      form: { id, amount_off: d.cents, currency: "usd", duration: "once", max_redemptions: 1, name: d.words.slice(0, 40), ...(products ? { applies_to: { products } } : {}) },
    });
    return str(c, "id") === id ? { ok: true, id } : { ok: false };
  } catch (e) {
    return e instanceof StripeError && e.code === "permission" ? { ok: false, because: "key_cannot_make_discounts" } : { ok: false };
  }
}

/** The cents Stripe says came off a Session: 0 when it says nothing of any, null for anything that isn't a whole amount. */
export function cameOff(session: unknown): number | null {
  const total = field(session, "total_details");
  return total === undefined || total === null ? 0 : int(total, "amount_discount");
}

/** Deletes an order's coupon. A payment already made with it keeps its discount. Throws when Stripe doesn't. */
export async function deleteOrderCoupon(reference: string): Promise<void> {
  const id = couponId(reference);
  if (id) await stripeCall((await stripeKey()).key, "DELETE", `/v1/coupons/${id}`);
}
