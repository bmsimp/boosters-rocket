// The dues slots for Square (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 4, slice D3): one
// payment link for everything a family ticked, and where each payment stands, read back from Square itself.
//
// Square is told the payment's id, a title with a first name and an amount for each line, the club's fee as a line of its
// own, and the way back: no family name, no email, no id of a family or a student. Nothing is added to the club's Square
// items. The link asks for nothing that could change the total (tax, tip, coupon, reward, shipping), and the order Square
// made is checked against the portal's own amounts before anyone is sent to its page.
//
// Only an order the portal made for a dues payment is ever asked about: its row in `square_payment_link` names the
// payment, and it was made at the seller and location connected now. The store's orders are ./orders.ts's; neither
// answers for the other's. Reached only through the plugin's slots: it reads any family's payment by Square's id
// (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import "server-only";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { duesPayment, squarePaymentLink } from "@/lib/db/schema";
import { FEE_WORDS } from "@/lib/dues/rules";
import type { DuesCheckout, DuesCheckoutAnswer, DuesPaymentStanding } from "@/plugins/types";
import { field, list, squareCall, SquareError, squareId, usdCents } from "./api";
import { deleteLink, squarePayPage } from "./checkout";
import { markSquareFailure, markUnreadDues, squareSession, type SquareSession } from "./connection";

const NOT_NOW = "Square isn't taking payments just now. Try again in a few minutes.";
const NOT_CONNECTED = "You can't pay online right now. Please pay the club directly.";
/** Square's own limits on a line's name and an order's reference. */
const NAME_MAX = 512, REFERENCE_MAX = 40;

type Line = { name: string; cents: number };

/**
 * The lines of Square's page, one for each due and one for the fee. The one place that says so: if Square's sandbox
 * refuses several named amounts, this answers one titled "Dues" instead, and the portal keeps the lines (the spec, section 4).
 */
const pageLines = (p: DuesCheckout): Line[] => [
  ...p.lines.map((l) => ({ name: l.title.slice(0, NAME_MAX), cents: l.cents })),
  ...(p.feeCents > 0 ? [{ name: FEE_WORDS, cents: p.feeCents }] : []),
];

export async function beginSquareDues(payment: DuesCheckout): Promise<DuesCheckoutAnswer> {
  const lines = pageLines(payment);
  if (payment.lines.length === 0 || lines.some((l) => !Number.isSafeInteger(l.cents) || l.cents <= 0) || lines.reduce((n, l) => n + l.cents, 0) !== payment.totalCents) return { ok: false, words: NOT_NOW };
  let s: SquareSession;
  try { s = await squareSession(); } catch (e) { return { ok: false, words: e instanceof SquareError && e.code === "not_connected" ? NOT_CONNECTED : NOT_NOW }; }
  let body: unknown;
  try {
    body = await squareCall({ environment: s.environment, token: s.token, verb: "POST", path: "/v2/online-checkout/payment-links", body: {
      // The payment's own id: a retry of the same payment can never make a second page.
      idempotency_key: `br-dues-${payment.reference}`,
      order: {
        location_id: s.locationId, reference_id: payment.reference.slice(0, REFERENCE_MAX),
        line_items: lines.map((l) => ({ name: l.name, quantity: "1", base_price_money: { amount: l.cents, currency: "USD" } })),
        // Said, not left out: Square's documentation doesn't give the default.
        pricing_options: { auto_apply_taxes: false, auto_apply_discounts: false },
      },
      // Bank transfers are on unless a link turns them off, and one that fails days later has no rule in the core yet.
      checkout_options: { redirect_url: payment.returnUrl, ask_for_shipping_address: false, allow_tipping: false, enable_coupon: false, enable_loyalty: false, accepted_payment_methods: { bank_account: false } },
    } });
  } catch (e) {
    if (e instanceof SquareError) await markSquareFailure(`dues_${e.code}`);
    return { ok: false, words: NOT_NOW };
  }
  const link = field(body, "payment_link");
  const linkId = squareId(field(link, "id")), orderId = squareId(field(link, "order_id")), page = squarePayPage(field(link, "url"));
  const made = list(field(field(body, "related_resources"), "orders")).find((o) => field(o, "id") === orderId);
  if (!linkId || !orderId || !page || !madeAsAsked(made, payment, lines, s) || !(await kept({ orderId, linkId, paymentId: payment.reference, s }))) {
    // Never used, so closed at Square: nothing can be paid on a page the portal wouldn't read back.
    if (linkId) await deleteLink(s, linkId);
    return { ok: false, words: NOT_NOW };
  }
  return { ok: true, url: page, providerRef: orderId };
}

/** Whether Square's order is the one asked for: at this location, with this reference, each line's amount, and the portal's own total. */
function madeAsAsked(made: unknown, payment: DuesCheckout, lines: readonly Line[], s: { locationId: string }): boolean {
  const got = list(field(made, "line_items"));
  return field(made, "location_id") === s.locationId && field(made, "reference_id") === payment.reference.slice(0, REFERENCE_MAX)
    && got.length === lines.length && lines.every((l, i) => field(got[i], "quantity") === "1" && usdCents(field(got[i], "base_price_money")) === l.cents)
    && usdCents(field(made, "total_money")) === payment.totalCents;
}

/** Keeps the link, so the payment can be read back. True too for the same link kept by an earlier try of the same payment. */
async function kept(o: { orderId: string; linkId: string; paymentId: string; s: SquareSession }): Promise<boolean> {
  try {
    await db.insert(squarePaymentLink).values({ squareOrderId: o.orderId, paymentLinkId: o.linkId, duesPaymentId: o.paymentId, merchantId: o.s.merchantId, locationId: o.s.locationId }).onConflictDoNothing();
    const [r] = await db.select().from(squarePaymentLink).where(eq(squarePaymentLink.squareOrderId, o.orderId));
    return r?.duesPaymentId === o.paymentId && r.paymentLinkId === o.linkId;
  } catch {
    return false;
  }
}

/** A link made for a dues payment: one made for a store order is never answered for here. */
type Link = typeof squarePaymentLink.$inferSelect & { duesPaymentId: string; totalCents: number; takenCents: number | null };

async function linksOf(refs: readonly string[], s: SquareSession): Promise<Map<string, Link>> {
  const ids = refs.filter((r) => squareId(r) !== null);
  if (ids.length === 0) return new Map();
  const rows = await db.select({ link: squarePaymentLink, paymentId: duesPayment.id, totalCents: duesPayment.totalCents, takenCents: duesPayment.takenCents }).from(squarePaymentLink)
    .innerJoin(duesPayment, eq(duesPayment.id, squarePaymentLink.duesPaymentId)).where(inArray(squarePaymentLink.squareOrderId, ids));
  return new Map(rows.filter((r) => r.link.merchantId === s.merchantId && r.link.locationId === s.locationId)
    .map((r) => [r.link.squareOrderId, { ...r.link, duesPaymentId: r.paymentId, totalCents: r.totalCents, takenCents: r.takenCents }]));
}

/** Square's orders for these links, each only if it is the one its link made: at its location, with the portal's reference. */
async function readOrders(s: SquareSession, links: readonly Link[]): Promise<{ link: Link; order: unknown }[]> {
  const body = await squareCall({ environment: s.environment, token: s.token, verb: "POST", path: "/v2/orders/batch-retrieve", body: { location_id: s.locationId, order_ids: links.map((l) => l.squareOrderId) } });
  const orders = list(field(body, "orders"));
  return links.flatMap((link) => {
    const order = orders.find((o) => field(o, "id") === link.squareOrderId && field(o, "location_id") === link.locationId && field(o, "reference_id") === link.duesPaymentId.slice(0, REFERENCE_MAX));
    return order ? [{ link, order }] : [];
  });
}

/** What the payments behind an order came to. `held`: one that isn't finished either way; `bank`: a bank transfer on its way; `count`: how many were completed; `whole`: how many cover the portal's total alone. */
type Paid = { taken: number; refunded: number; count: number; whole: number; completed: boolean; held: boolean; bank: boolean };

/**
 * Reads each payment behind an order's tenders. Null when Square's answer can't be understood (a tender with no payment or one Square doesn't find or refuses to give,
 * another order's payment, an amount not in whole US cents, a status Square hasn't documented): never taken as unpaid.
 */
async function paymentsOf(s: SquareSession, order: unknown, link: Link): Promise<Paid | null> {
  const sum: Paid = { taken: 0, refunded: 0, count: 0, whole: 0, completed: false, held: false, bank: false };
  for (const t of list(field(order, "tenders"))) {
    // A tender's own id is its payment's id too, by Square's documentation, for one that leaves `payment_id` out.
    const id = squareId(field(t, "payment_id")) ?? squareId(field(t, "id"));
    if (!id) return null;
    let p: unknown;
    try {
      p = field(await squareCall({ environment: s.environment, token: s.token, verb: "GET", path: `/v2/payments/${encodeURIComponent(id)}` }), "payment");
    } catch (e) {
      // One payment Square won't give must not keep every other family's from being read. Anything else is asked again.
      if (e instanceof SquareError && (e.code === "not_found" || e.code === "refused")) return null;
      throw e;
    }
    if (field(p, "order_id") !== field(order, "id") || field(p, "location_id") !== field(order, "location_id")) return null;
    const status = field(p, "status");
    if (status === "FAILED" || status === "CANCELED") continue;
    if (status === "APPROVED" || status === "PENDING") {
      sum.held = true;
      if (status === "PENDING" && field(p, "source_type") === "BANK_ACCOUNT") sum.bank = true;
      continue;
    }
    if (status !== "COMPLETED") return null;
    const amount = usdCents(field(p, "amount_money")), back = field(p, "refunded_money");
    const refunded = back === undefined || back === null ? 0 : usdCents(back);
    if (amount === null || refunded === null) return null;
    sum.completed = true; sum.taken += amount; sum.refunded += refunded;
    sum.count += 1;
    if (Math.max(amount, refunded) >= link.totalCents) sum.whole += 1;
  }
  const taken = takenBefore(sum, link);
  return taken === null ? null : { ...sum, taken };
}

/**
 * What was taken in all, once some of it is refunded. Square's guide to refunds says a part refund lowers a payment's
 * `amount_money`; its reference doesn't, and neither says what becomes of the tender's. Read wrongly, half refunded would
 * look like all of it. So Square's amounts are believed only when they come to what the portal already read as taken (a
 * short payment staff refunded), or to its own total, as they stand or with the refunds added back. Null when they do
 * neither, or when more than one payment each covers the total: the portal can't say what was refunded of what. One case
 * can't be told apart: a short payment refunded before the portal ever read it, the two together its total.
 */
function takenBefore(p: Paid, link: Link): number | null {
  if (p.refunded === 0) return p.taken;
  if (p.whole > 1) return null;
  // What was read before stands for one payment alone: another may have been made since.
  return [p.count === 1 ? link.takenCents : null, link.totalCents].find((n) => n !== null && (p.taken === n || p.taken + p.refunded === n)) ?? null;
}

function standingOf(order: unknown, p: Paid): DuesPaymentStanding {
  if (p.completed && p.taken > 0) return { state: p.refunded >= p.taken ? "refunded" : "paid", takenCents: p.taken, refundedCents: p.refunded };
  if (p.bank) return { state: "clearing" };
  return field(order, "state") === "CANCELED" && !p.held && !p.completed ? { state: "expired" } : { state: "open" };
}

/** Where these payments stand. One whose answer can't be understood is left out; a call that fails throws, to be asked again. */
export async function squareDuesStates(refs: readonly string[]): Promise<Map<string, DuesPaymentStanding>> {
  const out = new Map<string, DuesPaymentStanding>();
  let s: SquareSession;
  try { s = await squareSession(); } catch (e) { if (e instanceof SquareError && e.code === "not_connected") return out; throw e; }
  const links = [...(await linksOf(refs, s)).values()];
  try {
    for (let i = 0; i < links.length; i += 100) {
      for (const { link, order } of await readOrders(s, links.slice(i, i + 100))) {
        const paid = await paymentsOf(s, order, link);
        if (paid) out.set(link.squareOrderId, standingOf(order, paid));
      }
    }
    // One left out may be money taken that the portal can't see: Health says so, until that one is read.
    await markUnreadDues(links.find((l) => !out.has(l.squareOrderId))?.squareOrderId ?? null, [...out.keys()]);
  } catch (e) {
    if (e instanceof SquareError) await markSquareFailure(`dues_${e.code}`);
    throw e;
  }
  return out;
}

/**
 * Closes an unpaid payment's link, so nothing can be paid on it: true only when Square then says its order is canceled,
 * with nothing paid or on its way. A declined card is neither, so it doesn't hold the family's dues. Never throws.
 */
export async function cancelSquareDues(ref: string): Promise<boolean> {
  try {
    const s = await squareSession();
    const link = (await linksOf([ref], s)).get(ref);
    if (!link) return false;
    const unpaid = async (): Promise<{ order: unknown } | null> => {
      const [r] = await readOrders(s, [link]);
      const p = r ? await paymentsOf(s, r.order, link) : null;
      return r && p && !p.completed && !p.held ? { order: r.order } : null;
    };
    if (!(await unpaid())) return false;
    try {
      await squareCall({ environment: s.environment, token: s.token, verb: "DELETE", path: `/v2/online-checkout/payment-links/${encodeURIComponent(link.paymentLinkId)}` });
    } catch (e) {
      if (!(e instanceof SquareError && e.code === "not_found")) return false;
    }
    // Read again, whatever the delete said: a payment made in between keeps it open, and the core reads it paid.
    const after = await unpaid();
    return after !== null && field(after.order, "state") === "CANCELED";
  } catch {
    return false;
  }
}
