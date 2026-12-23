// The copy of a store plugin's catalog into the core's tables (docs/superpowers/specs/2026-11-29-store-plugin-design.md,
// section 4), so every parent page reads the core's own rows and asks the store nothing. Each item and size is matched
// by the source's own id; its words are kept as text, tidied and cut to size (sourceText()), never as markup. What the
// source no longer sells is kept with `gone_at`, so orders still name it, and is never shown again. A new item starts
// hidden: staff choose what families see. One audit row of counts for the read. Read by the worker and by Store items'
// "Read the items again"; it reads no family.
//
// What the store adds to a source's items (the store spec's section 9.3, QuickBooks'): an item whose sizes are kept in
// the portal (`own_sizes`) keeps them as they are, its words still the source's, but for a size whose price staff left
// blank (`price_follows`), which takes the source's new price while that is above 0; and a size grouped from one of the
// source's single items (Group as sizes: its group's `source_id` starts `group-`, each size's is the item's own) takes
// that item's price and count, its name staff's, the item itself never shown alone again while it is in a group.
import "server-only";
import { and, asc, eq, isNotNull, isNull, like, ne, notInArray, notLike, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { setting, storeItem, storeOption } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import type { Plugin, StoreCatalogItem } from "@/plugins/types";
import { lockForMove, MOVE_LOCK_TIMEOUT, moveIntoBooks, type MovePress, type MoveRefused } from "./books-move";
import { noteAddresses, photoAddress } from "./photo-copy";
import { sourcePriceOf, sourceText } from "./rules";

/** What a group's `source_id` starts with: an item the store made of several of the source's (Group as sizes). */
export const GROUP_PREFIX = "group-";

/** At most this many items, and sizes of one item, are kept from one read: a catalog bigger than that is cut, and says so. */
export const MAX_ITEMS = 500;
export const MAX_OPTIONS = 60;
const MAX_PRICE = 10_000_000;

/** `stock` undefined: the source keeps none, so the portal's own count is left as it is. */
type CleanOption = { sourceId: string; name: string; priceCents: number; stock: number | null | undefined };
/**
 * An item kept from a read. `whole`: every size the source gave was kept, so a size not among them is no longer sold;
 * when some were cut or couldn't be read, sizes not among them are left as they were. `photoUrl` undefined: the source
 * says nothing of its photo, so the photo it has stays.
 */
type CleanItem = { sourceId: string; name: string; description: string; options: CleanOption[]; whole: boolean; photoUrl?: string | null };

/** One item as the source gave it, checked: null when it can't be kept (no id, no name, no size with a price). */
export function cleanItem(i: StoreCatalogItem): CleanItem | null {
  const sourceId = sourceText(i?.sourceId, 200), name = sourceText(i?.name, 200, { oneLine: true });
  if (!sourceId || !name || !Array.isArray(i.options)) return null;
  const seen = new Set<string>();
  const options = i.options.slice(0, MAX_OPTIONS).flatMap((o): CleanOption[] => {
    const id = sourceText(o?.sourceId, 200), oname = sourceText(o?.name, 100, { oneLine: true }) || "One size";
    const price = o?.priceCents, stock = o?.stock;
    if (!id || seen.has(id) || !Number.isInteger(price) || price < 0 || price > MAX_PRICE) return [];
    if (stock !== null && stock !== undefined && !(Number.isInteger(stock) && stock >= 0)) return [];
    seen.add(id);
    return [{ sourceId: id, name: oname, priceCents: price, stock: stock === null || stock === undefined ? stock : Math.min(stock, 1_000_000) }];
  });
  return options.length ? { sourceId, name, description: sourceText(i.description, 4000), options, whole: options.length === i.options.length, photoUrl: photoAddress(i.photoUrl) } : null;
}

/** The source's id of an item that couldn't be kept this read, so it isn't taken for one the source stopped selling. */
const idOf = (i: unknown): string => sourceText((i as { sourceId?: unknown } | null)?.sourceId, 200);

export type SyncResult = { ok: true; items: number; added: number; gone: number; skipped: number; /** Why a confirmed press didn't move the portal's store into the books, with nothing of the store saved. */ refused?: MoveRefused; /** The portal's store moved into the books. */ moved?: true } | { ok: false; why: string };

/**
 * Reads the plugin's catalog and keeps it. A read that fails, or answers nothing while items are kept, changes nothing
 * (a source answering empty by mistake would otherwise take the whole store away). Only an item the source no longer
 * gives at all is marked gone: one it gave but that couldn't be read this time is left as it was, shown or not, and a
 * read cut at MAX_ITEMS marks nothing gone.
 *
 * `review`: the store is the portal's, and staff may move it into these books (./books-move.ts). Such a read keeps
 * nothing of the store and never moves it: its list, kept by the books, is what staff look at before they confirm.
 * `press`: staff's confirmed press, which alone moves it. Only moveStoreNow() (./pace.ts) gives one.
 */
export async function syncCatalog(plugin: Plugin, actor: Actor = { door: "system", id: null, label: "store" }, o: { asked?: boolean; now?: Date; signal?: AbortSignal; review?: boolean; press?: MovePress } = {}): Promise<SyncResult> {
  const review = o.review === true || o.press !== undefined;
  const catalog = plugin.slots["store.catalog"];
  if (!catalog) return { ok: false, why: "no_catalog" };
  const source = plugin.key;
  // Read before the source is asked: how open orders stand, for its counts; and, for a paced catalog, the items here
  // now. One added or given its source's id while the source answers (an item staff have just made there) may be
  // missing from an answer that began before it, and the next read is a long time off: it is never marked gone by this one.
  const scope = catalog.pace ? await catalog.pace.scope() : null;
  if (catalog.pace && scope === null) return { ok: false, why: "read_failed" }; // nothing can be read, so nothing is asked
  const before = await catalog.counts?.before();
  const here = catalog.pace ? new Set((await db.select({ id: storeItem.id, sourceId: storeItem.sourceId }).from(storeItem)
    .where(and(eq(storeItem.source, source), isNull(storeItem.goneAt)))).map((r) => `${r.id}:${r.sourceId}`)) : null;
  let read: StoreCatalogItem[];
  try {
    read = await catalog.read({ asked: o.asked ?? false, now: o.now ?? new Date(), signal: o.signal });
  } catch {
    return { ok: false, why: "read_failed" };
  }
  if (!Array.isArray(read)) return { ok: false, why: "read_failed" };
  const items: CleanItem[] = [];
  const ids = new Set<string>();
  const given = new Set(read.map(idOf).filter(Boolean));
  let skipped = 0;
  for (const raw of read.slice(0, MAX_ITEMS)) {
    const c = cleanItem(raw);
    if (!c || ids.has(c.sourceId)) { skipped += 1; continue; }
    ids.add(c.sourceId);
    items.push(c);
  }
  const cut = read.length > MAX_ITEMS;
  skipped += Math.max(0, read.length - MAX_ITEMS);
  // Every product the read says can be sold, past the number listed too, with its words: what the move checks an item's
  // product against.
  const sold = new Map((o.press ? read : []).flatMap((r) => { const c = cleanItem(r); return c ? [[c.sourceId, { name: c.name, description: c.description }] as const] : []; }));
  return db.transaction(async (tx): Promise<SyncResult> => {
    // A paced read's save waits for no lock for long: it ends with its read, and a move holds up nothing families need.
    if (catalog.pace) await tx.execute(sql`select set_config('lock_timeout', ${review ? MOVE_LOCK_TIMEOUT : "10s"}, true)`);
    // What was read is no longer what would be (another company was connected): nothing of it is kept.
    if (catalog.pace && !(await catalog.pace.still(tx, scope!))) return { ok: false as const, why: "moved" };
    // Cut off while it waited: its claim is ending, and another read may begin.
    if (o.signal?.aborted) return { ok: false as const, why: "cut_off" };
    // The portal's store, which staff may move into these books (section 9.5): the books' own locks first (the roster's
    // above, the connection's here). Without their confirmed press it ends here, whatever was read. With one, the
    // store's locks next: no longer to be moved (it moved meanwhile, was chosen, or the books were turned off), and it
    // saves nothing.
    if (review && !(await catalog.moveReady?.(tx, scope!))) return { ok: false as const, why: "not_ready" };
    if (review && !o.press) return { ok: true as const, items: items.length, added: 0, gone: 0, skipped };
    if (o.press && !(await lockForMove(tx, plugin))) return { ok: true as const, items: 0, added: 0, gone: 0, skipped: 0 };
    // One save at a time per source. A read that began before one already saved is out of date, and saves nothing.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_sync'), hashtext(${source}))`);
    const kept = await tx.select({ id: storeItem.id, sourceId: storeItem.sourceId }).from(storeItem).where(and(eq(storeItem.source, source), isNull(storeItem.goneAt)));
    if (items.length === 0 && kept.length > 0) return { ok: false as const, why: "empty_answer" };
    if (before) {
      const key = `store.catalog.saved.${source}`;
      const [last] = await tx.select({ newer: sql<boolean>`(${setting.value}->>'at')::timestamptz > ${before.at}::timestamptz and (${setting.value}->>'at')::timestamptz <= clock_timestamp()` }).from(setting).where(eq(setting.key, key));
      if (last?.newer) return { ok: true as const, items: items.length, added: 0, gone: 0, skipped };
      if (!o.press) await tx.insert(setting).values({ key, value: { at: before.at } }).onConflictDoUpdate({ target: setting.key, set: { value: { at: before.at }, updatedAt: new Date() } });
    }
    if (o.press) {
      const refused = await moveIntoBooks(tx, plugin, { scope: scope!, sold, actor, press: o.press });
      if (refused === "read_again") return { ok: false as const, why: "read_again" };
      if (refused) return { ok: true as const, items: 0, added: 0, gone: 0, skipped: 0, refused };
      if (before) await tx.insert(setting).values({ key: `store.catalog.saved.${source}`, value: { at: before.at } })
        .onConflictDoUpdate({ target: setting.key, set: { value: { at: before.at }, updatedAt: new Date() } });
    }
    // An item staff changed at the source while this read was being made: what the source answered to that stands.
    const changed = before && catalog.changedSince ? await catalog.changedSince(tx, scope ?? "", before.at) : null;
    if (changed) {
      // One retired there since: what this answer still says of it is older, so it stays gone.
      for (const [id, c] of changed) if (c === "retired") given.delete(id);
      items.splice(0, items.length, ...items.filter((i) => changed.get(i.sourceId) !== "retired"));
      items.forEach((i, at) => {
        const c = changed.get(i.sourceId);
        if (c && c !== "retired") items[at] = { ...i, name: sourceText(c.name, 200, { oneLine: true }) || i.name, description: sourceText(c.description, 4000),
          options: i.options.map((op) => ({ ...op, priceCents: c.priceCents !== null && c.priceCents > 0 ? c.priceCents : op.priceCents })) };
      });
      // One the read left out as it had no price then, which staff have priced since, is still sold.
      for (const [id, c] of changed) if (c !== "retired" && c.priceCents !== null && c.priceCents > 0) given.add(id);
    }
    const now = new Date();
    // What to keep as the stock of a size its source counts: what is left to promise, and what the size's own open
    // orders hold of it. A number that isn't sure is kept only for a new size; any other keeps the one it had.
    let stockOf = (o: CleanOption, row?: { stock: number | null; held: number; stockAtSource: boolean } | undefined): number | null | undefined => (void row, o.stock);
    const rowOf = new Map<string, { id: string; stock: number | null; held: number; stockAtSource: boolean }>();
    if (catalog.counts && before) {
      // Every size of the source is held, in id order, as checkout and a payment hold them, so no order changes between
      // working out what is left and saving it.
      const rows = await tx.select({ id: storeOption.id, itemId: storeOption.itemId, sourceId: storeOption.sourceId, stock: storeOption.stock, held: storeOption.held, stockAtSource: storeOption.stockAtSource })
        .from(storeOption).innerJoin(storeItem, eq(storeItem.id, storeOption.itemId)).where(eq(storeItem.source, source)).orderBy(asc(storeOption.id)).for("update", { of: storeOption });
      for (const r of rows) { rowOf.set(r.id, r); if (r.sourceId !== null) rowOf.set(`${r.itemId}:${r.sourceId}`, r); }
      const counts = new Map(items.flatMap((i) => i.options.flatMap((op): [string, number][] => (typeof op.stock === "number" ? [[op.sourceId, op.stock]] : []))));
      const left = await catalog.counts.left(tx, before, { at: before.at, scope: scope ?? "", counts });
      stockOf = (o, row) => {
        if (typeof o.stock !== "number") return o.stock;
        const l = left.get(o.sourceId);
        if (l === undefined) return undefined;
        return !l.sure && row?.stockAtSource ? row.stock : l.left + (row?.held ?? 0);
      };
    }
    // The sizes the store grouped from the source's single items: each member's id leads to its group's size.
    const members = await tx.select({ id: storeOption.id, sourceId: storeOption.sourceId }).from(storeOption).innerJoin(storeItem, eq(storeItem.id, storeOption.itemId))
      .where(and(eq(storeItem.source, source), isNull(storeItem.goneAt), like(storeItem.sourceId, `${GROUP_PREFIX}%`), isNotNull(storeOption.sourceId)));
    const memberOf = new Map(members.map((m) => [m.sourceId!, m.id]));
    let added = 0;
    const [{ top } = { top: 0 }] = await tx.select({ top: sql<number>`coalesce(max(${storeItem.place}), 0)::int` }).from(storeItem).where(eq(storeItem.source, source));
    let place = top;
    // Each item's photo at the source now, for the store job to copy (./photo-copy.ts).
    const photos = new Map<string, string | null>();
    for (const i of items) {
      const member = memberOf.get(i.sourceId);
      if (member && i.options.length === 1) {
        const o = i.options[0]!, stock = stockOf(o, rowOf.get(member));
        await tx.update(storeOption).set({ priceCents: o.priceCents, ...(stock === undefined ? { stockAtSource: false } : { stock, stockAtSource: !!catalog.counts && stock !== null }), goneAt: null, updatedAt: now })
          .where(eq(storeOption.id, member));
        continue;
      }
      const [had] = await tx.select({ id: storeItem.id, ownSizes: storeItem.ownSizes }).from(storeItem).where(and(eq(storeItem.source, source), eq(storeItem.sourceId, i.sourceId)));
      let itemId = had?.id;
      if (had && i.photoUrl !== undefined) photos.set(had.id, i.photoUrl);
      if (had?.ownSizes) {
        // Its sizes are the portal's: only its words are the source's, and the price of each size that follows it. A
        // price of 0 or none there is no price to follow, so such a size keeps its last one: also when it was found so
        // while this read, which still holds the older price, was being made.
        const newer = changed?.get(i.sourceId);
        const priceCents = sourcePriceOf(newer && newer !== "retired" ? newer.priceCents : i.options[0]!.priceCents);
        await tx.update(storeItem).set({ name: i.name, description: i.description, sourcePriceCents: priceCents, goneAt: null, retiredAt: null, updatedAt: now }).where(eq(storeItem.id, had.id));
        if (priceCents !== null) await tx.update(storeOption).set({ priceCents, updatedAt: now })
          .where(and(eq(storeOption.itemId, had.id), eq(storeOption.priceFollows, true), isNull(storeOption.goneAt), ne(storeOption.priceCents, priceCents)));
        continue;
      }
      if (itemId) {
        await tx.update(storeItem).set({ name: i.name, description: i.description, goneAt: null, retiredAt: null, updatedAt: now }).where(eq(storeItem.id, itemId));
      } else {
        place += 1;
        const [row] = await tx.insert(storeItem).values({ source, sourceId: i.sourceId, name: i.name, description: i.description, shown: false, place }).returning({ id: storeItem.id });
        itemId = row!.id;
        added += 1;
        if (i.photoUrl !== undefined) photos.set(itemId, i.photoUrl);
      }
      let at = 0;
      for (const o of i.options) {
        at += 1;
        const stock = stockOf(o, rowOf.get(`${itemId}:${o.sourceId}`));
        const atSource = !!catalog.counts && stock !== undefined && stock !== null; // Square's are its own, as before
        await tx.insert(storeOption).values({ itemId, sourceId: o.sourceId, name: o.name, priceCents: o.priceCents, stock: stock ?? null, stockAtSource: atSource, place: at })
          .onConflictDoUpdate({ target: [storeOption.itemId, storeOption.sourceId], targetWhere: sql`source_id is not null`,
            set: { name: o.name, priceCents: o.priceCents, ...(stock === undefined ? { stockAtSource: false } : { stock, stockAtSource: atSource }), place: at, goneAt: null, updatedAt: now } });
      }
      if (i.whole) {
        await tx.update(storeOption).set({ goneAt: now, updatedAt: now })
          .where(and(eq(storeOption.itemId, itemId), isNull(storeOption.goneAt), notInArray(storeOption.sourceId, i.options.map((o) => o.sourceId))));
      }
    }
    // A group is the store's own, never given by the source: only its sizes go, each when its item does.
    const since = here === null ? [] : kept.filter((k) => !here.has(`${k.id}:${k.sourceId}`)).map((k) => k.id);
    const gone = cut ? [] : await tx.update(storeItem).set({ goneAt: now, shown: false, updatedAt: now })
      .where(and(eq(storeItem.source, source), isNull(storeItem.goneAt), or(isNull(storeItem.sourceId), notLike(storeItem.sourceId, `${GROUP_PREFIX}%`)),
        ...(given.size ? [notInArray(storeItem.sourceId, [...given])] : []), ...(since.length ? [notInArray(storeItem.id, since)] : [])))
      .returning({ id: storeItem.id });
    const goneMembers = [...memberOf].filter(([sourceId]) => !given.has(sourceId)).map(([, id]) => id);
    if (!cut) for (const id of goneMembers) await tx.update(storeOption).set({ goneAt: now, updatedAt: now }).where(and(eq(storeOption.id, id), isNull(storeOption.goneAt)));
    const photosRemoved = await noteAddresses(tx, source, photos);
    await writeAudit({ actor, action: "store.catalog.read", after: { source, items: items.length, added, gone: gone.length, skipped, ...(photosRemoved > 0 ? { photosRemoved } : {}) } }, tx);
    return { ok: true as const, items: items.length, added, gone: gone.length, skipped, ...(o.press ? { moved: true as const } : {}) };
  }).catch((e: unknown): SyncResult => {
    if (catalog.pace && lockTimedOut(e)) return { ok: false, why: "busy" };
    throw e;
  });
}

/** Whether a lock wasn't had in time (Postgres' 55P03), which Drizzle wraps in its own error. */
const lockTimedOut = (e: unknown): boolean => [e, (e as { cause?: unknown } | null)?.cause].some((x) => (x as { code?: unknown } | null | undefined)?.code === "55P03");
