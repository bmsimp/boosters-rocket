// Staff and worker only: the move of the portal's own store into the club's books (the store spec, section 9.5), for a
// club whose store was the portal's, with QuickBooks on, when slice Q1 came. An upgrade changes nothing: the first
// complete read of the books' items that passes every check moves the store, in that read's own save (./sync.ts), so
// the move and the items it was checked against are kept together or not at all. Until then the store is the portal's
// own, its checkout as it was. It moves once, and only by itself while nobody has chosen:
//
// - A club that has chosen where its store is since (Store settings), or turned its books on since, is never moved:
//   section 9.5 doesn't say what they want, so an Admin chooses in Store settings (`leave()`).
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
import { and, asc, eq, inArray, isNull, like, not } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/lib/db/client";
import { setting, storeItem, storeOption } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { PLUGINS_ON_KEY, type Plugin } from "@/plugins/types";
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

/**
 * The locks the move needs first, in the order Store settings takes them, before the read's own (./sync.ts: the
 * roster's, then the catalog's). Checkout holds the store's setting FOR SHARE while it makes an order, so one under way
 * ends before this goes on and none starts until it commits; and neither the store nor what is on can change meanwhile.
 * Answers whether the store is still to move into these books.
 */
export async function lockForMove(tx: Tx, plugin: Plugin): Promise<boolean> {
  await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, STORE_WHERE_KEY)).for("update");
  await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY)).for("share");
  return (await booksToMoveInto(tx))?.key === plugin.key;
}

/**
 * The move, inside the save of a good read and under its locks: `sold` is every product the read says can be sold, and
 * `scope` the company it read. Answers why it waits, with nothing changed but that being kept, or null once moved.
 */
export async function moveIntoBooks(tx: Tx, plugin: Plugin, o: { scope: string; sold: ReadonlySet<string>; actor: Actor }): Promise<MoveWait | null> {
  const at = new Date().toISOString();
  const wait = async (why: MoveWait): Promise<MoveWait> => { await keep(tx, { state: "waits", why, at }); return why; };
  if (o.sold.size === 0) return wait("nothing_to_sell");
  // Held in id order; each is put in the store's order after (families' own: shown first, by place, name and id).
  const items = (await tx.select().from(storeItem).where(and(eq(storeItem.source, "portal"), isNull(storeItem.goneAt))).orderBy(asc(storeItem.id)).for("update"))
    .sort((a, b) => Number(b.shown) - Number(a.shown) || a.place - b.place || (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1));
  const ids = items.map((i) => i.id);
  const links = await plugin.slots["store.catalog"]!.portalLinks!(tx, o.scope, ids);
  const becomes = new Map<string, string>(); // item to product, one item a product
  const taken = new Set<string>();
  let shared = 0, cantBeSold = 0;
  for (const i of items) {
    const product = links.get(i.id);
    if (product === undefined) continue;
    if (!o.sold.has(product)) { cantBeSold += 1; continue; }
    if (taken.has(product)) { shared += 1; continue; }
    taken.add(product);
    becomes.set(i.id, product);
  }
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
    after: { ...value, why: "qbo_native", moved: becomes.size, needOwnItem: items.length - becomes.size, shared, cantBeSold, hidden: items.filter((i) => i.shown && !becomes.has(i.id)).length } }, tx);
  return null;
}
