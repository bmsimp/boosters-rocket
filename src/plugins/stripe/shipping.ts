// Charging a store order's shipping on Stripe (docs/superpowers/specs/2026-12-22-store-shipping-design.md, section 6):
// one shipping option on the order's Checkout Session, a fixed amount named "Shipping", and the check that what Stripe
// made has exactly that. Stripe is told the amount and the word alone here, and never to ask for an
// address; the parcel's own goes there only to work out sales tax (./customer.ts). The items and the shipping are checked apart, so neither can hide the other. Parent code, as ./checkout.ts is.
import type { StoreCheckoutOrder } from "@/plugins/types";
import { field, int } from "./api";

type Priced = Pick<StoreCheckoutOrder, "totalCents" | "shipCents" | "discount">;

/** What Stripe is told of an order's shipping: nothing for an order to pick up, nor for one whose shipping is free. */
export function shippingFields({ shipCents }: Pick<Priced, "shipCents">) {
  if (!shipCents) return {};
  // The tax code is Stripe's own for shipping. It and the tax behavior do nothing until Stripe Tax is on.
  return { shipping_options: [{ shipping_rate_data: { type: "fixed_amount", display_name: "Shipping", fixed_amount: { amount: shipCents, currency: "usd" },
    tax_code: "txcd_92010001", tax_behavior: "exclusive" } }] };
}

/**
 * What the Session's `amount_subtotal` must be: the items alone, before a discount code's money comes off. Stripe's reference says "all items before discounts or
 * taxes" and no more, so that shipping is left out of it is for a test-mode order to show. If it isn't, this and the
 * stub change; never take either figure, or a price that moved by the shipping amount would pass.
 */
export const subtotalDue = ({ totalCents, shipCents, discount }: Priced): number => totalCents - (shipCents ?? 0) + (discount?.cents ?? 0);

/** Whether the Session Stripe made charges the order's shipping: one option, at the portal's amount. An order with none to charge is as it was. */
export function shippingAsAsked(session: unknown, { shipCents }: Pick<Priced, "shipCents">): boolean {
  if (!shipCents) return true;
  const options = field(session, "shipping_options");
  return Array.isArray(options) && options.length === 1 && int(options[0], "shipping_amount") === shipCents;
}
