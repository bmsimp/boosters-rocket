// Whose address Stripe Tax goes by, for an order to ship (docs/superpowers/specs/2026-12-22-store-shipping-design.md,
// section 6): a customer made at Stripe for that one order, with the parcel's name and address and nothing else, which
// its Session is given. Stripe then works the tax out by where the parcel goes; with no such customer it would go by the
// card's address. Made only for a shipped order, and only while the club's choice of Stripe Tax is on: any other
// time Stripe is told no address. Deleted again when the order gets no payment page. An error keeps a word of ours and
// never the address. Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts): a family's checkout
// makes it.
import "server-only";
import type { StoreCheckoutOrder } from "@/plugins/types";
import { str, stripeCall, STRIPE_ID } from "./api";

/** The customer's id. Throws a StripeError when Stripe makes none: an address it can't place is refused here (`validate_location`), not on the Session. */
export async function makeParcelCustomer(key: string, reference: string, to: NonNullable<StoreCheckoutOrder["shipTo"]>): Promise<string | null> {
  const c = await stripeCall(key, "POST", "/v1/customers", {
    idempotencyKey: `br-customer-${reference}`,
    form: {
      shipping: { name: to.name, address: { line1: to.line1, line2: to.line2 || null, city: to.city, state: to.state, postal_code: to.zip, country: "US" } },
      tax: { validate_location: "immediately" }, metadata: { portal_order: reference },
    },
  });
  const id = str(c, "id");
  return id && STRIPE_ID.customer.test(id) ? id : null;
}

/** Deletes it, best effort: its order has no page, so nothing needs the address there. */
export async function deleteParcelCustomer(key: string, id: string | null): Promise<void> {
  if (id) await stripeCall(key, "DELETE", `/v1/customers/${id}`).catch(() => {});
}
