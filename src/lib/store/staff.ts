// Staff only: the club store for staff (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3): where the
// club's store is, which items families see and in what order, and every family's orders with who picked them up. It
// reads every family's orders, so no parent code may import it (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts). Every write is one transaction with its audit row.
import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { family, setting, storeBuyer, storeItem, storeOption, storeOrder, storeOrderLine, storeReceiptMail } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { recordNameWords } from "@/lib/families/words";
import type { AppFamilyId } from "@/lib/families/ids";
import { isUuid } from "@/lib/seasons/ids";
import { INSTALLED, PLUGINS_ON_KEY } from "@/plugins/index";
import { storedDuesService } from "@/lib/dues/stored";
import { leftOf, orderNumber, shipOf, STORE_WHERE_KEY, taxOf, type OrderShip, type OrderState } from "./rules";
import { canSellPublicly, openShop } from "./public-shop";
import { closeShopIn, NO_PUBLIC_SHOP } from "./public-shop-staff";
import { receiptStanding, type ReceiptStanding } from "./receipt-mail";
import { turnShippingOff } from "./shipping-off";
import type { ItemShips } from "./shipping-rules";
import { booksCatalog, holdStoreWhere, sourceOf, storedWhere, storeWhere } from "./where";
import { GROUP_PREFIX } from "./sync";

export type StaffOp = { actor: Actor; ip: string | null; permission: string };
export type Done = { ok: true; message: string } | { ok: false; errors: string[] };

/** The places the club's store can be, as Store settings offers them: each installed store plugin, and no store. */
export const storePlugins = () => INSTALLED.filter((p) => p.kind === "store");

/** Orders still open, which keep the store from moving: waiting for a payment page, or to pay at the table. */
async function openOrders(): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(storeOrder).where(inArray(storeOrder.state, ["waiting", "table"]));
  return r?.n ?? 0;
}

/**
 * Where the club's store is: "none", "portal" (the portal's own), an installed store plugin's key, which is turned on
 * beside it (any other store plugin off, but for the one families pay their dues on), or the key of the accounting plugin that is on when its own items can be the
 * store (QuickBooks, the store spec's section 9), which stays on as it is; in one transaction with its audit row.
 * Refused, changing nothing, while an order waits for payment. The portal's own store isn't offered while books with a
 * catalog are on (no item is sold that the books don't know), though a club that already has it keeps it.
 */
export async function setStoreWhere(where: string, op: StaffOp): Promise<Done> {
  const plugin = storePlugins().find((p) => p.key === where);
  const books = await booksCatalog();
  const inBooks = books !== null && books.key === where;
  if (where !== "none" && where !== "portal" && !plugin && !inBooks) return { ok: false, errors: ["That isn't a store the portal can use."] };
  if (where === "portal" && books !== null && (await storedWhere()) !== "portal") return { ok: false, errors: [`With ${books.name} on, the club's store is in ${books.name}. Choose ${books.name}.`] };
  const open = await openOrders();
  if (open > 0) return { ok: false, errors: [`${open} ${open === 1 ? "order is" : "orders are"} waiting for payment. The store can move once ${open === 1 ? "it is" : "they are"} paid or closed.`] };
  return db.transaction(async (tx) => {
    // The store's own setting first, FOR UPDATE: a checkout reads it FOR SHARE (src/lib/store/bag.ts), so one under way
    // finishes before the count below, and none starts until this commits.
    await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, STORE_WHERE_KEY)).for("update");
    const [row] = await tx.select({ value: setting.value }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY)).for("update");
    const before = await storedWhere(tx);
    if (before === where) return { ok: true as const, message: "Nothing changed." };
    // Again under the lock: the store may have moved into the books while this waited, and it never goes back with them on.
    const now = where === "portal" ? await booksCatalog(tx) : null;
    if (now) return { ok: false as const, errors: [`With ${now.name} on, the club's store is in ${now.name}. Choose ${now.name}.`] };
    const [stillOpen] = await tx.select({ n: sql<number>`count(*)::int` }).from(storeOrder).where(inArray(storeOrder.state, ["waiting", "table"]));
    if ((stillOpen?.n ?? 0) > 0) return { ok: false as const, errors: ["An order is waiting for payment now. Try again once it is paid or closed."] };
    // Every other store plugin goes off, but for the one families pay their dues on (src/lib/dues/set-service.ts).
    const dues = await storedDuesService(tx);
    const stores = new Set(storePlugins().map((p) => p.key).filter((k) => k !== dues));
    const on = (Array.isArray(row?.value) ? (row.value as unknown[]) : []).filter((k): k is string => typeof k === "string" && !stores.has(k));
    if (plugin && !on.includes(plugin.key)) on.push(plugin.key);
    await tx.insert(setting).values({ key: PLUGINS_ON_KEY, value: on }).onConflictDoUpdate({ target: setting.key, set: { value: on, updatedAt: new Date() } });
    const value = { where };
    await tx.insert(setting).values({ key: STORE_WHERE_KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
    await writeAudit({ actor: op.actor, action: "store.where.changed", permission: op.permission, before: { where: before }, after: { where }, ip: op.ip }, tx);
    // Shipping was chosen for the store the club had: another store starts with it off, its amounts kept to start from.
    const shipped = await turnShippingOff(tx, op);
    const said = where === "none" ? "The store is off. Families don't see it." : plugin ? `The club's store is in ${plugin.name}.` : inBooks ? `The club's store is in ${books.name}.` : "The club's store is the portal's own.";
    // So was the public shop: it is opened again by an Admin, for the items chosen in the new one.
    const shopClosed = await closeShopIn(tx, op);
    return { ok: true as const, message: `${said}${shipped ? " Shipping is off." : ""}${shopClosed ? " The public shop is closed." : ""}` };
  });
}

/**
 * An item as Store items lists it: its sizes, the lowest and highest price, what is left, and whether families see it;
 * and how the store holds its sizes (`sizesAre`: the source's one, kept here, or a group of the source's items), its
 * source's ids (its own and its sizes', for the source's facts), and whether the source counts all, some or none of its sizes' stock.
 */
export type StaffItem = {
  id: string; name: string; photoId: string | null; shown: boolean; publicShop: boolean; sizes: number; low: number; high: number; left: number | null;
  sourceId: string | null; sizesAre: "source" | "here" | "group"; sizeSourceIds: string[]; countedAtSource: "all" | "some" | "none"; ships: ItemShips;
};

/** Every item of the club's store that its source still sells, shown ones first in their order, then the hidden by name. */
export async function storeItemsForStaff(): Promise<{ source: string | null; items: StaffItem[] }> {
  const source = sourceOf(await storeWhere());
  if (!source) return { source: null, items: [] };
  const items = await db.select().from(storeItem).where(and(eq(storeItem.source, source), isNull(storeItem.goneAt)))
    .orderBy(desc(storeItem.shown), asc(storeItem.place), asc(storeItem.name), asc(storeItem.id));
  const options = items.length ? await db.select().from(storeOption).where(and(inArray(storeOption.itemId, items.map((i) => i.id)), isNull(storeOption.goneAt))) : [];
  return {
    source,
    items: items.map((i) => {
      const mine = options.filter((o) => o.itemId === i.id);
      const prices = mine.map((o) => o.priceCents);
      const lefts = mine.map(leftOf);
      return { id: i.id, name: i.name, photoId: i.photoId, shown: i.shown, publicShop: i.publicShop, sizes: mine.length, low: prices.length ? Math.min(...prices) : 0, high: prices.length ? Math.max(...prices) : 0,
        left: lefts.some((l) => l === null) ? null : lefts.reduce<number>((n, l) => n + (l ?? 0), 0),
        sourceId: i.sourceId, sizesAre: i.sourceId?.startsWith(GROUP_PREFIX) ? "group" as const : i.ownSizes ? "here" as const : "source" as const,
        sizeSourceIds: mine.flatMap((o) => (o.sourceId ? [o.sourceId] : [])), countedAtSource: !mine.some((o) => o.stockAtSource) ? "none" as const : mine.every((o) => o.stockAtSource) ? "all" as const : "some" as const, ships: i.ships };
    }),
  };
}

/**
 * Shows or hides one item, checked again as an item of the club's store that its source still sells: one row of
 * Store items' bulk press (eachRow(), src/lib/bulk.ts), in its own transaction with its audit row. A newly shown item
 * goes last among the shown.
 */
export async function setItemShown(id: string, shown: boolean, op: StaffOp): Promise<Done> {
  return db.transaction(async (tx) => {
    await holdStoreWhere(tx);
    const w = await storeWhere(tx), source = sourceOf(w);
    if (!source) return { ok: false as const, errors: [NO_STORE] };
    const [row] = await tx.select({ id: storeItem.id, shown: storeItem.shown, publicShop: storeItem.publicShop }).from(storeItem)
      .where(and(eq(storeItem.id, id), eq(storeItem.source, source), isNull(storeItem.goneAt))).for("update");
    if (!row) return { ok: false as const, errors: ["It isn't in the store any more."] };
    if (row.shown === shown) return { ok: false as const, errors: [shown ? "It is already shown." : "It is already hidden."] };
    const [{ top } = { top: 0 }] = await tx.select({ top: sql<number>`coalesce(max(${storeItem.place}), 0)::int` }).from(storeItem).where(eq(storeItem.source, source));
    await tx.update(storeItem).set({ shown, ...(shown ? { place: top + 1 } : {}), updatedAt: new Date() }).where(eq(storeItem.id, id));
    await writeAudit({ actor: op.actor, action: shown ? "store.item.shown" : "store.item.hidden", permission: op.permission, targetType: "store_item", targetId: id, ip: op.ip }, tx);
    return { ok: true as const, message: shown ? (row.publicShop && (await openShop(tx)) ? "Shown to families, and in the public shop." : "Shown to families.") : "Hidden from families." };
  });
}

/**
 * Sells one item in the public shop too, or stops (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 3):
 * one row of Store items' bulk press, checked and audited as setItemShown() is. Only while the store can sell to the
 * public. An item hidden from families may be chosen, and is in the shop once it is shown.
 */
export async function setItemPublic(id: string, publicShop: boolean, op: StaffOp): Promise<Done> {
  return db.transaction(async (tx) => {
    await holdStoreWhere(tx);
    const w = await storeWhere(tx);
    const source = sourceOf(w);
    if (!source || !canSellPublicly(w)) return { ok: false as const, errors: [NO_PUBLIC_SHOP] };
    const [row] = await tx.select({ publicShop: storeItem.publicShop }).from(storeItem)
      .where(and(eq(storeItem.id, id), eq(storeItem.source, source), isNull(storeItem.goneAt))).for("update");
    if (!row) return { ok: false as const, errors: ["It isn't in the store any more."] };
    if (row.publicShop === publicShop) return { ok: false as const, errors: [publicShop ? "It is already sold there." : "It isn't sold there."] };
    await tx.update(storeItem).set({ publicShop, updatedAt: new Date() }).where(eq(storeItem.id, id));
    await writeAudit({ actor: op.actor, action: "store.item.public_changed", permission: op.permission, targetType: "store_item", targetId: id,
      before: { publicShop: row.publicShop }, after: { publicShop }, ip: op.ip }, tx);
    return { ok: true as const, message: publicShop ? "Added to the public shop." : "Taken out of the public shop." };
  });
}

/**
 * The portal's own items from before the store moved into the books (the store spec's section 9.5), still kept for
 * their orders and not yet made in the books: hidden, each to be made there with Create it in QuickBooks. Only while
 * the store is a plugin's that the store adds to (`portalAdditions`).
 */
export async function itemsFromBefore(): Promise<{ id: string; name: string; priceCents: number; description: string }[]> {
  const w = await storeWhere();
  if (w.kind !== "provider" || !w.plugin.slots["store.catalog"]?.portalAdditions) return [];
  const items = await db.select().from(storeItem).where(and(eq(storeItem.source, "portal"), isNull(storeItem.goneAt))).orderBy(asc(storeItem.name), asc(storeItem.id));
  if (items.length === 0) return [];
  const options = await db.select().from(storeOption).where(and(inArray(storeOption.itemId, items.map((i) => i.id)), isNull(storeOption.goneAt))).orderBy(asc(storeOption.place));
  return items.map((i) => ({ id: i.id, name: i.name, description: i.description, priceCents: options.find((o) => o.itemId === i.id)?.priceCents ?? 0 }));
}

/** Said when no store is chosen: Store items has nothing to work on. */
export const NO_STORE = "Choose where the club's store is first.";

/** Moves a shown item one place up or down among the shown items, swapping with its neighbor. */
export async function moveItem(id: string, way: "up" | "down", op: StaffOp): Promise<Done> {
  return db.transaction(async (tx) => {
    await holdStoreWhere(tx);
    const source = sourceOf(await storeWhere(tx));
    if (!source) return { ok: false as const, errors: [NO_STORE] };
    // The catalog read's own lock first (./sync.ts): it changes the items in another order.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_sync'), hashtext(${source}))`);
    const shown = await tx.select({ id: storeItem.id, place: storeItem.place }).from(storeItem)
      .where(and(eq(storeItem.source, source), eq(storeItem.shown, true), isNull(storeItem.goneAt))).orderBy(asc(storeItem.place), asc(storeItem.name), asc(storeItem.id)).for("update");
    const at = shown.findIndex((r) => r.id === id);
    const to = way === "up" ? at - 1 : at + 1;
    if (at < 0 || to < 0 || to >= shown.length) return { ok: false as const, errors: ["That item can't move that way. Reload the page and try again."] };
    // Places made 1, 2, 3... first, so two items never share one and the swap is exact.
    const order = shown.map((r) => r.id);
    [order[at], order[to]] = [order[to]!, order[at]!];
    for (let i = 0; i < order.length; i++) await tx.update(storeItem).set({ place: i + 1, updatedAt: new Date() }).where(eq(storeItem.id, order[i]!));
    await writeAudit({ actor: op.actor, action: "store.item.moved", permission: op.permission, targetType: "store_item", targetId: id, after: { way }, ip: op.ip }, tx);
    return { ok: true as const, message: way === "up" ? "Moved up." : "Moved down." };
  });
}

/** At most this many orders are listed on Store orders at once. */
export const ORDERS_SHOWN_MAX = 500;

/** Which orders Store orders shows. */
export type OrdersShown = "waiting" | "ready" | "ship" | "picked" | "all";

/** Whose orders Store orders shows: everyone's, families' alone, or those bought in the public shop. */
export const SOLD_TO = ["everyone", "families", "public"] as const;
export type SoldTo = (typeof SOLD_TO)[number];

/** How a public shop order's buyer reads on staff pages: the name they typed, or "Public shop" once it is removed. */
export const buyerWords = (name: string | null): string => (name === null ? "Public shop" : `${name}, public shop`);

/** An order as Store orders lists it: the family by its record's name (or, with no family, its buyer in the public shop), for whom, the items in words, and where it stands. */
export type StaffOrder = {
  id: string; familyId: AppFamilyId | null; familyName: string; state: OrderState; pickedUp: boolean; ship: OrderShip; totalCents: number; placedAt: Date; paidAt: Date | null;
  /** What the store service took and the sales tax in it, as it said; null when it isn't known. */
  tax: ReturnType<typeof taxOf>;
  forNames: string; items: string;
  /** Its discount code's word as it was, and what it took off. */
  discount: { words: string; cents: number } | null;
  /** Marked paid by hand, not picked up, and of the store the club has now: what undoPaidAtTable() (./table.ts) takes. */
  canUndoPayment: boolean;
  /** What shipping cost, in `totalCents`; null for an order to pick up. Never its address, which only To ship reads (./sending.ts). */
  shipCents: number | null;
  /** For an order bought in the public shop: its number, as the buyer has it, how its receipt stands, and whether one can be sent again. Null for a family's. */
  buyer: { number: string; receipt: ReceiptStanding; canSend: boolean } | null;
};

/** Paid, to ship and not sent yet: what To ship holds, whether or not the club ships now. */
export const toShip = () => and(eq(storeOrder.state, "paid"), isNotNull(storeOrder.shipCents), isNull(storeOrder.sentAt));

/** Which orders each view of Store orders holds (its download the same). An order to ship is never ready to pick up. */
export const ordersWhere = (show: OrdersShown, to: SoldTo = "everyone") => and(to === "families" ? isNotNull(storeOrder.familyId) : to === "public" ? isNull(storeOrder.familyId) : undefined, show === "waiting" ? inArray(storeOrder.state, ["waiting", "table"])
  : show === "ready" ? and(eq(storeOrder.state, "paid"), isNull(storeOrder.pickedUpAt), isNull(storeOrder.shipCents))
    : show === "ship" ? toShip() : show === "picked" ? isNotNull(storeOrder.pickedUpAt) : undefined);

/** Whether Store orders asks whom orders were sold to: the store can sell to the public, or did. */
export async function hasBuyers(): Promise<boolean> {
  if (canSellPublicly(await storeWhere())) return true;
  const [any] = await db.select({ id: storeOrder.id }).from(storeOrder).where(isNull(storeOrder.familyId)).limit(1);
  return any !== undefined;
}

/** The orders of every family and buyer, by what is shown: oldest first while there is something to do, newest first for All and Picked up. */
export const storeOrdersForStaff = (show: OrdersShown, to: SoldTo = "everyone"): Promise<StaffOrder[]> => ordersBy(ordersWhere(show, to), show === "all" || show === "picked");

/** How many orders each view of Store orders holds, of those sold to `to`, for its Show menu: every one, past the most a view lists too. */
export async function storeOrderCounts(to: SoldTo = "everyone"): Promise<Record<OrdersShown, number>> {
  const shows: OrdersShown[] = ["ready", "ship", "waiting", "picked", "all"];
  const counts = await Promise.all(shows.map((s) => db.$count(storeOrder, ordersWhere(s, to))));
  return Object.fromEntries(shows.map((s, i) => [s, counts[i]!])) as Record<OrdersShown, number>;
}

/** One order to ship, by the id in its page's address; null for any other id, and for an order to pick up. */
export async function orderToShip(id: unknown): Promise<StaffOrder | null> {
  if (!isUuid(id)) return null;
  return (await ordersBy(and(eq(storeOrder.id, id), isNotNull(storeOrder.shipCents)), false))[0] ?? null;
}

async function ordersBy(where: SQL | undefined, newestFirst: boolean): Promise<StaffOrder[]> {
  const source = sourceOf(await storeWhere());
  const orders = await db.select({ o: storeOrder, familyName: family.name, b: storeBuyer, r: storeReceiptMail }).from(storeOrder).leftJoin(family, eq(family.id, storeOrder.familyId)).leftJoin(storeBuyer, eq(storeBuyer.orderId, storeOrder.id)).leftJoin(storeReceiptMail, eq(storeReceiptMail.orderId, storeOrder.id))
    .where(where).orderBy(newestFirst ? desc(storeOrder.createdAt) : asc(storeOrder.createdAt), asc(storeOrder.id)).limit(ORDERS_SHOWN_MAX);
  const lines = orders.length ? await db.select().from(storeOrderLine).where(inArray(storeOrderLine.orderId, orders.map((r) => r.o.id))).orderBy(asc(storeOrderLine.id)) : [];
  return orders.map(({ o, familyName, b, r }) => {
    const mine = lines.filter((l) => l.orderId === o.id);
    return {
      id: o.id, familyId: o.familyId, familyName: o.familyId === null ? buyerWords(b?.name ?? null) : recordNameWords(familyName ?? "", "family"), state: o.state, pickedUp: o.pickedUpAt !== null, ship: shipOf(o),
      totalCents: o.totalCents, tax: taxOf(o), placedAt: o.createdAt, paidAt: o.paidAt, discount: o.codeId === null ? null : { words: o.codeWords!, cents: o.discountCents! },
      forNames: o.familyId === null ? (b?.pickupName ?? "") : [...new Set(mine.map((l) => l.forName))].join(", "),
      buyer: o.familyId !== null || !b ? null : { number: orderNumber(o.id), receipt: receiptStanding(r), canSend: o.state === "paid" && b.removedAt === null && r?.status !== "queued" },
      items: mine.map((l) => `${l.itemName} ${l.optionName} ×${l.quantity}`).join(", "),
      shipCents: o.shipCents,
      canUndoPayment: o.state === "paid" && o.paidBy !== null && o.payPlugin === null && o.pickedUpAt === null && o.source === source,
    };
  });
}

/** Marks one paid order picked up, checked again as paid, not to ship and not yet picked up: one row of Store orders' bulk press. */
export async function markPickedUp(id: string, staffUserId: string, op: StaffOp): Promise<Done> {
  return db.transaction(async (tx) => {
    const now = new Date();
    const rows = await tx.update(storeOrder).set({ pickedUpAt: now, pickedUpBy: staffUserId, updatedAt: now })
      .where(and(eq(storeOrder.id, id), eq(storeOrder.state, "paid"), isNull(storeOrder.pickedUpAt), isNull(storeOrder.shipCents))).returning({ id: storeOrder.id });
    if (!rows.length) return { ok: false as const, errors: ["It isn't waiting to be picked up any more."] };
    await writeAudit({ actor: op.actor, action: "store.order.picked_up", permission: op.permission, targetType: "store_order", targetId: id, ip: op.ip }, tx);
    return { ok: true as const, message: "Marked picked up." };
  });
}

/** Undoes one order's picked up mark. */
export async function undoPickedUp(id: string, op: StaffOp): Promise<Done> {
  return db.transaction(async (tx) => {
    const rows = await tx.update(storeOrder).set({ pickedUpAt: null, pickedUpBy: null, updatedAt: new Date() })
      .where(and(eq(storeOrder.id, id), isNotNull(storeOrder.pickedUpAt))).returning({ id: storeOrder.id });
    if (!rows.length) return { ok: false as const, errors: ["That order isn't marked picked up. Reload the page."] };
    await writeAudit({ actor: op.actor, action: "store.order.pickup_undone", permission: op.permission, targetType: "store_order", targetId: id, ip: op.ip }, tx);
    return { ok: true as const, message: "No longer marked picked up." };
  });
}

/** How many items families see in the club's store now, for Settings' Overview. */
export async function shownItemCount(): Promise<number> {
  const source = sourceOf(await storeWhere());
  if (!source) return 0;
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(storeItem).where(and(eq(storeItem.source, source), eq(storeItem.shown, true), isNull(storeItem.goneAt)));
  return r?.n ?? 0;
}

/** How many paid orders wait to be handed out, for the staff home. One to ship isn't handed out. */
export async function ordersToHandOut(): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(storeOrder).where(and(eq(storeOrder.state, "paid"), isNull(storeOrder.pickedUpAt), isNull(storeOrder.shipCents)));
  return r?.n ?? 0;
}

/** How many paid orders wait to be sent, for the staff home. */
export async function ordersToShip(): Promise<number> {
  return db.$count(storeOrder, toShip());
}
