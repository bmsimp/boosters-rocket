// Staff only: the QuickBooks product each item of the portal's own store sells to (the store spec, slice P3), the slot
// `store.itemProducts`: one more field of Add an item and Change this item on Store items, saved in the item's own
// transaction, whose audit row (`store.item.saved`) carries what changed. The choices are QuickBooks' products and
// services as last read (`qbo_item`, src/plugins/quickbooks/money/items.ts), in the company the roster was read from;
// their names are QuickBooks text, drawn as text only.
import "server-only";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboItem, qboStoreItem, setting } from "@/lib/db/schema";
import type { StoreItemProduct, StorePortalLink } from "@/plugins/types";
import { sourceText } from "@/lib/store/rules";
import { SOLD_TYPES } from "./catalog";
import { isQboId } from "@/plugins/quickbooks/connection/client";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import { listItems } from "@/plugins/quickbooks/money/items";
import { LIST_KEY } from "@/plugins/quickbooks/money/run-keys";

/** QuickBooks' active products and services, as last read, for the field's list. */
export async function productChoices(): Promise<StoreItemProduct[]> {
  return (await listItems()).filter((i) => i.active).map((i) => ({ value: i.qboId, label: i.name, active: true }));
}

/** The product each of these items sells to, in the roster's company, with its name as last read (or its number when the list no longer has it). */
export async function chosenProducts(itemIds: readonly string[], tx?: Tx): Promise<Map<string, StoreItemProduct>> {
  const source = await getRosterSource(tx);
  if (source === null || itemIds.length === 0) return new Map();
  const rows = await (tx ?? db).select({ itemId: qboStoreItem.itemId, qboId: qboStoreItem.itemQboId, name: qboItem.name, active: qboItem.active }).from(qboStoreItem)
    .leftJoin(qboItem, and(eq(qboItem.qboId, qboStoreItem.itemQboId), eq(qboItem.realmId, source)))
    .where(and(inArray(qboStoreItem.itemId, [...itemIds]), eq(qboStoreItem.realmId, source)));
  return new Map(rows.map((r) => [String(r.itemId), { value: r.qboId, label: r.name ?? `The product numbered ${r.qboId}`, active: r.active === true }]));
}

/**
 * Sets, changes or clears (null) one item's product, in the item's save's transaction. Only a product of the list last
 * read from the roster's company, active there, or the one the item already has. Answers what it was and is now, for
 * the save's audit row.
 */
export async function saveProduct(tx: Tx, itemId: string, value: string | null): Promise<{ ok: true; before: string | null; after: string | null } | { ok: false; error: string }> {
  const source = await getRosterSource(tx);
  const [had] = await tx.select().from(qboStoreItem).where(eq(qboStoreItem.itemId, itemId)).for("update");
  const before = had && had.realmId === source ? had.itemQboId : null;
  if (value === before) return { ok: true, before, after: before };
  if (value === null) {
    if (had) await tx.delete(qboStoreItem).where(eq(qboStoreItem.itemId, itemId));
    return { ok: true, before, after: null };
  }
  if (source === null || !isQboId(value)) return { ok: false, error: "Choose a QuickBooks product from the list." };
  const [p] = await tx.select({ qboId: qboItem.qboId }).from(qboItem).where(and(eq(qboItem.qboId, value), eq(qboItem.realmId, source), eq(qboItem.active, true)));
  if (!p) return { ok: false, error: "That QuickBooks product isn't in the list any more. Read the list from QuickBooks again, then choose one." };
  await tx.insert(qboStoreItem).values({ itemId, itemQboId: value, realmId: source })
    .onConflictDoUpdate({ target: qboStoreItem.itemId, set: { itemQboId: value, realmId: source, updatedAt: new Date() } });
  return { ok: true, before, after: value };
}

/**
 * The product each of these items is tied to in this company, and whether the newest list kept says it can be sold, as
 * the store's catalog does (./catalog.ts): for the move of section 9.5, which needs its own read to say the same. Given
 * a transaction that holds the roster lock, and the catalog's: a whole list's save takes the first alone and a new item's the second, so no item's name, kind, price
 * or active flag changes meanwhile (checkout changes only a count, which says nothing of this).
 */
export async function portalLinks(tx: Tx, realmId: string, itemIds: readonly string[]): Promise<Map<string, StorePortalLink>> {
  if (itemIds.length === 0) return new Map();
  const rows = await tx.select({ itemId: qboStoreItem.itemId, product: qboStoreItem.itemQboId, name: qboItem.name, description: qboItem.description, category: qboItem.category, active: qboItem.active, type: qboItem.type, price: qboItem.unitPriceCents })
    .from(qboStoreItem).leftJoin(qboItem, and(eq(qboItem.qboId, qboStoreItem.itemQboId), eq(qboItem.realmId, realmId)))
    .where(and(inArray(qboStoreItem.itemId, [...itemIds]), eq(qboStoreItem.realmId, realmId)));
  return new Map(rows.filter((r) => isQboId(r.product)).map((r) => {
    const unsold = unsoldAs(r);
    return [String(r.itemId), { product: r.product, name: sourceText(r.name ?? "", 200, { oneLine: true }) || `The product numbered ${r.product}`,
      description: sourceText(r.description ?? "", 4000), category: r.category, sold: unsold === null, unsold }];
  }));
}

/** Why the store's catalog doesn't sell a product of the list, or null when it does. */
function unsoldAs(r: { name: string | null; active: boolean | null; type: string | null; price: number | null }): StorePortalLink["unsold"] {
  if (r.active === null) return "missing";
  if (!r.active) return "inactive";
  if (!(SOLD_TYPES as readonly (string | null)[]).includes(r.type)) return "kind";
  if ((r.price ?? 0) <= 0) return "price";
  return sourceText(r.name ?? "", 200, { oneLine: true }) === "" ? "name" : null; // the core takes no item whose name is empty once tidied (cleanItem())
}

/** The same, for staff to look at before they confirm the move. Null until this company's whole list has been read since prices are kept (`LIST_KEY`). */
export async function portalPreview(itemIds: readonly string[]): Promise<{ scope: string; links: Map<string, StorePortalLink>; sells: boolean } | null> {
  return db.transaction(async (tx) => {
    const realmId = await getRosterSource(tx);
    if (realmId === null) return null;
    const [list] = await tx.select({ key: setting.key }).from(setting).where(and(eq(setting.key, LIST_KEY), sql`${setting.value}->>'realmId' = ${realmId}`));
    if (!list) return null;
    const priced = await tx.select({ name: qboItem.name, active: qboItem.active, type: qboItem.type, price: qboItem.unitPriceCents }).from(qboItem)
      .where(and(eq(qboItem.realmId, realmId), eq(qboItem.active, true), gt(qboItem.unitPriceCents, 0)));
    return { scope: realmId, links: await portalLinks(tx, realmId, itemIds), sells: priced.some((r) => unsoldAs(r) === null) };
  });
}
