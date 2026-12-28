// Shipping on a store order's QuickBooks invoice (docs/superpowers/specs/2026-12-22-store-shipping-design.md, slice H4):
// the product shipping is billed as, while it can still be billed, and whether the order's address goes on the invoice
// and as what; and which of one family's invoices Payments offers no way to pay. Asks QuickBooks nothing: everything is
// as last read, of the company the roster was read from. The one address it reads is that of the order it is handed. Parent code: the bag and checkout reach it
// (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts). Staff's choice of the product is ./shipping-product.ts.
import "server-only";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboItem, qboStoreInvoice, setting, storeOrder, storeOrderAddress, writeQueue } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { shippingSetting } from "@/lib/store/shipping";
import { INVOICE_WRITES, isQboId, type StoreShipTo } from "@/plugins/quickbooks/connection/client";
import { getRosterSource } from "@/plugins/quickbooks/books/source";

/** The accounts and preferences the store last read, as ./catalog.ts keeps them. */
export const BOOKS_KEY = "quickbooks.store.books";
/** The kinds of QuickBooks item shipping may be billed as: nothing QuickBooks counts, no category and no bundle. */
export const SHIPPING_TYPES = ["Service", "NonInventory"] as const;

/** What a product must be to bill shipping as it: active in this company's list as last read, of a kind that can be. */
export const billable = (realmId: string) => and(eq(qboItem.realmId, realmId), eq(qboItem.active, true), inArray(qboItem.type, [...SHIPPING_TYPES]));

/** The product shipping is billed as in this company, or null when none is chosen, it is another company's, or it can't be billed now. */
export async function shippingItem(realmId: string, tx?: Tx): Promise<string | null> {
  const { product } = await shippingSetting(tx);
  if (!product || product.scope !== realmId || !isQboId(product.id)) return null;
  const [row] = await (tx ?? db).select({ qboId: qboItem.qboId }).from(qboItem).where(and(eq(qboItem.qboId, product.id), billable(realmId)));
  return row?.qboId ?? null;
}

/** The slot `store.checkout`'s `shipsNow`: whether the product shipping is billed as is chosen and still there. */
export async function shipsNow(tx?: Tx): Promise<boolean> {
  const realmId = await getRosterSource(tx);
  return realmId !== null && (await shippingItem(realmId, tx)) !== null;
}

/**
 * Whether a shipped order's invoice carries where it goes: QuickBooks works out sales tax by it. Yes, unless its
 * preferences as last read from this company say it charges no sales tax. Fixed in the queued create, so a later read
 * never changes a retry.
 */
export async function sendsShipTo(realmId: string, tx?: Tx): Promise<boolean> {
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, BOOKS_KEY));
  const v = row?.value as { realmId?: unknown; salesTax?: unknown } | null | undefined;
  return !(v?.realmId === realmId && v.salesTax === false);
}

/** Where one order goes, as its invoice says it: never the name on the parcel. Null once the address is gone. */
export async function shipToOf(orderId: string): Promise<StoreShipTo | null> {
  const [a] = await db.select({ line1: storeOrderAddress.line1, line2: storeOrderAddress.line2, city: storeOrderAddress.city, state: storeOrderAddress.state, zip: storeOrderAddress.zip })
    .from(storeOrderAddress).where(eq(storeOrderAddress.orderId, orderId));
  return a ? { line1: a.line1, line2: a.line2 ?? undefined, city: a.city, state: a.state, zip: a.zip } : null;
}

/**
 * This family's shipped store orders' invoices with no Pay online link of their own, by QuickBooks id: one with a wrong
 * total never gets one (./writes.ts), so Payments must not offer QuickBooks' own link to it either while its void is
 * under way or the treasurer has it. One whose total is put right gets its link back at the order's next read.
 */
export async function unpayableStoreInvoices(familyId: AppFamilyId, realmId: string): Promise<Set<string>> {
  const rows = await db.select({ id: qboStoreInvoice.invoiceQboId }).from(qboStoreInvoice).innerJoin(storeOrder, eq(storeOrder.id, qboStoreInvoice.orderId))
    .where(and(eq(qboStoreInvoice.familyId, familyId), eq(qboStoreInvoice.realmId, realmId), isNotNull(storeOrder.shipCents), isNotNull(qboStoreInvoice.invoiceQboId), isNull(qboStoreInvoice.payUrl)));
  return new Set(rows.flatMap((r) => r.id ?? []));
}

/**
 * What the notes of this family's shipped store orders' invoices say while the portal hasn't one's answer yet: it may
 * be in QuickBooks already, its answer lost, and its total isn't checked. A read of the family's invoices keeps no way
 * to pay one of these; once the portal takes the invoice in, the figures are read again.
 */
export async function uncheckedStoreNotes(familyId: AppFamilyId, tx: Tx): Promise<string[]> {
  const rows = await tx.select({ orderId: qboStoreInvoice.orderId }).from(qboStoreInvoice).innerJoin(storeOrder, eq(storeOrder.id, qboStoreInvoice.orderId))
    .where(and(eq(qboStoreInvoice.familyId, familyId), isNotNull(storeOrder.shipCents), isNull(qboStoreInvoice.invoiceQboId)));
  return rows.map((r) => `${INVOICE_WRITES.storeNotePrefix}${r.orderId}`);
}

/**
 * The slot `store.orders`' `wrong`: whether this shipped order's invoice came out wrong, as its family's page says it:
 * it has no Pay online link, and the portal asked for its void because its total isn't the order's. One still being
 * made, or right but with no link from QuickBooks, isn't. The void is known for as long as finished writes are kept.
 */
export async function invoiceIsWrong(orderId: string): Promise<boolean> {
  const [row] = await db.select({ id: qboStoreInvoice.orderId }).from(qboStoreInvoice)
    .innerJoin(writeQueue, and(sql`${writeQueue.request}->>'op' = 'store_invoice_void'`, sql`${writeQueue.request}->>'orderId' = ${orderId}`,
      sql`${writeQueue.request}->>'why' = 'wrong_total'`, sql`${writeQueue.request}->>'invoiceQboId' = ${qboStoreInvoice.invoiceQboId}`))
    .where(and(eq(qboStoreInvoice.orderId, orderId), isNull(qboStoreInvoice.payUrl))).limit(1);
  return row !== undefined;
}
