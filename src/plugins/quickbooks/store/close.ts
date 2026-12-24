// Staff only: cancelling a store order that can't close itself (issue #188; the owner's answers of 2026-12-21), from
// Store orders. An order paid through QuickBooks closes when its invoice is paid, or voided after 7 days. One with no
// invoice left to pay or void waits forever, its pieces held: its invoice is gone from its customer in QuickBooks (the
// flag `missing`), or its create was given up on Reconciliation (after it may have gone: nothing looks for it again).
// Staff cancel it and its stock goes back; it is never marked paid here, since the books would hold no such sale. It
// sends nothing to QuickBooks, but reads it first, live, and refuses while the order's invoice stands there. It changes
// any family's order by its id, so no parent code may import it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboStoreInvoice, storeOrder, writeQueue } from "@/lib/db/schema";
import type { Done, StaffOp } from "@/lib/store/staff";
import { cancelIn } from "@/lib/store/table";
import { ROSTER_LOCK } from "@/plugins/quickbooks/books/shape";
import { lookForStoreInvoice } from "./writes";

type Row = typeof qboStoreInvoice.$inferSelect;
type Item = Pick<typeof writeQueue.$inferSelect, "state" | "sent" | "finishedAt"> & { op: string; orderId: string };

/** How long after a create is given up a try of it may still be on its way: longer than one try takes. */
const TRY_MAX_MS = 5 * 60_000;

export const CLOSE_ORDER_COPY = {
  changed: "This order has changed since the page was shown, so nothing was cancelled. Reload the page to see where it stands now.",
  stands: "QuickBooks has an invoice for this order, so nothing was cancelled. The order closes once that invoice is paid or voided in QuickBooks.",
  unreadable: "QuickBooks couldn't be checked for this order's invoice just now, so nothing was cancelled. Try again in a minute.",
  unconnected: "QuickBooks isn't connected, so this order's invoice couldn't be checked and nothing was cancelled. Ask an Admin to reconnect it.",
  tooSoon: "This order's invoice was given up only a few minutes ago and may still be on its way, so nothing was cancelled. Try again in five minutes.",
} as const;
const no = (error: string): Done => ({ ok: false, errors: [error] });

/** Why this order can't close itself, or null when it still can: nothing of it may be waiting on the queue. */
function stuckBy(r: Pick<Row, "state" | "flag" | "invoiceQboId">, items: readonly Item[]): "invoice_missing" | "create_given_up" | "create_unknown" | null {
  if (items.some((i) => i.state === "waiting" || i.state === "stuck")) return null;
  if (r.invoiceQboId !== null) return r.flag === "missing" && (r.state === "invoiced" || r.state === "stuck") ? "invoice_missing" : null;
  // With no create on the queue at all, nothing says whether one went: the store job never closes the order
  // (cancelStoreInvoice(), ./writes.ts), so staff may, once QuickBooks is asked.
  if (r.state !== "stuck") return null;
  const creates = items.filter((i) => i.op === "store_invoice_create");
  return creates.length === 0 ? "create_unknown" : creates.some((i) => i.state === "given_up") ? "create_given_up" : null;
}

/** The queue items of these orders' invoices. */
async function itemsOf(orderIds: readonly string[], tx?: Tx): Promise<Item[]> {
  const orderId = sql<string>`${writeQueue.request}->>'orderId'`, op = sql<string>`${writeQueue.request}->>'op'`;
  const q = (tx ?? db).select({ op, orderId, state: writeQueue.state, sent: writeQueue.sent, finishedAt: writeQueue.finishedAt }).from(writeQueue)
    .where(and(inArray(op, ["store_invoice_create", "store_invoice_void"]), inArray(orderId, [...orderIds])));
  return tx ? q.for("update") : q;
}

/** Which of these orders wait and can't close themselves, for Store orders. */
export async function stuckOrders(orderIds: readonly string[]): Promise<Set<string>> {
  if (orderIds.length === 0) return new Set();
  const rows = await db.select({ orderId: qboStoreInvoice.orderId, state: qboStoreInvoice.state, flag: qboStoreInvoice.flag, invoiceQboId: qboStoreInvoice.invoiceQboId }).from(qboStoreInvoice)
    .innerJoin(storeOrder, eq(storeOrder.id, qboStoreInvoice.orderId))
    .where(and(inArray(qboStoreInvoice.orderId, [...orderIds]), eq(storeOrder.state, "waiting"), inArray(qboStoreInvoice.state, ["invoiced", "stuck"])));
  if (rows.length === 0) return new Set();
  const items = await itemsOf(rows.map((r) => r.orderId));
  return new Set(rows.filter((r) => stuckBy(r, items.filter((i) => i.orderId === r.orderId)) !== null).map((r) => r.orderId));
}

/**
 * Cancels one such order. QuickBooks is asked first, outside any transaction; then, holding the roster lock shared, its
 * queue items, its invoice's row and the order are locked in the order the queue's own writes lock them and read again,
 * and the cancel is refused if any changed. The invoice's row ends (`ended`), so one QuickBooks makes after all is
 * named in the audit log for the treasurer (created(), ./writes.ts).
 */
export async function cancelStuckOrder(orderId: string, staffUserId: string, op: StaffOp): Promise<Done> {
  const [seen] = await db.select().from(qboStoreInvoice).where(eq(qboStoreInvoice.orderId, orderId));
  if (!seen || !(await stuckOrders([orderId])).has(orderId)) return no(CLOSE_ORDER_COPY.changed);
  const onItsWay = (i: Item) => i.op === "store_invoice_create" && i.sent && i.finishedAt !== null && Date.now() - i.finishedAt.getTime() < TRY_MAX_MS;
  if (seen.invoiceQboId === null && (await itemsOf([orderId])).some(onItsWay)) return no(CLOSE_ORDER_COPY.tooSoon);
  const live = await lookForStoreInvoice(orderId, op.actor);
  if (live !== "gone") return no(CLOSE_ORDER_COPY[live]);
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '10s'`);
      await tx.execute(sql`select pg_advisory_xact_lock_shared(${ROSTER_LOCK})`);
      const items = await itemsOf([orderId], tx);
      const [r] = await tx.select().from(qboStoreInvoice).where(eq(qboStoreInvoice.orderId, orderId)).for("update");
      const [o] = await tx.select().from(storeOrder).where(and(eq(storeOrder.id, orderId), eq(storeOrder.state, "waiting"), eq(storeOrder.payPlugin, "quickbooks"))).for("update");
      const by = r ? stuckBy(r, items) : null;
      if (!r || !o || by === null || r.invoiceQboId !== seen.invoiceQboId || r.realmId !== seen.realmId) return no(CLOSE_ORDER_COPY.changed);
      await tx.update(qboStoreInvoice).set({ state: "ended", updatedAt: new Date() }).where(eq(qboStoreInvoice.orderId, orderId));
      return cancelIn(tx, o, staffUserId, op, { stuck: by, readLive: "gone", invoiceQboId: r.invoiceQboId });
    });
  } catch (e) {
    const code = (v: unknown) => (typeof v === "object" && v !== null ? (v as { code?: unknown }).code : undefined);
    if ((code(e) ?? code((e as { cause?: unknown } | null)?.cause)) === "55P03") return no(CLOSE_ORDER_COPY.unreadable);
    throw e;
  }
}
