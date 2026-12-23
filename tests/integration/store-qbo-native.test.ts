import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asParent, asStaff, renderPage } from "../helpers/signed-in";

// QuickBooks is the stub here, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { AccessDenied } from "@/lib/guards";
import { shirtPng } from "../e2e/store-photo";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accountingLink, auditLog, qboConnection, qboItem, qboStoreInvoice, setting, storeBagLine, storeItem, storeOption, storeOrder, storePhoto, writeQueue } from "@/lib/db/schema";
import { syncCatalog } from "@/lib/store/sync";
import { groupItems, ungroupItem } from "@/lib/store/groups";
import { keepPhotoForCreate, PHOTOS_HELD_MAX, saveDetails, saveItem, uploadPhoto } from "@/lib/store/catalog";
import { setItemShown, setStoreWhere } from "@/lib/store/staff";
import { storeWhere } from "@/lib/store/where";
import { myBag, shownItems } from "@/lib/store/my-store";
import { sizeNamesOf } from "@/lib/store/size-names";
import { quickbooks } from "@/plugins/quickbooks/plugin";
import { storeBooks } from "@/plugins/quickbooks/store/catalog";
import { askItemCreate, type ItemAsk } from "@/plugins/quickbooks/store/item-create";
import { createStoreItemAction } from "@/plugins/quickbooks/store/item-actions";
import { giveUp, runWriteQueue, tryAgainNow } from "@/plugins/quickbooks/writes/queue";
import { HELD_STORE_PHOTO_HOURS, runCleanup } from "@/lib/jobs/cleanup";
import { clearRosterOfOtherCompany } from "@/plugins/quickbooks/books/source";
import { addToBagAction, checkoutAction } from "@/app/(parent)/store/actions";
import BagPage from "@/app/(parent)/store/bag/page";
import StoreItemPage from "@/app/(parent)/store/[itemId]/page";
import StoreItemsPage from "@/app/staff/(app)/store/items/page";
import { accountingOff, resetDb, untilALockIsAwaited } from "../helpers/db";
import { RIVERA, connectCompany } from "../helpers/money";
import { MONEY_REALM, seedSignedInParent } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { seedStoreItem, seedStoreWhere } from "../helpers/store";
import { recordOfCustomer } from "../helpers/app-records";
import { asOp, staffWith } from "../helpers/roster-writes";

/**
 * The QuickBooks-native store, slice Q1 (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 9): the
 * store's items are QuickBooks' products and services, read in hidden, with their category, sales tax and, for an
 * Inventory item, QuickBooks' count; staff add a photo and sizes (kept here, or grouped from QuickBooks items); staff
 * who manage store items create a QuickBooks item, Taxable or Tax exempt, through the write queue, audited and never
 * made twice; the items set up the P3 way move in place, never lost.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const ITEM = (Id: string, Name: string, o: Record<string, unknown> = {}) => ({ Id, Name, FullyQualifiedName: Name, Type: "NonInventory", Active: true, UnitPrice: 10, Taxable: true, SyncToken: "0", ...o });
const ACCOUNTS = [
  { Id: "79", Name: "Sales of Product Income", AccountType: "Income", Active: true },
  { Id: "80", Name: "Spirit wear sales", AccountType: "Income", Active: true },
  { Id: "81", Name: "Inventory Asset", AccountType: "Other Current Asset", Active: true },
  { Id: "82", Name: "Cost of Goods Sold", AccountType: "Cost of Goods Sold", Active: true },
];
let keeper: Awaited<ReturnType<typeof staffWith>>;
const op = () => ({ actor: { door: "staff" as const, id: keeper.id, label: keeper.email }, ip: null, permission: "Store.Items.ReadWrite", staffUserId: keeper.id });
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const storeRow = async (sourceId: string) => (await db.select().from(storeItem).where(and(eq(storeItem.source, "quickbooks"), eq(storeItem.sourceId, sourceId))))[0];
const optionsOf = (itemId: string) => db.select().from(storeOption).where(eq(storeOption.itemId, itemId)).orderBy(asc(storeOption.place));
const itemPosts = () => stub.apiCalls().filter((c) => c.method === "POST" && c.path.endsWith("/item")).map((c) => JSON.parse(c.body) as Record<string, unknown>);
const ask = (o: Partial<ItemAsk> = {}): ItemAsk => ({ name: "Band hoodie", price: "32", description: "Gray, logo on the back.", incomeAccount: "80", tax: "exempt", kind: "product", onHand: "", fromItemId: null, ...o });

beforeEach(async () => {
  await resetDb();
  stub.reset();
  await connectCompany(stub);
  await seedStoreWhere("quickbooks");
  keeper = await staffWith("keeper@club.example", ["Store.Items.ReadWrite"]);
  stub.accounts = ACCOUNTS;
  stub.preferences = { ProductAndServicesPrefs: { QuantityOnHand: true }, TaxPrefs: { UsingSalesTax: true } };
  stub.items = [
    ITEM("11", "Marching band T-shirt", { FullyQualifiedName: "Spirit wear:Marching band T-shirt", UnitPrice: 18 }),
    ITEM("12", "Winter concert ticket", { Type: "Service", UnitPrice: 8, Taxable: false }),
    ITEM("13", "Sweatpants Youth M", { Type: "Inventory", TrackQtyOnHand: true, QtyOnHand: 9, UnitPrice: 24 }),
    ITEM("14", "Sweatpants Youth L", { Type: "Inventory", TrackQtyOnHand: true, QtyOnHand: 6, UnitPrice: 24 }),
    ITEM("15", "Sweatpants Adult M", { Type: "Inventory", TrackQtyOnHand: true, QtyOnHand: 0, UnitPrice: 26 }),
    ITEM("16", "Spirit wear", { Type: "Category" }),
    ITEM("17", "Fundraiser bundle", { Type: "Group" }),
    ITEM("18", "Old scarf", { Active: false }),
  ];
});

describe("Items from QuickBooks", () => {
  it("reads QuickBooks' sold items in hidden, with price, category, sales tax and QuickBooks' count, and keeps the accounts", async () => {
    const r = await syncCatalog(quickbooks);
    expect(r).toMatchObject({ ok: true, items: 5, added: 5 });
    const shirt = (await storeRow("11"))!;
    expect(shirt).toMatchObject({ name: "Marching band T-shirt", shown: false });
    expect(await optionsOf(shirt.id)).toMatchObject([{ sourceId: "11", name: "One size", priceCents: 1800, stock: null, stockAtSource: false }]);
    expect((await optionsOf((await storeRow("13"))!.id))[0]).toMatchObject({ stock: 9, stockAtSource: true });
    for (const gone of ["16", "17", "18"]) expect(await storeRow(gone)).toBeUndefined();
    expect((await db.select().from(qboItem).where(eq(qboItem.qboId, "11")))[0]).toMatchObject({ category: "Spirit wear", taxable: true, unitPriceCents: 1800 });
    const books = await storeBooks();
    expect(books?.accounts.map((a) => a.id)).toEqual(["79", "80", "81", "82"]);
    expect(books).toMatchObject({ tracksQuantity: true, salesTax: true });

    asStaff(keeper);
    const html = await renderPage(StoreItemsPage);
    expect(html).toContain("Items from QuickBooks");
    expect(html).toContain("Create an item in QuickBooks");
    expect(html).toContain("Tax exempt");
    expect(html).toContain("Spirit wear");
    expect(html).toContain("In QuickBooks");
  });

  it("offers no item with a price of 0, and saves a photo or stock whatever price or count QuickBooks keeps", async () => {
    stub.items.push(ITEM("20", "Priceless", { UnitPrice: 0 }), ITEM("21", "Grand piano", { UnitPrice: 25000 }),
      ITEM("22", "Stickers", { Type: "Inventory", TrackQtyOnHand: true, QtyOnHand: 250000, UnitPrice: 1 }));
    await syncCatalog(quickbooks);
    expect(await storeRow("20")).toBeUndefined();
    const piano = (await storeRow("21"))!, stickers = (await storeRow("22"))!;
    const one = async (id: string) => (await optionsOf(id))[0]!;
    const p = await one(piano.id), k = await one(stickers.id);
    const hidden = await saveDetails(piano.id, { description: "", photo: null, sizes: [{ id: p.id, name: p.name, price: "25000.00", stock: "", stockWas: "" }] }, keeper.id, op());
    expect(hidden).toMatchObject({ ok: true, message: "Saved. It's hidden until you show it to families." });
    expect((await saveDetails(piano.id, { description: "", photo: null, sizes: [{ id: p.id, name: p.name, price: "25000.00", stock: "1", stockWas: "" }] }, keeper.id, op())).ok).toBe(true);
    expect(await one(piano.id)).toMatchObject({ sourceId: "21", priceCents: 2_500_000, stock: 1 });
    expect((await saveDetails(stickers.id, { description: "", photo: null, sizes: [{ id: k.id, name: k.name, price: "1.00", stock: "250000", stockWas: "250000" }] }, keeper.id, op())).ok).toBe(true);
    expect(await one(stickers.id)).toMatchObject({ sourceId: "22", stock: 250000, stockAtSource: true });
    // A size that isn't the item's is still refused.
    expect((await saveDetails(piano.id, { description: "", photo: null, sizes: [{ id: k.id, name: "x", price: "1", stock: "", stockWas: "" }] }, keeper.id, op())).ok).toBe(false);
  });

  it("finds items by name and category, and says when a group's sizes are taxed differently", async () => {
    await syncCatalog(quickbooks);
    asStaff(keeper);
    const rows = async (searchParams: Record<string, string>) => {
      const html = await renderPage(StoreItemsPage, { searchParams });
      return ["Marching band T-shirt", "Winter concert ticket", "Sweatpants Youth M"].filter((n) => html.includes(`Select ${n}`));
    };
    expect(await rows({})).toHaveLength(3);
    expect(await rows({ q: "TICKET" })).toEqual(["Winter concert ticket"]);
    expect(await rows({ category: "Spirit wear" })).toEqual(["Marching band T-shirt"]);
    expect(await rows({ category: ":none" })).toEqual(["Winter concert ticket", "Sweatpants Youth M"]);
    expect(await renderPage(StoreItemsPage, { searchParams: { q: "nothing here" } })).toContain("No item matches that.");
    await groupItems([(await storeRow("12"))!.id, (await storeRow("13"))!.id], "Night out", ["Ticket", "Youth M"], op());
    expect(await renderPage(StoreItemsPage, { searchParams: { q: "Night out" } })).toContain("Varies by size");
  });

  it("gives back to QuickBooks' count what open orders hold whose invoice QuickBooks has made", async () => {
    await syncCatalog(quickbooks);
    const pants = (await optionsOf((await storeRow("13"))!.id))[0]!;
    const a = await seedSignedInParent(RIVERA);
    const [order] = await db.insert(storeOrder).values({ familyId: a.identity.familyId, placedBy: a.identity.parentId, source: "quickbooks", state: "waiting", totalCents: 4800, payPlugin: "quickbooks" }).returning();
    await db.execute(sql`insert into store_order_line (order_id, option_id, item_name, option_name, for_name, quantity, price_cents) values (${order!.id}, ${pants.id}, 'Sweatpants', 'Youth M', 'The family', 2, 2400)`);
    await db.update(storeOption).set({ held: 2 }).where(eq(storeOption.id, pants.id));
    await db.insert(qboStoreInvoice).values({ orderId: order!.id, familyId: a.identity.familyId, customerQboId: RIVERA.family.qboId, realmId: MONEY_REALM, state: "invoiced", invoiceQboId: "500" });
    stub.items.find((i) => i.Id === "13")!.QtyOnHand = 7; // QuickBooks took the two out when it made the invoice
    await syncCatalog(quickbooks);
    const after = (await db.select().from(storeOption).where(eq(storeOption.id, pants.id)))[0]!;
    expect(after).toMatchObject({ stock: 9, held: 2 }); // 7 left to sell, as QuickBooks says
    asStaff(keeper);
    const drawer = await renderPage(StoreItemsPage, { searchParams: { details: (await storeRow("13"))!.id } });
    expect(drawer).toMatch(/Left to sell<\/span><p class="field-hint">Counted in QuickBooks<\/p><span class="store-fixed num">7</);
  });
});

describe("Group as sizes, and sizes kept here", () => {
  it("groups QuickBooks items into one item with a size each, keeps QuickBooks' prices and counts, and ungroups", async () => {
    await syncCatalog(quickbooks);
    const ids = await Promise.all(["13", "14", "15"].map(async (q) => (await storeRow(q))!.id));
    await db.update(storeItem).set({ ships: "yes" }).where(eq(storeItem.id, ids[0]!));
    for (const id of ids.slice(1)) await db.update(storeItem).set({ ships: "heavy" }).where(eq(storeItem.id, id));
    expect(sizeNamesOf(["Sweatpants Youth M", "Sweatpants Youth L", "Sweatpants Adult M"])).toEqual({ name: "Sweatpants", sizes: ["Youth M", "Youth L", "Adult M"] });
    const g = await groupItems(ids, "Sweatpants", ["Youth M", "Youth L", "Adult M"], op());
    expect(g.ok).toBe(true);
    // One mark for the group, the most careful of its items'; ungrouped, each takes the group's as staff left it.
    expect((await db.select().from(storeItem).where(eq(storeItem.id, g.itemId!)))[0]!.ships).toBe("heavy");
    const sizes = await optionsOf(g.itemId!);
    expect(sizes.map((s) => [s.name, s.sourceId, s.priceCents, s.stock])).toEqual([["Youth M", "13", 2400, 9], ["Youth L", "14", 2400, 6], ["Adult M", "15", 2600, 0]]);
    for (const id of ids) expect((await db.select().from(storeItem).where(eq(storeItem.id, id)))[0]!.goneAt).not.toBeNull();
    stub.items.find((i) => i.Id === "14")!.UnitPrice = 25;
    await syncCatalog(quickbooks);
    expect((await optionsOf(g.itemId!)).map((s) => [s.name, s.priceCents])).toEqual([["Youth M", 2400], ["Youth L", 2500], ["Adult M", 2600]]);
    for (const id of ids) expect((await db.select().from(storeItem).where(eq(storeItem.id, id)))[0]!.goneAt).not.toBeNull();
    expect((await audits("store.items.grouped"))).toHaveLength(1);
    // A grouped item can't be grouped again, and a size held by an order keeps the group.
    expect((await groupItems([g.itemId!, (await storeRow("11"))!.id], "Both", ["A", "B"], op())).ok).toBe(false);
    expect((await ungroupItem(g.itemId!, op())).ok).toBe(true);
    for (const id of ids) {
      const back = (await db.select().from(storeItem).where(eq(storeItem.id, id)))[0]!;
      expect(back.goneAt).toBeNull();
      expect(back.ships).toBe("heavy");
      expect(await optionsOf(id)).toHaveLength(1);
    }
  });

  it("gives each item its own photo back when a group is ungrouped", async () => {
    await syncCatalog(quickbooks);
    const ids = await Promise.all(["13", "14", "15"].map(async (q) => (await storeRow(q))!.id));
    const photos = await Promise.all([0, 1].map(async () => (await db.insert(storePhoto).values({ heldBy: null, type: "png", size: 1, bytes: Buffer.from([0]) }).returning({ id: storePhoto.id }))[0]!.id));
    await db.update(storeItem).set({ photoId: photos[0]! }).where(eq(storeItem.id, ids[1]!));
    await db.update(storeItem).set({ photoId: photos[1]! }).where(eq(storeItem.id, ids[2]!));
    const g = await groupItems(ids, "Sweatpants", ["Youth M", "Youth L", "Adult M"], op());
    expect((await db.select().from(storeItem).where(eq(storeItem.id, g.itemId!)))[0]!.photoId).toBe(photos[0]);
    expect((await ungroupItem(g.itemId!, op())).ok).toBe(true);
    const now = await Promise.all(ids.map(async (id) => (await db.select().from(storeItem).where(eq(storeItem.id, id)))[0]!.photoId));
    expect(now.filter((p) => p !== null).sort()).toEqual([...photos].sort());
    expect(now[2]).toBe(photos[1]);
  });

  it("keeps sizes in the portal on one QuickBooks item once staff add them, and the read leaves them", async () => {
    await syncCatalog(quickbooks);
    const shirt = (await storeRow("11"))!;
    const [one] = await optionsOf(shirt.id);
    const r = await saveDetails(shirt.id, { description: "", photo: null, sizes: [
      { id: one!.id, name: "Youth M", price: "18", stock: "12", stockWas: "" },
      { id: null, name: "Adult L", price: "20", stock: "", stockWas: null },
    ] }, keeper.id, op());
    expect(r.ok).toBe(true);
    expect((await storeRow("11"))!.ownSizes).toBe(true);
    stub.items.find((i) => i.Id === "11")!.UnitPrice = 30;
    await syncCatalog(quickbooks);
    expect((await optionsOf(shirt.id)).filter((s) => !s.goneAt).map((s) => [s.name, s.sourceId, s.priceCents, s.stock])).toEqual([["Youth M", null, 1800, 12], ["Adult L", null, 2000, null]]);
    // A single item's one size takes a stock count alone: its name and price stay QuickBooks', whatever is sent.
    const ticket = (await storeRow("12"))!;
    const [seat] = await optionsOf(ticket.id);
    expect((await saveDetails(ticket.id, { description: "", photo: null, sizes: [{ id: seat!.id, name: "Cheap seat", price: "1.00", stock: "100", stockWas: "" }] }, keeper.id, op())).ok).toBe(true);
    expect((await storeRow("12"))!.ownSizes).toBe(false);
    expect((await optionsOf(ticket.id))[0]).toMatchObject({ sourceId: "12", name: "One size", priceCents: 800, stock: 100 });
  });

  it("bills each size's own QuickBooks item: the item for sizes kept here at the size's price, the member for a group", async () => {
    await syncCatalog(quickbooks);
    const shirt = (await storeRow("11"))!;
    const [one] = await optionsOf(shirt.id);
    await saveDetails(shirt.id, { description: "", photo: null, sizes: [{ id: one!.id, name: "Youth M", price: "18", stock: "", stockWas: "" }, { id: null, name: "Adult L", price: "20", stock: "", stockWas: null }] }, keeper.id, op());
    const g = await groupItems(await Promise.all(["13", "14"].map(async (q) => (await storeRow(q))!.id)), "Sweatpants", ["Youth M", "Youth L"], op());
    await db.update(storeItem).set({ shown: true }).where(sql`${storeItem.id} in (${shirt.id}, ${g.itemId!})`);
    const a = await seedSignedInParent(RIVERA);
    asParent(a.identity);
    const student = String(await recordOfCustomer(RIVERA.students[0]!.qboId, "student"));
    const adult = (await optionsOf(shirt.id)).find((s) => s.name === "Adult L")!;
    const youthL = (await optionsOf(g.itemId!)).find((s) => s.name === "Youth L")!;
    expect((await addToBagAction(shirt.id, [{ optionId: adult.id, quantity: 2 }], student)).ok).toBe(true);
    expect((await addToBagAction(g.itemId!, [{ optionId: youthL.id, quantity: 1 }], "family")).ok).toBe(true);
    const r = await checkoutAction((await myBag(a.identity.familyId, await storeWhere())).stamp);
    expect(r.ok).toBe(true);
    const body = JSON.parse(stub.apiCalls().find((c) => c.method === "POST" && c.path.endsWith("/invoice"))!.body) as { Line: { SalesItemLineDetail: { ItemRef: { value: string }; UnitPrice: number; TaxCodeRef?: unknown } }[] };
    expect(body.Line.map((l) => [l.SalesItemLineDetail.ItemRef.value, l.SalesItemLineDetail.UnitPrice])).toEqual([["11", 20], ["14", 24]]);
    // No tax code is sent: QuickBooks taxes each line by its item's own flag.
    expect(body.Line.every((l) => l.SalesItemLineDetail.TaxCodeRef === undefined)).toBe(true);
  });
});

describe("a size kept here whose price is left blank", () => {
  type Size = { id: string | null; name: string; price: string };
  const save = (itemId: string, sizes: Size[]) => saveDetails(itemId, { description: "", photo: null, sizes: sizes.map((s) => ({ ...s, stock: "", stockWas: s.id === null ? null : "" })) }, keeper.id, op());
  const pricesOf = async (itemId: string) => (await optionsOf(itemId)).filter((s) => !s.goneAt).map((s) => [s.name, s.priceCents, s.priceFollows]);
  const priceThere = async (price: number | undefined) => { stub.items.find((i) => i.Id === "11")!.UnitPrice = price; expect((await syncCatalog(quickbooks)).ok).toBe(true); };
  /** The shirt with two sizes kept here: Youth M's price blank, Adult L's typed. */
  async function shirtWithSizes() {
    await syncCatalog(quickbooks);
    const shirt = (await storeRow("11"))!;
    const [one] = await optionsOf(shirt.id);
    expect((await save(shirt.id, [{ id: one!.id, name: "Youth M", price: "" }, { id: null, name: "Adult L", price: "20" }])).ok).toBe(true);
    const [youth, adult] = await optionsOf(shirt.id);
    return { id: shirt.id, youth: youth!, adult: adult! };
  }

  it("costs QuickBooks' price at once and its new one after a read, while a typed size beside it doesn't change", async () => {
    const shirt = await shirtWithSizes();
    expect(await pricesOf(shirt.id)).toEqual([["Youth M", 1800, true], ["Adult L", 2000, false]]);
    await priceThere(19.5);
    expect(await pricesOf(shirt.id)).toEqual([["Youth M", 1950, true], ["Adult L", 2000, false]]);
    expect((await storeRow("11"))!.sourcePriceCents).toBe(1950);
    const [row] = await audits("store.item.saved");
    expect(row!.before).toMatchObject({ sizes: [{ name: "One size", priceCents: 1800, priceFollows: false }] });
    expect(row!.after).toMatchObject({ sizes: [{ name: "Youth M", priceCents: 1800, priceFollows: true }, { name: "Adult L", priceCents: 2000, priceFollows: false }] });
  });

  it("stops following once a price is typed, and starts again once it is cleared", async () => {
    const shirt = await shirtWithSizes();
    const both = (youth: string) => save(shirt.id, [{ id: shirt.youth.id, name: "Youth M", price: youth }, { id: shirt.adult.id, name: "Adult L", price: "20" }]);
    expect((await both("18.00")).ok).toBe(true); // the same price, typed
    await priceThere(22);
    expect((await pricesOf(shirt.id))[0]).toEqual(["Youth M", 1800, false]);
    expect((await both(" ")).ok).toBe(true);
    expect((await pricesOf(shirt.id))[0]).toEqual(["Youth M", 2200, true]);
    await priceThere(23);
    expect(await pricesOf(shirt.id)).toEqual([["Youth M", 2300, true], ["Adult L", 2000, false]]);
  });

  it.each([[0], [undefined]])("changes no price for a QuickBooks price of %s, still saves, and refuses only a size with no price to keep", async (none) => {
    const shirt = await shirtWithSizes();
    await priceThere(none);
    expect(await pricesOf(shirt.id)).toEqual([["Youth M", 1800, true], ["Adult L", 2000, false]]);
    expect((await storeRow("11"))!.sourcePriceCents).toBeNull();
    expect((await save(shirt.id, [{ id: shirt.youth.id, name: "Youth M", price: "" }, { id: shirt.adult.id, name: "Adult L", price: "20" }])).ok).toBe(true);
    expect((await pricesOf(shirt.id))[0]).toEqual(["Youth M", 1800, true]);
    asStaff(keeper);
    const html = await renderPage(StoreItemsPage, { searchParams: { details: shirt.id } });
    expect(html).toContain("A blank price stays the same until QuickBooks has one.");
    expect(html).not.toContain("Leave a price blank");
    const refused = await save(shirt.id, [{ id: shirt.youth.id, name: "Youth M", price: "" }, { id: shirt.adult.id, name: "Adult L", price: "" }, { id: null, name: "Adult XL", price: "" }]);
    expect(refused).toEqual({ ok: false, errors: ["Adult L", "Adult XL"].map((n) => `No price above $0 has been read from QuickBooks for this item, so enter ${n}'s price, such as 18 or 18.00.`) });
    expect(await pricesOf(shirt.id)).toEqual([["Youth M", 1800, true], ["Adult L", 2000, false]]);
    await priceThere(21);
    expect((await pricesOf(shirt.id))[0]).toEqual(["Youth M", 2100, true]);
  });

  it("leaves an item from before the upgrade as it was until staff clear a price, once a read has one", async () => {
    // As the upgrade leaves an item with its sizes kept here: no source's price, and no size that follows.
    const tee = await seedStoreItem({ name: "Band T-shirt", source: "quickbooks", sourceId: "11", ownSizes: true, options: [{ name: "Youth M", priceCents: 1500, sourceId: null }] });
    const clear = () => save(tee.itemId, [{ id: tee.optionIds[0]!, name: "Youth M", price: "" }]);
    expect((await clear()).ok).toBe(false);
    await syncCatalog(quickbooks);
    expect(await pricesOf(tee.itemId)).toEqual([["Youth M", 1500, false]]);
    expect((await clear()).ok).toBe(true);
    expect(await pricesOf(tee.itemId)).toEqual([["Youth M", 1800, true]]);
  });

  it("takes the price an ungrouped item has now, not one from before it was grouped", async () => {
    const shirt = await shirtWithSizes();
    expect(shirt.youth.priceFollows).toBe(true);
    const ids = await Promise.all(["12", "13"].map(async (q) => (await storeRow(q))!.id));
    const g = await groupItems(ids, "Both", ["Ticket", "Pants"], op());
    stub.items.find((i) => i.Id === "12")!.UnitPrice = 9;
    await syncCatalog(quickbooks);
    expect((await ungroupItem(g.itemId!, op())).ok).toBe(true);
    const [seat] = await optionsOf(ids[0]!);
    expect((await save(ids[0]!, [{ id: seat!.id, name: "Adult", price: "" }, { id: null, name: "Child", price: "5" }])).ok).toBe(true);
    expect(await pricesOf(ids[0]!)).toEqual([["Adult", 900, true], ["Child", 500, false]]);
  });

  it("refuses a bag drawn at the old price with the new total, and invoices the price the family then confirmed", async () => {
    const shirt = await shirtWithSizes();
    await db.update(storeItem).set({ shown: true }).where(eq(storeItem.id, shirt.id));
    const a = await seedSignedInParent(RIVERA);
    asParent(a.identity);
    expect((await addToBagAction(shirt.id, [{ optionId: shirt.youth.id, quantity: 2 }], "family")).ok).toBe(true);
    const stamp = async () => (await myBag(a.identity.familyId, await storeWhere())).stamp;
    const old = await stamp();
    await priceThere(19.5);
    expect(await checkoutAction(old)).toEqual({ ok: false, errors: ["Your bag changed since you opened it. The total is now $39.00. Check it, then check out again."] });
    expect(await db.select().from(storeOrder)).toEqual([]);
    expect((await checkoutAction(await stamp())).ok).toBe(true);
    const body = JSON.parse(stub.apiCalls().find((c) => c.method === "POST" && c.path.endsWith("/invoice"))!.body) as { Line: { SalesItemLineDetail: { ItemRef: { value: string }; UnitPrice: number } }[] };
    expect(body.Line.map((l) => [l.SalesItemLineDetail.ItemRef.value, l.SalesItemLineDetail.UnitPrice])).toEqual([["11", 19.5]]);
  });

  it("draws a following size's field blank, with what it costs now and QuickBooks' price to follow", async () => {
    const shirt = await shirtWithSizes();
    asStaff(keeper);
    const page = await renderPage(StoreItemsPage, { searchParams: { details: shirt.id } });
    const html = page.split("<dialog").find((d) => d.includes("Leave a price blank") && d.includes("Now $18.00"))!; // Change store details' Drawer: Change in QuickBooks' has QuickBooks' own price
    expect(html).toContain("Leave a price blank to use QuickBooks&#x27; price ($18.00).");
    expect(html).toContain("Now $18.00");
    expect(html).toContain('value="20.00"');
    expect(html).not.toContain('value="18.00"');
  });

  it("is still refused in the portal's own store, which has no price to follow", async () => {
    await accountingOff();
    await seedStoreWhere("portal");
    const r = await saveItem(null, { name: "Cap", description: "", photo: null, sizes: [{ id: null, name: "One size", price: "", stock: "", stockWas: null }] }, keeper.id, op());
    expect(r).toEqual({ ok: false, errors: ["Enter One size's price in dollars and cents, such as 18 or 18.00, up to $10,000."] });
  });
});

describe("Create an item in QuickBooks", () => {
  beforeEach(async () => { await syncCatalog(quickbooks); });

  it("makes the item in QuickBooks with its account and sales tax, through the queue, audited, hidden in the store", async () => {
    const r = await askItemCreate(ask(), op());
    expect(r).toEqual({ ok: true, message: "Band hoodie is in QuickBooks. It's hidden in the store until you show it." });
    expect(itemPosts()).toEqual([{ Name: "Band hoodie", Type: "NonInventory", UnitPrice: 32, Description: "Gray, logo on the back.", IncomeAccountRef: { value: "80" }, Taxable: false }]);
    const made = stub.items.find((i) => i.Name === "Band hoodie")!;
    const row = (await storeRow(String(made.Id)))!;
    expect(row).toMatchObject({ shown: false, name: "Band hoodie" });
    expect(await optionsOf(row.id)).toMatchObject([{ sourceId: String(made.Id), priceCents: 3200 }]);
    expect((await db.select().from(writeQueue))[0]).toMatchObject({ state: "done", familyId: null, resultQboId: String(made.Id) });
    expect((await audits("quickbooks.item.create.asked"))[0]!.after).toMatchObject({ name: "Band hoodie", taxable: false, incomeAccount: "Spirit wear sales", price: "$32.00" });
    expect(await audits("quickbooks.item.created")).toHaveLength(1);
    expect((await db.select().from(setting).where(eq(setting.key, "quickbooks.store.income")))[0]!.value).toEqual({ realmId: MONEY_REALM, accountId: "80" });
    // The next Drawer starts on that account.
    asStaff(keeper);
    const html = await renderPage(StoreItemsPage, { searchParams: { create: "item" } });
    expect(html).toMatch(/<option value="80" selected="">Spirit wear sales<\/option>/);
  });

  it("draws no form while QuickBooks can't take an item, and offers its settings only to someone who can open them", async () => {
    await db.update(qboConnection).set({ lastError: "Intuit no longer accepts this connection. Connect QuickBooks again. (invalid_grant)" });
    asStaff(keeper);
    const html = await renderPage(StoreItemsPage, { searchParams: { create: "item" } });
    expect(html).toContain("take a new item until it&#x27;s connected again.");
    expect(html).toContain("Ask an Admin.");
    expect(html).not.toContain("Income account");
    expect(html).not.toContain("Open QuickBooks settings");
  });

  it("keeps a create QuickBooks refuses on the worker's try where staff see it, never closed unseen", async () => {
    stub.loseItemAnswer = true;
    expect((await askItemCreate(ask(), op())).ok).toBe(true);
    asStaff(keeper);
    expect(await renderPage(StoreItemsPage)).toContain("On its way");
    stub.items = stub.items.filter((i) => i.Name !== "Band hoodie"); // it never got there after all
    stub.itemFault = "6000";
    await db.update(writeQueue).set({ nextTryAt: new Date(Date.now() - 1000) });
    await runWriteQueue(new Date(Date.now() + 60_000));
    expect((await db.select().from(writeQueue))[0]).toMatchObject({ state: "stuck", sent: true, lastCode: "fault_6000", finishedAt: null });
    expect(await audits("quickbooks.item.create.refused")).toHaveLength(1);
    const html = await renderPage(StoreItemsPage);
    expect(html).toContain("Needs a look");
    expect(html).toContain("Ask someone who can change the roster to settle it on Reconciliation.");
    expect(await askItemCreate(ask(), op())).toEqual({ ok: false, errors: ["Band hoodie was asked for before and needs a look on Reconciliation first."] });
  });

  it("asks staff to choose the sales tax, and refuses a name QuickBooks has, offering a free one", async () => {
    expect(await askItemCreate(ask({ tax: "" }), op())).toEqual({ ok: false, errors: ["Choose Taxable or Tax exempt."] });
    expect(await askItemCreate(ask({ name: "Winter Concert Ticket" }), op())).toEqual({ ok: false, errors: ["QuickBooks already has an item named Winter Concert Ticket. Try Winter Concert Ticket (2)."] });
    expect(await askItemCreate(ask({ name: "Spirit wear: hoodie" }), op())).toMatchObject({ ok: false });
    expect(itemPosts()).toEqual([]);
    expect(await db.select().from(writeQueue)).toEqual([]);
  });

  it("makes a product QuickBooks counts, with its count and QuickBooks' own stock accounts", async () => {
    expect((await askItemCreate(ask({ kind: "counted", onHand: "40", tax: "taxable" }), op())).ok).toBe(true);
    expect(itemPosts()[0]).toMatchObject({ Type: "Inventory", Taxable: true, TrackQtyOnHand: true, QtyOnHand: 40, AssetAccountRef: { value: "81" }, ExpenseAccountRef: { value: "82" } });
    const made = stub.items.find((i) => i.Name === "Band hoodie")!;
    expect((await optionsOf((await storeRow(String(made.Id)))!.id))[0]).toMatchObject({ stock: 40, stockAtSource: true });
    stub.preferences = { ProductAndServicesPrefs: { QuantityOnHand: false }, TaxPrefs: { UsingSalesTax: true } };
    await syncCatalog(quickbooks, undefined, { asked: true }); // as staff press Read items: the preferences are read again
    expect((await askItemCreate(ask({ name: "Cap", kind: "counted", onHand: "4" }), op())).ok).toBe(false);
  });

  it("tells staff QuickBooks' refusal in words, queues nothing more, and audits it", async () => {
    stub.itemFault = "6000";
    const r = await askItemCreate(ask(), op());
    expect(r).toEqual({ ok: false, errors: ["QuickBooks didn't take the item. Check its name, price and account, then try again. (fault_6000)"] });
    expect((await db.select().from(writeQueue))[0]).toMatchObject({ state: "given_up" });
    expect(await audits("quickbooks.item.create.refused")).toHaveLength(1);
    expect(await db.select().from(storeItem).where(eq(storeItem.name, "Band hoodie"))).toEqual([]);
  });

  it("never makes an item twice: a lost answer is found by its name before anything is sent again", async () => {
    stub.loseItemAnswer = true;
    expect(await askItemCreate(ask(), op())).toEqual({ ok: true, status: "waiting", message: "Saved, and on its way to QuickBooks. It shows here, hidden, once QuickBooks has it." });
    expect((await db.select().from(writeQueue))[0]).toMatchObject({ state: "waiting", sent: true });
    await db.update(writeQueue).set({ nextTryAt: new Date(Date.now() - 1000) });
    await runWriteQueue(new Date(Date.now() + 60_000));
    expect(itemPosts()).toHaveLength(1);
    expect((await db.select().from(writeQueue))[0]).toMatchObject({ state: "done" });
    expect(await db.select().from(storeItem).where(eq(storeItem.name, "Band hoodie"))).toHaveLength(1);
    expect((await askItemCreate(ask(), op())).ok).toBe(false); // the name is QuickBooks' now
  });

  it.each([["left as it was", "Sticks to any car."], ["changed", "Now in two sizes."], ["cleared", ""]])(
    "shows families an item from before with the description staff sent, %s, at once and after a read", async (_what, description) => {
      await seedStoreWhere("quickbooks");
      const lone = await seedStoreItem({ name: "Car magnet", description: "Sticks to any car.", shown: true, options: [{ name: "Small", priceCents: 500, stock: 3 }] });
      expect((await askItemCreate(ask({ name: "Car magnet", description, fromItemId: lone.itemId }), op())).ok).toBe(true);
      await db.update(storeItem).set({ shown: true }).where(eq(storeItem.id, lone.itemId));
      const seen = async () => (await shownItems(await storeWhere())).find((i) => i.id === lone.itemId)!.description;
      expect(await seen()).toBe(description); // before any read
      await syncCatalog(quickbooks);
      expect(await seen()).toBe(description);
    });

  it("makes one item from before once: a read between a lost answer and its retry never parts it from its sizes", async () => {
    await seedStoreWhere("quickbooks");
    const lone = await seedStoreItem({ name: "Car magnet", description: "Sticks to any car.", shown: true, options: [{ name: "Small", priceCents: 500, stock: 3 }, { name: "Large", priceCents: 700 }] });
    stub.loseItemAnswer = true;
    expect((await askItemCreate(ask({ name: "Car magnet", fromItemId: lone.itemId }), op())).ok).toBe(true);
    // Its stock is counted here, so it can't be made a product QuickBooks counts.
    expect(await askItemCreate(ask({ name: "Magnet", kind: "counted", onHand: "3", fromItemId: lone.itemId }), op()))
      .toEqual({ ok: false, errors: ["This item's stock is counted here. Choose Product or Service."] });
    // A second press for the same item, under another name, finds the first on its way.
    expect(await askItemCreate(ask({ name: "Magnet", fromItemId: lone.itemId }), op())).toMatchObject({ ok: false });
    await syncCatalog(quickbooks); // the read makes the new item a row of its own
    await db.update(writeQueue).set({ nextTryAt: new Date(Date.now() - 1000) });
    await runWriteQueue(new Date(Date.now() + 60_000));
    expect(itemPosts()).toHaveLength(1);
    const made = stub.items.find((i) => i.Name === "Car magnet")!;
    expect((await db.select().from(storeItem).where(eq(storeItem.id, lone.itemId)))[0]).toMatchObject({ ownDescription: "Gray, logo on the back.", source: "quickbooks", sourceId: String(made.Id), ownSizes: true, shown: false });
    // At the prices they had, whatever QuickBooks' is, then and after a read.
    const prices = async () => (await optionsOf(lone.itemId)).map((o) => [o.name, o.priceCents, o.priceFollows]);
    expect(await prices()).toEqual([["Small", 500, false], ["Large", 700, false]]);
    expect((await storeRow(String(made.Id)))!.sourcePriceCents).toBe(3200);
    made.UnitPrice = 40;
    expect((await syncCatalog(quickbooks)).ok).toBe(true);
    expect((await storeRow(String(made.Id)))!.sourcePriceCents).toBe(4000);
    expect(await prices()).toEqual([["Small", 500, false], ["Large", 700, false]]);
    const live = await db.select().from(storeItem).where(and(eq(storeItem.source, "quickbooks"), eq(storeItem.name, "Car magnet"), sql`${storeItem.goneAt} is null`));
    expect(live.map((i) => i.id)).toEqual([lone.itemId]);
  });

  it("is refused while QuickBooks is off, and to staff without the store items permission", async () => {
    const stranger = await staffWith("stranger@club.example", ["Store.Orders.Read"]);
    asStaff(stranger);
    await expect(createStoreItemAction(null, { name: "X", price: "1", description: "", incomeAccount: "80", tax: "exempt", kind: "product", onHand: "" })).rejects.toBeInstanceOf(AccessDenied);
    asStaff(keeper);
    await accountingOff();
    await expect(createStoreItemAction(null, { name: "X", price: "1", description: "", incomeAccount: "80", tax: "exempt", kind: "product", onHand: "" })).rejects.toBeInstanceOf(AccessDenied);
    expect(itemPosts()).toEqual([]);
  });
});

describe("Create an item in QuickBooks with a photo and sizes", () => {
  beforeEach(async () => { await syncCatalog(quickbooks); });

  const held = async (who = keeper) => {
    const r = await uploadPhoto({ staffUserId: who.id, actor: { door: "staff", id: who.id, label: who.email }, ip: null, bytes: shirtPng({ width: 8, height: 6 }) });
    if (!r.ok) throw new Error(r.errors.join(" "));
    return r.photo.id;
  };
  const photoRow = async (id: string) => (await db.select({ id: storePhoto.id, heldBy: storePhoto.heldBy }).from(storePhoto).where(eq(storePhoto.id, id)))[0];
  /** Three sizes: one that follows QuickBooks' price and isn't counted, one at its own price, one at none of the two. */
  const SIZES = [{ name: "Youth M", price: "", stock: "" }, { name: "Adult L", price: "34", stock: "12" }, { name: "Adult XL", price: "36.50", stock: "0" }];
  const PLAIN = { Name: "Band hoodie", Type: "NonInventory", UnitPrice: 32, Description: "Gray, logo on the back.", IncomeAccountRef: { value: "80" }, Taxable: false };
  const queued = async () => (await db.select().from(writeQueue))[0]!;
  const nextTry = async () => {
    await db.update(writeQueue).set({ nextTryAt: new Date(Date.now() - 1000) });
    await runWriteQueue(new Date(Date.now() + 60_000));
  };
  /** The one store item of the name, hidden, with the photo and the three sizes, and the one item QuickBooks was sent. */
  async function hasItAll(photo: string) {
    const rows = await db.select().from(storeItem).where(eq(storeItem.name, "Band hoodie"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "quickbooks", shown: false, photoId: photo, ownSizes: true, sourcePriceCents: 3200, goneAt: null });
    expect((await optionsOf(rows[0]!.id)).map((o) => [o.name, o.sourceId, o.priceCents, o.priceFollows, o.stock, o.stockAtSource, o.goneAt])).toEqual([
      ["Youth M", null, 3200, true, null, false, null], ["Adult L", null, 3400, false, 12, false, null], ["Adult XL", null, 3650, false, 0, false, null]]);
    expect(await photoRow(photo)).toMatchObject({ heldBy: null });
    expect(itemPosts()).toEqual([PLAIN]); // nothing new is sent to QuickBooks
    expect(await queued()).toMatchObject({ state: "done" });
    return rows[0]!;
  }

  it("one press makes one QuickBooks item and one hidden store item with the photo and all three sizes", async () => {
    asStaff(keeper);
    const photo = await held();
    const input = { name: "Band hoodie", price: "32", description: "Gray, logo on the back.", incomeAccount: "80", tax: "exempt", kind: "product", onHand: "", photo, sizes: SIZES };
    expect(await createStoreItemAction(null, input)).toEqual({ ok: true, message: "Band hoodie is in QuickBooks. It's hidden in the store until you show it." });
    const row = await hasItAll(photo);
    expect((await audits("quickbooks.item.create.asked"))[0]!.after).toMatchObject({ photo: true, sizes: [{ name: "Youth M", priceCents: null }, { name: "Adult L" }, { name: "Adult XL" }] });
    expect(await audits("store.item.saved")).toMatchObject([{ targetId: row.id, after: { photo: true, sizesHere: true, sizes: [{ name: "Youth M", priceFollows: true }, { name: "Adult L", stock: 12 }, { name: "Adult XL" }] } }]);
    // The next read leaves the sizes, and moves the price that follows.
    stub.items.find((i) => i.Name === "Band hoodie")!.UnitPrice = 33;
    expect((await syncCatalog(quickbooks)).ok).toBe(true);
    expect((await optionsOf(row.id)).map((o) => o.priceCents)).toEqual([3300, 3400, 3650]);
  });

  it("the worker finishes one whose first try never reached QuickBooks, with all of them", async () => {
    const photo = await held();
    stub.dropApi = true;
    expect(await askItemCreate(ask({ photo, sizes: SIZES }), op())).toMatchObject({ ok: true, status: "waiting" });
    expect(itemPosts()).toEqual([]);
    stub.dropApi = false;
    await nextTry();
    await hasItAll(photo);
  });

  it("one found by its name after a lost answer has them all, whether or not a read made its row first", async () => {
    for (const readFirst of [false, true]) {
      await db.delete(writeQueue);
      await db.delete(storeOption);
      await db.delete(storeItem);
      await db.delete(qboItem);
      stub.items = stub.items.filter((i) => i.Name !== "Band hoodie");
      const before = itemPosts().length;
      const photo = await held();
      stub.loseItemAnswer = true;
      expect(await askItemCreate(ask({ photo, sizes: SIZES }), op())).toMatchObject({ ok: true, status: "waiting" });
      stub.loseItemAnswer = false;
      if (readFirst) {
        await syncCatalog(quickbooks);
        expect((await db.select().from(storeItem).where(eq(storeItem.name, "Band hoodie")))[0]).toMatchObject({ ownSizes: false, photoId: null });
      }
      await nextTry();
      expect(itemPosts()).toHaveLength(before + 1);
      const rows = await db.select().from(storeItem).where(eq(storeItem.name, "Band hoodie"));
      expect(rows).toMatchObject([{ shown: false, photoId: photo, ownSizes: true }]);
      expect((await optionsOf(rows[0]!.id)).map((o) => [o.name, o.priceCents, o.stock])).toEqual([["Youth M", 3200, null], ["Adult L", 3400, 12], ["Adult XL", 3650, 0]]);
    }
  });

  it("keeps the photo of one that is stuck after a day of tries, and trying it again saves them all", async () => {
    const photo = await held();
    stub.dropApi = true;
    await askItemCreate(ask({ photo, sizes: SIZES }), op());
    await db.update(writeQueue).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) });
    await nextTry();
    expect(await queued()).toMatchObject({ state: "stuck" });
    await runCleanup(new Date(Date.now() + 3 * 24 * 3_600_000));
    expect(await photoRow(photo)).toMatchObject({ heldBy: keeper.id });
    expect(await askItemCreate(ask({ name: "Cap", photo }), op())).toEqual({ ok: false, errors: ["That photo isn't waiting to be saved any more. Add it again."] });
    stub.dropApi = false;
    await tryAgainNow((await queued()).id, asOp(keeper));
    if ((await queued()).state !== "done") await nextTry();
    await hasItAll(photo);
  });

  it("leaves a row alone that was grouped and ungrouped since a read made it", async () => {
    const photo = await held();
    stub.loseItemAnswer = true;
    await askItemCreate(ask({ photo, sizes: SIZES }), op());
    await syncCatalog(quickbooks);
    const row = (await db.select().from(storeItem).where(eq(storeItem.name, "Band hoodie")))[0]!;
    const g = await groupItems([row.id, (await storeRow("11"))!.id], "Tops", ["Hoodie", "Tee"], op());
    expect((await ungroupItem(g.itemId!, op())).ok).toBe(true);
    await nextTry();
    expect(await queued()).toMatchObject({ state: "done" });
    expect((await db.select().from(storeItem).where(eq(storeItem.id, row.id)))[0]).toMatchObject({ photoId: null, ownSizes: false });
  });

  it("leaves the row a read made alone once someone changed it, even if it reads as new again, and lets the photo go", async () => {
    const photo = await held();
    stub.loseItemAnswer = true;
    await askItemCreate(ask({ photo, sizes: SIZES }), op());
    await syncCatalog(quickbooks);
    const row = (await db.select().from(storeItem).where(eq(storeItem.name, "Band hoodie")))[0]!;
    expect((await setItemShown(row.id, true, op())).ok).toBe(true);
    expect((await setItemShown(row.id, false, op())).ok).toBe(true);
    await nextTry();
    expect(await queued()).toMatchObject({ state: "done" });
    expect((await db.select().from(storeItem).where(eq(storeItem.id, row.id)))[0]).toMatchObject({ photoId: null, ownSizes: false });
    expect((await optionsOf(row.id)).map((o) => [o.name, o.priceCents])).toEqual([["One size", 3200]]);
    expect((await audits("quickbooks.item.created"))[0]!.after).toMatchObject({ photoAndSizes: "not saved: the item was changed first" });
    await runCleanup(new Date(Date.now() + (HELD_STORE_PHOTO_HOURS + 1) * 3_600_000));
    expect(await photoRow(photo)).toBeUndefined();
  });

  it("keeps the photo of one that waits for days, from the clean-up and from any other item, until it is made", async () => {
    const photo = await held();
    stub.dropApi = true;
    await askItemCreate(ask({ photo, sizes: SIZES }), op());
    await runCleanup(new Date(Date.now() + 3 * 24 * 3_600_000));
    expect(await photoRow(photo)).toMatchObject({ heldBy: keeper.id });
    const gone = { ok: false, errors: ["That photo isn't waiting to be saved any more. Add it again."] };
    const shirt = (await storeRow("11"))!, [one] = await optionsOf(shirt.id);
    expect(await saveDetails(shirt.id, { description: "", photo, sizes: [{ id: one!.id, name: "One size", price: "18", stock: "", stockWas: "" }] }, keeper.id, op())).toEqual(gone);
    expect(await askItemCreate(ask({ name: "Cap", photo }), op())).toEqual(gone);
    // It is no longer one of the photos the staff member's forms hold.
    for (let i = 0; i < PHOTOS_HELD_MAX; i++) await held();
    await expect(held()).rejects.toThrow(`${PHOTOS_HELD_MAX} photos waiting`);
    stub.dropApi = false;
    await nextTry();
    await hasItAll(photo);
  });

  it("a clean-up under way as the item is asked for leaves its photo", async () => {
    const photo = await held();
    await db.update(storePhoto).set({ uploadedAt: new Date(Date.now() - (HELD_STORE_PHOTO_HOURS + 1) * 3_600_000) }).where(eq(storePhoto.id, photo));
    stub.dropApi = true;
    let cleaning: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      expect(await keepPhotoForCreate(tx, photo, keeper.id)).toBe(true);
      cleaning = runCleanup();
      await untilALockIsAwaited();
    });
    await cleaning;
    expect(await photoRow(photo)).toMatchObject({ heldBy: keeper.id });
  });

  it("what QuickBooks refuses leaves the photo with the form, and the next press takes it", async () => {
    const photo = await held();
    stub.itemFault = "6240";
    expect(await askItemCreate(ask({ photo, sizes: SIZES }), op())).toMatchObject({ ok: false });
    expect(await photoRow(photo)).toMatchObject({ heldBy: keeper.id });
    expect(await db.select().from(storeItem).where(eq(storeItem.photoId, photo))).toEqual([]);
    stub.itemFault = null;
    expect((await askItemCreate(ask({ name: "Band hoodie (2)", photo, sizes: SIZES }), op())).ok).toBe(true);
    expect((await db.select().from(storeItem).where(eq(storeItem.photoId, photo)))[0]).toMatchObject({ name: "Band hoodie (2)", ownSizes: true });
  });

  it("one staff give up lets its photo go, and says the photo and sizes weren't kept", async () => {
    const photo = await held();
    stub.dropApi = true;
    await askItemCreate(ask({ photo, sizes: SIZES }), op());
    expect(await giveUp((await queued()).id, "Not needed.", asOp(keeper))).toEqual({ ok: true,
      message: "Given up, so nothing more will be sent. If QuickBooks did make the item, it shows on Store items, hidden, after the next read. Its photo and sizes weren't kept." });
    await runCleanup(new Date(Date.now() + (HELD_STORE_PHOTO_HOURS + 1) * 3_600_000));
    expect(await photoRow(photo)).toBeUndefined();
  });

  it("refuses another staff member's photo and what isn't a size, with nothing queued", async () => {
    const other = await staffWith("other@club.example", ["Store.Items.ReadWrite"]);
    const theirs = await held(other);
    expect(await askItemCreate(ask({ photo: theirs, sizes: SIZES }), op())).toEqual({ ok: false, errors: ["That photo isn't waiting to be saved any more. Add it again."] });
    expect(await photoRow(theirs)).toMatchObject({ heldBy: other.id });
    expect(await askItemCreate(ask({ sizes: [{ name: "", price: "", stock: "x" }, { name: "Adult L", price: "free", stock: "" }] }), op())).toEqual({ ok: false, errors: [
      "Give size 1 a name, such as \"Youth M\" or \"One size\".", "Enter how many Size 1 are in stock as a whole number, or leave it blank to not count them.",
      "Enter Adult L's price in dollars and cents, such as 18 or 18.00, up to $10,000."] });
    // The item's own price, which a blank one follows, is refused once, not again for each size.
    for (const price of ["0", "lots"]) {
      expect(await askItemCreate(ask({ price, sizes: SIZES }), op())).toEqual({ ok: false, errors: ["Enter the price in dollars and cents, such as 18 or 18.00, up to $10,000."] });
    }
    const reload = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
    expect(await askItemCreate(ask({ kind: "counted", onHand: "4", sizes: SIZES }), op())).toEqual(reload);
    const lone = await seedStoreItem({ name: "Car magnet", options: [{ name: "Small", priceCents: 500 }] });
    expect(await askItemCreate(ask({ name: "Car magnet", fromItemId: lone.itemId, sizes: SIZES }), op())).toEqual(reload);
    asStaff(keeper);
    const input = { name: "X", price: "1", description: "", incomeAccount: "80", tax: "exempt", kind: "product", onHand: "" };
    for (const odd of [{ photo: "11" }, { sizes: "Youth M" }, { sizes: [{ name: "Youth M", price: "1" }] }, { sizes: [{ ...SIZES[0], id: "1" }] }, { sizes: Array(40).fill(SIZES[0]) }]) {
      expect(await createStoreItemAction(null, { ...input, ...odd })).toEqual(reload);
    }
    expect(await db.select().from(writeQueue)).toEqual([]);
    expect(itemPosts()).toEqual([]);
  });

  it("gives a product QuickBooks counts its photo alone, keeping its one size and QuickBooks' count", async () => {
    const photo = await held();
    expect((await askItemCreate(ask({ kind: "counted", onHand: "40", photo }), op())).ok).toBe(true);
    const row = (await db.select().from(storeItem).where(eq(storeItem.photoId, photo)))[0]!;
    expect(row).toMatchObject({ ownSizes: false, shown: false });
    expect(await optionsOf(row.id)).toMatchObject([{ name: "One size", stock: 40, stockAtSource: true }]);
  });

  it("finishes one queued before the upgrade, with no photo or sizes in its request, as before", async () => {
    stub.dropApi = true;
    await askItemCreate(ask(), op());
    expect((await queued()).request).not.toHaveProperty("additions"); // both left empty: the request is what it always was
    stub.dropApi = false;
    await nextTry();
    const row = (await db.select().from(storeItem).where(eq(storeItem.name, "Band hoodie")))[0]!;
    expect(row).toMatchObject({ shown: false, photoId: null, ownSizes: false, sourcePriceCents: null });
    expect(await optionsOf(row.id)).toMatchObject([{ name: "One size", sourceId: row.sourceId, priceCents: 3200, priceFollows: false, stock: null }]);
    expect(await audits("store.item.saved")).toEqual([]);
    expect(itemPosts()).toEqual([PLAIN]);
  });

  it("draws the photo and sizes in the page's own Drawer, and in no item from before's", async () => {
    await seedStoreItem({ name: "Car magnet", options: [{ name: "Small", priceCents: 500 }] });
    asStaff(keeper);
    const drawers = (await renderPage(StoreItemsPage)).split("<dialog").filter((d) => d.includes("Income account"));
    expect(drawers).toHaveLength(2);
    expect(drawers.map((d) => [d.includes("Photo (optional)"), d.includes("Sizes (optional)")]).sort()).toEqual([[false, false], [true, true]]);
  });
});

describe("the store in QuickBooks, its places, and a change of company", () => {
  it("keeps an item whose prices are kept here on sale when QuickBooks' price later becomes 0 or none", async () => {
    const tee = await seedStoreItem({ name: "Band T-shirt", place: 1, source: "quickbooks", sourceId: "11", ownSizes: true, options: [{ name: "Youth M", priceCents: 1800, stock: 5, sourceId: null }] });
    for (const price of [0, undefined]) {
      stub.items.find((i) => i.Id === "11")!.UnitPrice = price;
      await syncCatalog(quickbooks);
      expect((await db.select().from(storeItem).where(eq(storeItem.id, tee.itemId)))[0]).toMatchObject({ shown: true, goneAt: null });
      expect((await optionsOf(tee.itemId)).map((o) => [o.name, o.priceCents, o.stock])).toEqual([["Youth M", 1800, 5]]);
    }
  });

  it("never sells a size QuickBooks counts at the booster table", async () => {
    await syncCatalog(quickbooks);
    const pants = (await storeRow("13"))!;
    await db.update(storeItem).set({ shown: true }).where(eq(storeItem.id, pants.id));
    const a = await seedSignedInParent(RIVERA);
    await db.delete(accountingLink).where(eq(accountingLink.familyId, a.identity.familyId));
    asParent(a.identity);
    const size = (await optionsOf(pants.id))[0]!.id;
    // Said on the item's own page, and refused there, before anything is in the bag.
    expect(await renderPage(StoreItemPage, { params: { itemId: pants.id } })).toContain("be paid for there. Ask the club about");
    expect(await addToBagAction(pants.id, [{ optionId: size, quantity: 1 }], "family"))
      .toEqual({ ok: false, errors: ["Sweatpants Youth M, One size can't be paid for at the booster table. Ask the club about it."] });
    // One put in the bag while the family could pay online is said on the Bag, out of its total, and refused at checkout.
    await db.insert(storeBagLine).values({ familyId: a.identity.familyId, optionId: size, forStudentId: null, quantity: 1, addedBy: a.identity.parentId });
    const bag = await renderPage(BagPage);
    expect(bag).toContain("be paid for at the booster table");
    expect(bag).toContain("One line can&#x27;t be checked out as it is.");
    expect(bag).toContain("or ask the club");
    expect(bag).not.toContain("lower the quantity");
    expect(bag).not.toContain("$24.00");
    const r = await checkoutAction((await myBag(a.identity.familyId, await storeWhere())).stamp);
    expect(r).toEqual({ ok: false, errors: ["Sweatpants Youth M, One size can't be paid for at the booster table. Remove it to check out, or ask the club."] });
    expect(await db.select().from(storeOrder)).toEqual([]);
  });

  it("offers the portal's store only with no books, and the store in QuickBooks with them", async () => {
    const o = { actor: op().actor, ip: null, permission: "Settings.Store.ReadWrite" };
    await seedStoreWhere("none");
    expect((await setStoreWhere("portal", o)).ok).toBe(false);
    expect((await setStoreWhere("quickbooks", o)).ok).toBe(true);
    await accountingOff();
    expect((await storeWhere()).kind).toBe("none");
    expect((await setStoreWhere("quickbooks", o)).ok).toBe(false);
  });

  it("ends the earlier company's items at a change of company, so the new company's are new rows", async () => {
    await syncCatalog(quickbooks);
    const old = (await storeRow("11"))!;
    await clearRosterOfOtherCompany("9130000000000999", { actor: { door: "system", id: null, label: "test" }, ip: null });
    expect((await db.select().from(storeItem).where(eq(storeItem.id, old.id)))[0]).toMatchObject({ sourceId: `ended-${old.id}`, shown: false });
    expect(await storeRow("11")).toBeUndefined();
  });
});
