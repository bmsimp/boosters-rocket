// Paying dues on Stripe (slots `dues.checkout` and `dues.payments`, docs/superpowers/specs/2026-12-21-online-dues-payment-design.md,
// section 4): one Checkout Session for the whole payment, a line for each due and one for the online fee, each with its
// name and amount given at the time, so no Product or Price of the club's is used. Stripe is told the payment's
// reference, titles, first names and amounts: never a family's name, id or email. The Session carries the portal's dues
// mark (`portal_dues`), and only one that does is ever read here, so a store order's Session (./checkout.ts) is never
// taken for dues, nor dues for an order. The store's own reading (./orders.ts) calls a clearing bank payment open and
// knows no part refund, so dues have their own. What Stripe's documentation doesn't settle is listed in
// docs/runbooks/before-the-first-family.md, part 9. Parent code (PARENT_CODE_ELSEWHERE in
// tests/integration/page-guards.test.ts): it reads no family's data and answers nothing about one.
import "server-only";
import { FEE_WORDS } from "@/lib/dues/rules";
import type { DuesCheckout, DuesCheckoutAnswer, DuesPaymentStanding } from "@/plugins/types";
import { field, int, str, stripeCall, StripeError, STRIPE_ID } from "./api";
import { isStripePage, PAGE_MS } from "./checkout";
import { stripeKey } from "./keys";

/** Which ways to pay Stripe's page offers: none named, so the club's own Stripe settings decide. Cards only is `{ payment_method_types: ["card"] }`. */
const WAYS_TO_PAY: { payment_method_types?: readonly string[] } = {};
/** Stripe's least charge in US dollars, and the most lines one Session holds. */
const LEAST_CENTS = 50, MOST_LINES = 100;
/** Sessions read at once. */
const AT_ONCE = 5;
/** A payment that has failed for good: the family's bank payment refused, or the payment cancelled. */
const FAILED = new Set(["requires_payment_method", "canceled"]);

const no = (words: string): DuesCheckoutAnswer => ({ ok: false, words });
const SORRY = no("Stripe couldn't open a payment page just now. Try again in a few minutes.");
/** The reference of the dues payment a Session was made for; null for any other Session. */
const markOf = (s: unknown) => str(field(s, "metadata"), "portal_dues");

export async function beginStripeDues(p: DuesCheckout, now = Date.now()): Promise<DuesCheckoutAnswer> {
  const lines = [...p.lines, ...(p.feeCents > 0 ? [{ title: FEE_WORDS, cents: p.feeCents }] : [])];
  if (p.lines.length === 0 || lines.some((l) => !Number.isInteger(l.cents) || l.cents < 1) || lines.reduce((n, l) => n + l.cents, 0) !== p.totalCents) return SORRY;
  if (p.totalCents < LEAST_CENTS) return no("Stripe can't take less than $0.50. Please pay the club directly.");
  if (lines.length > MOST_LINES) return no("Stripe can't take that many at once. Please pay the club directly.");
  let key: string, s: unknown;
  try {
    key = (await stripeKey()).key;
    s = await stripeCall(key, "POST", "/v1/checkout/sessions", {
      idempotencyKey: `br-dues-${p.reference}`,
      form: {
        mode: "payment", client_reference_id: p.reference, success_url: p.returnUrl, cancel_url: p.returnUrl, submit_type: "pay", ...WAYS_TO_PAY,
        expires_at: Math.floor((now + PAGE_MS) / 1000),
        line_items: lines.map((l) => ({ quantity: 1, price_data: { currency: "usd", unit_amount: l.cents, product_data: { name: l.title } } })),
        metadata: { portal_dues: p.reference },
        payment_intent_data: { metadata: { portal_dues: p.reference } },
      },
    });
  } catch {
    return SORRY;
  }
  const id = str(s, "id"), url = str(s, "url");
  if (!id || !STRIPE_ID.session.test(id)) return SORRY;
  const right = str(s, "client_reference_id") === p.reference && markOf(s) === p.reference && str(s, "currency") === "usd"
    && int(s, "amount_subtotal") === p.totalCents && int(s, "amount_total") === p.totalCents && str(s, "status") === "open";
  if (right && isStripePage(url)) return { ok: true, url, providerRef: id };
  // Never left open to be paid: a page that isn't this payment's is closed at once, and its address is given to nobody.
  await stripeCall(key, "POST", `/v1/checkout/sessions/${id}/expire`).catch(() => {});
  return SORRY;
}

/**
 * What one Session says of its payment, read with the payment and its charge expanded; null when it isn't a dues
 * payment's, or Stripe's answer lacks what it takes to say, so it is read again later. Complete but unpaid is a bank
 * payment on its way, unless the payment has failed for good. A total in another currency is never dollars: it reads as
 * nothing taken, which the core never marks paid.
 */
export function duesStandingOf(s: unknown): DuesPaymentStanding | null {
  if (markOf(s) === null) return null;
  const status = str(s, "status"), pay = str(s, "payment_status"), pi = field(s, "payment_intent");
  if (status === "open") return { state: "open" };
  if (status === "expired") return { state: "expired" };
  if (status !== "complete") return null;
  if (pay === "unpaid") return { state: FAILED.has(str(pi, "status") ?? "") ? "expired" : "clearing" };
  if (pay !== "paid") return null;
  const charge = field(pi, "latest_charge"), total = int(s, "amount_total"), back = int(charge, "amount_refunded"), currency = str(s, "currency");
  if (total === null || back === null || currency === null) return null;
  const dollars = currency === "usd";
  return { state: field(charge, "refunded") === true ? "refunded" : "paid", takenCents: dollars ? total : 0, refundedCents: dollars ? back : 0 };
}

const read = (key: string, id: string) => stripeCall(key, "GET", `/v1/checkout/sessions/${id}`, { query: { expand: ["payment_intent.latest_charge"] } });

export async function stripeDuesStates(refs: readonly string[]): Promise<Map<string, DuesPaymentStanding>> {
  const out = new Map<string, DuesPaymentStanding>();
  const ids = refs.filter((r) => STRIPE_ID.session.test(r));
  if (ids.length === 0) return out;
  const { key } = await stripeKey();
  for (let i = 0; i < ids.length; i += AT_ONCE) {
    await Promise.all(ids.slice(i, i + AT_ONCE).map(async (id) => {
      let s: unknown;
      try {
        s = await read(key, id);
      } catch (e) {
        if (e instanceof StripeError && e.code === "not_found") return;
        throw e;
      }
      const standing = str(s, "id") === id ? duesStandingOf(s) : null;
      if (standing) out.set(id, standing);
    }));
  }
  return out;
}

/**
 * Closes a dues payment's page: true only once Stripe says it can't be paid any more (expired, or its bank payment
 * failed for good). One that is paid, or on its way, is never closed, and a Session that isn't a dues payment's is left alone.
 */
export async function cancelStripeDues(ref: string): Promise<boolean> {
  if (!STRIPE_ID.session.test(ref)) return false;
  try {
    const { key } = await stripeKey();
    const before = duesStandingOf(await read(key, ref));
    if (before?.state !== "open") return before?.state === "expired";
    // Paid in this very moment, Stripe refuses to expire it: read again to know which.
    await stripeCall(key, "POST", `/v1/checkout/sessions/${ref}/expire`).catch(() => {});
    return duesStandingOf(await read(key, ref))?.state === "expired";
  } catch {
    return false;
  }
}
