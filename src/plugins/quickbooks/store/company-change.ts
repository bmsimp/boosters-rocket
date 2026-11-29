// A change of company and the store's invoices (the store spec, slice P3; app-records.md, "A change of company"): run
// inside the clear (clearRosterOfOtherCompanyLocked(), src/plugins/quickbooks/books/source.ts), which holds the roster
// lock alone. Every store invoice of the earlier company still live (being made, made and unpaid, being voided, stuck)
// ends, in the portal alone: nothing is sent to QuickBooks, its invoice is left in the old company's books for the
// treasurer, and its order closes unpaid at its next read, its stock given back. Each item's product, an id of the old
// company's, is cleared. Paid ones are kept as they are.
import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { qboStoreInvoice, qboStoreItem } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";

export async function endStoreInvoicesOfEarlierCompany(tx: Tx, o: { fromRealmId: string; toRealmId: string; actor: Actor; ip: string | null }): Promise<void> {
  const ended = await tx.update(qboStoreInvoice).set({ state: "ended", updatedAt: new Date() })
    .where(and(eq(qboStoreInvoice.realmId, o.fromRealmId), inArray(qboStoreInvoice.state, ["being_invoiced", "invoiced", "being_voided", "stuck"])))
    .returning({ orderId: qboStoreInvoice.orderId, invoiceQboId: qboStoreInvoice.invoiceQboId });
  const products = await tx.delete(qboStoreItem).where(eq(qboStoreItem.realmId, o.fromRealmId)).returning({ itemId: qboStoreItem.itemId });
  if (ended.length === 0 && products.length === 0) return;
  await writeAudit({ actor: o.actor, action: "quickbooks.store_invoices.ended", ip: o.ip,
    after: { fromRealmId: o.fromRealmId, toRealmId: o.toRealmId, ended: ended.length, orders: ended.map((e) => e.orderId), invoices: ended.flatMap((e) => (e.invoiceQboId ? [e.invoiceQboId] : [])), productsCleared: products.length } }, tx);
}
