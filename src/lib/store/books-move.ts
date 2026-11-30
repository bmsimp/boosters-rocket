// Staff and worker only: the move of the portal's own store into the club's books (the store spec, section 9.5), for a
// club whose store was the portal's, with QuickBooks on, when slice Q1 came. An upgrade changes nothing: the first
// complete read of the books' items that passes every check moves the store, in that read's own save (./sync.ts), so
// the move and the items it was checked against are kept together or not at all. Until then the store is the portal's
// own, its checkout as it was. It moves once, and only by itself while nobody has chosen:
//
// - A club that has chosen where its store is since (Store settings), or turned its books on since, is never moved:
//   section 9.5 doesn't say what they want, so an Admin chooses in Store settings (`leave()`).
// - The read and the newest list kept must agree on each tied product, as a move can't be put right by the next read:
//   where they don't, nothing moves and it is read again. Nor does anything move unless the books are still connected.
// - A read that lists nothing to sell moves nothing, and neither does a move after which families would see an empty
//   store though they see items now: the store waits, staff read why, and the next read looks again.
//
// What moves: each portal item tied to a product that this read says is sold becomes that product's item, the same
// row, so its orders, bag lines, sizes, prices, stock, holds, photo, place and Shown are as they were, its sizes kept
// here and its description kept as the store's own. Where several were tied to one product, the first in the store's
// order does. Every other portal item is kept and hidden, for Store items to offer Create it in QuickBooks: one tied to
// none, a later one of the same product, and (the one rule section 9.5 doesn't have) one whose product this read says
// can't be sold. The ties themselves are kept, and an order placed just before still finds its product by them.
//
// No parent code may import it (STAFF_ONLY_IMPORTS).
import "server-only";
import { and, asc, desc, eq, inArray, isNull, like, not } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/lib/db/client";
import { setting, storeItem, storeOption } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { PLUGINS_ON_KEY, type Plugin, type StorePortalLink } from "@/plugins/types";
import { STORE_WHERE_KEY } from "./rules";
import { booksCatalog, storedWhere } from "./where";

const KEY = "store.books_move";
/** Why a good read didn't move the store: the books list nothing to sell, families would be left with nothing, or an item already is one of the books'. */
export type MoveWait = "nothing_to_sell" | "would_be_empty" | "already_there";
const kept = z.discriminatedUnion("state", [
  z.object({ state: z.literal("waits"), why: z.enum(["nothing_to_sell", "would_be_empty", "already_there"]), at: z.string() }),
  z.object({ state: z.literal("moved"), at: z.string() }),
  z.object({ state: z.literal("left"), why: z.enum(["chosen", "books_turned_on"]), at: z.string() }),
]);
export type MoveState = z.infer<typeof kept>;

/** How the move stands, or null when no good read has looked at it and nobody has chosen. */
export async function moveState(tx?: Tx): Promise<MoveState | null> {
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, KEY));
  const v = kept.safeParse(row?.value);
  // A value this can't read is never taken as "nobody has chosen".
  return v.success ? v.data : row ? { state: "left", why: "chosen", at: "" } : null;
}

async function keep(tx: Tx, value: MoveState): Promise<void> {
  await tx.insert(setting).values({ key: KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
}

/** Someone chose where the store is, or turned the books on with the store in the portal: it never moves by itself after that. */
export async function leaveStore(tx: Tx, why: "chosen" | "books_turned_on"): Promise<void> {
  const now = await moveState(tx);
  if (now === null || now.state === "waits") await keep(tx, { state: "left", why, at: new Date().toISOString() });
}

/** The books the store is to move into at the next good read, or null when it isn't to. */
export async function booksToMoveInto(tx?: Tx): Promise<Plugin | null> {
  if ((await storedWhere(tx)) !== "portal") return null;
  const books = await booksCatalog(tx);
  if (!books?.slots["store.catalog"]?.portalLinks) return null;
  const now = await moveState(tx);
  return now === null || now.state === "waits" ? books : null;
}

/** How long the move waits for any one lock: past it nothing moves, and it is tried again as after any failed read. */
export const MOVE_LOCK_TIMEOUT = "5s";

/**
 * The store's own locks for the move, in the order Store settings takes them, after the books' (./sync.ts: the roster
 * lock, then the connection) and before the catalog's and the items'. The roster lock comes first because turning the
 * books off takes it and then `plugins.on`, and because a roster refresh holds it while it asks QuickBooks: nothing a
 * family needs is held while the move waits for that. Checkout holds the store's setting FOR SHARE while it makes an order, so one under way
 * ends before this goes on and none starts until it commits; and neither the store nor what is on can change meanwhile.
 * Answers whether the store is still to move into these books.
 */
export async function lockForMove(tx: Tx, plugin: Plugin): Promise<boolean> {
  await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, STORE_WHERE_KEY)).for("update");
  await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY)).for("share");
  return (await booksToMoveInto(tx))?.key === plugin.key;
}

/** The portal's items in the store's own order, the database's: shown first, by place, name and id. */
const portal = and(eq(storeItem.source, "portal"), isNull(storeItem.goneAt));
const inStoreOrder = (q: Tx | typeof db) => q.select().from(storeItem).where(portal).orderBy(desc(storeItem.shown), asc(storeItem.place), asc(storeItem.name), asc(storeItem.id));

/** Which items become which product: the first in the store's order of those tied to each product that can be sold. */
function becoming(items: readonly { id: string }[], links: ReadonlyMap<string, StorePortalLink>): Map<string, string> {
  const becomes = new Map<string, string>(), taken = new Set<string>();
  for (const i of items) {
    const link = links.get(i.id);
    if (!link?.sold || taken.has(link.product)) continue;
    taken.add(link.product);
    becomes.set(i.id, link.product);
  }
  return becomes;
}

/**
 * Of the items families see, those the move would hide as things stand in the list last read, for Store items to say
 * before it; null until a whole list has been read (what a product's price is isn't known before). None when the move
 * would wait instead, as families would be left with nothing (moveIntoBooks()).
 */
export async function hiddenByMove(books: Plugin): Promise<Set<string> | null> {
  const items = await inStoreOrder(db);
  const links = await books.slots["store.catalog"]?.portalPreview?.(items.map((i) => i.id)) ?? null;
  if (links === null) return null;
  const becomes = becoming(items, links);
  const shown = items.filter((i) => i.shown);
  const [seen] = becomes.size === 0 ? [] : await db.select({ id: storeOption.id }).from(storeOption)
    .where(and(inArray(storeOption.itemId, shown.filter((i) => becomes.has(i.id)).map((i) => i.id)), isNull(storeOption.goneAt))).limit(1);
  return new Set(seen ? shown.filter((i) => !becomes.has(i.id)).map((i) => i.id) : []);
}

/**
 * The move, inside the save of a good read and under its locks: `sold` is every product the read says can be sold, and
 * `scope` the company it read. Answers why it waits, with nothing changed but that being kept, or null once moved.
 */
export async function moveIntoBooks(tx: Tx, plugin: Plugin, o: { scope: string; sold: ReadonlySet<string>; actor: Actor }): Promise<MoveWait | "read_again" | null> {
  const at = new Date().toISOString();
  const wait = async (why: MoveWait): Promise<MoveWait> => { await keep(tx, { state: "waits", why, at }); return why; };
  // Held in id order, then taken in the store's own order, the database's: shown first, by place, name and id.
  await tx.select({ id: storeItem.id }).from(storeItem).where(portal).orderBy(asc(storeItem.id)).for("update");
  const items = await inStoreOrder(tx);
  const ids = items.map((i) => i.id);
  const links = await plugin.slots["store.catalog"]!.portalLinks!(tx, o.scope, ids);
  // A newer list says otherwise of one: before anything is written. From here the read and the list are one.
  for (const link of links.values()) if (o.sold.has(link.product) !== link.sold) return "read_again";
  const becomes = becoming(items, links);
  const taken = new Set(becomes.values());
  const cantBeSold = items.filter((i) => links.get(i.id)?.sold === false).length, shared = links.size - cantBeSold - becomes.size;
  if (o.sold.size === 0) return wait("nothing_to_sell"); // after the two have been seen to agree
  if (taken.size > 0) {
    const [there] = await tx.select({ id: storeItem.id }).from(storeItem)
      .where(and(eq(storeItem.source, plugin.key), inArray(storeItem.sourceId, [...taken]), not(like(storeItem.sourceId, "ended-%")))).limit(1);
    if (there) return wait("already_there");
  }
  const sizes = new Set(ids.length === 0 ? [] : (await tx.select({ itemId: storeOption.itemId }).from(storeOption)
    .where(and(inArray(storeOption.itemId, ids), isNull(storeOption.goneAt)))).map((s) => s.itemId));
  const seen = items.filter((i) => i.shown && sizes.has(i.id));
  if (seen.length > 0 && !seen.some((i) => becomes.has(i.id))) return wait("would_be_empty");

  const now = new Date();
  for (const i of items) {
    const product = becomes.get(i.id);
    if (product !== undefined) await tx.update(storeItem).set({ source: plugin.key, sourceId: product, ownSizes: true, ownDescription: i.description, updatedAt: now }).where(eq(storeItem.id, i.id));
    else if (i.shown) await tx.update(storeItem).set({ shown: false, updatedAt: now }).where(eq(storeItem.id, i.id));
  }
  const value = { where: plugin.key };
  await tx.update(setting).set({ value, updatedAt: now }).where(eq(setting.key, STORE_WHERE_KEY));
  await keep(tx, { state: "moved", at });
  await writeAudit({ actor: o.actor, action: "store.where.changed", before: { where: "portal" },
    after: { ...value, why: "qbo_native", moved: becomes.size, needOwnItem: items.length - becomes.size, shared, cantBeSold, hidden: items.filter((i) => i.shown && !becomes.has(i.id)).length,
      // What each item was, as the move and the read's save change it: its name, whether families saw it, and its product.
      items: items.map((i) => ({ id: i.id, name: i.name, shown: i.shown, product: links.get(i.id)?.product ?? null,
        outcome: becomes.has(i.id) ? "moved" : !links.has(i.id) ? "no_product" : o.sold.has(links.get(i.id)!.product) ? "shared" : "cant_be_sold" })) } }, tx);
  return null;
}
