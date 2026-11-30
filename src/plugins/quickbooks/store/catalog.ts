// Staff only: the club's store in QuickBooks (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 9,
// slice Q1). Its items are QuickBooks' own products and services, read into `qbo_item` (src/plugins/quickbooks/money/items.ts)
// and handed to the core's catalog copy (src/lib/store/sync.ts) as the slot `store.catalog`; and, at most once a day
// by the worker, at once for another company, and whenever staff press Read items from QuickBooks, the accounts a new item's sales may go to and whether the company counts stock and taxes sales are kept for Create an item
// in QuickBooks (`quickbooks.store.books`). QuickBooks text is kept and drawn as text only. It reads no family. No
// parent code may import it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { qboItem, setting, storeItem } from "@/lib/db/schema";
import type { StoreCatalogItem, StoreItemFacts } from "@/plugins/types";
import { isQboId, qboAccounts, qboPreferences } from "@/plugins/quickbooks/connection/client";
import { getConnection } from "@/plugins/quickbooks/connection/connection";
import { errorNeedsAdmin } from "@/plugins/quickbooks/connection/endpoints";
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

/** The company the store would be read from now: connected, not waiting for an Admin, and the roster's. Null when none can be. */
export async function readableCompany(): Promise<string | null> {
  const [c, source] = await Promise.all([getConnection(), getRosterSource()]);
  return c?.realmId && c.refreshTokenCiphertext && !errorNeedsAdmin(c.lastError) && source === c.realmId ? source : null;
}

/**
 * The store's catalog from QuickBooks: the items read again now, each active one the store sells with its one size at
 * its price, and QuickBooks' own count for an Inventory item it counts (what open orders hold is worked out as it is
 * saved: ./counts.ts). Any other item gives no count, so the portal keeps its own. One with no price, or one of 0,
 * isn't offered, as it would sell for nothing, but for an item whose sizes and prices are kept here, which doesn't sell
 * at QuickBooks' price. A read that fails throws: the core then changes nothing. The worker's read asks QuickBooks
 * once; a staff member's, one more time when it is busy.
 */
export async function readStoreCatalog(o: { asked: boolean; now: Date }): Promise<StoreCatalogItem[]> {
  const read = await readItems({ actor: ACTOR, ip: null, retry: o.asked });
  if (!read.ok) throw new Error("quickbooks_items_read_failed");
  const realmId = await getRosterSource();
  if (realmId === null) throw new Error("quickbooks_no_roster");
  await refreshStoreBooks(realmId, o);
  const items = await db.select().from(qboItem).where(and(eq(qboItem.realmId, realmId), eq(qboItem.active, true), inArray(qboItem.type, [...SOLD_TYPES])))
    .orderBy(sql`length(${qboItem.qboId})`, asc(qboItem.qboId)); // oldest first, so a list cut at its limit keeps the same items
  const pricedHere = new Set((await db.select({ sourceId: storeItem.sourceId }).from(storeItem).where(and(eq(storeItem.source, "quickbooks"), eq(storeItem.ownSizes, true), isNull(storeItem.goneAt)))).map((r) => r.sourceId));
  return items.filter((i) => isQboId(i.qboId) && ((i.unitPriceCents ?? 0) > 0 || pricedHere.has(i.qboId))).map((i) => ({
    sourceId: i.qboId, name: i.name, description: i.description,
    options: [{ sourceId: i.qboId, name: "One size", priceCents: i.unitPriceCents ?? 0, ...(i.type === "Inventory" && i.qtyOnHand !== null ? { stock: i.qtyOnHand } : {}) }],
  }));
}

const TRY_KEY = "quickbooks.store.books.try";
/** The least time between the worker's tries at the accounts and preferences, whether the last worked or not. */
const BOOKS_EVERY_MS = 24 * 3_600_000;
const tried = z.object({ realmId: z.string(), triedAt: z.string(), problem: z.enum(["accounts", "preferences"]).nullable() });

async function lastBooksTry(): Promise<z.infer<typeof tried> | null> {
  const [row] = await db.select({ value: setting.value }).from(setting).where(eq(setting.key, TRY_KEY));
  const v = tried.safeParse(row?.value);
  return v.success ? v.data : null;
}

/**
 * Reads the accounts and preferences again when they are due: staff pressed for it, they were never read from this
 * company, or the last try was a day ago or more. Each try is kept first, as failed, so one that fails or is cut off
 * waits for the next day, a staff member's press or another company, never the next wake. It never throws: the items
 * just read stand either way, and what didn't work is said by booksProblem().
 */
async function refreshStoreBooks(realmId: string, o: { asked: boolean; now: Date }): Promise<void> {
  const last = await lastBooksTry();
  const since = last?.realmId === realmId ? o.now.getTime() - Date.parse(last.triedAt) : null;
  if (!o.asked && since !== null && since >= 0 && since < BOOKS_EVERY_MS) return;
  const keep = async (problem: "accounts" | "preferences" | null) => {
    const value = { realmId, triedAt: o.now.toISOString(), problem };
    await db.insert(setting).values({ key: TRY_KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
  };
  await keep("accounts");
  try {
    await keep((await readStoreBooks(realmId, o)) ? null : "preferences");
  } catch { /* kept as "accounts" above: the copy there was, if any, is kept too */ }
}

/** What didn't work at the last try at the accounts and preferences, in words for staff; null when all of it did. */
export async function booksProblem(): Promise<string | null> {
  const [last, realmId, copy] = await Promise.all([lastBooksTry(), getRosterSource(), storeBooks()]);
  if (!last || last.realmId !== realmId || last.problem === null) return null;
  if (last.problem === "preferences") return "QuickBooks didn't say whether it counts stock and taxes sales. Press Read items from QuickBooks again in a little while.";
  return copy ? "QuickBooks' accounts couldn't be read, so the ones last read are used." : "QuickBooks' accounts couldn't be read, so no item can be created yet. Press Read items from QuickBooks again in a little while.";
}

/** Reads the accounts and preferences for Create an item in QuickBooks, and keeps them for the company read. Whether the preferences came too. */
async function readStoreBooks(realmId: string, o: { asked: boolean; now: Date }): Promise<boolean> {
  const [rows, prefs] = await Promise.all([qboAccounts({ realmId, retry: o.asked }), qboPreferences({ realmId, retry: o.asked }).catch(() => null)]);
  const accounts = rows.flatMap((r): BooksAccount[] => {
    const id = typeof r.Id === "string" && isQboId(r.Id) ? r.Id : null;
    const name = typeof r.Name === "string" ? r.Name.trim().slice(0, 200) : "";
    const type = r.AccountType;
    if (id === null || !name || r.Active === false || (type !== "Income" && type !== "Cost of Goods Sold" && type !== "Other Current Asset")) return [];
    return [{ id, name, type }];
  }).slice(0, 2000);
  const flag = (o: unknown, key: string): boolean | null => (typeof o === "object" && o !== null && typeof (o as Record<string, unknown>)[key] === "boolean" ? (o as Record<string, boolean>)[key]! : null);
  const value: StoreBooks = { realmId, readAt: o.now.toISOString(), accounts,
    tracksQuantity: prefs ? flag(prefs.ProductAndServicesPrefs, "QuantityOnHand") : null, salesTax: prefs ? flag(prefs.TaxPrefs, "UsingSalesTax") : null };
  await db.insert(setting).values({ key: BOOKS_KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
  return prefs !== null;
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
