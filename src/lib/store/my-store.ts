// Privacy: the parent's reads of the club store (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 2).
// The items are the club's, the same for every family: only those shown, of the store the club chose, read from the
// core's own tables (a store plugin's catalog is copied there), so no parent page asks a store anything. A bag and the
// orders are the family's own: every read takes the family from the session (ctx.familyId) and returns that family
// alone, and an order's id from an address is looked for only among that family's orders. Never another family, never
// who else bought what. It never imports a staff-only module: tests/integration/page-guards.test.ts scans this file.
import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { storeBagLine, storeItem, storeOption, storeOrder, storeOrderAddress, storeOrderLine } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { sessionFamily } from "@/lib/families/session-family";
import { firstName } from "@/lib/parents/first-name";
import { isUuid } from "@/lib/seasons/ids";
import { cantBeFreeWords } from "./code-words";
import { anyCodeRunning, cantBeFree, codeInBag, codeItemsOf, codesTaken, discountFor } from "./codes";
import { bagStamp, leftOf, offerUpTo, shipOf, taxOf, type OrderShip, type OrderState } from "./rules";
import { itemShown, itemsShown, photoShown, type ShopItem } from "./shown";
import { CARRIER_NAMES, trackingLink, type ItemShips, type ShipAddress } from "./shipping-rules";
import { payWayOf, sourceOf, type PayWay, type StoreWhere } from "./where";

/** The items shown in this store, in staff's order (./shown.ts). */
export const shownItems = (w: StoreWhere, tx?: Tx): Promise<ShopItem[]> => itemsShown(w, "families", tx);
/** One shown item of this store, by the id in the address; null for anything else (hidden, gone, another store's, not an id). */
export const shownItem = (w: StoreWhere, itemId: unknown, tx?: Tx): Promise<ShopItem | null> => itemShown(w, "families", itemId, tx);
/** The photo of an item shown now in this store; null for anything else (./shown.ts). */
export const shownPhoto = (w: StoreWhere, photoId: unknown) => photoShown(w, "families", photoId);

/** Whom a line is for: one of the family's active students by id, or the family itself (null). */
export type ForChoice = { key: string; label: string };

/** The "For" choices of the session's family: each active student by first name, then "The family". Null when the family's record isn't active. */
export async function forChoices(familyId: AppFamilyId, tx?: Tx): Promise<ForChoice[] | null> {
  const fam = await sessionFamily(familyId, tx);
  if (!fam) return null;
  return [...fam.students.map((s) => ({ key: String(s.id), label: firstName(s.name) ?? s.name })), { key: "family", label: "The family" }];
}

/**
 * Why a bag line can't be checked out now: gone or hidden, sold out, fewer left than it asks for, or never sold at
 * the booster table, where this family pays.
 */
export type LineProblem = { kind: "unavailable" } | { kind: "online_only" } | { kind: "short"; left: number };
/** A line of the family's bag, with its size's price now and what stands in the way of checking it out. */
export type BagLine = {
  id: string; itemId: string; itemName: string; optionName: string; forName: string; quantity: number; priceCents: number;
  upTo: number; problem: LineProblem | null; onlineOnly: boolean; ships: ItemShips;
};
/** What a discount code takes off, as a parent sees it: its word, the items it is for (none for everything), and the cents. */
export type ShownDiscount = { words: string; on: string[]; cents: number };
/**
 * The bag: its lines, the total of those that can go less its code's discount, how many pieces, whether all can go, and
 * its stamp (bagStamp()) for the checkout, to pick up, or to ship at a cost (`stampToShip`). `takesCode`: the field for
 * a code is drawn, as one is running and none works for this bag; `stopped` is then the word of the one kept with the
 * bag that doesn't work now. `cantBeFree`: why a bag its code leaves nothing to pay on can't be ordered to pick up.
 */
export type MyBag = { lines: BagLine[]; totalCents: number; pieces: number; ready: boolean; stamp: string; stampToShip: (cents: number) => string; discount: ShownDiscount | null; takesCode: boolean; stopped: string | null; cantBeFree: string | null };

/**
 * The session family's bag, against the store the club chose now: a line whose item is hidden, gone or of another
 * store is unavailable, and one asking for more than is left is short. The total counts only the lines that can go, and
 * the code is worked out on those. `atTable`: the family pays at the booster table, where a size its source counts can't
 * be paid for (checkout says the same, src/lib/store/bag.ts), so its line says so and is out of the total. A size
 * whose source keeps its count can't be free either (`cantBeFree`): a free order never reaches that count.
 */
export async function myBag(familyId: AppFamilyId, w: StoreWhere, tx?: Tx, o: { atTable?: boolean } = {}): Promise<MyBag> {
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
    const problem: LineProblem | null = !open || left === 0 ? { kind: "unavailable" } : o.atTable && r.onlineOnly ? { kind: "online_only" } : left !== null && left < r.quantity ? { kind: "short", left } : null;
    return { id: r.id, itemId: r.itemId, itemName: r.itemName, optionName: r.optionName, forName: names.get(forKey) ?? "Someone no longer in the family",
      quantity: r.quantity, priceCents: r.priceCents, upTo: offerUpTo(r), problem, onlineOnly: r.onlineOnly, ships: r.ships };
  });
  const going = lines.filter((l) => l.problem === null);
  const offered = rows.length > 0 && (await codesTaken(w, tx));
  const kept = offered ? await codeInBag(familyId, tx) : null;
  const discount = kept ? await discountFor(familyId, kept.codeId, going.map((l) => ({ itemId: l.itemId, itemName: l.itemName, cents: l.priceCents * l.quantity })), { tx }) : null;
  const takesCode = offered && discount === null && (await anyCodeRunning(tx));
  const totalCents = going.reduce((n, l) => n + l.priceCents * l.quantity, 0) - (discount?.cents ?? 0);
  const notFree = discount !== null && totalCents === 0 ? rows.filter((r) => going.some((l) => l.id === r.id) && cantBeFree(w, { stock: r.stock, stockAtSource: r.onlineOnly })) : [];
  const stamped = rows.map((r) => ({ id: r.id, optionId: r.optionId, quantity: r.quantity, forKey: r.forStudentId === null ? "family" : String(r.forStudentId), priceCents: r.priceCents }));
  return {
    lines, discount: discount && { words: discount.words, on: discount.on, cents: discount.cents }, takesCode, stopped: takesCode ? (kept?.words ?? null) : null,
    cantBeFree: notFree.length > 0 ? cantBeFreeWords(notFree.map((r) => `${r.itemName}, ${r.optionName}`)) : null,
    totalCents, pieces: lines.reduce((n, l) => n + l.quantity, 0),
    ready: lines.length > 0 && going.length === lines.length,
    stamp: bagStamp(stamped, discount), stampToShip: (cents) => bagStamp(stamped, discount, cents),
  };
}

/**
 * The bag as this family pays for what is in it, and how: online through the books or on the store's page, or at the
 * booster table (no link to the books, or an item with no product there), where it is worked out again without the
 * sizes that can't be paid for there, its code with it. Null when there is no store.
 */
export async function bagToPay(familyId: AppFamilyId, w: StoreWhere, tx?: Tx): Promise<{ bag: MyBag; way: PayWay } | null> {
  const bag = await myBag(familyId, w, tx);
  // A line that is only short of stock can still go once it is lowered; with none that can, no way to pay is named.
  const payable = bag.lines.filter((l) => l.problem?.kind !== "unavailable");
  const way = await payWayOf(w, tx, { familyId, itemIds: payable.map((l) => l.itemId) });
  if (!way) return null;
  return { way, bag: way.kind === "table" && payable.some((l) => l.onlineOnly) ? await myBag(familyId, w, tx, { atTable: true }) : bag };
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
  /** What the store service took and the sales tax in it, as it said; null when it isn't known. */
  tax: ReturnType<typeof taxOf>;
  /** What its discount code took off, as it was; the total is what is left. */
  discount: ShownDiscount | null;
  /** What shipping cost, in `totalCents`; null for an order to pick up. */
  shipCents: number | null;
  /** Whether it is to ship, and sent: how its state reads (orderWords()). */
  ship: OrderShip;
  /** When staff marked it sent, the carrier's name when they gave one the portal knows, and its number with the carrier's own page for it. */
  sent: { at: Date; carrier: string | null; tracking: string | null; link: string | null } | null;
  lines: { itemName: string; optionName: string; forName: string; quantity: number; priceCents: number }[];
};

async function ordersOf(familyId: AppFamilyId, where: ReturnType<typeof and> | undefined, tx?: Tx): Promise<MyOrder[]> {
  const q = tx ?? db;
  const orders = await q.select().from(storeOrder).where(and(eq(storeOrder.familyId, familyId), where)).orderBy(desc(storeOrder.createdAt), desc(storeOrder.id));
  if (orders.length === 0) return [];
  const lines = await q.select().from(storeOrderLine).where(inArray(storeOrderLine.orderId, orders.map((o) => o.id))).orderBy(asc(storeOrderLine.createdAt), asc(storeOrderLine.id));
  const { chosen, itemOf } = await codeItemsOf(orders.flatMap((o) => (o.codeId ? [o.codeId] : [])), lines.map((l) => l.optionId), tx);
  const discountOn = (o: typeof orders[number]): ShownDiscount | null => {
    if (o.codeId === null) return null;
    const items = chosen.get(o.codeId);
    return { words: o.codeWords!, cents: o.discountCents!, on: items ? [...new Set(lines.filter((l) => l.orderId === o.id && items.has(itemOf.get(l.optionId) ?? "")).map((l) => l.itemName))] : [] };
  };
  return orders.map((o) => ({
    id: o.id, state: o.state, pickedUp: o.pickedUpAt !== null, totalCents: o.totalCents, placedAt: o.createdAt, paidAt: o.paidAt, discount: discountOn(o),
    payUrl: o.state === "waiting" ? o.payUrl : null, payPluginKey: o.payPlugin, tax: taxOf(o),
    shipCents: o.shipCents, ship: shipOf(o),
    sent: o.sentAt === null ? null : { at: o.sentAt, carrier: (o.carrier && CARRIER_NAMES[o.carrier]) ?? null, tracking: o.tracking, link: trackingLink(o.carrier, o.tracking) },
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
