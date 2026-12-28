// A change of company and the store (the store spec, slices P3 and Q1; app-records.md, "A change of company"): run
// inside the clear (clearRosterOfOtherCompanyLocked(), src/plugins/quickbooks/books/source.ts), which holds the roster
// lock alone. Every store invoice of the earlier company still live (being made, made and unpaid, being voided, stuck)
// ends, in the portal alone: nothing is sent to QuickBooks, its invoice is left in the old company's books for the
// treasurer, and its order closes unpaid at its next read, its stock given back. Paid ones are kept as they are.
//
// Since slice Q1 the store's items are QuickBooks' own (section 9): each item of the earlier company is kept, hidden
// and gone, for the orders that name it, and its ids, the earlier company's, are taken off it (the item's becomes
// `ended-<its own id>`, its sizes' none), so the new company's items, read next, are new rows and never take an old
// item's photo, sizes or place, even where QuickBooks gives the same number.
import "server-only";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { qboStoreInvoice, qboStoreItem, storeItem, storeOption } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { turnShippingOff } from "@/lib/store/shipping-off";

export async function endStoreInvoicesOfEarlierCompany(tx: Tx, o: { fromRealmId: string; toRealmId: string; actor: Actor; ip: string | null }): Promise<void> {
  const ended = await tx.update(qboStoreInvoice).set({ state: "ended", updatedAt: new Date() })
    .where(and(eq(qboStoreInvoice.realmId, o.fromRealmId), inArray(qboStoreInvoice.state, ["being_invoiced", "invoiced", "being_voided", "stuck"])))
    .returning({ orderId: qboStoreInvoice.orderId, invoiceQboId: qboStoreInvoice.invoiceQboId });
  // The catalog read's own lock (src/lib/store/sync.ts), after the roster's, which the clear holds: the order a read takes them in.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_sync'), hashtext('quickbooks'))`);
  const items = await tx.select({ id: storeItem.id }).from(storeItem).where(and(eq(storeItem.source, "quickbooks"), isNotNull(storeItem.sourceId), sql`${storeItem.sourceId} not like 'ended-%'`));
  const now = new Date();
  if (items.length) {
    const ids = items.map((i) => i.id);
    // Held in id order, as checkout and a payment hold them.
    await tx.select({ id: storeOption.id }).from(storeOption).where(inArray(storeOption.itemId, ids)).orderBy(asc(storeOption.id)).for("update");
    await tx.update(storeOption).set({ sourceId: null, stockAtSource: false, goneAt: sql`coalesce(${storeOption.goneAt}, ${now.toISOString()}::timestamptz)`, updatedAt: now }).where(inArray(storeOption.itemId, ids));
    await tx.update(storeItem).set({ sourceId: sql`'ended-' || ${storeItem.id}::text`, shown: false, retiredAt: null, goneAt: sql`coalesce(${storeItem.goneAt}, ${now.toISOString()}::timestamptz)`, updatedAt: now }).where(inArray(storeItem.id, ids));
  }
  // A portal item's product (kept after the move of section 9.5 too) is an id of the earlier company's: cleared, as before.
  const products = await tx.delete(qboStoreItem).where(eq(qboStoreItem.realmId, o.fromRealmId)).returning({ itemId: qboStoreItem.itemId });
  // The product shipping is billed as is the earlier company's too: forgotten, and shipping off until one is chosen.
  await turnShippingOff(tx, { actor: o.actor, ip: o.ip }, true);
  if (ended.length === 0 && items.length === 0 && products.length === 0) return;
  await writeAudit({ actor: o.actor, action: "quickbooks.store_invoices.ended", ip: o.ip,
    after: { fromRealmId: o.fromRealmId, toRealmId: o.toRealmId, ended: ended.length, orders: ended.map((e) => e.orderId), invoices: ended.flatMap((e) => (e.invoiceQboId ? [e.invoiceQboId] : [])), itemsEnded: items.length, productsCleared: products.length } }, tx);
}
