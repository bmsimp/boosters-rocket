// How many of a QuickBooks-counted item are left to sell (the store spec's section 9.8), the slot `store.catalog`'s
// `counts`. Read this before changing anything about stock.
//
//   left = QuickBooks' count, less every piece promised that QuickBooks may not have taken out of it.
//
// QuickBooks takes an order's pieces out when its invoice is made; the portal promises them from checkout until the
// order is paid or closed. So each order is either in QuickBooks' count already, or still to be taken off it. It is
// taken as in it only when its invoice was kept here before QuickBooks was asked, and still stands. Anything else is
// taken off while it is open, whichever of the item's size rows it was ordered on (one left behind by a group among
// them), so a count errs low:
//   - waiting, its create never sent: promised, and surely not in the count;
//   - waiting, its create perhaps sent, or its invoice kept since QuickBooks was asked: may be in it or not (`sure` false);
//   - waiting, its invoice being voided, voided or stuck: QuickBooks may have put it back (a create that may have gone
//     and was then given up is taken off until its order is closed, so the count stays low: never an oversell);
//   - waiting, its invoice missing from QuickBooks at the last check: likewise, until it is found or the order closes;
//   - paid since QuickBooks was asked, with no invoice kept before: may not be in it (`sure` false);
//   - open and not paid through QuickBooks (at the booster table, ordered before QuickBooks counted the size): no
//     invoice ever takes it out.
// A number that isn't sure is used to refuse an order, never kept: it is too low only until the order it waits on is
// written down, and a kept one would stay so until the next read. What the portal can't know is what is
// done in QuickBooks by hand, an invoice changed there, or a booster table order's pieces not taken out of its count
// once it is paid (docs/agents/store.md).
//
// Two answers can come back in either order, so each is kept with when it was asked for, by the database's clock
// (`qbo_item.read_at`), and the newer one is used: with an older `before` it comes out lower, if anything. A time ahead
// of the database's clock (one put back) counts as out of date, and a
// higher kept count never beats a lower answer.
//
// Parent code: checkout asks QuickBooks for the counted items of one bag. What it reads of other families' orders is
// how many pieces they hold together, as `held` is, and which orders, which never leave the server. It imports nothing
// staff-only (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { and, eq, gte, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboItem, qboStoreInvoice, storeItem, storeOption, storeOrder, storeOrderLine, writeQueue } from "@/lib/db/schema";
import type { StoreAnswer, StoreCountsBefore, StoreLeft } from "@/plugins/types";
import { isQboId, qboItemsById } from "@/plugins/quickbooks/connection/client";
import { QboError } from "@/plugins/quickbooks/connection/endpoints";
import { getRosterSource } from "@/plugins/quickbooks/books/source";

/** How long a checkout waits for QuickBooks' counts. */
const READ_TIMEOUT_MS = 6_000;
/**
 * An order's `created_at` is when its checkout began, so one under way as `before` is read may be in neither of its
 * lists though it began earlier. Far longer than a checkout lasts (its locks and requests all give up within seconds).
 */
const CHECKOUT_MAX = sql`interval '10 minutes'`;

/** The database's clock now: the one clock everything here is compared by, as exact text. */
async function clock(): Promise<string> {
  const [row] = await db.execute<{ at: string }>(sql`select clock_timestamp()::text as at`);
  return row!.at;
}

/** How the store's orders stand before QuickBooks is asked. */
export async function countsBefore(): Promise<StoreCountsBefore> {
  const at = await clock();
  const open = await db.select({ id: storeOrder.id, state: qboStoreInvoice.state, invoice: qboStoreInvoice.invoiceQboId, flag: qboStoreInvoice.flag }).from(storeOrder)
    .leftJoin(qboStoreInvoice, eq(qboStoreInvoice.orderId, storeOrder.id)).where(and(eq(storeOrder.payPlugin, "quickbooks"), eq(storeOrder.state, "waiting")));
  const closed = await db.select({ id: storeOrder.id }).from(storeOrder)
    .where(and(eq(storeOrder.payPlugin, "quickbooks"), ne(storeOrder.state, "waiting"), gte(storeOrder.createdAt, sql`${at}::timestamptz - ${CHECKOUT_MAX}`)));
  const inCount = (o: (typeof open)[number]) => o.invoice !== null && o.flag !== "missing" && (o.state === "invoiced" || o.state === "paid");
  return { at, inCount: open.filter(inCount).map((o) => o.id), open: open.filter((o) => !inCount(o)).map((o) => o.id), closed: closed.map((o) => o.id) };
}

/**
 * What is left of each of these items to promise, from the newest answer there is: this one (`answer`), or one asked
 * for after it and kept meanwhile. Given the transaction that holds the sizes' rows, in id order. This answer's counts
 * are kept too, unless a newer one's are.
 */
export async function countsLeft(tx: Tx, before: StoreCountsBefore, answer: StoreAnswer): Promise<Map<string, StoreLeft>> {
  const ids = [...answer.counts.keys()].filter(isQboId).sort((x, y) => x.length - y.length || (x < y ? -1 : 1)); // the order readItems() locks them in
  const out = new Map<string, StoreLeft>();
  if (ids.length === 0) return out;
  for (const id of ids) {
    await tx.update(qboItem).set({ qtyOnHand: answer.counts.get(id)!, readAt: sql`${answer.at}::timestamptz` })
      .where(and(eq(qboItem.qboId, id), eq(qboItem.realmId, answer.scope), sql`(${qboItem.readAt} < ${answer.at}::timestamptz or ${qboItem.readAt} > clock_timestamp())`));
  }
  const newer = new Map((await tx.select({ id: qboItem.qboId, count: qboItem.qtyOnHand }).from(qboItem)
    .where(and(inArray(qboItem.qboId, ids), eq(qboItem.realmId, answer.scope), sql`${qboItem.readAt} > ${answer.at}::timestamptz and ${qboItem.readAt} <= clock_timestamp()`))).map((r) => [r.id, r.count]));

  const recent = gte(storeOrder.createdAt, sql`${before.at}::timestamptz - ${CHECKOUT_MAX}`);
  const known = [...before.inCount, ...before.open];
  const sent = sql<boolean>`exists (select 1 from ${writeQueue} where ${writeQueue.request}->>'op' = 'store_invoice_create' and ${writeQueue.request}->>'orderId' = ${storeOrder.id}::text and ${writeQueue.sent})`;
  const promised = await tx.select({ qboId: storeOption.sourceId, order: storeOrder.id, pay: storeOrder.payPlugin, state: storeOrder.state, pieces: sql<number>`sum(${storeOrderLine.quantity})::int`,
    invoice: qboStoreInvoice.state, invoiceId: qboStoreInvoice.invoiceQboId, flag: qboStoreInvoice.flag, sent, recent: sql<boolean>`${recent}` })
    .from(storeOrderLine).innerJoin(storeOrder, eq(storeOrder.id, storeOrderLine.orderId)).innerJoin(storeOption, eq(storeOption.id, storeOrderLine.optionId))
    .innerJoin(storeItem, eq(storeItem.id, storeOption.itemId)).leftJoin(qboStoreInvoice, eq(qboStoreInvoice.orderId, storeOrder.id))
    .where(and(eq(storeItem.source, "quickbooks"), isNotNull(storeOption.sourceId), inArray(storeOption.sourceId, ids),
      or(inArray(storeOrder.state, ["waiting", "table"]), recent, known.length > 0 ? inArray(storeOrder.id, known) : undefined)))
    .groupBy(storeOption.sourceId, storeOrder.id, qboStoreInvoice.orderId);

  const inCount = new Set(before.inCount), open = new Set(before.open), closed = new Set(before.closed);
  const off = new Map<string, number>(), unsure = new Set<string>();
  for (const p of promised) {
    const id = p.qboId!, was = inCount.has(p.order);
    const takeOff = (sure: boolean) => { off.set(id, (off.get(id) ?? 0) + p.pieces); if (!sure) unsure.add(id); };
    if (p.pay !== "quickbooks") {
      if (p.state === "waiting" || p.state === "table") takeOff(true);
    } else if (p.state === "waiting") {
      if (was && p.flag !== "missing" && (p.invoice === "invoiced" || p.invoice === "paid")) continue;
      const stands = p.flag !== "missing" && (p.invoice === null || p.invoice === "being_invoiced" || p.invoice === "invoiced" || p.invoice === "paid");
      takeOff(!stands || (p.invoiceId === null && !p.sent));
    } else if (p.state === "paid" || p.state === "refunded") {
      if (!was && (open.has(p.order) || (p.recent && !closed.has(p.order)))) takeOff(false);
    } else if (was || (p.invoiceId !== null && (open.has(p.order) || (p.recent && !closed.has(p.order))))) {
      unsure.add(id); // closed since, its invoice voided: QuickBooks may have answered before it put them back (one made and voided meanwhile too, for a wrong total)
    }
  }
  for (const id of ids) {
    const count = newer.has(id) ? newer.get(id)! : answer.counts.get(id)!;
    // A kept count above this answer's may be one from before the clock was put back: the lower decides, and isn't kept.
    const here = answer.counts.get(id)!;
    if (count !== null && count > here) unsure.add(id);
    if (count === null) continue; // a newer answer says QuickBooks doesn't count it any more
    out.set(id, { left: Math.max(0, Math.min(count, here) - (off.get(id) ?? 0)), sure: !unsure.has(id) });
  }
  return out;
}

/**
 * QuickBooks' counts of these items now, in one read of them alone: each that is active and that QuickBooks counts.
 * One left out can't be sold now. Null when QuickBooks couldn't be asked.
 */
export async function freshCounts(sourceIds: readonly string[]): Promise<StoreAnswer | null> {
  const realmId = await getRosterSource();
  const ids = [...new Set(sourceIds)].filter(isQboId);
  if (realmId === null || ids.length === 0) return null;
  const at = await clock();
  try {
    const rows = await qboItemsById(ids, { reason: "store_items", realmId, failFast: true, timeoutMs: READ_TIMEOUT_MS, signal: AbortSignal.timeout(READ_TIMEOUT_MS * 1.5) });
    return { at, scope: realmId, counts: new Map(rows.flatMap((r): [string, number][] => (typeof r.Id === "string" && ids.includes(r.Id) && r.Active !== false && r.Type === "Inventory"
      && r.TrackQtyOnHand === true && typeof r.QtyOnHand === "number" && Number.isFinite(r.QtyOnHand) ? [[r.Id, Math.max(0, Math.min(1_000_000, Math.floor(r.QtyOnHand)))]] : []))) };
  } catch (e) {
    if (e instanceof QboError) return null;
    throw e;
  }
}
