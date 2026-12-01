// Staff and worker only: the move of the portal's own store into the club's books (the store spec, section 9.5), for a
// club whose store was the portal's, with QuickBooks on, when slice Q1 came. The owner decided on 2026-11-30 that it
// happens only when staff confirm it: no upgrade, worker's read, retry or plain press of Read items ever moves it. Only
// the page's press (src/app/staff/(app)/store/items/move/confirm/route.ts) makes a press (`MovePress`), which reads the books again and
// moves the store in that read's own save (./sync.ts), so the move and the items it was checked against are kept
// together or not at all. A club where nobody confirms keeps the portal's store and its checkout, as they were.
//
// - Staff confirm what they were shown. The plan (`planOf()`) is worked out by one function, for them to look at
//   (`movePlan()`, from the list last kept) and again inside the save, from the new read, under the locks. The press
//   carries the plan's digest, which is never trusted: where the new plan's isn't the same, nothing moves and staff look
//   again.
// - The read and the newest list kept must agree on each tied product, as a move can't be put right by the next read:
//   where they don't, nothing moves. Nor does anything move unless the books are still connected.
// - Nothing moves while the books list nothing to sell, families see items now and would see none, or there are items
//   and none would move (`MoveBlock`). A store with no items may move.
// - A club that has chosen where its store is since (Store settings), or turned its books on since, isn't offered it
//   (`leaveStore()`).
//
// What moves: each portal item tied to a product that this read says is sold becomes that product's item, the same
// row, so its orders, bag lines, sizes, prices, stock, holds, photo, place and Shown are as they were, its sizes kept
// here and its description kept as the store's own; its name becomes QuickBooks'. Where several were tied to one
// product, the first in the store's order does. Every other portal item is kept and hidden, for Store items to offer
// Create it in QuickBooks: one tied to none, a later one of the same product, and (the one rule section 9.5 doesn't
// have) one whose product this read says can't be sold. The ties themselves are kept, and an order placed just before
// still finds its product by them.
//
// No parent code may import it (STAFF_ONLY_IMPORTS).
import "server-only";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, like, not } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/lib/db/client";
import { setting, storeItem, storeOption } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { PLUGINS_ON_KEY, type Plugin, type StorePortalLink } from "@/plugins/types";
import { STORE_WHERE_KEY } from "./rules";
import { booksCatalog, storedWhere } from "./where";

const KEY = "store.books_move";
/**
 * Why the store can't be moved as things stand: the books list nothing to sell, an item already is one of the books',
 * families would be left with nothing, or there are items (none of them seen) and none would move.
 */
export type MoveBlock = "nothing_to_sell" | "already_there" | "would_be_empty" | "none_would_move";
/** Why a confirmed press moved nothing: it can't be moved, or something staff were shown has changed. */
export type MoveRefused = MoveBlock | "changed";
/** A staff member's confirmed press: the digest of the plan they were shown, as their page sent it, and for the audit row. */
export type MovePress = { seen: string; permission: string; ip: string | null };

const kept = z.discriminatedUnion("state", [
  z.object({ state: z.literal("waits"), why: z.string(), at: z.string() }), // no code keeps one now; read as not moved
  z.object({ state: z.literal("moved"), at: z.string() }),
  z.object({ state: z.literal("left"), why: z.enum(["chosen", "books_turned_on"]), at: z.string() }),
]);
export type MoveState = z.infer<typeof kept>;

/** How the move stands, or null when it hasn't moved and nobody has chosen. */
export async function moveState(tx?: Tx): Promise<MoveState | null> {
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, KEY));
  const v = kept.safeParse(row?.value);
  // A value this can't read is never taken as "nobody has chosen".
  return v.success ? v.data : row ? { state: "left", why: "chosen", at: "" } : null;
}

async function keep(tx: Tx, value: MoveState): Promise<void> {
  await tx.insert(setting).values({ key: KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
}

/** Someone chose where the store is, or turned the books on with the store in the portal: the move isn't offered after that. */
export async function leaveStore(tx: Tx, why: "chosen" | "books_turned_on"): Promise<void> {
  const now = await moveState(tx);
  if (now === null || now.state === "waits") await keep(tx, { state: "left", why, at: new Date().toISOString() });
}

/** The books staff may move the portal's store into, or null when they may not. */
export async function booksToMoveInto(tx?: Tx): Promise<Plugin | null> {
  if ((await storedWhere(tx)) !== "portal") return null;
  const books = await booksCatalog(tx);
  if (!books?.slots["store.catalog"]?.portalLinks) return null;
  const now = await moveState(tx);
  return now === null || now.state === "waits" ? books : null;
}

/** How long the move waits for any one lock: past it nothing moves, and staff are told so. */
export const MOVE_LOCK_TIMEOUT = "5s";

/**
 * The store's own locks for the move, in the order Store settings takes them, after the books' (./sync.ts: the roster
 * lock, then the connection) and before the catalog's and the items'. The roster lock comes first because turning the
 * books off takes it and then `plugins.on`, and because a roster refresh holds it while it asks QuickBooks: nothing a
 * family needs is held while the move waits for that. Checkout holds the store's setting FOR SHARE while it makes an order, so one under way
 * ends before this goes on and none starts until it commits; and neither the store nor what is on can change meanwhile.
 * Answers whether the store may still be moved into these books.
 */
export async function lockForMove(tx: Tx, plugin: Plugin): Promise<boolean> {
  await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, STORE_WHERE_KEY)).for("update");
  await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY)).for("share");
  return (await booksToMoveInto(tx))?.key === plugin.key;
}

/** The portal's items in the store's own order, the database's: shown first, by place, name and id. */
const portal = and(eq(storeItem.source, "portal"), isNull(storeItem.goneAt));
const inStoreOrder = (q: Tx | typeof db) => q.select().from(storeItem).where(portal).orderBy(desc(storeItem.shown), asc(storeItem.place), asc(storeItem.name), asc(storeItem.id));

/** What becomes of an item: it moves, or it is left behind for having no product, a product another item takes, or one that can't be sold. */
export type MoveOutcome = "moves" | "no_product" | "shared" | "cant_be_sold";
/**
 * One item as the move would leave it, and as staff are shown it. `productName`: its product's name in the books, which
 * a moved item takes, and `category`, where it is there. `unsold`: why that product can't be sold. `takenBy`: the item its product goes to instead.
 * `theirWords`: the books' description, which families read for a moved item with none of its own.
 */
export type MoveRow = {
  id: string; name: string; shown: boolean; outcome: MoveOutcome; product: string | null; productName: string | null; category: string | null;
  unsold: StorePortalLink["unsold"]; takenBy: string | null; theirWords: string | null;
};
/** What the move would do: each item's row in the store's order, why it can't be made (null when it can), and a digest of it all. */
export type MovePlan = { rows: MoveRow[]; blocked: MoveBlock | null; digest: string };

/** Words as the database gives them back: cut in the middle of a character, they differ from the read's own. */
const asStored = (v: string) => Buffer.from(v, "utf8").toString("utf8");

/** The plan of the move, the same for staff to look at and for the move itself: `sells`, whether the books list anything to sell. */
async function planOf(q: Tx | typeof db, plugin: Plugin, items: readonly (typeof storeItem.$inferSelect)[], o: { scope: string; links: ReadonlyMap<string, StorePortalLink>; sells: boolean }): Promise<MovePlan> {
  const taken = new Map<string, string>(); // each product, and the name of the item that becomes it
  const rows = items.map((i): MoveRow => {
    const link = o.links.get(i.id);
    const row = { id: i.id, name: i.name, shown: i.shown, product: link?.product ?? null, productName: link?.name ?? null, category: link?.category ?? null, unsold: link?.unsold ?? null, takenBy: null, theirWords: null };
    if (!link) return { ...row, outcome: "no_product" };
    if (!link.sold) return { ...row, outcome: "cant_be_sold" };
    const by = taken.get(link.product);
    if (by !== undefined) return { ...row, outcome: "shared", takenBy: by };
    taken.set(link.product, i.name);
    return { ...row, outcome: "moves", theirWords: i.description === "" && link.description !== "" ? asStored(link.description) : null };
  });
  const blocked = await blockOf(q, plugin, rows, [...taken.keys()], o.sells);
  // The rows' own order is left out: what comes of it is in each row.
  const digest = createHash("sha256").update(JSON.stringify([plugin.key, o.scope, blocked, [...rows].sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((x) => [x.id, x.name, x.shown, x.outcome, x.product, x.productName, x.category, x.unsold, x.takenBy, x.theirWords])])).digest("hex");
  return { rows, blocked, digest };
}

async function blockOf(q: Tx | typeof db, plugin: Plugin, rows: readonly MoveRow[], products: string[], sells: boolean): Promise<MoveBlock | null> {
  if (!sells) return "nothing_to_sell";
  if (products.length > 0) {
    const [there] = await q.select({ id: storeItem.id }).from(storeItem)
      .where(and(eq(storeItem.source, plugin.key), inArray(storeItem.sourceId, products), not(like(storeItem.sourceId, "ended-%")))).limit(1);
    if (there) return "already_there";
  }
  const sizes = new Set(rows.length === 0 ? [] : (await q.select({ itemId: storeOption.itemId }).from(storeOption)
    .where(and(inArray(storeOption.itemId, rows.map((x) => x.id)), isNull(storeOption.goneAt)))).map((x) => x.itemId));
  const seen = rows.filter((x) => x.shown && sizes.has(x.id));
  if (seen.length > 0 && !seen.some((x) => x.outcome === "moves")) return "would_be_empty";
  return rows.length > 0 && products.length === 0 ? "none_would_move" : null;
}

/**
 * The plan as things stand in the list last kept, for staff to look at before they confirm it; null until a whole list
 * of these books has been read (what a product's price is isn't known before).
 */
export async function movePlan(books: Plugin): Promise<MovePlan | null> {
  const items = await inStoreOrder(db);
  const preview = await books.slots["store.catalog"]?.portalPreview?.(items.map((i) => i.id)) ?? null;
  return preview === null ? null : planOf(db, books, items, preview);
}

/**
 * The move, for a confirmed press alone, inside the save of its good read and under its locks: `sold` is every product
 * the read says can be sold, with the words it has for it, and `scope` the company it read. Answers why nothing moved,
 * with nothing changed, or null once moved.
 */
export async function moveIntoBooks(tx: Tx, plugin: Plugin, o: { scope: string; sold: ReadonlyMap<string, { name: string; description: string }>; actor: Actor; press: MovePress }): Promise<MoveRefused | "read_again" | null> {
  // Held in id order, then taken in the store's own order, the database's: shown first, by place, name and id.
  await tx.select({ id: storeItem.id }).from(storeItem).where(portal).orderBy(asc(storeItem.id)).for("update");
  const items = await inStoreOrder(tx);
  const kept = await plugin.slots["store.catalog"]!.portalLinks!(tx, o.scope, items.map((i) => i.id));
  // A newer list says otherwise of one: before anything is written. From here the read and the list are one.
  for (const link of kept.values()) if (o.sold.has(link.product) !== link.sold) return "read_again";
  // A product that can be sold has this read's own words, which are the ones written.
  const links = new Map([...kept].map(([id, link]) => [id, { ...link, ...o.sold.get(link.product) }]));
  const plan = await planOf(tx, plugin, items, { scope: o.scope, links, sells: o.sold.size > 0 });
  if (plan.blocked) return plan.blocked; // after the two have been seen to agree
  if (plan.digest !== o.press.seen) return "changed"; // not what staff confirmed

  const now = new Date();
  for (const [n, i] of items.entries()) {
    const row = plan.rows[n]!;
    if (row.outcome === "moves") {
      await tx.update(storeItem).set({ source: plugin.key, sourceId: row.product, name: row.productName!, description: links.get(i.id)!.description, ownSizes: true, ownDescription: i.description, updatedAt: now })
        .where(eq(storeItem.id, i.id));
    } else if (i.shown) await tx.update(storeItem).set({ shown: false, updatedAt: now }).where(eq(storeItem.id, i.id));
  }
  const value = { where: plugin.key };
  await tx.update(setting).set({ value, updatedAt: now }).where(eq(setting.key, STORE_WHERE_KEY));
  await keep(tx, { state: "moved", at: now.toISOString() });
  const count = (of: MoveOutcome) => plan.rows.filter((x) => x.outcome === of).length;
  await writeAudit({ actor: o.actor, action: "store.where.changed", permission: o.press.permission, ip: o.press.ip, before: { where: "portal" },
    after: { ...value, why: "qbo_native", moved: count("moves"), needOwnItem: items.length - count("moves"), shared: count("shared"), cantBeSold: count("cant_be_sold"),
      hidden: plan.rows.filter((x) => x.shown && x.outcome !== "moves").length,
      // What each item was, as the move and the read's save change it: its name, whether families saw it, and its product.
      items: plan.rows.map((x) => ({ id: x.id, name: x.name, shown: x.shown, product: x.product, outcome: x.outcome === "moves" ? "moved" : x.outcome })) } }, tx);
  return null;
}
