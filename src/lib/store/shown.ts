// The items a store page shows, read one way for both doors: the parent's Store (./my-store.ts) and the public shop
// (./public-shop.ts, docs/superpowers/specs/2026-12-22-public-shop-design.md). The items are the club's, the same for
// everyone, read from the core's own tables; nothing here reads a family, a student, a bag or an order. Parent code may
// import it (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { and, asc, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { storeItem, storeOption, storePhoto } from "@/lib/db/schema";
import { isUuid } from "@/lib/seasons/ids";
import { leftOf, offerUpTo, type StorePhotoType } from "./rules";
import type { ItemShips } from "./shipping-rules";
import { sourceOf, type StoreWhere } from "./where";

/**
 * A size as a parent sees it: its name, price, and how many may still be added (`upTo`, 0 when sold out).
 * `onlineOnly`: its source counts it (a QuickBooks Inventory item), so it is never sold at the booster table.
 */
export type ShopOption = { id: string; name: string; priceCents: number; upTo: number; soldOut: boolean; onlineOnly: boolean };
/** An item as a parent sees it: words as text, its sizes in their order, whether it can ship, and whether every size is sold out. */
export type ShopItem = { id: string; name: string; description: string; photoId: string | null; ships: ItemShips; options: ShopOption[]; soldOut: boolean };

/** Who is looking: a signed-in family, or anyone at all, who sees only the items staff also chose for the public shop. */
export type Door = "families" | "public";

const shopOption = (o: { id: string; name: string; priceCents: number; stock: number | null; held: number; stockAtSource: boolean }): ShopOption => {
  const left = leftOf(o);
  return { id: o.id, name: o.name, priceCents: o.priceCents, upTo: offerUpTo(o), soldOut: left !== null && left <= 0, onlineOnly: o.stockAtSource };
};

/** An item this door shows now: of this store, shown to families, still sold, and, for the public, chosen for its shop. */
const seenAt = (door: Door, source: string) => and(eq(storeItem.source, source), eq(storeItem.shown, true), isNull(storeItem.goneAt),
  door === "public" ? eq(storeItem.publicShop, true) : undefined);

/** The items this door shows, in staff's order, each with its sizes the source still sells. An item with none left out. */
export async function itemsShown(w: StoreWhere, door: Door, tx?: Tx): Promise<ShopItem[]> {
  const source = sourceOf(w);
  if (!source) return [];
  const q = tx ?? db;
  const items = await q.select({ id: storeItem.id, name: storeItem.name, description: sql<string>`coalesce(nullif(${storeItem.ownDescription}, ''), ${storeItem.description})`, photoId: storeItem.photoId, ships: storeItem.ships }).from(storeItem)
    .where(seenAt(door, source)).orderBy(asc(storeItem.place), asc(storeItem.name), asc(storeItem.id));
  if (items.length === 0) return [];
  const options = await q.select({ id: storeOption.id, itemId: storeOption.itemId, name: storeOption.name, priceCents: storeOption.priceCents, stock: storeOption.stock, held: storeOption.held, stockAtSource: storeOption.stockAtSource })
    .from(storeOption).where(and(inArray(storeOption.itemId, items.map((i) => i.id)), isNull(storeOption.goneAt))).orderBy(asc(storeOption.place), asc(storeOption.id));
  return items.flatMap((i) => {
    const mine = options.filter((o) => o.itemId === i.id).map(shopOption);
    return mine.length ? [{ ...i, options: mine, soldOut: mine.every((o) => o.soldOut) }] : [];
  });
}

/** One item this door shows, by the id in the address; null for anything else, the same answer whatever it is. */
export async function itemShown(w: StoreWhere, door: Door, itemId: unknown, tx?: Tx): Promise<ShopItem | null> {
  if (!isUuid(itemId)) return null;
  return (await itemsShown(w, door, tx)).find((i) => i.id === itemId) ?? null;
}

/**
 * An item's photo: only the photo of an item this door shows now, never one a staff member's form still holds or one of
 * a hidden item or one with no size left. Null for anything else, the same answer whatever it is.
 */
export async function photoShown(w: StoreWhere, door: Door, photoId: unknown): Promise<{ type: StorePhotoType; bytes: Buffer } | null> {
  const source = sourceOf(w);
  if (!source || !isUuid(photoId)) return null;
  const [p] = await db.select({ type: storePhoto.type, bytes: storePhoto.bytes }).from(storePhoto).innerJoin(storeItem, eq(storeItem.photoId, storePhoto.id))
    .where(and(eq(storePhoto.id, photoId), seenAt(door, source),
      exists(db.select({ id: storeOption.id }).from(storeOption).where(and(eq(storeOption.itemId, storeItem.id), isNull(storeOption.goneAt))))));
  return p ?? null;
}
