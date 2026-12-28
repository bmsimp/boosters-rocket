// Staff only: the club's store in QuickBooks (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 9,
// slice Q1). Its items are QuickBooks' own products and services, read into `qbo_item` (src/plugins/quickbooks/money/items.ts)
// and handed to the core's catalog copy (src/lib/store/sync.ts) as the slot `store.catalog`; and, at most once a day
// by the worker, at once for another company, and whenever staff press Read items from QuickBooks, the accounts a new item's sales may go to and whether the company counts stock and taxes sales are kept for Create an item
// in QuickBooks (`quickbooks.store.books`), with whether it allows discounts, for the store's codes (./discounts.ts). QuickBooks text is kept and drawn as text only. It reads no family. No
// parent code may import it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/lib/db/client";
import { elapsed } from "@/lib/store/pace";
import { qboConnection, qboItem, setting, storeItem } from "@/lib/db/schema";
import type { StoreCatalogItem, StoreChangedItem, StoreItemFacts } from "@/plugins/types";
import { isQboId, qboAccounts, qboPreferences } from "@/plugins/quickbooks/connection/client";
import { getConnection } from "@/plugins/quickbooks/connection/connection";
import { errorNeedsAdmin } from "@/plugins/quickbooks/connection/endpoints";
import { ROSTER_LOCK } from "@/plugins/quickbooks/books/shape";
import { getRosterSource, getSwitchRecord } from "@/plugins/quickbooks/books/source";
import { itemsChangedSince, readItems } from "@/plugins/quickbooks/money/items";
import { BOOKS_KEY } from "./discounts";

/** The kinds of QuickBooks item the store sells: never a category (it is never on a line) or a bundle (QuickBooks splits it on the invoice). */
export const SOLD_TYPES = ["Service", "NonInventory", "Inventory"] as const;
/** Where QuickBooks' own item list is, for staff changing an item's name, price or tax. */
export const ITEMS_URL = "https://qbo.intuit.com/app/items";
export { BOOKS_KEY };
export const INCOME_KEY = "quickbooks.store.income";

const ACTOR = { door: "system" as const, id: null, label: "store" };

/** One account as Create an item in QuickBooks offers it: its id, its name as text, and its kind. */
export type BooksAccount = { id: string; name: string; type: "Income" | "Cost of Goods Sold" | "Other Current Asset" };
const books = z.object({
  realmId: z.string(), readAt: z.string(),
  accounts: z.array(z.object({ id: z.string(), name: z.string(), type: z.enum(["Income", "Cost of Goods Sold", "Other Current Asset"]) })).max(2000),
  tracksQuantity: z.boolean().nullable(), salesTax: z.boolean().nullable(),
  // Whether an invoice may carry a discount (issue #467). One kept before it was read has none.
  allowsDiscounts: z.boolean().nullable().optional(),
});
export type StoreBooks = z.infer<typeof books>;

/** The company the store would be read from now: connected, not waiting for an Admin, and the roster's. Null when none can be. */
export async function readableCompany(): Promise<string | null> {
  const [c, source] = await Promise.all([getConnection(), getRosterSource()]);
  return c?.realmId && c.refreshTokenCiphertext && !errorNeedsAdmin(c.lastError) && source === c.realmId ? source : null;
}

/**
 * The store's catalog from QuickBooks: the items read again now, each active one the store sells with its one size at
 * its price, and QuickBooks' own count for an Inventory item it counts (what is left of it to sell is worked out as it
 * is saved: ./counts.ts). Any other item gives no count, so the portal keeps its own. One with no price, or one of 0,
 * isn't offered, as it would sell for nothing, but for an item whose sizes and prices are kept here, which doesn't sell
 * for nothing: a size that follows QuickBooks' price keeps its last one. A read that fails throws: the core then changes nothing. The worker's read asks QuickBooks
 * once; a staff member's, one more time when it is busy.
 */
export async function readStoreCatalog(o: { asked: boolean; now: Date; signal?: AbortSignal }): Promise<StoreCatalogItem[]> {
  const read = await readItems({ actor: ACTOR, ip: null, reason: "store_items", retry: o.asked, signal: o.signal });
  if (!read.ok) throw new Error("quickbooks_items_read_failed");
  const realmId = await getRosterSource();
  if (realmId === null) throw new Error("quickbooks_no_roster");
  await refreshStoreBooks(realmId, o);
  // From what the read gave: its own answer, or the list kept when a newer whole one was saved while it was made (readItems()). Oldest first, so
  // a list cut at its limit keeps the same items.
  const items = read.rows.filter((i) => i.active && (SOLD_TYPES as readonly (string | null)[]).includes(i.type))
    .sort((x, y) => x.qboId.length - y.qboId.length || (x.qboId < y.qboId ? -1 : 1));
  // Gone ones too: an item made inactive there and then active again comes back, whatever its price.
  const pricedHere = new Set((await db.select({ sourceId: storeItem.sourceId }).from(storeItem).where(and(eq(storeItem.source, "quickbooks"), eq(storeItem.ownSizes, true)))).map((r) => r.sourceId));
  return items.filter((i) => isQboId(i.qboId) && ((i.unitPriceCents ?? 0) > 0 || pricedHere.has(i.qboId))).map((i) => ({
    sourceId: i.qboId, name: i.name, description: i.description,
    options: [{ sourceId: i.qboId, name: "One size", priceCents: i.unitPriceCents ?? 0, ...(i.type === "Inventory" && i.qtyOnHand !== null ? { stock: i.qtyOnHand } : {}) }],
  }));
}

/** The items staff changed, retired or brought back in QuickBooks since `at`, as it answered (the slot's `changedSince`). */
export async function changedSince(tx: Tx, realmId: string, at: string): Promise<Map<string, StoreChangedItem>> {
  const { kept: ids, retired } = await itemsChangedSince(tx, realmId, at);
  const gone = retired.map((id) => [id, "retired" as const] as const);
  if (ids.length === 0) return new Map(gone);
  const rows = await tx.select({ id: qboItem.qboId, name: qboItem.name, description: qboItem.description, priceCents: qboItem.unitPriceCents }).from(qboItem)
    .where(and(eq(qboItem.realmId, realmId), inArray(qboItem.qboId, ids)));
  return new Map<string, StoreChangedItem>([...gone, ...rows.map(({ id, ...r }) => [id, r] as const)]);
}

/** Whether the roster is still this company's, held so until the transaction ends (its lock shared: a change of company takes it alone). */
export async function stillCompany(tx: Tx, realmId: string): Promise<boolean> {
  await tx.execute(sql`select pg_advisory_xact_lock_shared(${ROSTER_LOCK})`);
  return (await getRosterSource(tx)) === realmId;
}

/**
 * Whether the portal's store may move into this company's items now, the connection's row held until the transaction
 * ends, so it can't be disconnected or changed meanwhile: still connected to it, needing no Admin, and no change of
 * company asked for or stored. A token refresh holds that row while it asks Intuit: the caller's lock timeout ends the
 * wait. Taken after the roster lock, as turning QuickBooks off does.
 */
export async function moveReady(tx: Tx, realmId: string): Promise<boolean> {
  const [c] = await tx.select({ realmId: qboConnection.realmId, refresh: qboConnection.refreshTokenCiphertext, error: qboConnection.lastError }).from(qboConnection).for("share");
  const change = await getSwitchRecord(tx); // one asked for and left counts until it runs out; one stored, until its clear has run
  if (change && ("stored" in change || Date.parse(change.asked.expiresAt) > Date.now())) return false;
  return c?.realmId === realmId && c.refresh !== null && !errorNeedsAdmin(c.error);
}

const TRY_KEY = "quickbooks.store.books.try";
/** The least time between the worker's tries at the accounts and preferences, whether the last worked or not. */
const BOOKS_EVERY_MS = 24 * 3_600_000;
const tried = z.object({ realmId: z.string(), triedAt: z.string(), problem: z.enum(["accounts", "preferences"]).nullable(), id: z.string().optional() });

async function lastBooksTry(tx?: Tx): Promise<z.infer<typeof tried> | null> {
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, TRY_KEY));
  const v = tried.safeParse(row?.value);
  return v.success ? v.data : null;
}

/**
 * Reads the accounts and preferences again when they are due: staff pressed for it, they were never read from this
 * company, or the last try was a day ago or more. Each try is kept first, as failed, so one that fails or is cut off
 * waits for the next day, a staff member's press or another company, never the next wake. What QuickBooks doesn't
 * give never stops the items just read, and booksProblem() says it. It throws only where a staff member's try couldn't
 * be begun at all.
 */
async function refreshStoreBooks(realmId: string, o: { asked: boolean; now: Date; signal?: AbortSignal }): Promise<void> {
  const id = randomUUID();
  const keep = async (problem: "accounts" | "preferences" | null, tx: Tx) => {
    const value = { realmId, triedAt: o.now.toISOString(), problem, id };
    await tx.insert(setting).values({ key: TRY_KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
  };
  if (o.signal?.aborted) return;
  const mine = await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('lock_timeout', '10s', true)`);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`booster.${TRY_KEY}`}))`);
    const last = await lastBooksTry(tx);
    const since = last?.realmId === realmId ? elapsed(last.triedAt, o.now) : null;
    if (!o.asked && since !== null && since < BOOKS_EVERY_MS) return false;
    await keep("accounts", tx);
    return true;
  }).catch((e: unknown) => {
    if (o.asked) throw e; // staff pressed for these too: their press says it didn't work, and can be pressed again
    return false; // the worker's items stand, and its next read tries these
  });
  if (!mine) return;
  try {
    const read = await readStoreBooks(realmId, o);
    // Kept only while the company is still this one and no later try has begun: an old answer never takes a newer's place.
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('lock_timeout', '10s', true)`);
      if (!(await stillCompany(tx, realmId))) return;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`booster.${TRY_KEY}`}))`);
      if (o.signal?.aborted) return;
      if ((await lastBooksTry(tx))?.id !== id) return;
      await tx.insert(setting).values({ key: BOOKS_KEY, value: read.books }).onConflictDoUpdate({ target: setting.key, set: { value: read.books, updatedAt: new Date() } });
      await keep(read.prefs ? null : "preferences", tx);
    });
  } catch { /* kept as "accounts" above: the copy there was, if any, is kept too */ }
}

/** What didn't work at the last try at the accounts and preferences, in words for staff; null when all of it did. */
export async function booksProblem(): Promise<string | null> {
  const [last, realmId, copy] = await Promise.all([lastBooksTry(), getRosterSource(), storeBooks()]);
  if (!last || last.realmId !== realmId || last.problem === null) return null;
  if (last.problem === "preferences") return "Whether QuickBooks counts stock, taxes sales and allows discounts couldn't be read, so what it last said is used.";
  return copy ? "QuickBooks' accounts couldn't be read, so the ones last read are used." : "QuickBooks' accounts couldn't be read, so no item can be created until you press Read items from QuickBooks again.";
}

/** Reads the accounts and preferences for Create an item in QuickBooks, for the caller to keep. Whether the preferences came too. */
async function readStoreBooks(realmId: string, o: { asked: boolean; now: Date; signal?: AbortSignal }): Promise<{ books: StoreBooks; prefs: boolean }> {
  const [rows, prefs] = await Promise.all([qboAccounts({ reason: "store_items", realmId, retry: o.asked, signal: o.signal }), qboPreferences({ reason: "store_items", realmId, retry: o.asked, signal: o.signal }).catch(() => null)]);
  const accounts = rows.flatMap((r): BooksAccount[] => {
    const id = typeof r.Id === "string" && isQboId(r.Id) ? r.Id : null;
    const name = typeof r.Name === "string" ? r.Name.trim().slice(0, 200) : "";
    const type = r.AccountType;
    if (id === null || !name || r.Active === false || (type !== "Income" && type !== "Cost of Goods Sold" && type !== "Other Current Asset")) return [];
    return [{ id, name, type }];
  }).slice(0, 2000);
  // The last good ones are kept when these can't be read: a product QuickBooks counts is refused there if that has changed.
  const had = prefs ? null : await storeBooks();
  const flag = (o: unknown, key: string): boolean | null => (typeof o === "object" && o !== null && typeof (o as Record<string, unknown>)[key] === "boolean" ? (o as Record<string, boolean>)[key]! : null);
  const value: StoreBooks = { realmId, readAt: o.now.toISOString(), accounts,
    tracksQuantity: prefs ? flag(prefs.ProductAndServicesPrefs, "QuantityOnHand") : had?.tracksQuantity ?? null, salesTax: prefs ? flag(prefs.TaxPrefs, "UsingSalesTax") : had?.salesTax ?? null,
    allowsDiscounts: prefs ? flag(prefs.SalesFormsPrefs, "AllowDiscount") : had?.allowsDiscounts ?? null };
  return { books: value, prefs: prefs !== null };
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
