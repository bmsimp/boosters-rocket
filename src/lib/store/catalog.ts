// Staff only: the portal's own store's catalog (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3,
// slice C2): Add an item and Change this item on Store items, with its photo, its sizes, their prices and stock. The
// photos a form uploads are held by the staff member until the item is saved with one, as a message's files are
// (docs/agents/messages.md). No parent code may import it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts):
// it serves photos still held by a form, and changes what every family can buy. Every write is one transaction with
// its audit row.
import "server-only";
import { and, asc, count, eq, exists, inArray, isNotNull, isNull, not, notExists, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { auditLog, storeItem, storeOption, storePhoto, writeQueue, type StoreItemAdditions } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { typedCents } from "@/lib/seasons/setup";
import { isUuid } from "@/lib/seasons/ids";
import { checkPhoto } from "./photos";
import { MAX_PRICE_CENTS, MAX_SIZES, MAX_STOCK, sourcePriceOf, sourceText, type StorePhotoType } from "./rules";
import type { StaffOp } from "./staff";
import { holdStoreWhere, payWayOf, sourceOf, storeWhere } from "./where";
import type { Plugin, StoreItemProduct } from "@/plugins/types";
import { GROUP_PREFIX } from "./sync";

/** Who changes items: the page's own permission. */
export const ITEMS_PERMISSION = "Store.Items.ReadWrite" as const;
/** The most photos one staff member's forms may hold at once, uploaded and not yet saved with an item. */
export const PHOTOS_HELD_MAX = 10;

const NOT_PORTAL = "Items are added here only while the club's store is the portal's own.";
const GONE = "That item isn't in the store any more. Reload the page.";

/** A photo for a staff page: one an item shows, or one this staff member's form holds. Null for anything else. */
export async function staffPhoto(id: unknown, staffUserId: string): Promise<{ type: StorePhotoType; bytes: Buffer } | null> {
  if (!isUuid(id)) return null;
  const [p] = await db.select({ type: storePhoto.type, bytes: storePhoto.bytes, heldBy: storePhoto.heldBy }).from(storePhoto).where(eq(storePhoto.id, id));
  if (!p) return null;
  if (p.heldBy === null || p.heldBy === staffUserId) return { type: p.type, bytes: p.bytes };
  return null;
}

/**
 * Keeps one photo for an item form, held by its uploader until the item is saved with it: its type read from its bytes
 * and its camera data taken out (checkPhoto()), refused when they already hold PHOTOS_HELD_MAX, audited
 * `store.photo.upload` with its type and size.
 */
export async function uploadPhoto(o: { staffUserId: string; actor: Actor; ip: string | null; bytes: Uint8Array }): Promise<{ ok: true; message: string; photo: { id: string } } | { ok: false; errors: string[] }> {
  const checked = checkPhoto(o.bytes);
  if (!checked.ok) return { ok: false, errors: [checked.error] };
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`booster.store_photo_held:${o.staffUserId}`}))`);
    const [held] = await tx.select({ n: count() }).from(storePhoto).where(and(eq(storePhoto.heldBy, o.staffUserId), notNamed(), not(waitsWithCreate())));
    if ((held?.n ?? 0) >= PHOTOS_HELD_MAX) return { ok: false as const, errors: [`You have ${PHOTOS_HELD_MAX} photos waiting to be saved with an item. Save an item, or try again tomorrow.`] };
    const [p] = await tx.insert(storePhoto).values({ heldBy: o.staffUserId, type: checked.type, size: checked.bytes.byteLength, bytes: Buffer.from(checked.bytes) }).returning({ id: storePhoto.id });
    await writeAudit({ actor: o.actor, action: "store.photo.upload", permission: ITEMS_PERMISSION, targetType: "store_photo", targetId: p!.id,
      after: { type: checked.type, size: checked.bytes.byteLength }, ip: o.ip }, tx);
    return { ok: true as const, message: "Photo added. Save the item to keep it.", photo: { id: p!.id } };
  });
}

/** No item names the photo. */
const notNamed = () => notExists(db.select({ one: sql`1` }).from(storeItem).where(eq(storeItem.photoId, storePhoto.id)));

/**
 * An item on its way to QuickBooks waits with the photo (`StoreItemWrite.additions`): it is that item's until the item
 * is made, or is refused or given up, which lets the photo go by itself. The daily clean-up asks it too.
 */
export const waitsWithCreate = () => exists(db.select({ one: sql`1` }).from(writeQueue).where(and(inArray(writeQueue.state, ["waiting", "stuck"]),
  sql`${writeQueue.request}->>'op' = 'store_item_create'`, sql`${writeQueue.request}->'additions'->>'photo' = ${storePhoto.id}::text`)));

/** A size as Change this item draws it: its words, price and stock, and how many orders not yet paid hold. */
export type EditSize = { id: string; name: string; priceCents: number; stock: number | null; held: number };
/** An item of the portal's own store as its form draws it. */
export type EditItem = { id: string; name: string; description: string; photoId: string | null; shown: boolean; sizes: EditSize[] };

/** Every item of the portal's own store that is still sold, with its sizes, for Store items' Change this item. */
export async function portalItemsForEditing(): Promise<EditItem[]> {
  const items = await db.select().from(storeItem).where(and(eq(storeItem.source, "portal"), isNull(storeItem.goneAt))).orderBy(asc(storeItem.id));
  if (items.length === 0) return [];
  const sizes = await db.select().from(storeOption).where(and(inArray(storeOption.itemId, items.map((i) => i.id)), isNull(storeOption.goneAt)))
    .orderBy(asc(storeOption.place), asc(storeOption.id));
  return items.map((i) => ({ id: i.id, name: i.name, description: i.description, photoId: i.photoId, shown: i.shown,
    sizes: sizes.filter((s) => s.itemId === i.id).map((s) => ({ id: s.id, name: s.name, priceCents: s.priceCents, stock: s.stock, held: s.held })) }));
}

/** What the form sends for one size: its id when it is already the item's, its words, and the stock it showed (`stockWas`). */
export type SizeInput = { id: string | null; name: string; price: string; stock: string; stockWas: string | null };
/**
 * What the form sends for an item: its words, the photo it shows (null for none), and its sizes in their order; and,
 * while the books pay for the store, the product of the books its sales go to (`product`, null for none), left out
 * when the form draws no such field.
 */
export type ItemInput = { name: string; description: string; photo: string | null; sizes: SizeInput[]; product?: string | null };

/** The books' product field of the item form (slot `store.itemProducts`), while the portal's store is paid through the books. */
export type ProductField = { label: string; hint: string; choices: StoreItemProduct[]; chosen: Map<string, StoreItemProduct> };

/** The accounting plugin that pays for the portal's own store and keeps a product per item, or null. */
async function productsPlugin(tx?: Tx): Promise<NonNullable<Plugin["slots"]["store.itemProducts"]> | null> {
  const w = await storeWhere(tx);
  if (w.kind !== "portal") return null;
  const way = await payWayOf(w, tx);
  return way?.kind === "accounting" ? way.plugin.slots["store.itemProducts"] ?? null : null;
}

/** The product field for Store items' forms, with each of these items' product; null while the books don't pay for the store. */
export async function productField(itemIds: readonly string[]): Promise<ProductField | null> {
  const slot = await productsPlugin();
  if (!slot) return null;
  const [choices, chosen] = await Promise.all([slot.choices(), slot.chosen(itemIds)]);
  return { label: slot.label, hint: slot.hint, choices, chosen };
}

/** A refusal from the books' product save, which undoes the item's save with it. */
class ProductRefused extends Error {}

type CheckedSize = { id: string | null; name: string; priceCents: number; follows: boolean; stock: number | null; stockWas: number | null; stockTyped: boolean };
type Checked = { ok: true; name: string; description: string; photo: string | null; sizes: CheckedSize[] } | { ok: false; errors: string[] };

/** A stock count as typed: blank is not counted (null), a whole number up to MAX_STOCK, or undefined for anything else. */
const typedStock = (raw: string): number | null | undefined => {
  const t = raw.trim();
  if (t === "") return null;
  if (!/^\d{1,6}$/.test(t)) return undefined;
  const n = Number(t);
  return n <= MAX_STOCK ? n : undefined;
};

/**
 * What a price left blank follows, for sizes kept here on one of the source's items: its name, its price as last read
 * (null when none above 0 was), and the last price of each size that follows already.
 */
type Follow = { booksName: string; priceCents: number | null; last: ReadonlyMap<string, number> };

/**
 * The form's fields, tidied and checked, every problem said in a sentence naming the field. A blank price is refused
 * unless there is a source's price to `follow`; a size that follows already keeps its last price while there is none.
 */
export function checkItem(input: ItemInput, follow: Follow | null = null): Checked {
  const errors: string[] = [];
  const name = sourceText(input.name, 200, { oneLine: true });
  if (!name) errors.push("Give the item a name.");
  if (typeof input.name === "string" && input.name.trim().length > 200) errors.push("The name is too long (200 characters at most).");
  const description = sourceText(input.description, 4000);
  if (typeof input.description === "string" && input.description.trim().length > 4000) errors.push("The description is too long (4,000 characters at most).");
  if (input.sizes.length === 0) errors.push("Give the item at least one size, such as \"One size\".");
  const c = checkSizes(input.sizes, follow);
  errors.push(...c.errors);
  if (errors.length) return { ok: false, errors };
  return { ok: true, name, description, photo: input.photo, sizes: c.sizes };
}

/** The form's sizes alone, tidied and checked as checkItem() says; there may be none. */
export function checkSizes(input: readonly SizeInput[], follow: Follow | null): { errors: string[]; sizes: CheckedSize[] } {
  const errors: string[] = [];
  if (input.length > MAX_SIZES) errors.push(`An item has ${MAX_SIZES} sizes at most.`);
  const seen = new Set<string>();
  const sizes: CheckedSize[] = [];
  input.forEach((s, i) => {
    const label = sourceText(s.name, 100, { oneLine: true });
    const called = label || `Size ${i + 1}`;
    if (!label) errors.push(`Give size ${i + 1} a name, such as "Youth M" or "One size".`);
    else if (seen.has(label.toLowerCase())) errors.push(`Two sizes are named "${label}". Give each its own name.`);
    seen.add(label.toLowerCase());
    const follows = follow !== null && s.price.trim() === "";
    const cents = follows ? follow.priceCents ?? (s.id === null ? undefined : follow.last.get(s.id)) ?? null : typedCents(s.price);
    if (follows && cents === null) errors.push(`No price above $0 has been read from ${follow.booksName} for this item, so enter ${called}'s price, such as 18 or 18.00.`);
    else if (!follows && (cents === null || cents > MAX_PRICE_CENTS)) errors.push(`Enter ${called}'s price in dollars and cents, such as 18 or 18.00, up to $10,000.`);
    const stock = typedStock(s.stock);
    if (stock === undefined) errors.push(`Enter how many ${called} are in stock as a whole number, or leave it blank to not count them.`);
    const was = s.stockWas === null ? null : typedStock(s.stockWas);
    sizes.push({ id: s.id, name: label, priceCents: cents ?? 0, follows, stock: stock ?? null, stockWas: was ?? null, stockTyped: s.id === null || s.stock.trim() !== (s.stockWas ?? "").trim() });
  });
  return { errors, sizes };
}

const described = (name: string, description: string, photoId: string | null, sizes: readonly { name: string; priceCents: number; stock: number | null }[]) =>
  ({ name, descriptionLength: description.length, photo: photoId !== null, sizes: sizes.map((s) => ({ name: s.name, priceCents: s.priceCents, stock: s.stock })) });

/**
 * Adds an item to the portal's own store (`itemId` null), hidden until staff show it, or changes one: its words, its
 * photo, and its sizes, a size left out of the form kept for the orders that name it but no longer sold (`gone_at`).
 * Only while the club's store is the portal's own, and only for an item of it. The photo must be the one the item shows
 * now, or one this staff member's form holds; a photo the item stops showing is deleted. A size's stock is changed
 * only where the form's count differs from the one it showed, and refused if the count moved since (an order paid in
 * the meantime), so a save never undoes a sale. One transaction with its audit row, `store.item.saved`.
 */
export type Saved = { ok: true; message: string; itemId: string; sizes: (EditSize & { follows?: boolean })[] } | { ok: false; errors: string[] };

export async function saveItem(itemId: string | null, input: ItemInput, staffUserId: string, op: StaffOp): Promise<Saved> {
  const c = checkItem(input);
  if (!c.ok) return c;
  return db.transaction(async (tx): Promise<Saved> => {
    await holdStoreWhere(tx);
    if ((await storeWhere(tx)).kind !== "portal") return { ok: false as const, errors: [NOT_PORTAL] };
    const [item] = itemId === null ? [null] : await tx.select().from(storeItem)
      .where(and(eq(storeItem.id, itemId), eq(storeItem.source, "portal"), isNull(storeItem.goneAt))).for("update");
    if (item === undefined) return { ok: false as const, errors: [GONE] };
    if (c.photo !== null && c.photo !== item?.photoId && !(await photoHeld(tx, c.photo, staffUserId))) {
      return { ok: false as const, errors: [PHOTO_NOT_HELD] };
    }
    // The item's sizes, in id order (the order checkout locks them in), so a save and a checkout never wait on each other in turn.
    const had = item ? await tx.select().from(storeOption).where(and(eq(storeOption.itemId, item.id), isNull(storeOption.goneAt))).orderBy(asc(storeOption.id)).for("update") : [];
    for (const s of c.sizes) {
      if (s.id === null) continue;
      const was = had.find((h) => h.id === s.id);
      if (!was) return { ok: false as const, errors: [`${s.name} isn't one of this item's sizes any more. Close this and open it again.`] };
      if (s.stockTyped && was.stock !== s.stockWas) return { ok: false as const, errors: [`The stock of ${was.name} changed since you opened this, as an order came in. Close this and open it again.`] };
    }
    const now = new Date();
    const values = { name: c.name, description: c.description, photoId: c.photo, updatedAt: now };
    const id = item ? item.id : (await tx.insert(storeItem).values({ source: "portal", sourceId: null, shown: false, place: 0, ...values }).returning({ id: storeItem.id }))[0]!.id;
    if (item) await tx.update(storeItem).set(values).where(eq(storeItem.id, item.id));
    if (c.photo !== null) await tx.update(storePhoto).set({ heldBy: null }).where(eq(storePhoto.id, c.photo));
    if (item?.photoId && item.photoId !== c.photo) await tx.delete(storePhoto).where(eq(storePhoto.id, item.photoId));
    const kept = new Set(c.sizes.flatMap((s) => (s.id ? [s.id] : [])));
    for (const h of had) if (!kept.has(h.id)) await tx.update(storeOption).set({ goneAt: now, updatedAt: now }).where(eq(storeOption.id, h.id));
    let place = 0;
    for (const s of c.sizes) {
      place++;
      if (s.id === null) await tx.insert(storeOption).values({ itemId: id, sourceId: null, name: s.name, priceCents: s.priceCents, stock: s.stock, place });
      else await tx.update(storeOption).set({ name: s.name, priceCents: s.priceCents, ...(s.stockTyped ? { stock: s.stock } : {}), place, updatedAt: now }).where(eq(storeOption.id, s.id));
    }
    const after = await tx.select().from(storeOption).where(and(eq(storeOption.itemId, id), isNull(storeOption.goneAt))).orderBy(asc(storeOption.place));
    // The books' product its sales go to, while the books pay for the store, saved in this transaction (slice P3).
    let product: { before: string | null; after: string | null } | null = null;
    const slot = input.product === undefined ? null : await productsPlugin(tx);
    if (slot) {
      const p = await slot.save(tx, id, input.product ?? null);
      if (!p.ok) throw new ProductRefused(p.error);
      if (p.before !== p.after) product = { before: p.before, after: p.after };
    }
    await writeAudit({ actor: op.actor, action: "store.item.saved", permission: op.permission, targetType: "store_item", targetId: id,
      before: item ? { ...described(item.name, item.description, item.photoId, had), ...(product ? { product: product.before } : {}) } : null,
      after: { ...described(c.name, c.description, c.photo, after), ...(product ? { product: product.after } : {}) }, ip: op.ip }, tx);

    return { ok: true as const, itemId: id, sizes: after.map((o) => ({ id: o.id, name: o.name, priceCents: o.priceCents, stock: o.stock, held: o.held })), message: item ? "Saved. Families see the change at once." : "Added. It's hidden until you show it to families." };
  }).catch((e: unknown): Saved => { if (e instanceof ProductRefused) return { ok: false, errors: [e.message] }; throw e; });
}

/** A size as Change store details draws it: the portal's words, its price and stock, whether its price follows the source's, whether the source counts it, and its holds. */
export type DetailSize = EditSize & { follows: boolean; atSource: boolean };
/** An item of a source the store adds to, as Change store details draws it (the store spec's section 9.3), with the source's price a blank one follows. */
export type DetailItem = { id: string; name: string; description: string; photoId: string | null; sizesAre: "source" | "here" | "group"; sourcePriceCents: number | null; sizes: DetailSize[] };

/**
 * The source's price of an item, as last read: kept on the item while its sizes are kept here, else its one size's own,
 * which every read sets. Null for a group, whose sizes are each their own item there.
 */
const priceAtSource = (i: { ownSizes: boolean; sourceId: string | null; sourcePriceCents: number | null }, sizes: readonly { sourceId: string | null; priceCents: number }[]): number | null =>
  i.ownSizes ? i.sourcePriceCents : i.sourceId === null || i.sourceId.startsWith(GROUP_PREFIX) ? null : sourcePriceOf(sizes.find((s) => s.sourceId === i.sourceId)?.priceCents);

/** Every item of the club's store that the store adds to (a plugin's with `portalAdditions`), with its sizes, for Change store details. */
export async function itemsForDetails(): Promise<DetailItem[]> {
  const w = await storeWhere();
  if (w.kind !== "provider" || !w.plugin.slots["store.catalog"]?.portalAdditions) return [];
  const items = await db.select().from(storeItem).where(and(eq(storeItem.source, w.plugin.key), isNull(storeItem.goneAt))).orderBy(asc(storeItem.id));
  if (items.length === 0) return [];
  const sizes = await db.select().from(storeOption).where(and(inArray(storeOption.itemId, items.map((i) => i.id)), isNull(storeOption.goneAt)))
    .orderBy(asc(storeOption.place), asc(storeOption.id));
  return items.map((i) => ({ id: i.id, name: i.name, description: i.ownDescription, photoId: i.photoId,
    sizesAre: i.sourceId?.startsWith(GROUP_PREFIX) ? "group" as const : i.ownSizes ? "here" as const : "source" as const,
    sourcePriceCents: priceAtSource(i, sizes.filter((s) => s.itemId === i.id)),
    sizes: sizes.filter((s) => s.itemId === i.id).map((s) => ({ id: s.id, name: s.name, priceCents: s.priceCents, follows: s.priceFollows, stock: s.stock, held: s.held, atSource: s.stockAtSource })) }));
}

/** The sizes of an item from the source as the audit row names them, each with whether its price follows the source's. */
const withFollows = (sizes: readonly { name: string; priceCents: number; priceFollows: boolean; stock: number | null }[]) =>
  sizes.map((s) => ({ name: s.name, priceCents: s.priceCents, priceFollows: s.priceFollows, stock: s.stock }));

const NOT_ADDED_TO = "Store details are kept here only for items from the club's books.";

/**
 * Change store details (the store spec's section 9.3): what the store adds to one of its source's items, the photo and
 * the sizes; the name, description and price stay the source's. Only while the store is a plugin's the store adds to,
 * and only for an item of it.
 *
 * - The source's one size (`source`): a save of that one size alone changes only its stock count (none for a size the
 *   source counts): its name and price are the source's, whatever is sent. Adding a size keeps the sizes here from then on: the item is `own_sizes`, its one size becomes the portal's (no source id, so the read leaves it), with
 *   its holds, and the rest are added. Each size's invoice line is then the source's item at the size's own price.
 * - Sizes kept here (`here`): as the portal's own store's sizes (saveItem()), but a price left blank follows the
 *   source's: the size costs that now, and each read's new one after (./sync.ts), until staff type a price.
 * - A group (`group`): its sizes' names and stock counts (none for a size the source counts); their prices are the
 *   source's, and a size is added or taken away by ungrouping and grouping again.
 *
 * A size's stock is changed only where the form's count differs from the one it showed, and refused if the count moved
 * since (an order paid in the meantime). One transaction with its audit row, `store.item.saved`.
 */
export async function saveDetails(itemId: string, input: { description: string; photo: string | null; sizes: SizeInput[] }, staffUserId: string, op: StaffOp): Promise<Saved> {
  return db.transaction(async (tx): Promise<Saved> => {
    await holdStoreWhere(tx);
    const w = await storeWhere(tx);
    if (w.kind !== "provider" || !w.plugin.slots["store.catalog"]?.portalAdditions) return { ok: false as const, errors: [NOT_ADDED_TO] };
    // The catalog read's own lock first (./sync.ts): it holds the sizes and then changes items, the other way round from here.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_sync'), hashtext(${w.plugin.key}))`);
    const [item] = await tx.select().from(storeItem).where(and(eq(storeItem.id, itemId), eq(storeItem.source, sourceOf(w)!), isNull(storeItem.goneAt))).for("update");
    if (!item) return { ok: false as const, errors: [GONE] };
    const had = await tx.select().from(storeOption).where(and(eq(storeOption.itemId, item.id), isNull(storeOption.goneAt))).orderBy(asc(storeOption.id)).for("update");
    // What the source keeps is never taken from the form, so it is never checked as if staff had typed it: a price or a
    // count the portal's own fields wouldn't take must not stop a photo being saved.
    const isGroup = item.sourceId?.startsWith(GROUP_PREFIX) === true;
    const sourceKeeps = isGroup || (!item.ownSizes && input.sizes.length === 1 && input.sizes[0]!.id !== null);
    const sourcePrice = priceAtSource(item, had);
    const follow = sourceKeeps ? null : { booksName: w.plugin.nouns?.books ?? w.plugin.name, priceCents: sourcePrice, last: new Map(had.flatMap((h) => (h.priceFollows ? [[h.id, h.priceCents] as const] : []))) };
    const c = checkItem({ name: item.name, description: input.description, photo: input.photo, sizes: !sourceKeeps ? input.sizes : input.sizes.map((s) => {
      const was = had.find((h) => h.id === s.id);
      return { ...s, price: "1", ...(isGroup || !was ? {} : { name: was.name }), ...(was?.stockAtSource ? { stock: "", stockWas: "" } : {}) };
    }) }, follow);
    if (!c.ok) return c;
    if (c.photo !== null && c.photo !== item.photoId && !(await photoHeld(tx, c.photo, staffUserId))) {
      return { ok: false as const, errors: [PHOTO_NOT_HELD] };
    }
    for (const s of c.sizes) {
      if (s.id === null) continue;
      const was = had.find((h) => h.id === s.id);
      if (!was) return { ok: false as const, errors: [`${s.name} isn't one of this item's sizes any more. Close this and open it again.`] };
      if (s.stockTyped && !was.stockAtSource && was.stock !== s.stockWas) return { ok: false as const, errors: [`The stock of ${was.name} changed since you opened this, as an order came in. Close this and open it again.`] };
    }
    const group = isGroup;
    const one = had.length === 1 ? had[0]! : null;
    const sameOne = !item.ownSizes && !group && one !== null && c.sizes.length === 1 && c.sizes[0]!.id === one.id;
    if (group && (c.sizes.length !== had.length || c.sizes.some((s) => s.id === null))) {
      return { ok: false as const, errors: ["A group's sizes are its items. To add or take one away, ungroup the sizes and group them again."] };
    }
    const now = new Date();
    const keepsHere = !group && !sameOne;
    if (c.photo !== null) await tx.update(storePhoto).set({ heldBy: null }).where(eq(storePhoto.id, c.photo));
    await tx.update(storeItem).set({ photoId: c.photo, ownDescription: c.description, ...(keepsHere ? { ownSizes: true, sourcePriceCents: sourcePrice } : {}), updatedAt: now }).where(eq(storeItem.id, item.id));
    if (item.photoId && item.photoId !== c.photo) await tx.delete(storePhoto).where(eq(storePhoto.id, item.photoId));
    if (!keepsHere) {
      let place = 0;
      for (const s of c.sizes) {
        place++;
        const was = had.find((h) => h.id === s.id)!;
        await tx.update(storeOption).set({ ...(group ? { name: s.name, place } : {}), ...(s.stockTyped && !was.stockAtSource ? { stock: s.stock } : {}), updatedAt: now })
          .where(eq(storeOption.id, was.id));
      }
    } else {
      // From now on the sizes are the portal's: the source's one size, if kept, loses its source id (its holds and lines stay).
      const kept = new Set(c.sizes.flatMap((s) => (s.id ? [s.id] : [])));
      for (const h of had) if (!kept.has(h.id)) await tx.update(storeOption).set({ goneAt: now, updatedAt: now }).where(eq(storeOption.id, h.id));
      let place = 0;
      for (const s of c.sizes) {
        place++;
        if (s.id === null) await tx.insert(storeOption).values({ itemId: item.id, sourceId: null, name: s.name, priceCents: s.priceCents, priceFollows: s.follows, stock: s.stock, place });
        else {
          const was = had.find((h) => h.id === s.id)!;
          // A size the source counted keeps its last count as the portal's own from here on.
          const stock = s.stockTyped ? s.stock : was.stock;
          await tx.update(storeOption).set({ sourceId: null, stockAtSource: false, name: s.name, priceCents: s.priceCents, priceFollows: s.follows, stock, place, updatedAt: now }).where(eq(storeOption.id, s.id));
        }
      }
    }
    const after = await tx.select().from(storeOption).where(and(eq(storeOption.itemId, item.id), isNull(storeOption.goneAt))).orderBy(asc(storeOption.place));
    await writeAudit({ actor: op.actor, action: "store.item.saved", permission: op.permission, targetType: "store_item", targetId: item.id,
      before: { ...described(item.name, item.ownDescription, item.photoId, had), sizes: withFollows(had), sizesHere: item.ownSizes },
      after: { ...described(item.name, c.description, c.photo, after), sizes: withFollows(after), sizesHere: keepsHere || item.ownSizes }, ip: op.ip }, tx);
    return { ok: true as const, itemId: item.id, sizes: after.map((o) => ({ id: o.id, name: o.name, priceCents: o.priceCents, follows: o.priceFollows, stock: o.stock, held: o.held })),
      message: item.shown ? "Saved. Families see the change at once." : "Saved. It's hidden until you show it to families." };
  });
}

/**
 * Adds what staff gave with a new item of the source (issue #343) to its row, in the transaction that makes the row or
 * finds that a catalog read already made it: the photo, and the sizes, which are then kept here (`own_sizes`), the
 * source's one size becoming the first; its price is the source's, which a size with none of its own follows. Only while
 * nobody has changed the row: it is hidden, as a read makes it, and no audit row names it, a group it was in included.
 * "changed" when someone has, with nothing saved; the photo is then cleared by the daily clean-up. "no_photo" when the
 * photo couldn't be found, the sizes saved without it. The caller holds the catalog
 * read's lock. Audited as `store.item.saved`.
 */
export async function addToNewItem(tx: Tx, itemId: string, a: StoreItemAdditions, actor: Actor): Promise<"saved" | "no_photo" | "changed"> {
  const had = await tx.select().from(storeOption).where(and(eq(storeOption.itemId, itemId), isNull(storeOption.goneAt))).orderBy(asc(storeOption.id)).for("update");
  const [item] = await tx.select().from(storeItem).where(eq(storeItem.id, itemId)).for("update");
  const one = had.length === 1 ? had[0]! : null;
  if (!item || item.goneAt !== null || item.shown || item.ownSizes || item.photoId !== null || item.ownDescription !== "") return "changed";
  if (one === null || one.sourceId !== item.sourceId || one.held > 0 || (one.stock !== null && !one.stockAtSource)) return "changed";
  const [changed] = await tx.select({ id: auditLog.id }).from(auditLog).where(and(eq(auditLog.targetType, "store_item"),
    or(eq(auditLog.targetId, itemId), and(eq(auditLog.action, "store.items.grouped"), sql`${auditLog.before} @> ${JSON.stringify({ items: [{ id: itemId }] })}::jsonb`)))).limit(1);
  if (changed) return "changed";
  const priceCents = one.priceCents;
  const now = new Date();
  const [photo] = a.photo === null ? [] : await tx.select({ id: storePhoto.id }).from(storePhoto).where(and(eq(storePhoto.id, a.photo), isNotNull(storePhoto.heldBy), notNamed())).for("update");
  if (photo) await tx.update(storePhoto).set({ heldBy: null }).where(eq(storePhoto.id, photo.id));
  const here = a.sizes.length > 0;
  await tx.update(storeItem).set({ photoId: photo?.id ?? null, ...(here ? { ownSizes: true, sourcePriceCents: sourcePriceOf(priceCents) } : {}), updatedAt: now }).where(eq(storeItem.id, itemId));
  for (const [i, s] of a.sizes.entries()) {
    const size = { sourceId: null, name: s.name, priceCents: s.priceCents ?? priceCents, priceFollows: s.priceCents === null, stock: s.stock, stockAtSource: false, place: i + 1 };
    if (i === 0) await tx.update(storeOption).set({ ...size, updatedAt: now }).where(eq(storeOption.id, one.id));
    else await tx.insert(storeOption).values({ itemId, ...size });
  }
  const after = await tx.select().from(storeOption).where(and(eq(storeOption.itemId, itemId), isNull(storeOption.goneAt))).orderBy(asc(storeOption.place));
  await writeAudit({ actor, action: "store.item.saved", targetType: "store_item", targetId: itemId, before: null,
    after: { ...described(item.name, "", photo?.id ?? null, after), sizes: withFollows(after), sizesHere: here } }, tx);
  return a.photo !== null && !photo ? "no_photo" : "saved";
}

/** Said when the photo a form sends is another's, an item's already, or gone. */
export const PHOTO_NOT_HELD = "That photo isn't waiting to be saved any more. Add it again.";

/**
 * Keeps a photo this staff member's form holds for an item about to wait for its source, in the transaction that
 * queues it: false when it isn't theirs to take. Its day starts again, which also has a clean-up that was about to
 * clear it look again, and leave it.
 */
export async function keepPhotoForCreate(tx: Tx, photoId: string, staffUserId: string): Promise<boolean> {
  if (!(await photoHeld(tx, photoId, staffUserId))) return false;
  await tx.update(storePhoto).set({ uploadedAt: sql`clock_timestamp()` }).where(eq(storePhoto.id, photoId));
  return true;
}

/** A photo this staff member's form holds, that no item shows or waits with (locked, so two saves can't both take it). */
async function photoHeld(tx: Tx, photoId: string, staffUserId: string): Promise<boolean> {
  if (!isUuid(photoId)) return false;
  const [p] = await tx.select({ id: storePhoto.id }).from(storePhoto).where(and(eq(storePhoto.id, photoId), eq(storePhoto.heldBy, staffUserId))).for("update");
  if (!p) return false;
  // Asked once the photo is locked: whoever held it before may have just saved it with an item, or sent one off with it.
  const [free] = await tx.select({ id: storePhoto.id }).from(storePhoto).where(and(eq(storePhoto.id, photoId), notNamed(), not(waitsWithCreate())));
  return free !== undefined;
}
