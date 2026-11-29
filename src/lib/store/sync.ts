// The copy of a store plugin's catalog into the core's tables (docs/superpowers/specs/2026-11-29-store-plugin-design.md,
// section 4), so every parent page reads the core's own rows and asks the store nothing. Each item and size is matched
// by the source's own id; its words are kept as text, tidied and cut to size (sourceText()), never as markup. What the
// source no longer sells is kept with `gone_at`, so orders still name it, and is never shown again. A new item starts
// hidden: staff choose what families see. One audit row of counts for the read. Read by the worker and by Store items'
// "Read the items again"; it reads no family.
import "server-only";
import { and, eq, isNull, notInArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { storeItem, storeOption } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import type { Plugin, StoreCatalogItem } from "@/plugins/types";
import { sourceText } from "./rules";

/** At most this many items, and sizes of one item, are kept from one read: a catalog bigger than that is cut, and says so. */
export const MAX_ITEMS = 500;
export const MAX_OPTIONS = 60;
const MAX_PRICE = 10_000_000;

type CleanItem = { sourceId: string; name: string; description: string; options: { sourceId: string; name: string; priceCents: number; stock: number | null }[] };

/** One item as the source gave it, checked: null when it can't be kept (no id, no name, no size with a price). */
export function cleanItem(i: StoreCatalogItem): CleanItem | null {
  const sourceId = sourceText(i?.sourceId, 200), name = sourceText(i?.name, 200);
  if (!sourceId || !name || !Array.isArray(i.options)) return null;
  const seen = new Set<string>();
  const options = i.options.slice(0, MAX_OPTIONS).flatMap((o) => {
    const id = sourceText(o?.sourceId, 200), oname = sourceText(o?.name, 100) || "One size";
    const price = o?.priceCents, stock = o?.stock;
    if (!id || seen.has(id) || !Number.isInteger(price) || price < 0 || price > MAX_PRICE) return [];
    if (stock !== null && !(Number.isInteger(stock) && stock >= 0)) return [];
    seen.add(id);
    return [{ sourceId: id, name: oname, priceCents: price, stock: stock === null ? null : Math.min(stock, 1_000_000) }];
  });
  return options.length ? { sourceId, name, description: sourceText(i.description, 4000), options } : null;
}

export type SyncResult = { ok: true; items: number; added: number; gone: number; skipped: number } | { ok: false; why: string };

/**
 * Reads the plugin's catalog and keeps it. A read that fails, or answers nothing while items are kept, changes nothing
 * (a source answering empty by mistake would otherwise take the whole store away).
 */
export async function syncCatalog(plugin: Plugin, actor: Actor = { door: "system", id: null, label: "store" }): Promise<SyncResult> {
  const catalog = plugin.slots["store.catalog"];
  if (!catalog) return { ok: false, why: "no_catalog" };
  let read: StoreCatalogItem[];
  try {
    read = await catalog.read();
  } catch {
    return { ok: false, why: "read_failed" };
  }
  if (!Array.isArray(read)) return { ok: false, why: "read_failed" };
  const items: CleanItem[] = [];
  const ids = new Set<string>();
  let skipped = 0;
  for (const raw of read.slice(0, MAX_ITEMS)) {
    const c = cleanItem(raw);
    if (!c || ids.has(c.sourceId)) { skipped += 1; continue; }
    ids.add(c.sourceId);
    items.push(c);
  }
  skipped += Math.max(0, read.length - MAX_ITEMS);
  const source = plugin.key;
  return db.transaction(async (tx) => {
    // One read at a time per source: a second waits, then reads what the first left.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_sync'), hashtext(${source}))`);
    const kept = await tx.select({ id: storeItem.id }).from(storeItem).where(and(eq(storeItem.source, source), isNull(storeItem.goneAt)));
    if (items.length === 0 && kept.length > 0) return { ok: false as const, why: "empty_answer" };
    const now = new Date();
    let added = 0;
    const [{ top } = { top: 0 }] = await tx.select({ top: sql<number>`coalesce(max(${storeItem.place}), 0)::int` }).from(storeItem).where(eq(storeItem.source, source));
    let place = top;
    for (const i of items) {
      const [had] = await tx.select({ id: storeItem.id }).from(storeItem).where(and(eq(storeItem.source, source), eq(storeItem.sourceId, i.sourceId)));
      let itemId = had?.id;
      if (itemId) {
        await tx.update(storeItem).set({ name: i.name, description: i.description, goneAt: null, updatedAt: now }).where(eq(storeItem.id, itemId));
      } else {
        place += 1;
        const [row] = await tx.insert(storeItem).values({ source, sourceId: i.sourceId, name: i.name, description: i.description, shown: false, place }).returning({ id: storeItem.id });
        itemId = row!.id;
        added += 1;
      }
      let at = 0;
      for (const o of i.options) {
        at += 1;
        await tx.insert(storeOption).values({ itemId, sourceId: o.sourceId, name: o.name, priceCents: o.priceCents, stock: o.stock, place: at })
          .onConflictDoUpdate({ target: [storeOption.itemId, storeOption.sourceId], targetWhere: sql`source_id is not null`,
            set: { name: o.name, priceCents: o.priceCents, stock: o.stock, place: at, goneAt: null, updatedAt: now } });
      }
      await tx.update(storeOption).set({ goneAt: now, updatedAt: now })
        .where(and(eq(storeOption.itemId, itemId), isNull(storeOption.goneAt), notInArray(storeOption.sourceId, i.options.map((o) => o.sourceId))));
    }
    const gone = await tx.update(storeItem).set({ goneAt: now, shown: false, updatedAt: now })
      .where(and(eq(storeItem.source, source), isNull(storeItem.goneAt), ...(ids.size ? [notInArray(storeItem.sourceId, [...ids])] : [])))
      .returning({ id: storeItem.id });
    await writeAudit({ actor, action: "store.catalog.read", after: { source, items: items.length, added, gone: gone.length, skipped } }, tx);
    return { ok: true as const, items: items.length, added, gone: gone.length, skipped };
  });
}
