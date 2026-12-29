// The one check of what a store order's QuickBooks invoice comes to (issues #467 and #469), and which of one family's
// invoices are therefore not theirs to pay. An order with a discount code, or one that ships, is held to its total: a
// discount or a shipping line that never reached the invoice would otherwise go unseen, hidden even by added sales tax.
// An order with neither is taken as QuickBooks made it, as it always was. Asks QuickBooks nothing. Parent code: the
// checkout, Payments and the order's page reach it (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboStoreInvoice, storeOrder, writeQueue } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { toCents } from "@/lib/cents";
import { INVOICE_WRITES } from "@/plugins/quickbooks/connection/client";

type Order = Pick<typeof storeOrder.$inferSelect, "discountCents" | "shipCents">;
/** Whether an order's invoice is held to its total: it has a discount code, or it ships. `HELD` asks the database the same. */
export const isHeld = (o: Order): boolean => o.discountCents !== null || o.shipCents !== null;
const HELD = or(isNotNull(storeOrder.discountCents), isNotNull(storeOrder.shipCents));

/** The sales tax QuickBooks says is in an invoice's total, in cents: none with no tax detail, null for one that can't be read. */
export function taxIn(detail: unknown): number | null {
  if (detail === undefined || detail === null) return 0;
  const cents = toCents((detail as { TotalTax?: unknown }).TotalTax);
  return cents !== null && cents >= 0 ? cents : null;
}
/** Whether an invoice bills exactly the order: its total, less the sales tax QuickBooks added, is the order's. A tax that can't be read is never right. */
export const billsTheOrder = (i: { totalCents: number; taxCents: number | null }, orderCents: number): boolean => i.taxCents !== null && i.totalCents - i.taxCents === orderCents;

/**
 * This family's held orders' invoices with no Pay online link of their own, by QuickBooks id: one with a wrong total
 * never gets one (./writes.ts), so Payments must not offer QuickBooks' own link to it either while its void is under
 * way or the treasurer has it. One whose total is put right gets its link back at the order's next read.
 */
export async function unpayableStoreInvoices(familyId: AppFamilyId, realmId: string): Promise<Set<string>> {
  const rows = await db.select({ id: qboStoreInvoice.invoiceQboId }).from(qboStoreInvoice).innerJoin(storeOrder, eq(storeOrder.id, qboStoreInvoice.orderId))
    .where(and(eq(qboStoreInvoice.familyId, familyId), eq(qboStoreInvoice.realmId, realmId), HELD, isNotNull(qboStoreInvoice.invoiceQboId), isNull(qboStoreInvoice.payUrl)));
  return new Set(rows.flatMap((r) => r.id ?? []));
}

/**
 * What the notes of this family's held orders' invoices say while the portal hasn't one's answer yet: it may be in
 * QuickBooks already, its answer lost, and its total isn't checked. A read of the family's invoices keeps no way to pay
 * one of these; once the portal takes the invoice in, the figures are read again.
 */
export async function uncheckedStoreNotes(familyId: AppFamilyId, tx: Tx): Promise<string[]> {
  const rows = await tx.select({ orderId: qboStoreInvoice.orderId }).from(qboStoreInvoice).innerJoin(storeOrder, eq(storeOrder.id, qboStoreInvoice.orderId))
    .where(and(eq(qboStoreInvoice.familyId, familyId), HELD, isNull(qboStoreInvoice.invoiceQboId)));
  return rows.map((r) => `${INVOICE_WRITES.storeNotePrefix}${r.orderId}`);
}

/** The void the portal asked for because this invoice's total isn't its order's, whatever became of it, for as long as finished writes are kept. */
export const askedVoidOfWrongTotal = (orderId: string) => and(sql`${writeQueue.request}->>'op' = 'store_invoice_void'`, sql`${writeQueue.request}->>'orderId' = ${orderId}`,
  sql`${writeQueue.request}->>'why' = 'wrong_total'`, sql`${writeQueue.request}->>'invoiceQboId' = ${qboStoreInvoice.invoiceQboId}`);

/**
 * The slot `store.orders`' `wrong`: whether this held order's invoice came out wrong, as its family's page says it: it
 * has no Pay online link, and the portal asked for its void because its total isn't the order's. One still being made,
 * or right but with no link from QuickBooks, isn't.
 */
export async function invoiceIsWrong(orderId: string): Promise<boolean> {
  const [row] = await db.select({ id: qboStoreInvoice.orderId }).from(qboStoreInvoice).innerJoin(writeQueue, askedVoidOfWrongTotal(orderId))
    .where(and(eq(qboStoreInvoice.orderId, orderId), isNull(qboStoreInvoice.payUrl))).limit(1);
  return row !== undefined;
}
