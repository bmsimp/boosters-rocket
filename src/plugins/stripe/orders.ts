// Where the Stripe store's orders stand (slot `store.orders`, the store spec's section 4), read back from Stripe by
// their Checkout Session ids, never taken from a notice: paid when the Session is complete and paid (its total, in US
// dollars, with the sales tax Stripe says is in it), refunded when its charge was refunded in full, expired when the Session expired, otherwise open (a payment
// still clearing is open). `cancel` expires an unpaid Session so its page can no longer be paid. Read by the webhook
// route, the worker and a family's Check again; it answers nothing about a family.
import "server-only";
import type { StoreOrderStanding } from "@/plugins/types";
import { field, int, str, stripeCall, StripeError, STRIPE_ID } from "./api";
import { stripeKey } from "./keys";

/** Sessions read at once. */
const AT_ONCE = 5;

/** A payment that has failed for good: the family's bank debit refused, or the payment cancelled. */
const FAILED = new Set(["requires_payment_method", "canceled"]);

/**
 * The sales tax in what a Session took (the store sales tax spec, section 5): Stripe's own `amount_tax`, in cents. Null,
 * not known, for anything but a whole amount in US dollars, or when Stripe was asked for tax and hadn't worked it out;
 * never 0 for those, and never worked out here.
 */
function taxOf(s: unknown): number | null {
  const tax = str(s, "currency") === "usd" ? int(field(s, "total_details"), "amount_tax") : null;
  if (tax === null || tax < 0) return null;
  const auto = field(s, "automatic_tax");
  return field(auto, "enabled") === true && str(auto, "status") !== "complete" ? null : tax;
}

/**
 * What one Session says, read with its payment expanded. Complete and paid (or needing no payment) is paid, at its
 * total in dollars; a charge refunded in full is refunded. Complete but unpaid is a payment still clearing (a bank
 * debit), open, unless its payment has failed for good: then it is given up, as an expired one is, so the order's
 * stock goes back rather than staying held by a payment that will never come.
 */
export function standingOf(s: unknown): StoreOrderStanding {
  const status = str(s, "status"), paid = str(s, "payment_status");
  const pi = field(s, "payment_intent");
  if (status === "expired") return { state: "expired", paidCents: null };
  if (status === "complete" && paid === "unpaid") return FAILED.has(str(pi, "status") ?? "") ? { state: "expired", paidCents: null } : { state: "open", paidCents: null };
  if (status !== "complete" || (paid !== "paid" && paid !== "no_payment_required")) return { state: "open", paidCents: null };
  // A total in another currency is never taken for dollars: it reads as nothing paid, so the order is never marked paid.
  const cents = str(s, "currency") === "usd" ? int(s, "amount_total") : 0;
  const refunded = field(field(pi, "latest_charge"), "refunded") === true;
  return { state: refunded ? "refunded" : "paid", paidCents: cents, taxCents: taxOf(s) };
}

/**
 * Where these Sessions stand. With Stripe not connected it answers nothing, as Square does: a paid order still to be sent
 * is asked about however old it is, and Disconnect doesn't wait for it. A key Stripe refuses, or one that can't be
 * opened, throws, so Health says so.
 */
export async function stripeStates(refs: readonly string[]): Promise<Map<string, StoreOrderStanding>> {
  const out = new Map<string, StoreOrderStanding>();
  const ids = refs.filter((r) => STRIPE_ID.session.test(r));
  if (ids.length === 0) return out;
  let key: string;
  try { key = (await stripeKey()).key; } catch (e) { if (e instanceof StripeError && e.code === "not_connected") return out; throw e; }
  for (let i = 0; i < ids.length; i += AT_ONCE) {
    await Promise.all(ids.slice(i, i + AT_ONCE).map(async (id) => {
      let s: unknown;
      try {
        s = await stripeCall(key, "GET", `/v1/checkout/sessions/${id}`, { query: { expand: ["payment_intent.latest_charge"] } });
      } catch (e) {
        if (e instanceof StripeError && e.code === "not_found") return;
        throw e;
      }
      if (str(s, "id") !== id) return;
      out.set(id, standingOf(s));
    }));
  }
  return out;
}

/**
 * Closes an unpaid Session's page: true only once Stripe says it can no longer be paid (expired, or complete with its
 * payment failed for good). A paid one, or one whose payment is still clearing, is never closed.
 */
export async function cancelStripe(ref: string): Promise<boolean> {
  if (!STRIPE_ID.session.test(ref)) return false;
  const { key } = await stripeKey();
  try {
    const s = await stripeCall(key, "POST", `/v1/checkout/sessions/${ref}/expire`);
    if (str(s, "status") === "expired") return true;
  } catch {
    // Already expired, or complete: read it to know which.
  }
  try {
    const s = await stripeCall(key, "GET", `/v1/checkout/sessions/${ref}`, { query: { expand: ["payment_intent.latest_charge"] } });
    return standingOf(s).state === "expired";
  } catch {
    return false;
  }
}
