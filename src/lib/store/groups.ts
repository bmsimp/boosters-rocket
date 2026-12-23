// Staff only: Group as sizes (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 9.3, the owner's
// answer 1 of 9.6): for a club that keeps one item per size at its source ("T-shirt Youth M", "T-shirt Youth L" in
// QuickBooks), several of the source's single items become one store item with a size for each. Each size stays its
// source's own item, with its price and count read from there (src/lib/store/sync.ts routes each to its size), and is
// the line of its own order line. The sizes move with their holds, bag lines and order lines: a size is the same row.
// Ungroup gives each its own item again. No parent code may import it (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts). Every write is one transaction with its audit row.
import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { storeItem, storeOption, storePhoto } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { MAX_SIZES, sourceText } from "./rules";
import type { Done, StaffOp } from "./staff";
import { GROUP_PREFIX } from "./sync";
import { storeWhere } from "./where";

const refuse = (...errors: string[]): Done => ({ ok: false, errors });
const CHANGED = "The items changed since the page was drawn. Reload the page and choose them again.";

/**
 * Groups these items as sizes of one new item, named `name`, each size named by `sizeNames` in the same order. Only
 * items of the club's store, from a source the store adds to, still sold, each the source's single item with its one
 * size (not a group, not sizes kept here). The new item is shown when any of them was, at the first one's place, with
 * the first photo among them; they are kept, hidden, for their orders.
 */
export async function groupItems(itemIds: readonly string[], name: string, sizeNames: readonly string[], op: StaffOp): Promise<Done & { itemId?: string }> {
  const ids = [...new Set(itemIds)];
  if (ids.length < 2) return refuse("Choose two or more items to group as sizes.");
  if (ids.length > MAX_SIZES) return refuse(`An item has ${MAX_SIZES} sizes at most.`);
  if (sizeNames.length !== itemIds.length || ids.length !== itemIds.length) return refuse(CHANGED);
  const title = sourceText(name, 200, { oneLine: true });
  if (!title) return refuse("Give the item a name families will see, such as \"Sweatpants\".");
  const sizes = sizeNames.map((s) => sourceText(s, 100, { oneLine: true }));
  if (sizes.some((s) => !s)) return refuse("Give every size a name, such as \"Youth M\".");
  if (new Set(sizes.map((s) => s.toLowerCase())).size !== sizes.length) return refuse("Two sizes have the same name. Give each its own.");
  return db.transaction(async (tx) => {
    const w = await storeWhere(tx);
    if (w.kind !== "provider" || !w.plugin.slots["store.catalog"]?.portalAdditions) return refuse("Items are grouped as sizes only in a store from the club's books.");
    const source = w.plugin.key;
    // The catalog read's own lock (src/lib/store/sync.ts): a read under way finishes first, and none sees half a group.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_sync'), hashtext(${source}))`);
    const items = await tx.select().from(storeItem).where(and(inArray(storeItem.id, ids), eq(storeItem.source, source), isNull(storeItem.goneAt))).orderBy(asc(storeItem.id)).for("update");
    if (items.length !== ids.length) return refuse(CHANGED);
    if (items.some((i) => i.ownSizes || i.sourceId === null || i.sourceId.startsWith(GROUP_PREFIX))) return refuse("Groups, and items with sizes kept here, can't be grouped as sizes.");
    const options = await tx.select().from(storeOption).where(and(inArray(storeOption.itemId, ids), isNull(storeOption.goneAt))).orderBy(asc(storeOption.id)).for("update");
    const oneOf = new Map<string, typeof options[number]>();
    for (const i of items) {
      const mine = options.filter((o) => o.itemId === i.id);
      if (mine.length !== 1 || mine[0]!.sourceId === null) return refuse(`${i.name} has sizes of its own, so it can't be one size of another item.`);
      oneOf.set(i.id, mine[0]!);
    }
    const inOrder = itemIds.map((id) => items.find((i) => i.id === id)!);
    const now = new Date();
    const shown = inOrder.some((i) => i.shown);
    // One mark for the whole group: the most careful of its items', so none ships that couldn't, or without its heavy extra.
    const ships = (["no", "heavy", "yes"] as const).find((m) => inOrder.some((i) => i.ships === m))!;
    const [{ top } = { top: 0 }] = await tx.select({ top: sql<number>`coalesce(max(${storeItem.place}), 0)::int` }).from(storeItem).where(eq(storeItem.source, source));
    const firstShown = inOrder.filter((i) => i.shown).map((i) => i.place);
    const photo = inOrder.find((i) => i.photoId !== null)?.photoId ?? null;
    // Only the photo the group takes leaves its item: the others stay on theirs, for an ungroup.
    if (photo) await tx.update(storeItem).set({ photoId: null }).where(and(inArray(storeItem.id, ids), eq(storeItem.photoId, photo)));
    const [group] = await tx.insert(storeItem).values({ source, sourceId: `${GROUP_PREFIX}${randomUUID()}`, name: title, description: inOrder[0]!.description,
      ownDescription: inOrder.find((i) => i.ownDescription !== "")?.ownDescription ?? "",
      photoId: photo, shown, ships, place: firstShown.length ? Math.min(...firstShown) : top + 1 }).returning({ id: storeItem.id });
    for (let k = 0; k < inOrder.length; k++) {
      await tx.update(storeOption).set({ itemId: group!.id, name: sizes[k]!, place: k + 1, updatedAt: now }).where(eq(storeOption.id, oneOf.get(inOrder[k]!.id)!.id));
    }
    await tx.update(storeItem).set({ goneAt: now, shown: false, updatedAt: now }).where(inArray(storeItem.id, ids));
    await writeAudit({ actor: op.actor, action: "store.items.grouped", permission: op.permission, targetType: "store_item", targetId: group!.id, ip: op.ip,
      before: { items: inOrder.map((i) => ({ id: i.id, name: i.name, shown: i.shown })) }, after: { name: title, shown, sizes } }, tx);
    return { ok: true as const, message: `Grouped as ${title}, with ${sizes.length} sizes.${shown ? "" : " It's hidden until you show it."}`, itemId: group!.id };
  });
}

/**
 * Gives each size of a group its own item again: the source's single item it came from, as it was (its name the
 * source's, one size, hidden or shown and shipped as the group was). Refused while an order not yet paid holds one of its sizes.
 */
export async function ungroupItem(groupId: string, op: StaffOp): Promise<Done> {
  return db.transaction(async (tx) => {
    const w = await storeWhere(tx);
    if (w.kind !== "provider" || !w.plugin.slots["store.catalog"]?.portalAdditions) return refuse("Items are grouped as sizes only in a store from the club's books.");
    const source = w.plugin.key;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_sync'), hashtext(${source}))`);
    const [group] = await tx.select().from(storeItem).where(and(eq(storeItem.id, groupId), eq(storeItem.source, source), isNull(storeItem.goneAt))).for("update");
    if (!group || !group.sourceId?.startsWith(GROUP_PREFIX)) return refuse("That isn't a group of sizes any more. Reload the page.");
    // Gone ones too: each goes back to its own item, still gone, so one that comes back is the same row, with its holds.
    const all = await tx.select().from(storeOption).where(eq(storeOption.itemId, group.id)).orderBy(asc(storeOption.id)).for("update");
    const sizes = all.filter((s) => s.goneAt === null);
    if (all.some((s) => s.held > 0)) return refuse("An order not paid yet holds one of its sizes. Ungroup it once that order is paid or closed.");
    const now = new Date();
    const back: string[] = [];
    for (const s of all.filter((x) => x.sourceId !== null).sort((a, b) => a.place - b.place)) {
      const [member] = await tx.select().from(storeItem).where(and(eq(storeItem.source, source), eq(storeItem.sourceId, s.sourceId!))).for("update");
      const memberId = member ? member.id
        : (await tx.insert(storeItem).values({ source, sourceId: s.sourceId!, name: group.name, description: group.description, shown: false, place: 0 }).returning({ id: storeItem.id }))[0]!.id;
      await tx.update(storeOption).set({ itemId: memberId, name: "One size", place: 1, updatedAt: now }).where(eq(storeOption.id, s.id));
      if (s.goneAt !== null) {
        await tx.update(storeItem).set({ ships: group.ships, ...(member ? {} : { goneAt: now }) }).where(eq(storeItem.id, memberId));
        continue;
      }
      await tx.update(storeItem).set({ goneAt: null, shown: group.shown, ships: group.ships, updatedAt: now }).where(eq(storeItem.id, memberId));
      back.push(memberId);
    }
    await tx.update(storeItem).set({ goneAt: now, shown: false, photoId: null, updatedAt: now }).where(eq(storeItem.id, group.id));
    if (group.photoId && back.length === 0) await tx.delete(storePhoto).where(eq(storePhoto.id, group.photoId));
    else if (group.photoId) {
      // The group's photo goes to the first of its items with none (each other item has kept its own).
      const bare = await tx.select({ id: storeItem.id }).from(storeItem).where(and(inArray(storeItem.id, back), isNull(storeItem.photoId)));
      const to = back.find((id) => bare.some((b) => b.id === id));
      if (to) await tx.update(storeItem).set({ photoId: group.photoId }).where(eq(storeItem.id, to));
      else await tx.delete(storePhoto).where(eq(storePhoto.id, group.photoId));
    }
    await writeAudit({ actor: op.actor, action: "store.items.ungrouped", permission: op.permission, targetType: "store_item", targetId: group.id, ip: op.ip,
      before: { name: group.name, sizes: sizes.map((s) => s.name) }, after: { items: back } }, tx);
    return { ok: true as const, message: back.length > 0 ? "Ungrouped. Each size is its own item again, with its name from the club's books." : "Removed. Its items come back separately, hidden, if they can be sold again." };
  });
}
