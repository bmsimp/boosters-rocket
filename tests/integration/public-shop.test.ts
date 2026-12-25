import { describe, it, expect, beforeEach } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { asParent, asStaff, pageOutcome, renderPage, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, setting, storeItem, storeOption, storePhoto } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { shownItems } from "@/lib/store/my-store";
import { PUBLIC_SHOP_KEY } from "@/lib/store/rules";
import { syncCatalog } from "@/lib/store/sync";
import { storeWhere } from "@/lib/store/where";
import { sellInPublicShopAction, stopPublicShopAction } from "@/app/staff/(app)/store/actions";
import StoreItemsPage from "@/app/staff/(app)/store/items/page";
import ShopPage from "@/app/shop/page";
import ShopItemPage from "@/app/shop/[itemId]/page";
import ShopNotFound from "@/app/shop/not-found";
import ShopLayout, { metadata as shopMetadata } from "@/app/shop/layout";
import { GET as shopPhotoRoute } from "@/app/shop/photos/[id]/route";
import { resetDb, seedStaff } from "../helpers/db";
import { moneyMarkers, seedTwoFamilies } from "../helpers/parent";
import { makeTestStore, seedStoreItem } from "../helpers/store";
import { openPublicShop, storeIsAt } from "../helpers/public-shop";
import { shirtPng } from "../e2e/store-photo";

/**
 * The public shop to look at, slice S1 of docs/superpowers/specs/2026-12-22-public-shop-design.md: the setting, closed
 * unless it says open; the item choice on Store items; the shop's pages and photos, for anyone, which show only what
 * staff chose and nothing of any family.
 */
const photo = (id: string) => shopPhotoRoute(new Request(`http://localhost/shop/photos/${id}`), { params: Promise.resolve({ id }) });
const item = (itemId: string) => pageOutcome(ShopItemPage, { params: { itemId } });
const CLOSED = "The shop isn&#x27;t open right now.";

/** A photo kept in the portal: an item's, or one a staff member's form still holds. */
async function keepPhoto(itemId: string | null, heldBy: string | null = null): Promise<string> {
  const bytes = Buffer.from(shirtPng({ width: 40, height: 30 }));
  const [p] = await db.insert(storePhoto).values({ heldBy, type: "png", size: bytes.byteLength, bytes }).returning({ id: storePhoto.id });
  if (itemId) await db.update(storeItem).set({ photoId: p!.id }).where(eq(storeItem.id, itemId));
  return p!.id;
}

/** Stripe's items: one sold to the public, one families alone see, one chosen but hidden, one chosen but gone. */
async function seedItems() {
  const one = [{ name: "One size", priceCents: 1200 }];
  const hoodie = await seedStoreItem({ name: "Band hoodie", description: "Heavy fleece <b>here</b>", source: "stripe", place: 1, options: [{ name: "Medium", priceCents: 3800 }, { name: "Large", priceCents: 4000, stock: 3, held: 3 }] });
  const inside = await seedStoreItem({ name: "Members mug", source: "stripe", place: 2, options: one });
  const hidden = await seedStoreItem({ name: "Secret scarf", source: "stripe", place: 3, shown: false, options: one });
  const gone = await seedStoreItem({ name: "Gone gloves", source: "stripe", place: 4, options: one });
  for (const i of [hoodie, hidden, gone]) await db.update(storeItem).set({ publicShop: true }).where(eq(storeItem.id, i.itemId));
  await db.update(storeItem).set({ goneAt: new Date() }).where(eq(storeItem.id, gone.itemId));
  return { hoodie: hoodie.itemId, inside: inside.itemId, hidden: hidden.itemId, gone: gone.itemId };
}

beforeEach(async () => { await resetDb(); signedOut(); });

describe("the shop's pages", () => {
  it("show only the items staff chose that families see too, and answer Not found for any other id, its photo too", async () => {
    await storeIsAt("stripe"); await openPublicShop();
    const ids = await seedItems();
    const html = await renderPage(ShopPage);
    expect(html).toContain("Band hoodie");
    expect(html).toContain("From $38.00");
    for (const other of ["Members mug", "Secret scarf", "Gone gloves"]) expect(html).not.toContain(other);
    // The same store, for a family: it doesn't ask which items are the public's.
    expect((await shownItems(await storeWhere())).map((i) => i.name)).toEqual(["Band hoodie", "Members mug"]);

    const page = await renderPage(ShopItemPage, { params: { itemId: ids.hoodie } });
    expect(page).toContain("$38.00 to $40.00");
    expect(page).toContain("Heavy fleece &lt;b&gt;here&lt;/b&gt;");
    expect(page.match(/Sold out/g)).toHaveLength(1);
    for (const words of ["Size", "How many", "Add to bag"]) expect(page).toContain(words);
    // A lone size is named, but for one that is no size.
    await db.update(storeOption).set({ goneAt: new Date() }).where(and(eq(storeOption.itemId, ids.hoodie), eq(storeOption.name, "Large")));
    const lone = await renderPage(ShopItemPage, { params: { itemId: ids.hoodie } });
    expect(lone).toContain("Size: Medium");
    expect(lone).toContain("Add to your bag");
    await db.update(storeOption).set({ goneAt: null });
    const shownPhoto = await keepPhoto(ids.hoodie);
    const res = await photo(shownPhoto);
    expect(res.status).toBe(200);
    expect(Object.fromEntries(res.headers)).toMatchObject({ "content-type": "image/png", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-disposition": 'inline; filename="photo.png"' });

    for (const id of [ids.inside, ids.hidden, ids.gone]) {
      expect(await item(id)).toEqual({ notFound: true });
      expect((await photo(await keepPhoto(id))).status).toBe(404);
    }
    const holder = await seedStaff({ email: "keeper@club.test" });
    for (const id of [await keepPhoto(null, holder.id), "00000000-0000-4000-8000-000000000000", "not-an-id"]) {
      const no = await photo(id);
      expect([no.status, await no.text(), no.headers.get("cache-control")]).toEqual([404, "Not found", "no-store"]);
    }
    for (const id of ["00000000-0000-4000-8000-000000000000", "not-an-id"]) expect(await item(id)).toEqual({ notFound: true });
    // An item with no size left is shown nowhere, and neither is its photo.
    await db.update(storeOption).set({ goneAt: new Date() }).where(eq(storeOption.itemId, ids.hoodie));
    expect(await item(ids.hoodie)).toEqual({ notFound: true });
    expect((await photo(shownPhoto)).status).toBe(404);
  });

  it("says sold out when every size is", async () => {
    await storeIsAt("stripe"); await openPublicShop();
    const ids = await seedItems();
    await db.update(storeOption).set({ stock: 0, held: 0 }).where(eq(storeOption.itemId, ids.hoodie));
    expect(await renderPage(ShopPage)).toContain("Sold out");
    expect(await renderPage(ShopItemPage, { params: { itemId: ids.hoodie } })).not.toContain("Add to bag");
  });

  it("are closed until the setting says open, and for a store that can't sell to the public, telling nothing of its items", async () => {
    const closed = async (ids: { hoodie: string }, photoId: string) => {
      const home = await renderPage(ShopPage);
      expect(home).toContain(CLOSED);
      expect(home).not.toContain("Band hoodie");
      // An item's page says the same for an id that is an item's and one that isn't.
      const known = await renderPage(ShopItemPage, { params: { itemId: ids.hoodie } });
      expect(known).toContain(CLOSED);
      expect(await renderPage(ShopItemPage, { params: { itemId: "00000000-0000-4000-8000-000000000000" } })).toBe(known);
      expect((await photo(photoId)).status).toBe(404);
    };
    const ids = await seedItems();
    const photoId = await keepPhoto(ids.hoodie);
    await storeIsAt("stripe");
    await closed(ids, photoId); // nothing stored
    await openPublicShop({ open: false });
    await closed(ids, photoId);
    await db.update(setting).set({ value: { open: "yes" } }).where(eq(setting.key, PUBLIC_SHOP_KEY));
    await closed(ids, photoId); // not what the setting holds
    await openPublicShop();
    expect(await renderPage(ShopPage)).toContain("Band hoodie");
    // The portal's own store, the books' and none have no public shop, whatever the setting says.
    await db.update(storeItem).set({ source: "portal", sourceId: null });
    await storeIsAt("portal");
    await closed(ids, photoId);
    await db.update(storeItem).set({ source: "quickbooks", sourceId: "77" }).where(eq(storeItem.id, ids.hoodie));
    await storeIsAt("quickbooks");
    expect((await storeWhere()).kind).toBe("provider");
    await closed(ids, photoId);
    await storeIsAt("none");
    await closed(ids, photoId);
  });

  it("show nothing of two families, and the same to a signed-in parent, an Admin and a stranger", async () => {
    const { a, b } = await seedTwoFamilies();
    await storeIsAt("stripe"); await openPublicShop();
    const ids = await seedItems();
    const markers = [...a.markers, ...b.markers, ...moneyMarkers(a.spec), ...moneyMarkers(b.spec), ...a.season!.staffOnly, ...b.season!.staffOnly];
    const drawn = async () => [await renderPage(ShopPage), await renderPage(ShopItemPage, { params: { itemId: ids.hoodie } }), await renderPage(async () => ShopNotFound()),
      await renderPage(async () => ShopLayout({ children: null }))];
    signedOut();
    const stranger = await drawn();
    for (const html of stranger) expect(markers.filter((m) => html.toLowerCase().includes(m.toLowerCase()))).toEqual([]);
    asParent(a.identity);
    expect(await drawn()).toEqual(stranger);
    asStaff(await seedStaff({ email: "admin@club.test", admin: true }));
    expect(await drawn()).toEqual(stranger);
  }, 20_000);

  it("are not for search engines", () => { expect(shopMetadata.robots).toEqual({ index: false, follow: false }); });
});

describe("the shop's code", () => {
  const root = path.resolve(__dirname, "../..");
  const files = [...readdirSync(path.join(root, "src/app/shop"), { recursive: true }).map((f) => `src/app/shop/${String(f).replaceAll("\\", "/")}`).filter((f) => /\.tsx?$/.test(f)),
    ...["public-shop", "shown", "shop-checkout", "shop-order", "shop-link", "place"].map((f) => `src/lib/store/${f}.ts`)];
  /**
   * What reads a session, a family, a student or a guardian. Allowed: the uuid check and the types of the app's ids
   * (`ids`), the counts of the limits (`parents/rate-limit`), and, in the actions' file alone, the door it is made with.
   */
  const NEVER = /(?:from|import)\s*\(?\s*["'](?:@\/lib\/(?:guards|auth|families(?!\/ids")|parents(?!\/rate-limit")|staff|seasons(?!\/ids"))|next\/headers|(?:@\/lib\/store|\.)\/(?:my-store|bag|states|staff)["']|[^"']*\/parent-frame)/;

  it("imports nothing itself that reads a session or a family", () => {
    expect(files.length).toBeGreaterThan(6);
    for (const f of files) {
      const code = readFileSync(path.join(root, f), "utf8");
      expect(NEVER.test(f === "src/app/shop/actions.ts" ? code.replace('import { beforeSignInAction } from "@/lib/guards";', "") : code), f).toBe(false);
    }
    expect(files.filter((f) => /["']next\/headers|getParent|requireParent|parentAction/.test(readFileSync(path.join(root, f), "utf8")))).toEqual([]);
    for (const bad of [`from "@/lib/guards"`, `from "@/lib/families/session-family"`, `from "./my-store"`, `from "next/headers"`, `from "@/lib/seasons/setup"`, `from "@/lib/parents/directory"`, `from "@/lib/families/links"`, `from "@/lib/store/my-store"`,
      `from "@/lib/store/bag"`, `from "@/app/components/parent-frame"`, `import("@/lib/auth/identity")`, `import "next/headers"`]) expect(NEVER.test(bad), bad).toBe(true);
  });
});

describe("which items are sold there", () => {
  const audits = () => db.select().from(auditLog).where(eq(auditLog.action, "store.item.public_changed"));
  const publicOf = async (id: string) => (await db.select().from(storeItem).where(eq(storeItem.id, id)))[0]!.publicShop;

  it("is staff's choice, many at once, each audited, and nobody else's", async () => {
    await storeIsAt("stripe");
    const ids = await seedItems();
    const keeper = await seedStaff({ email: "keeper@club.test", admin: true });
    asStaff(keeper);
    const r = await sellInPublicShopAction([ids.inside, ids.hoodie, ids.gone]);
    expect(r).toMatchObject({ ok: true, rows: [{ id: ids.inside, outcome: "done" }, { id: ids.hoodie, why: "It is already sold there." }, { id: ids.gone, why: "It isn't in the store any more." }] });
    expect(await publicOf(ids.inside)).toBe(true);
    expect(await audits()).toMatchObject([{ actorId: keeper.id, permission: "Store.Items.ReadWrite", targetId: ids.inside, before: { publicShop: false }, after: { publicShop: true } }]);
    expect(await stopPublicShopAction([ids.inside])).toMatchObject({ ok: true, rows: [{ outcome: "done" }] });
    expect(await publicOf(ids.inside)).toBe(false);
    expect(await audits()).toHaveLength(2);
    for (const bad of [null, "x", [1], ["not-an-id"]]) expect(await sellInPublicShopAction(bad)).toMatchObject({ ok: false });

    asStaff(await seedStaff({ email: "clerk@club.test" }));
    await expect(sellInPublicShopAction([ids.inside])).rejects.toBeInstanceOf(AccessDenied);
    expect(await publicOf(ids.inside)).toBe(false);
  });

  it("is drawn on Store items only while the store is in Square or Stripe, and refused for any other", async () => {
    asStaff(await seedStaff({ email: "keeper@club.test", admin: true }));
    await storeIsAt("stripe");
    await seedItems();
    const html = await renderPage(StoreItemsPage);
    for (const words of ["Public shop", "Not sold there", "Once it&#x27;s shown", "The public shop isn&#x27;t open yet."]) expect(html).toContain(words);
    // The tick is only for what a visitor can see now: never while the shop is closed, nor for a hidden item.
    const ticks = (page: string) => [...page.matchAll(/<span class="([^"]*)"[^>]*>(?:(?!<\/?span).)*Sold there/g)].map((m) => /\b(?:tone-)?done\b/.test(m[1]!));
    expect(ticks(html)).toEqual([false, false]);
    await openPublicShop();
    const open = await renderPage(StoreItemsPage);
    expect(open).not.toContain("open yet.");
    expect(ticks(open).sort()).toEqual([false, true]);
    await storeIsAt("portal");
    const cap = await seedStoreItem({ name: "Club cap", options: [{ name: "One size", priceCents: 500 }] });
    expect(await renderPage(StoreItemsPage)).not.toContain("Public shop");
    expect(await sellInPublicShopAction([cap.itemId])).toMatchObject({ ok: true, rows: [{ why: "The public shop is only for a store in Square or Stripe." }] });
    expect(await publicOf(cap.itemId)).toBe(false);
  });

  it("starts as not sold there for a new item, and a read of the catalog leaves it as staff set it", async () => {
    await storeIsAt("stripe");
    const t = makeTestStore();
    t.plugin.key = "stripe";
    const read = (name: string) => [{ sourceId: "p1", name, description: "", options: [{ sourceId: "o1", name: "One size", priceCents: 900, stock: null }] }];
    t.catalog = read("Tote");
    await syncCatalog(t.plugin);
    const [tote] = await db.select().from(storeItem);
    expect(tote).toMatchObject({ name: "Tote", publicShop: false });
    await db.update(storeItem).set({ publicShop: true });
    t.catalog = read("Tote bag");
    await syncCatalog(t.plugin);
    expect((await db.select().from(storeItem))[0]).toMatchObject({ name: "Tote bag", publicShop: true });
  });
});
