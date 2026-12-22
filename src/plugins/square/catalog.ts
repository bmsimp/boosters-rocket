// The `store.catalog` slot for Square (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 4): the
// seller's items with their variations (the sizes), prices and stock at the connected location, and each item's first
// photo, read from Square's Catalog and Inventory APIs. The core copies them into its own tables (src/lib/store/sync.ts),
// tidying the words and starting new items hidden, so no parent page asks Square anything. Square's words are handed
// on as text only. Worker and staff code only.
import "server-only";
import type { StoreCatalogItem } from "@/plugins/types";
import { field, list, squareCall, SquareError, squareId, usdCents, type SquareEnvironment } from "./api";
import { markSquareFailure, squareSession } from "./connection";

/** At most this many pages of the catalog are read in one go: Square gives 100 objects a page, so 5,000 in all. */
const MAX_PAGES = 50;
/** Ids asked for stock at once (Square takes up to 1,000). */
const STOCK_AT_ONCE = 500;

type Session = { environment: SquareEnvironment; token: string; locationId: string };

/** Whether a catalog object is sold at this location: everywhere unless left out here, or only where it is named. */
function atLocation(o: unknown, locationId: string): boolean {
  const absent = list(field(o, "absent_at_location_ids")), present = list(field(o, "present_at_location_ids"));
  if (absent.includes(locationId)) return false;
  return field(o, "present_at_all_locations") === true || present.includes(locationId);
}

/** A variation's settings at this location, where Square keeps an override of them. */
const overrideAt = (variationData: unknown, locationId: string): unknown =>
  list(field(variationData, "location_overrides")).find((x) => field(x, "location_id") === locationId);

/** The hosts Square serves item photos from: the only ones the portal fetches a Square item's photo from. */
export const isSquarePhotoHost = (host: string): boolean =>
  host.endsWith(".squarecdn.com") || host.endsWith(".squareup.com") || host.endsWith(".squareupsandbox.com")
  || /^items-images-(production|sandbox)\.s3[.-]([a-z0-9-]+\.)?amazonaws\.com$/.test(host);

/** Only a photo on Square's own https hosts is handed on: the portal copies it (src/lib/store/photo-copy.ts), never draws a link to it. */
export function squarePhotoUrl(url: unknown): string | null {
  if (typeof url !== "string" || url.length > 1000) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && isSquarePhotoHost(u.hostname) && u.username === "" && u.password === "" ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Every page of the catalog's items and images: each image's address, null when it isn't one the portal copies. `whole`
 * false when MAX_PAGES cut the read, so an image not among them may still be there. Throws when a page can't be read, so
 * a half read is never kept.
 */
async function catalogObjects(s: Session): Promise<{ items: unknown[]; images: Map<string, string | null>; whole: boolean }> {
  const items: unknown[] = [], images = new Map<string, string | null>();
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams({ types: "ITEM,IMAGE" });
    if (cursor) q.set("cursor", cursor);
    const body = await squareCall({ environment: s.environment, token: s.token, verb: "GET", path: `/v2/catalog/list?${q}` });
    for (const o of list(field(body, "objects"))) {
      if (field(o, "is_deleted") === true) continue;
      if (field(o, "type") === "ITEM") items.push(o);
      else if (field(o, "type") === "IMAGE") {
        const id = squareId(field(o, "id"));
        if (id) images.set(id, squarePhotoUrl(field(field(o, "image_data"), "url")));
      }
    }
    const next = field(body, "cursor");
    if (typeof next !== "string" || next === "" || next.length > 2000) return { items, images, whole: true };
    cursor = next;
  }
  // More than MAX_PAGES: what was read is handed on, and the core keeps every item it doesn't see (sync.ts).
  return { items, images, whole: false };
}

/** How many of each tracked variation are in stock at the location, by its id. A tracked one with no count has none. */
async function stockOf(s: Session, ids: readonly string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (let i = 0; i < ids.length; i += STOCK_AT_ONCE) {
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await squareCall({ environment: s.environment, token: s.token, verb: "POST", path: "/v2/inventory/counts/batch-retrieve",
        body: { catalog_object_ids: ids.slice(i, i + STOCK_AT_ONCE), location_ids: [s.locationId], states: ["IN_STOCK"], ...(cursor ? { cursor } : {}) } });
      for (const c of list(field(body, "counts"))) {
        const id = squareId(field(c, "catalog_object_id")), q = Number(field(c, "quantity"));
        if (!id || field(c, "state") !== "IN_STOCK" || field(c, "location_id") !== s.locationId || !Number.isFinite(q)) continue;
        counts.set(id, (counts.get(id) ?? 0) + Math.max(0, Math.floor(q)));
      }
      const next = field(body, "cursor");
      if (typeof next !== "string" || next === "") break;
      cursor = next;
    }
  }
  return counts;
}

/**
 * Square's items as the core takes them. An item counts when it is sold at the connected location and not archived; a
 * variation when it has a fixed price in US dollars there (a variable price is set at the register, so it can't be sold
 * online). Its stock: what Inventory says, for a variation Square tracks there; none counted otherwise; nothing left when
 * it is marked sold out there. Its photo: null when it has none, and left out when it has one the portal can't copy.
 */
export function itemsFrom(items: readonly unknown[], images: ReadonlyMap<string, string | null>, stock: ReadonlyMap<string, number>, locationId: string, whole = true): StoreCatalogItem[] {
  const out: StoreCatalogItem[] = [];
  for (const o of items) {
    const id = squareId(field(o, "id")), data = field(o, "item_data");
    if (!id || !atLocation(o, locationId) || field(data, "is_archived") === true) continue;
    const options: StoreCatalogItem["options"][number][] = [];
    for (const v of list(field(data, "variations"))) {
      const vid = squareId(field(v, "id")), vdata = field(v, "item_variation_data");
      if (!vid || field(v, "is_deleted") === true || !atLocation(v, locationId) || field(vdata, "sellable") === false) continue;
      const here = overrideAt(vdata, locationId);
      const pricing = field(here, "pricing_type") ?? field(vdata, "pricing_type");
      const price = usdCents(field(here, "price_money") ?? field(vdata, "price_money"));
      if (pricing !== "FIXED_PRICING" || price === null) continue;
      const tracked = (field(here, "track_inventory") ?? field(vdata, "track_inventory")) === true;
      const soldOut = field(here, "sold_out") === true;
      options.push({ sourceId: vid, name: typeof field(vdata, "name") === "string" ? (field(vdata, "name") as string) : "", priceCents: price,
        stock: soldOut ? 0 : tracked ? (stock.get(vid) ?? 0) : null });
    }
    if (options.length === 0) continue;
    const description = field(data, "description_plaintext") ?? field(data, "description");
    const imageId = list(field(data, "image_ids")).map(squareId).find((x): x is string => x !== null);
    out.push({ sourceId: id, name: typeof field(data, "name") === "string" ? (field(data, "name") as string) : "", description: typeof description === "string" ? description : "",
      options, photoUrl: !imageId || (whole && !images.has(imageId)) ? null : images.get(imageId) ?? undefined });
  }
  return out;
}

/** The slot's read: every item, with its sizes, prices, stock and photo, at the connected location. */
export async function readSquareCatalog(): Promise<StoreCatalogItem[]> {
  try {
    const s = await squareSession();
    const { items, images, whole } = await catalogObjects(s);
    const tracked = items.flatMap((o) => list(field(field(o, "item_data"), "variations"))
      .filter((v) => { const d = field(v, "item_variation_data"), here = overrideAt(d, s.locationId); return (field(here, "track_inventory") ?? field(d, "track_inventory")) === true; })
      .map((v) => squareId(field(v, "id"))).filter((x): x is string => x !== null));
    const stock = tracked.length ? await stockOf(s, tracked) : new Map<string, number>();
    return itemsFrom(items, images, stock, s.locationId, whole);
  } catch (e) {
    if (e instanceof SquareError && e.code !== "not_connected") await markSquareFailure(`catalog_${e.code}`);
    throw e;
  }
}
