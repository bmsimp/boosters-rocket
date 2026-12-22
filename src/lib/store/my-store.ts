// Privacy: the parent's reads of the club store (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 2).
// The items are the club's, the same for every family: only those shown, of the store the club chose, read from the
// core's own tables (a store plugin's catalog is copied there), so no parent page asks a store anything. A bag and the
// orders are the family's own: every read takes the family from the session (ctx.familyId) and returns that family
// alone, and an order's id from an address is looked for only among that family's orders. Never another family, never
// who else bought what. It never imports a staff-only module: tests/integration/page-guards.test.ts scans this file.
import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { storeBagLine, storeItem, storeOption, storeOrder, storeOrderAddress, storeOrderLine, storePhoto } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { sessionFamily } from "@/lib/families/session-family";
import { firstName } from "@/lib/parents/first-name";
import { isUuid } from "@/lib/seasons/ids";
import { bagStamp, leftOf, offerUpTo, shipOf, type OrderShip, type OrderState, type StorePhotoType } from "./rules";
import type { ItemShips, ShipAddress } from "./shipping-rules";
import { sourceOf, type StoreWhere } from "./where";

/**
 * A size as a parent sees it: its name, price, and how many may still be added (`upTo`, 0 when sold out).
 * `onlineOnly`: its source counts it (a QuickBooks Inventory item), so it is never sold at the booster table.
 */
export type ShopOption = { id: string; name: string; priceCents: number; upTo: number; soldOut: boolean; onlineOnly: boolean };
/** An item as a parent sees it: words as text, its sizes in their order, whether it can ship, and whether every size is sold out. */
export type ShopItem = { id: string; name: string; description: string; photoId: string | null; ships: ItemShips; options: ShopOption[]; soldOut: boolean };

const shopOption = (o: { id: string; name: string; priceCents: number; stock: number | null; held: number; stockAtSource: boolean }): ShopOption => {
  const left = leftOf(o);
  return { id: o.id, name: o.name, priceCents: o.priceCents, upTo: offerUpTo(o), soldOut: left !== null && left <= 0, onlineOnly: o.stockAtSource };
};

/** The items shown in this store, in staff's order, each with its sizes the source still sells. An item with none left out. */
export async function shownItems(w: StoreWhere, tx?: Tx): Promise<ShopItem[]> {
  const source = sourceOf(w);
  if (!source) return [];
  const q = tx ?? db;
  const items = await q.select({ id: storeItem.id, name: storeItem.name, description: sql<string>`coalesce(nullif(${storeItem.ownDescription}, ''), ${storeItem.description})`, photoId: storeItem.photoId, ships: storeItem.ships }).from(storeItem)
    .where(and(eq(storeItem.source, source), eq(storeItem.shown, true), isNull(storeItem.goneAt))).orderBy(asc(storeItem.place), asc(storeItem.name), asc(storeItem.id));
  if (items.length === 0) return [];
  const options = await q.select({ id: storeOption.id, itemId: storeOption.itemId, name: storeOption.name, priceCents: storeOption.priceCents, stock: storeOption.stock, held: storeOption.held, stockAtSource: storeOption.stockAtSource })
    .from(storeOption).where(and(inArray(storeOption.itemId, items.map((i) => i.id)), isNull(storeOption.goneAt))).orderBy(asc(storeOption.place), asc(storeOption.id));
  return items.flatMap((i) => {
    const mine = options.filter((o) => o.itemId === i.id).map(shopOption);
    return mine.length ? [{ ...i, options: mine, soldOut: mine.every((o) => o.soldOut) }] : [];
  });
}

/** One shown item of this store, by the id in the address; null for anything else (hidden, gone, another store's, not an id). */
export async function shownItem(w: StoreWhere, itemId: unknown, tx?: Tx): Promise<ShopItem | null> {
  if (!isUuid(itemId)) return null;
  return (await shownItems(w, tx)).find((i) => i.id === itemId) ?? null;
}

/**
 * An item's photo for a parent: only the photo of an item shown now in the store the club chose, never one a staff
 * member's form still holds or one of a hidden item. Null for anything else, the same answer whatever it is. The photos
 * are the club's, the same for every family.
 */
export async function shownPhoto(w: StoreWhere, photoId: unknown): Promise<{ type: StorePhotoType; bytes: Buffer } | null> {
  const source = sourceOf(w);
  if (!source || !isUuid(photoId)) return null;
  const [p] = await db.select({ type: storePhoto.type, bytes: storePhoto.bytes }).from(storePhoto).innerJoin(storeItem, eq(storeItem.photoId, storePhoto.id))
    .where(and(eq(storePhoto.id, photoId), eq(storeItem.source, source), eq(storeItem.shown, true), isNull(storeItem.goneAt)));
  return p ?? null;
}

/** Whom a line is for: one of the family's active students by id, or the family itself (null). */
export type ForChoice = { key: string; label: string };

/** The "For" choices of the session's family: each active student by first name, then "The family". Null when the family's record isn't active. */
export async function forChoices(familyId: AppFamilyId, tx?: Tx): Promise<ForChoice[] | null> {
  const fam = await sessionFamily(familyId, tx);
  if (!fam) return null;
  return [...fam.students.map((s) => ({ key: String(s.id), label: firstName(s.name) ?? s.name })), { key: "family", label: "The family" }];
}

/** Why a bag line can't be checked out now: gone or hidden, sold out, fewer left than it asks for, or never sold at the booster table, where this family pays. */
export type LineProblem = { kind: "unavailable" } | { kind: "online_only" } | { kind: "short"; left: number };
/** A line of the family's bag, with its size's price now and what stands in the way of checking it out. */
export type BagLine = {
  id: string; itemId: string; itemName: string; optionName: string; forName: string; quantity: number; priceCents: number;
  upTo: number; problem: LineProblem | null; onlineOnly: boolean; ships: ItemShips;
};
/** The bag: its lines, the total of those that can go, how many pieces, whether all can go, and its stamp (bagStamp()) for the checkout, to pick up, or to ship at a cost (`stampToShip`). */
export type MyBag = { lines: BagLine[]; totalCents: number; pieces: number; ready: boolean; stamp: string; stampToShip: (cents: number) => string };

/**
 * The session family's bag, against the store the club chose now: a line whose item is hidden, gone or of another
 * store is unavailable, and one asking for more than is left is short. The total counts only the lines that can go.
 */
export async function myBag(familyId: AppFamilyId, w: StoreWhere, tx?: Tx): Promise<MyBag> {
  const q = tx ?? db;
  const source = sourceOf(w);
  const [rows, choices] = await Promise.all([
    q.select({
      id: storeBagLine.id, optionId: storeBagLine.optionId, quantity: storeBagLine.quantity, forStudentId: storeBagLine.forStudentId,
      itemId: storeItem.id, itemName: storeItem.name, itemSource: storeItem.source, shown: storeItem.shown, itemGone: storeItem.goneAt, ships: storeItem.ships,
      optionName: storeOption.name, priceCents: storeOption.priceCents, stock: storeOption.stock, held: storeOption.held, optionGone: storeOption.goneAt, onlineOnly: storeOption.stockAtSource,
    }).from(storeBagLine).innerJoin(storeOption, eq(storeOption.id, storeBagLine.optionId)).innerJoin(storeItem, eq(storeItem.id, storeOption.itemId))
      .where(eq(storeBagLine.familyId, familyId)).orderBy(asc(storeBagLine.createdAt), asc(storeBagLine.id)),
    forChoices(familyId, tx),
  ]);
  const names = new Map((choices ?? []).map((c) => [c.key, c.label]));
  const lines = rows.map((r): BagLine => {
    const forKey = r.forStudentId === null ? "family" : String(r.forStudentId);
    const open = source !== null && r.itemSource === source && r.shown && r.itemGone === null && r.optionGone === null && names.has(forKey);
    const left = leftOf(r);
    const problem: LineProblem | null = !open || left === 0 ? { kind: "unavailable" } : left !== null && left < r.quantity ? { kind: "short", left } : null;
    return { id: r.id, itemId: r.itemId, itemName: r.itemName, optionName: r.optionName, forName: names.get(forKey) ?? "Someone no longer in the family",
      quantity: r.quantity, priceCents: r.priceCents, upTo: offerUpTo(r), problem, onlineOnly: r.onlineOnly, ships: r.ships };
  });
  const going = lines.filter((l) => l.problem === null);
  const stamped = rows.map((r) => ({ id: r.id, optionId: r.optionId, quantity: r.quantity, forKey: r.forStudentId === null ? "family" : String(r.forStudentId), priceCents: r.priceCents }));
  return {
    lines, totalCents: going.reduce((n, l) => n + l.priceCents * l.quantity, 0), pieces: lines.reduce((n, l) => n + l.quantity, 0),
    ready: lines.length > 0 && going.length === lines.length,
    stamp: bagStamp(stamped), stampToShip: (cents) => bagStamp(stamped, cents),
  };
}

/**
 * The bag for a family that pays at the booster table: a size its source counts can't be paid for there (checkout says
 * the same, src/lib/store/bag.ts), so its line says so first, and is out of the total.
 */
export function bagAtTable(bag: MyBag): MyBag {
  const lines = bag.lines.map((l): BagLine => (l.problem?.kind !== "unavailable" && l.onlineOnly ? { ...l, problem: { kind: "online_only" } } : l));
  const going = lines.filter((l) => l.problem === null);
  return { ...bag, lines, totalCents: going.reduce((n, l) => n + l.priceCents * l.quantity, 0), ready: lines.length > 0 && going.length === lines.length };
}

/** How many pieces are in the family's bag, for the Store page's Bag button. */
export async function bagPieces(familyId: AppFamilyId, tx?: Tx): Promise<number> {
  const [r] = await (tx ?? db).select({ n: sql<number>`coalesce(sum(${storeBagLine.quantity}), 0)::int` }).from(storeBagLine).where(eq(storeBagLine.familyId, familyId));
  return r?.n ?? 0;
}

/** One of the family's orders, as the family sees it: what, for whom, how much, and where it stands. Never a staff note. */
export type MyOrder = {
  id: string; state: OrderState; pickedUp: boolean; totalCents: number; placedAt: Date; paidAt: Date | null; payUrl: string | null;
  /** The plugin whose payment page it is paid on, for the "we're checking with" line; null at the booster table. */
  payPluginKey: string | null;
  /** What shipping cost, in `totalCents`; null for an order to pick up. */
  shipCents: number | null;
  /** Whether it is to ship, and sent: how its state reads (orderWords()). */
  ship: OrderShip;
  lines: { itemName: string; optionName: string; forName: string; quantity: number; priceCents: number }[];
};

async function ordersOf(familyId: AppFamilyId, where: ReturnType<typeof and> | undefined, tx?: Tx): Promise<MyOrder[]> {
  const q = tx ?? db;
  const orders = await q.select().from(storeOrder).where(and(eq(storeOrder.familyId, familyId), where)).orderBy(desc(storeOrder.createdAt), desc(storeOrder.id));
  if (orders.length === 0) return [];
  const lines = await q.select().from(storeOrderLine).where(inArray(storeOrderLine.orderId, orders.map((o) => o.id))).orderBy(asc(storeOrderLine.createdAt), asc(storeOrderLine.id));
  return orders.map((o) => ({
    id: o.id, state: o.state, pickedUp: o.pickedUpAt !== null, totalCents: o.totalCents, placedAt: o.createdAt, paidAt: o.paidAt,
    payUrl: o.state === "waiting" ? o.payUrl : null, payPluginKey: o.payPlugin,
    shipCents: o.shipCents, ship: shipOf(o),
    lines: lines.filter((l) => l.orderId === o.id).map((l) => ({ itemName: l.itemName, optionName: l.optionName, forName: l.forName, quantity: l.quantity, priceCents: l.priceCents })),
  }));
}

/** The family's orders, newest first. */
export const myOrders = (familyId: AppFamilyId, tx?: Tx): Promise<MyOrder[]> => ordersOf(familyId, undefined, tx);

/** One of the family's orders, by the id in the address; null for any other id, the same answer whether it exists or not. */
export async function myOrder(familyId: AppFamilyId, orderId: unknown, tx?: Tx): Promise<MyOrder | null> {
  if (!isUuid(orderId)) return null;
  return (await ordersOf(familyId, and(eq(storeOrder.id, orderId)), tx))[0] ?? null;
}

/**
 * Where one of the family's orders is shipped, for that order's own page: looked for only among the session family's
 * orders. Null for any other id, an order to pick up, and one whose address has been removed.
 */
export async function myOrderAddress(familyId: AppFamilyId, orderId: string, tx?: Tx): Promise<ShipAddress | null> {
  const [a] = await (tx ?? db).select({ a: storeOrderAddress }).from(storeOrderAddress).innerJoin(storeOrder, eq(storeOrder.id, storeOrderAddress.orderId))
    .where(and(eq(storeOrder.id, orderId), eq(storeOrder.familyId, familyId)));
  return a ? { name: a.a.name, line1: a.a.line1, line2: a.a.line2 ?? "", city: a.a.city, state: a.a.state, zip: a.a.zip } : null;
}

/** How many of the family's paid orders wait to be picked up, for Home's store card. One to ship isn't picked up. */
export async function readyToPickUp(familyId: AppFamilyId, tx?: Tx): Promise<number> {
  const [r] = await (tx ?? db).select({ n: sql<number>`count(*)::int` }).from(storeOrder)
    .where(and(eq(storeOrder.familyId, familyId), eq(storeOrder.state, "paid"), isNull(storeOrder.pickedUpAt), isNull(storeOrder.shipCents)));
  return r?.n ?? 0;
}
