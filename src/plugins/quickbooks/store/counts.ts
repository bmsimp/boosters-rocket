// QuickBooks' stock counts for the club's store (the store spec's section 9.8), the slot `store.catalog`'s `counts`.
// QuickBooks takes an Inventory item's pieces out of its count when an order's invoice is made; the portal holds the
// same pieces until the order is paid or closed. So what QuickBooks says is short of what the portal may still call
// its stock by the pieces of every order that is in both. Which orders those are is worked out so that a count can come
// out too low for a moment, never too high:
//   - added back: an order whose invoice was made before QuickBooks was asked (so its answer has them taken out), and
//     that still holds its pieces when the count is saved. Read at both times: one paid or closed in between holds
//     nothing any more, and one invoiced in between may not be in QuickBooks' answer;
//   - never one being voided, or stuck, whose pieces QuickBooks may have put back already;
//   - taken off: an order with no invoice before QuickBooks was asked and paid by the time the count is saved, whose
//     pieces QuickBooks' answer may still have.
// The caller saves the count holding its sizes' rows (src/lib/store/sync.ts, bag.ts), which a payment changes in the
// same transaction as its order (src/lib/store/apply.ts), so it can't land in between.
//
// Parent code: checkout asks QuickBooks for the counted items of one bag. What it reads of other families' orders is
// how many pieces of a size they hold together, as `held` is, and which orders, which never leave the server. It
// imports nothing staff-only (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { and, eq, gte, inArray, isNotNull, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboStoreInvoice, storeItem, storeOption, storeOrder, storeOrderLine } from "@/lib/db/schema";
import type { StoreCountsBefore } from "@/plugins/types";
import { isQboId, qboItemsById } from "@/plugins/quickbooks/connection/client";
import { QboError } from "@/plugins/quickbooks/connection/endpoints";
import { getRosterSource } from "@/plugins/quickbooks/books/source";

/** How long a checkout waits for QuickBooks' counts. */
const READ_TIMEOUT_MS = 6_000;

/** How the store's open orders stand before QuickBooks is asked: those it has invoiced, and those it hasn't. */
export async function countsBefore(): Promise<StoreCountsBefore> {
  // The time first, by the database's clock, which stamps each order: one placed after it is neither of the two.
  const [clock] = await db.execute<{ at: string }>(sql`select clock_timestamp()::text as at`);
  const open = await db.select({ id: storeOrder.id, state: qboStoreInvoice.state, invoice: qboStoreInvoice.invoiceQboId }).from(storeOrder)
    .leftJoin(qboStoreInvoice, eq(qboStoreInvoice.orderId, storeOrder.id)).where(eq(storeOrder.state, "waiting"));
  const made = open.filter((o) => o.invoice !== null);
  return { at: clock!.at, invoiced: made.filter((o) => o.state === "invoiced").map((o) => o.id), notInvoiced: open.filter((o) => o.invoice === null).map((o) => o.id) };
}

/** What to add to each size's count from QuickBooks (below 0: to take off), by its QuickBooks item. Given the transaction that holds the sizes. */
export async function countsToAdd(tx: Tx, before: StoreCountsBefore): Promise<Map<string, number>> {
  const pieces = async (where: ReturnType<typeof and>) => tx.select({ qboId: storeOption.sourceId, n: sql<number>`sum(${storeOrderLine.quantity})::int` }).from(storeOrderLine)
    .innerJoin(storeOrder, eq(storeOrder.id, storeOrderLine.orderId)).innerJoin(storeOption, eq(storeOption.id, storeOrderLine.optionId))
    .innerJoin(storeItem, eq(storeItem.id, storeOption.itemId)).leftJoin(qboStoreInvoice, eq(qboStoreInvoice.orderId, storeOrder.id))
    .where(and(eq(storeItem.source, "quickbooks"), isNotNull(storeOption.sourceId), where)).groupBy(storeOption.sourceId);
  const out = new Map<string, number>();
  if (before.invoiced.length > 0) {
    for (const r of await pieces(and(inArray(storeOrder.id, [...before.invoiced]), eq(storeOrder.state, "waiting"), eq(qboStoreInvoice.state, "invoiced")))) out.set(r.qboId!, r.n);
  }
  const placedSince = gte(storeOrder.createdAt, sql`${before.at}::timestamptz`);
  for (const r of await pieces(and(eq(storeOrder.payPlugin, "quickbooks"), inArray(storeOrder.state, ["paid", "refunded"]),
    before.notInvoiced.length > 0 ? or(inArray(storeOrder.id, [...before.notInvoiced]), placedSince) : placedSince))) out.set(r.qboId!, (out.get(r.qboId!) ?? 0) - r.n);
  return out;
}

/**
 * QuickBooks' counts of these items now, in one read of them alone: each that is active and that QuickBooks counts.
 * One left out can't be sold now. Null when QuickBooks couldn't be asked.
 */
export async function freshCounts(sourceIds: readonly string[]): Promise<Map<string, number> | null> {
  const realmId = await getRosterSource();
  const ids = [...new Set(sourceIds)].filter(isQboId);
  if (realmId === null || ids.length === 0) return null;
  try {
    const rows = await qboItemsById(ids, { realmId, failFast: true, timeoutMs: READ_TIMEOUT_MS, signal: AbortSignal.timeout(READ_TIMEOUT_MS * 1.5) });
    return new Map(rows.flatMap((r): [string, number][] => (typeof r.Id === "string" && ids.includes(r.Id) && r.Active !== false && r.Type === "Inventory" && r.TrackQtyOnHand === true
      && typeof r.QtyOnHand === "number" && Number.isFinite(r.QtyOnHand) ? [[r.Id, Math.floor(r.QtyOnHand)]] : [])));
  } catch (e) {
    if (e instanceof QboError) return null;
    throw e;
  }
}
