// Where the Stripe store's orders stand (slot `store.orders`, the store spec's section 4), read back from Stripe by
// their Checkout Session ids, never taken from a notice: paid when the Session is complete and paid (its total, in US
// dollars), refunded when its charge was refunded in full, expired when the Session expired, otherwise open (a payment
// still clearing is open). `cancel` expires an unpaid Session so its page can no longer be paid. Read by the webhook
// route, the worker and a family's Check again; it answers nothing about a family.
import "server-only";
import type { StoreOrderStanding } from "@/plugins/types";
import { field, int, str, stripeCall, StripeError, STRIPE_ID } from "./api";
import { stripeKey } from "./connection";

/** Sessions read at once. */
const AT_ONCE = 5;

/** What one Session says, or null for one Stripe doesn't know on this account. */
export function standingOf(s: unknown): StoreOrderStanding | null {
  const status = str(s, "status"), paid = str(s, "payment_status");
  if (status === "expired") return { state: "expired", paidCents: null };
  if (status !== "complete" || paid !== "paid") return { state: "open", paidCents: null };
  // A total in another currency is never taken for dollars: it reads as nothing paid, so the order is never marked paid.
  const cents = str(s, "currency") === "usd" ? int(s, "amount_total") : 0;
  const charge = field(field(s, "payment_intent"), "latest_charge");
  const refunded = field(charge, "refunded") === true;
  return { state: refunded ? "refunded" : "paid", paidCents: cents };
}

export async function stripeStates(refs: readonly string[]): Promise<Map<string, StoreOrderStanding>> {
  const out = new Map<string, StoreOrderStanding>();
  const ids = refs.filter((r) => STRIPE_ID.session.test(r));
  if (ids.length === 0) return out;
  const { key } = await stripeKey();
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
      const standing = standingOf(s);
      if (standing) out.set(id, standing);
    }));
  }
  return out;
}

/** Closes an unpaid Session's page: true only once Stripe says it is expired. A paid or completed one is never closed. */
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
    const s = await stripeCall(key, "GET", `/v1/checkout/sessions/${ref}`);
    return str(s, "status") === "expired";
  } catch {
    return false;
  }
}
