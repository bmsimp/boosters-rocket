// The `store.orders` slot for Square (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 4): where each
// of the portal's orders stands at Square, read back from Square itself, and closing an unpaid one's payment link. Only
// an order the portal made is ever asked about: its Square order id must be in `square_payment_link`, made at the
// seller connected now, and the order Square answers must be at that location with the portal's reference. Paid is
// what Square's payments say, completed, in US dollars, never a notice's word. Worker and webhook code only.
import "server-only";
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { squarePaymentLink } from "@/lib/db/schema";
import type { StoreOrderStanding } from "@/plugins/types";
import { field, list, squareCall, SquareError, squareId, usdCents } from "./api";
import { markSquareFailure, squareSession, type SquareSession } from "./connection";

/** A link made for a store order: one made for a dues payment is ./dues.ts's, and never answered for here. */
type Link = typeof squarePaymentLink.$inferSelect & { orderId: string };

async function linksOf(refs: readonly string[], s: SquareSession): Promise<Map<string, Link>> {
  const ids = refs.filter((r) => squareId(r) !== null);
  if (ids.length === 0) return new Map();
  const rows = await db.select().from(squarePaymentLink).where(inArray(squarePaymentLink.squareOrderId, ids));
  return new Map(rows.filter((r): r is Link => r.orderId !== null && r.merchantId === s.merchantId && r.locationId === s.locationId).map((r) => [r.squareOrderId, r]));
}

/** Square's order, if it is the one this link made: at its location, with the portal's reference. */
const ours = (o: unknown, link: Link) => field(o, "id") === link.squareOrderId && field(o, "location_id") === link.locationId && field(o, "reference_id") === link.orderId.slice(0, 40);

/** What the payments behind an order's tenders say: the amount completed, and how much of it was refunded. */
async function paymentsOf(s: SquareSession, order: unknown): Promise<{ paid: number; refunded: number; pending: boolean }> {
  let paid = 0, refunded = 0, pending = false;
  for (const t of list(field(order, "tenders")).slice(0, 20)) {
    const id = squareId(field(t, "payment_id"));
    if (!id) continue;
    const p = field(await squareCall({ environment: s.environment, token: s.token, verb: "GET", path: `/v2/payments/${encodeURIComponent(id)}` }), "payment");
    if (field(p, "order_id") !== field(order, "id") || field(p, "location_id") !== field(order, "location_id")) continue;
    const status = field(p, "status");
    if (status === "APPROVED" || status === "PENDING") { pending = true; continue; }
    if (status !== "COMPLETED") continue;
    paid += usdCents(field(p, "amount_money")) ?? 0;
    refunded += usdCents(field(p, "refunded_money")) ?? 0;
  }
  return { paid, refunded, pending };
}

/**
 * One order's standing, from what Square says of it and its payments. The sales tax is the order's own `total_tax_money`,
 * null (not known) when Square gives no whole amount in US dollars: never 0 for that, and never worked out here.
 */
export function standingOf(order: unknown, pay: { paid: number; refunded: number; pending: boolean }): StoreOrderStanding {
  if (pay.paid > 0) return { state: pay.refunded >= pay.paid ? "refunded" : "paid", paidCents: pay.paid, taxCents: usdCents(field(order, "total_tax_money")) };
  if (field(order, "state") === "CANCELED" && !pay.pending) return { state: "expired", paidCents: null };
  return { state: "open", paidCents: null };
}

export async function squareOrderStates(providerRefs: readonly string[]): Promise<Map<string, StoreOrderStanding>> {
  const out = new Map<string, StoreOrderStanding>();
  let s: SquareSession;
  try { s = await squareSession(); } catch (e) { if (e instanceof SquareError && e.code === "not_connected") return out; throw e; }
  const links = await linksOf(providerRefs, s);
  const ids = [...links.keys()];
  try {
    for (let i = 0; i < ids.length; i += 100) {
      const body = await squareCall({ environment: s.environment, token: s.token, verb: "POST", path: "/v2/orders/batch-retrieve", body: { location_id: s.locationId, order_ids: ids.slice(i, i + 100) } });
      for (const o of list(field(body, "orders"))) {
        const link = links.get(String(field(o, "id")));
        if (!link || !ours(o, link)) continue;
        out.set(link.squareOrderId, standingOf(o, await paymentsOf(s, o)));
      }
    }
  } catch (e) {
    if (e instanceof SquareError) await markSquareFailure(`orders_${e.code}`);
    throw e;
  }
  return out;
}

/**
 * Closes an unpaid order's payment link, so it can no longer be paid: true only when Square says it cancelled this
 * order. An order with any payment on it, finished or not, is never closed here. A link already gone is closed when its
 * order reads cancelled with nothing paid. Never throws.
 */
export async function cancelSquareOrder(providerRef: string): Promise<boolean> {
  try {
    const s = await squareSession();
    const link = (await linksOf([providerRef], s)).get(providerRef);
    if (!link) return false;
    const read = async () => {
      const body = await squareCall({ environment: s.environment, token: s.token, verb: "POST", path: "/v2/orders/batch-retrieve", body: { location_id: s.locationId, order_ids: [link.squareOrderId] } });
      return list(field(body, "orders")).find((o) => ours(o, link)) ?? null;
    };
    const before = await read();
    if (!before || list(field(before, "tenders")).length > 0) return false;
    try {
      await squareCall({ environment: s.environment, token: s.token, verb: "DELETE", path: `/v2/online-checkout/payment-links/${encodeURIComponent(link.paymentLinkId)}` });
    } catch (e) {
      if (!(e instanceof SquareError && e.code === "not_found")) return false;
    }
    // Read again, whatever the delete said: a payment made in between keeps it open, and the core reads it paid.
    const after = await read();
    return Boolean(after && field(after, "state") === "CANCELED" && list(field(after, "tenders")).length === 0);
  } catch {
    return false;
  }
}
