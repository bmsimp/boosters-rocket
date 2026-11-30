// Staff only: the club's store in QuickBooks (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 9,
// slice Q1). Its items are QuickBooks' own products and services, read into `qbo_item` (src/plugins/quickbooks/money/items.ts)
// and handed to the core's catalog copy (src/lib/store/sync.ts) as the slot `store.catalog`; with each read, the
// accounts a new item's sales may go to and whether the company counts stock and taxes sales are kept for Create an item
// in QuickBooks (`quickbooks.store.books`). QuickBooks text is kept and drawn as text only. It reads no family. No
// parent code may import it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import "server-only";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { qboItem, qboStoreInvoice, setting, storeItem, storeOption, storeOrder, storeOrderLine } from "@/lib/db/schema";
import type { StoreCatalogItem, StoreItemFacts } from "@/plugins/types";
import { isQboId, qboAccounts, qboPreferences } from "@/plugins/quickbooks/connection/client";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import { readItems } from "@/plugins/quickbooks/money/items";

/** The kinds of QuickBooks item the store sells: never a category (it is never on a line) or a bundle (QuickBooks splits it on the invoice). */
export const SOLD_TYPES = ["Service", "NonInventory", "Inventory"] as const;
/** Where QuickBooks' own item list is, for staff changing an item's name, price or tax. */
export const ITEMS_URL = "https://qbo.intuit.com/app/items";
export const BOOKS_KEY = "quickbooks.store.books";
export const INCOME_KEY = "quickbooks.store.income";

const ACTOR = { door: "system" as const, id: null, label: "store" };

/** One account as Create an item in QuickBooks offers it: its id, its name as text, and its kind. */
export type BooksAccount = { id: string; name: string; type: "Income" | "Cost of Goods Sold" | "Other Current Asset" };
const books = z.object({
  realmId: z.string(), readAt: z.string(),
  accounts: z.array(z.object({ id: z.string(), name: z.string(), type: z.enum(["Income", "Cost of Goods Sold", "Other Current Asset"]) })).max(2000),
  tracksQuantity: z.boolean().nullable(), salesTax: z.boolean().nullable(),
});
export type StoreBooks = z.infer<typeof books>;

/**
 * The store's catalog from QuickBooks: the items read again now, each active one the store sells with its one size at
 * its price. An Inventory item QuickBooks counts gives its count (stock the source keeps), plus what open orders whose
 * invoice is already made hold of it, since QuickBooks took those out when it made the invoice and the portal holds
 * them too; any other item gives no count, so the portal keeps its own. A read that fails throws: the core then
 * changes nothing.
 */
export async function readStoreCatalog(): Promise<StoreCatalogItem[]> {
  // What invoiced orders hold is read before QuickBooks is: an order invoiced while QuickBooks answers is then counted
  // out by QuickBooks only, so the count can come out lower for a read, never higher.
  const invoiced = await invoicedHeld();
  const read = await readItems({ actor: ACTOR, ip: null });
  if (!read.ok) throw new Error("quickbooks_items_read_failed");
  const realmId = await getRosterSource();
  if (realmId === null) throw new Error("quickbooks_no_roster");
  await readStoreBooks(realmId).catch(() => undefined);
  const items = await db.select().from(qboItem).where(and(eq(qboItem.realmId, realmId), eq(qboItem.active, true), inArray(qboItem.type, [...SOLD_TYPES])))
    .orderBy(sql`length(${qboItem.qboId})`, asc(qboItem.qboId)); // oldest first, so a list cut at its limit keeps the same items
  // An item with no price in QuickBooks, or one of 0, isn't offered: it would sell for nothing.
  return items.filter((i) => isQboId(i.qboId) && i.unitPriceCents !== null && i.unitPriceCents > 0).map((i) => ({
    sourceId: i.qboId, name: i.name, description: i.description,
    options: [{ sourceId: i.qboId, name: "One size", priceCents: i.unitPriceCents!,
      ...(i.type === "Inventory" && i.qtyOnHand !== null ? { stock: i.qtyOnHand + (invoiced.get(i.qboId) ?? 0) } : {}) }],
  }));
}

/** How many of each QuickBooks item open orders hold whose invoice QuickBooks has made (and so already counted out); never one being voided, which QuickBooks may have put back already. */
async function invoicedHeld(): Promise<Map<string, number>> {
  const rows = await db.select({ qboId: storeOption.sourceId, n: sql<number>`sum(${storeOrderLine.quantity})::int` }).from(storeOrderLine)
    .innerJoin(storeOrder, eq(storeOrder.id, storeOrderLine.orderId)).innerJoin(storeOption, eq(storeOption.id, storeOrderLine.optionId))
    .innerJoin(storeItem, eq(storeItem.id, storeOption.itemId)).innerJoin(qboStoreInvoice, eq(qboStoreInvoice.orderId, storeOrder.id))
    .where(and(eq(storeItem.source, "quickbooks"), isNotNull(storeOption.sourceId), eq(storeOrder.state, "waiting"), isNotNull(qboStoreInvoice.invoiceQboId),
      inArray(qboStoreInvoice.state, ["invoiced", "stuck"])))
    .groupBy(storeOption.sourceId);
  return new Map(rows.map((r) => [r.qboId!, r.n]));
}

/** Reads the accounts and preferences for Create an item in QuickBooks, and keeps them for the company read. */
export async function readStoreBooks(realmId: string): Promise<StoreBooks> {
  const [rows, prefs] = await Promise.all([qboAccounts({ realmId, retry: true }), qboPreferences({ realmId, retry: true }).catch(() => null)]);
  const accounts = rows.flatMap((r): BooksAccount[] => {
    const id = typeof r.Id === "string" && isQboId(r.Id) ? r.Id : null;
    const name = typeof r.Name === "string" ? r.Name.trim().slice(0, 200) : "";
    const type = r.AccountType;
    if (id === null || !name || r.Active === false || (type !== "Income" && type !== "Cost of Goods Sold" && type !== "Other Current Asset")) return [];
    return [{ id, name, type }];
  }).slice(0, 2000);
  const flag = (o: unknown, key: string): boolean | null => (typeof o === "object" && o !== null && typeof (o as Record<string, unknown>)[key] === "boolean" ? (o as Record<string, boolean>)[key]! : null);
  const value: StoreBooks = { realmId, readAt: new Date().toISOString(), accounts,
    tracksQuantity: prefs ? flag(prefs.ProductAndServicesPrefs, "QuantityOnHand") : null, salesTax: prefs ? flag(prefs.TaxPrefs, "UsingSalesTax") : null };
  await db.insert(setting).values({ key: BOOKS_KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
  return value;
}

/** The accounts and preferences as last read from the roster's company, or null when none were read from it. */
export async function storeBooks(): Promise<StoreBooks | null> {
  const realmId = await getRosterSource();
  const [row] = await db.select({ value: setting.value }).from(setting).where(eq(setting.key, BOOKS_KEY));
  const v = books.safeParse(row?.value);
  return v.success && realmId !== null && v.data.realmId === realmId ? v.data : null;
}

/** The Income account the last item made from the portal used, in the roster's company, or null (the owner's answer 4). */
export async function lastIncomeAccount(): Promise<string | null> {
  const realmId = await getRosterSource();
  const [row] = await db.select({ value: setting.value }).from(setting).where(eq(setting.key, INCOME_KEY));
  const v = z.object({ realmId: z.string(), accountId: z.string() }).safeParse(row?.value);
  return v.success && v.data.realmId === realmId && isQboId(v.data.accountId) ? v.data.accountId : null;
}

/** Each of these QuickBooks items' category and sales tax, as last read, in the roster's company. */
export async function storeItemFacts(sourceIds: readonly string[]): Promise<Map<string, StoreItemFacts>> {
  const ids = [...new Set(sourceIds)].filter(isQboId);
  const realmId = await getRosterSource();
  if (ids.length === 0 || realmId === null) return new Map();
  const rows = await db.select({ qboId: qboItem.qboId, category: qboItem.category, taxable: qboItem.taxable }).from(qboItem)
    .where(and(inArray(qboItem.qboId, ids), eq(qboItem.realmId, realmId)));
  return new Map(rows.map((r) => [r.qboId, { category: r.category, taxable: r.taxable }]));
}
