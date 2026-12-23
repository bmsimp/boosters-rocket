import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asStaff, renderPage } from "../helpers/signed-in";

// QuickBooks is the stub here, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { and, asc, eq } from "drizzle-orm";
import { AccessDenied } from "@/lib/guards";
import { db } from "@/lib/db/client";
import { auditLog, qboConnection, qboItem, requirement, season, seasonStep, storeItem, storeOption, writeQueue } from "@/lib/db/schema";
import { groupItems } from "@/lib/store/groups";
import { syncCatalog } from "@/lib/store/sync";
import { quickbooks } from "@/plugins/quickbooks/plugin";
import { askItemChange, sendItemChange, type ItemForm } from "@/plugins/quickbooks/store/item-change";
import { changeStoreItemAction } from "@/plugins/quickbooks/store/item-actions";
import { giveUp, loadOpenWrites, runWriteQueue, tryAgainNow } from "@/plugins/quickbooks/writes/queue";
import { clearRosterOfOtherCompany } from "@/plugins/quickbooks/books/source";
import StoreItemsPage from "@/app/staff/(app)/store/items/page";
import { accountingOff, resetDb } from "../helpers/db";
import { connectCompany } from "../helpers/money";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { staffWith } from "../helpers/roster-writes";
import { seedStoreWhere } from "../helpers/store";

/**
 * Change in QuickBooks (docs/superpowers/specs/2026-12-22-quickbooks-item-changes-design.md, slice I1): a price changed
 * here reads the same in QuickBooks and the store; one changed there meanwhile is never written over; a lost answer
 * never leaves the two apart; and only what staff changed is sent.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const ITEM = (Id: string, Name: string, o: Record<string, unknown> = {}) => ({ Id, Name, FullyQualifiedName: Name, Type: "NonInventory", Active: true, UnitPrice: 18, Taxable: true, SyncToken: "3",
  Description: "Navy cotton.", IncomeAccountRef: { value: "80" }, ...o });
const SHIRT: ItemForm = { name: "T-shirt", price: "18.00", description: "Navy cotton.", tax: "taxable" };
let keeper: Awaited<ReturnType<typeof staffWith>>;
const op = () => ({ actor: { door: "staff" as const, id: keeper.id, label: keeper.email }, ip: null, permission: "Store.Items.ReadWrite", staffUserId: keeper.id });
const change = (o: Partial<ItemForm>, id = "11", was = SHIRT) => askItemChange(id, { ...was, ...o }, was, op());
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const storeRow = async (sourceId: string) => (await db.select().from(storeItem).where(and(eq(storeItem.source, "quickbooks"), eq(storeItem.sourceId, sourceId))))[0]!;
const listRow = async (id: string) => (await db.select().from(qboItem).where(eq(qboItem.qboId, id)))[0]!;
const sizeOf = async (sourceId: string) => (await db.select().from(storeOption).where(eq(storeOption.sourceId, sourceId)))[0]!;
const queued = async () => (await db.select().from(writeQueue))[0]!;
const posts = () => stub.apiCalls().filter((c) => c.method === "POST" && c.path.endsWith("/item")).map((c) => JSON.parse(c.body) as Record<string, unknown>);
const there = (id: string) => stub.items.find((i) => i.Id === id)!;
const show = (sourceId: string) => db.update(storeItem).set({ shown: true }).where(eq(storeItem.sourceId, sourceId));
/** The worker's next try, a minute on. */
const worker = async () => { await db.update(writeQueue).set({ nextTryAt: new Date(Date.now() - 1000) }).where(eq(writeQueue.state, "waiting")); await runWriteQueue(new Date(Date.now() + 60_000)); };

beforeEach(async () => {
  await resetDb();
  stub.reset();
  await connectCompany(stub);
  await seedStoreWhere("quickbooks");
  keeper = await staffWith("keeper@club.example", ["Store.Items.ReadWrite"]);
  stub.accounts = [{ Id: "80", Name: "Spirit wear sales", AccountType: "Income", Active: true }];
  stub.preferences = { ProductAndServicesPrefs: { QuantityOnHand: true }, TaxPrefs: { UsingSalesTax: true } };
  stub.items = [ITEM("11", "T-shirt"), ITEM("12", "Band camp", { Type: "Service", UnitPrice: 150, Taxable: false, Description: undefined }),
    ITEM("13", "Sweatpants M", { Type: "Inventory", TrackQtyOnHand: true, QtyOnHand: 9 }), ITEM("14", "Sweatpants L", { Type: "Inventory", TrackQtyOnHand: true, QtyOnHand: 6 })];
  await syncCatalog(quickbooks);
});

describe("Change in QuickBooks", () => {
  it("sends only the field staff changed, from the version just read, and the store shows it at once, audited", async () => {
    await show("11");
    const from = stub.apiCalls().length;
    expect(await change({ price: "20" })).toEqual({ ok: true, message: "Saved in QuickBooks. Families see the change now.", now: { ...SHIRT, price: "20.00" } });
    expect(posts()).toEqual([{ Id: "11", SyncToken: "3", sparse: true, UnitPrice: 20 }]);
    expect(stub.apiCalls().slice(from).map((c) => c.method)).toEqual(["GET", "POST"]); // one read, then the write
    expect(there("11")).toMatchObject({ UnitPrice: 20, Name: "T-shirt", Description: "Navy cotton.", IncomeAccountRef: { value: "80" }, Taxable: true });
    expect(await sizeOf("11")).toMatchObject({ priceCents: 2000 });
    expect(await listRow("11")).toMatchObject({ unitPriceCents: 2000, name: "T-shirt" });
    expect(await queued()).toMatchObject({ state: "done", familyId: null, targetQboId: null });
    const row = await storeRow("11");
    expect((await audits("quickbooks.item.change.asked"))[0]).toMatchObject({ targetId: row.id, before: { price: "$18.00" }, after: { price: "$20.00", itemQboId: "11" } });
    expect((await audits("quickbooks.item.changed"))[0]).toMatchObject({ targetId: row.id, actorId: keeper.id, before: { price: "$18.00" }, after: { price: "$20.00", how: "sent" } });
  });

  it("changes the name, the description and the sales tax, empties a description, and says nothing of families for a hidden item", async () => {
    expect(await change({ name: "  Band   T-shirt ", description: "", tax: "exempt" })).toMatchObject({ ok: true, message: "Saved in QuickBooks.", now: { name: "Band T-shirt", price: "18.00", description: "", tax: "exempt" } });
    expect(posts()).toEqual([{ Id: "11", SyncToken: "3", sparse: true, Name: "Band T-shirt", Description: "", Taxable: false }]);
    expect(await storeRow("11")).toMatchObject({ name: "Band T-shirt", description: "", shown: false });
    expect(await listRow("11")).toMatchObject({ taxable: false });
  });

  it("asks QuickBooks nothing for what can't be sent, or when nothing was changed", async () => {
    const from = stub.apiCalls().length;
    expect(await change({})).toEqual({ ok: false, errors: ["Nothing to save: you haven't changed anything."] });
    expect(await change({ name: "Spirit: shirt" })).toMatchObject({ ok: false });
    for (const price of ["", "0", "free", "10000.01"]) expect(await change({ price }), price).toMatchObject({ ok: false, errors: [expect.stringContaining("Enter the price")] });
    expect(await change({ name: "band CAMP" })).toEqual({ ok: false, errors: ["QuickBooks already has an item named band CAMP. Try band CAMP (2)."] });
    expect(await change({ price: "5" }, "99")).toEqual({ ok: false, errors: ["That item isn't in the store any more. Reload the page."] });
    expect(stub.apiCalls()).toHaveLength(from);
    expect(await db.select().from(writeQueue)).toEqual([]);
  });

  it("never writes over a field changed in QuickBooks meanwhile, and shows how the item stands there", async () => {
    Object.assign(there("11"), { UnitPrice: 25, SyncToken: "4" });
    expect(await change({ price: "20" })).toEqual({ ok: false, errors: ["Someone changed this item in QuickBooks. Here is how it stands now. Check it, then save again."], now: { ...SHIRT, price: "25.00" } });
    expect(posts()).toEqual([]);
    expect(await sizeOf("11")).toMatchObject({ priceCents: 2500 });
    expect(await queued()).toMatchObject({ state: "given_up", lastCode: "item_moved_on" });
    expect((await audits("quickbooks.item.change.refused"))[0]!.after).toMatchObject({ price: "$20.00", inQuickBooks: { price: "$25.00" } });
    expect(await change({ price: "20" }, "11", { ...SHIRT, price: "25.00" })).toMatchObject({ ok: true }); // saved again, from how it stands
    expect(there("11").UnitPrice).toBe(20);
  });

  it("goes ahead when another field changed there, leaves that one alone, and takes it into the store", async () => {
    Object.assign(there("11"), { Name: "Marching T-shirt", SyncToken: "4" });
    expect(await change({ price: "20" })).toMatchObject({ ok: true, now: { name: "Marching T-shirt", price: "20.00" } });
    expect(posts()).toEqual([{ Id: "11", SyncToken: "4", sparse: true, UnitPrice: 20 }]);
    expect(await storeRow("11")).toMatchObject({ name: "Marching T-shirt" });
  });

  it("changed between the read and the write, QuickBooks refuses the old version, and the next try looks again", async () => {
    stub.beforeItemUpdate = (held) => Object.assign(held, { UnitPrice: 30, SyncToken: "8" });
    expect(await change({ price: "20" })).toMatchObject({ ok: true, status: "waiting" });
    expect(await queued()).toMatchObject({ state: "waiting", lastCode: "fault_5010" });
    await worker();
    expect(there("11").UnitPrice).toBe(30);
    expect(posts()).toHaveLength(1);
    expect(await queued()).toMatchObject({ state: "stuck", lastCode: "item_moved_on" });
    expect(await sizeOf("11")).toMatchObject({ priceCents: 3000 });
  });

  it("a lost answer never leaves the store and QuickBooks apart, nor is the change made twice", async () => {
    await show("11");
    stub.loseItemAnswer = true;
    expect(await change({ price: "20" })).toEqual({ ok: true, status: "waiting", message: "Saved, and on its way to QuickBooks. The store shows it once QuickBooks has it." });
    expect(await sizeOf("11")).toMatchObject({ priceCents: 1800 });
    asStaff(keeper);
    expect(await renderPage(StoreItemsPage)).toContain("Change on its way");
    expect(await change({ price: "21" })).toMatchObject({ ok: false, errors: [expect.stringContaining("already on its way to QuickBooks")] });
    await worker();
    expect(posts()).toHaveLength(1);
    expect(await queued()).toMatchObject({ state: "done" });
    expect(await sizeOf("11")).toMatchObject({ priceCents: 2000 });
    expect((await audits("quickbooks.item.changed"))[0]!.after).toMatchObject({ how: "found" });
  });

  it("a change that was made, its answer lost, and then undone in QuickBooks isn't sent over that", async () => {
    stub.loseItemAnswer = true;
    await change({ price: "20" });
    expect(there("11").UnitPrice).toBe(20);
    Object.assign(there("11"), { UnitPrice: 18, SyncToken: "5" });
    await worker();
    expect(there("11").UnitPrice).toBe(18);
    expect(posts()).toHaveLength(1);
    expect(await queued()).toMatchObject({ state: "stuck", lastCode: "item_moved_on" });
  });

  it("two presses at once on one item send one change", async () => {
    const [a, b] = await Promise.all([change({ price: "20" }), change({ price: "21" })]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(posts()).toHaveLength(1);
    expect(await sizeOf("11")).toMatchObject({ priceCents: there("11").UnitPrice as number * 100 });
  });

  it("takes what the item was from its own list, never from the page", async () => {
    stub.failNext = 1;
    expect(await change({ price: "20", name: "Not its name" }, "11", { ...SHIRT, name: "Not its name" })).toMatchObject({ ok: true, status: "waiting" });
    expect((await queued()).request).toMatchObject({ was: { name: "T-shirt" }, change: { priceCents: 2000 } });
    // A field staff changed that the list has moved on from since the Drawer opened: they look again, nothing asked.
    const from = stub.apiCalls().length;
    expect(await change({ price: "160" }, "12", { name: "Band camp", price: "140.00", description: "", tax: "exempt" })).toMatchObject({ ok: false, errors: [expect.stringContaining("Someone changed this item")], now: { price: "150.00" } });
    expect(stub.apiCalls()).toHaveLength(from);
  });

  it("is sent again when the first try never reached QuickBooks", async () => {
    stub.failNext = 1; // the read
    expect(await change({ price: "20" })).toMatchObject({ ok: true, status: "waiting" });
    expect(posts()).toEqual([]);
    await worker();
    expect(there("11").UnitPrice).toBe(20);
    expect(await sizeOf("11")).toMatchObject({ priceCents: 2000 });
  });

  it("says why QuickBooks refused, at the press, and leaves the store as it was", async () => {
    stub.itemFault = "6000";
    expect(await change({ price: "20" })).toEqual({ ok: false, errors: ["QuickBooks didn't take the change. Nothing changed. (6000)"] });
    expect(await queued()).toMatchObject({ state: "given_up" });
    stub.itemFault = "6240";
    expect(await change({ name: "Cap" })).toEqual({ ok: false, errors: ["QuickBooks already has an item named Cap. Try Cap (2)."] });
    stub.itemFault = null;
    there("11").Active = false;
    expect(await change({ price: "20" })).toEqual({ ok: false, errors: ["This item is inactive in QuickBooks, so nothing changed."] });
    expect(await storeRow("11")).toMatchObject({ name: "T-shirt" });
    expect(await sizeOf("11")).toMatchObject({ priceCents: 1800 });
    expect(await audits("quickbooks.item.change.refused")).toHaveLength(3);
  });

  it("follows QuickBooks' answer, and says so when it isn't what was asked", async () => {
    stub.itemUpdateKeeps = { Taxable: true };
    expect(await change({ tax: "exempt" })).toEqual({ ok: true, status: "attention", message: "QuickBooks saved this a little differently. Here is how it stands now.", now: SHIRT });
    expect(await listRow("11")).toMatchObject({ taxable: true });
  });

  it("refused on the worker's try, it waits for staff on Reconciliation, who try it again or give it up", async () => {
    stub.failNext = 1;
    await change({ price: "20" });
    stub.itemFault = "6000";
    await worker();
    expect(await queued()).toMatchObject({ state: "stuck", lastCode: "fault_6000", finishedAt: null });
    asStaff(keeper);
    const html = await renderPage(StoreItemsPage);
    expect(html).toContain("Change needs a look");
    expect(html).toContain("Changes QuickBooks hasn&#x27;t taken");
    expect((await loadOpenWrites())[0]!.words).toBe("Change the store item “T-shirt” in QuickBooks: price from $18.00 to $20.00");
    expect(await change({ price: "21" })).toEqual({ ok: false, errors: ["An earlier change to T-shirt needs a look on Reconciliation first."] });
    const id = (await queued()).id;
    expect((await tryAgainNow(id, op())).ok).toBe(true);
    stub.itemFault = "6000";
    await worker();
    expect(await queued()).toMatchObject({ state: "stuck" });
    expect(await giveUp(id, "Priced by hand", op())).toEqual({ ok: true, message: "Given up, so nothing more will be sent. If QuickBooks did make the change, it shows on Store items after the next read." });
    stub.itemFault = null;
    expect(await change({ price: "21" })).toMatchObject({ ok: true });
  });

  it("tried again after a refusal, it goes through, though the item changed there meanwhile in another field", async () => {
    stub.failNext = 1;
    await change({ price: "20" });
    stub.itemFault = "6000";
    await worker();
    stub.itemFault = null;
    Object.assign(there("11"), { Name: "Marching T-shirt", SyncToken: "9" });
    expect((await tryAgainNow((await queued()).id, op())).ok).toBe(true);
    await worker();
    expect(await queued()).toMatchObject({ state: "done" });
    expect(there("11")).toMatchObject({ UnitPrice: 20, Name: "Marching T-shirt" });
  });

  it("a read that began before a refused change can't put the old price back over what staff were shown", async () => {
    const old = stub.items.map((i) => ({ ...i }));
    stub.beforeItemsAnswer = async () => { stub.beforeItemsAnswer = null; Object.assign(there("11"), { UnitPrice: 25, SyncToken: "4" }); expect(await change({ price: "20" })).toMatchObject({ ok: false, now: { price: "25.00" } }); return old; };
    expect((await syncCatalog(quickbooks)).ok).toBe(true);
    expect(await listRow("11")).toMatchObject({ unitPriceCents: 2500 });
    expect(await sizeOf("11")).toMatchObject({ priceCents: 2500 });
  });

  it("an item with no price that staff have just priced isn't taken out by a read that began before", async () => {
    await show("11");
    await db.update(qboItem).set({ unitPriceCents: null }).where(eq(qboItem.qboId, "11"));
    there("11").UnitPrice = undefined;
    const old = stub.items.map((i) => ({ ...i }));
    stub.beforeItemsAnswer = async () => { stub.beforeItemsAnswer = null; expect(await change({ price: "20" }, "11", { ...SHIRT, price: "" })).toMatchObject({ ok: true }); return old; };
    expect((await syncCatalog(quickbooks)).ok).toBe(true);
    expect(await storeRow("11")).toMatchObject({ goneAt: null, shown: true });
    expect(await sizeOf("11")).toMatchObject({ priceCents: 2000 });
  });

  it.each([["none", undefined, ""], ["0", 0, "0.00"]])("a read that began before staff were shown a price of %s there can't put the old one back on a size that follows it", async (_, UnitPrice, shows) => {
    const row = await storeRow("11");
    await db.update(storeItem).set({ ownSizes: true, sourcePriceCents: 1800 }).where(eq(storeItem.id, row.id));
    await db.update(storeOption).set({ sourceId: null, name: "Youth M", priceFollows: true, priceCents: 1700 }).where(eq(storeOption.itemId, row.id));
    const old = stub.items.map((i) => ({ ...i }));
    stub.beforeItemsAnswer = async () => { stub.beforeItemsAnswer = null; Object.assign(there("11"), { UnitPrice, SyncToken: "4" }); expect(await change({ price: "20" })).toMatchObject({ ok: false, now: { price: shows } }); return old; };
    expect((await syncCatalog(quickbooks)).ok).toBe(true);
    expect(await storeRow("11")).toMatchObject({ sourcePriceCents: null, goneAt: null });
    expect((await db.select().from(storeOption).where(eq(storeOption.itemId, row.id))).map((o) => o.priceCents)).toEqual([1700]); // it keeps its last
  });

  it("a read that began before the change can't put the old price back", async () => {
    const old = stub.items.map((i) => ({ ...i }));
    stub.beforeItemsAnswer = async () => { stub.beforeItemsAnswer = null; expect((await change({ price: "20", name: "Band shirt" })).ok).toBe(true); return old; };
    expect((await syncCatalog(quickbooks)).ok).toBe(true);
    expect(await listRow("11")).toMatchObject({ name: "Band shirt", unitPriceCents: 2000 });
    expect(await storeRow("11")).toMatchObject({ name: "Band shirt" });
    expect(await sizeOf("11")).toMatchObject({ priceCents: 2000 });
    there("11").UnitPrice = 22; // a later read is QuickBooks' own word again
    await syncCatalog(quickbooks);
    expect(await sizeOf("11")).toMatchObject({ priceCents: 2200 });
  });

  it("changes one size of a group: its price, its own item's name, and neither the group's name nor any count", async () => {
    await groupItems([(await storeRow("13")).id, (await storeRow("14")).id], "Sweatpants", ["M", "L"], op());
    const M: ItemForm = { ...SHIRT, name: "Sweatpants M" };
    expect(await change({ price: "26", name: "Sweatpants Adult M" }, "13", M)).toMatchObject({ ok: true });
    expect(await sizeOf("13")).toMatchObject({ name: "M", priceCents: 2600, stock: 9, stockAtSource: true });
    expect(await sizeOf("14")).toMatchObject({ priceCents: 1800 });
    expect(await listRow("13")).toMatchObject({ qtyOnHand: 9, name: "Sweatpants Adult M" });
    const [size] = await db.select({ name: storeItem.name }).from(storeOption).innerJoin(storeItem, eq(storeItem.id, storeOption.itemId)).where(eq(storeOption.sourceId, "13"));
    expect(size!.name).toBe("Sweatpants");
    expect(posts()[0]).not.toHaveProperty("QtyOnHand");
  });

  it("leaves sizes kept in the portal at their own prices, and says so", async () => {
    const row = await storeRow("11");
    await db.update(storeItem).set({ ownSizes: true, ownDescription: "Runs small.", shown: true }).where(eq(storeItem.id, row.id));
    await db.update(storeOption).set({ sourceId: null, name: "Youth M" }).where(eq(storeOption.itemId, row.id));
    await db.insert(storeOption).values({ itemId: row.id, name: "Adult M", priceCents: 2100, place: 2 });
    asStaff(keeper);
    const page = await renderPage(StoreItemsPage, { searchParams: { change: row.id } });
    const html = page.split("<dialog").find((d) => d.includes("Change T-shirt in QuickBooks</h2>"))!; // its own Drawer: other items' say otherwise
    expect(html).toContain("Families pay each size&#x27;s own price, in Change store details. This changes the price in QuickBooks only.");
    expect(html).not.toContain("New orders use this price.");
    expect(html).toContain("Families see the store&#x27;s own description, in Change store details.");
    // Families see neither, so the answer doesn't say they do.
    expect(await change({ price: "20", description: "New." })).toMatchObject({ ok: true, message: "Saved in QuickBooks." });
    expect((await db.select().from(storeOption).where(eq(storeOption.itemId, row.id))).map((o) => o.priceCents).sort()).toEqual([1800, 2100]);
  });

  it("a size kept here with its price blank takes the new price at once, beside one with its own, and the hint says which", async () => {
    const row = await storeRow("11");
    await db.update(storeItem).set({ ownSizes: true, sourcePriceCents: 1800, shown: true }).where(eq(storeItem.id, row.id));
    await db.update(storeOption).set({ sourceId: null, name: "Youth M", priceFollows: true }).where(eq(storeOption.itemId, row.id));
    await db.insert(storeOption).values([{ itemId: row.id, name: "Adult M", priceCents: 2100, place: 2 }, { itemId: row.id, name: "Adult L", priceCents: 2200, place: 3 },
      { itemId: row.id, name: "Gone", priceCents: 1800, priceFollows: true, goneAt: new Date(), place: 4 }]);
    const prices = async () => Object.fromEntries((await db.select().from(storeOption).where(eq(storeOption.itemId, row.id))).map((o) => [o.name, o.priceCents]));
    const drawer = async () => (await renderPage(StoreItemsPage, { searchParams: { change: row.id } })).split("<dialog").find((d) => d.includes("Change T-shirt in QuickBooks</h2>"))!;
    asStaff(keeper);
    expect(await drawer()).toContain("New orders use this price. Orders and invoices already made keep theirs. 2 sizes keep their own prices.");
    expect(await change({ price: "20" })).toMatchObject({ ok: true, message: "Saved in QuickBooks. Families see the change now." });
    expect(await prices()).toEqual({ "Youth M": 2000, "Adult M": 2100, "Adult L": 2200, Gone: 1800 });
    expect(await storeRow("11")).toMatchObject({ sourcePriceCents: 2000 });
    // Someone took its price away there: no price to follow, so the size keeps its last one, as after a read.
    Object.assign(there("11"), { UnitPrice: undefined, SyncToken: "9" });
    expect(await change({ price: "21" }, "11", { ...SHIRT, price: "20.00" })).toMatchObject({ ok: false, now: { price: "" } });
    expect(await prices()).toMatchObject({ "Youth M": 2000 });
    expect(await storeRow("11")).toMatchObject({ sourcePriceCents: null });
    expect(await change({ price: "23" }, "11", { ...SHIRT, price: "" })).toMatchObject({ ok: true });
    expect(await prices()).toMatchObject({ "Youth M": 2300, "Adult M": 2100 });
    Object.assign(there("11"), { UnitPrice: 0, SyncToken: "20" });
    expect(await change({ price: "24" }, "11", { ...SHIRT, price: "23.00" })).toMatchObject({ ok: false, now: { price: "0.00" } });
    expect(await prices()).toMatchObject({ "Youth M": 2300 });
    expect(await storeRow("11")).toMatchObject({ sourcePriceCents: null });
    // One size with its own price beside one that follows: neither line is true of both, so there is no hint.
    await db.update(storeOption).set({ priceFollows: true }).where(eq(storeOption.name, "Adult M"));
    const mixed = await drawer();
    for (const words of ["New orders use this price.", "Families pay each size"]) expect(mixed).not.toContain(words);
    // Every size follows: nothing keeps a price of its own.
    await db.update(storeOption).set({ priceFollows: true }).where(eq(storeOption.itemId, row.id));
    expect(await drawer()).toContain("New orders use this price. Orders and invoices already made keep theirs.</p>");
  });

  it("names the payments and buy-outs the item is used for, in the Drawer and the audit rows", async () => {
    const [s] = await db.insert(season).values({ name: "Spring 2027", isCurrent: true }).returning();
    const [step] = await db.insert(seasonStep).values({ seasonId: s!.id, name: "Dues", position: 1 }).returning();
    await db.insert(requirement).values([
      { stepId: step!.id, kind: "payment", title: "Band camp fee", appliesTo: "student", position: 1, itemQboId: "12" },
      { stepId: step!.id, kind: "volunteer", title: "Shifts with no buy-out", appliesTo: "family", amount: 2, amountUnit: "shifts", position: 2, itemQboId: "12" },
      { stepId: step!.id, kind: "volunteer", title: "Concession shifts", appliesTo: "family", amount: 2, amountUnit: "shifts", position: 3, itemQboId: "12", buyoutUnitCents: 2500 },
    ]);
    asStaff(keeper);
    expect(await renderPage(StoreItemsPage)).toContain("Also used for Band camp fee, Spring 2027; Concession shifts, Spring 2027. A change here changes it there too.");
    expect(await change({ price: "160" }, "12", { name: "Band camp", price: "150.00", description: "", tax: "exempt" })).toMatchObject({ ok: true });
    expect((await audits("quickbooks.item.changed"))[0]!.after).toMatchObject({ usedFor: ["Band camp fee, Spring 2027", "Concession shifts, Spring 2027"] });
  });

  it("draws no form while QuickBooks can't take a change, and refuses the press", async () => {
    await db.update(qboConnection).set({ lastError: "Intuit no longer accepts this connection. Connect QuickBooks again. (invalid_grant)" });
    asStaff(keeper);
    expect(await renderPage(StoreItemsPage)).toContain("take a change until it&#x27;s connected again.");
    expect(await change({ price: "20" })).toMatchObject({ ok: false, errors: [expect.stringContaining("QuickBooks needs to be connected")] });
  });

  it("an open change ends unsent at a change of company", async () => {
    stub.failNext = 1;
    await change({ price: "20" });
    const before = await queued();
    await clearRosterOfOtherCompany("9130000000000099", { actor: op().actor, ip: null });
    expect(await queued()).toMatchObject({ state: "given_up" });
    await sendItemChange(before, new Date(), { mayWait: true }); // a try that had already taken it up sends nothing either
    expect(posts()).toEqual([]);
    expect(await queued()).toMatchObject({ state: "given_up", sent: false });
  });

  it("is refused to staff without the permission, while QuickBooks is off, and for anything the page wouldn't send", async () => {
    asStaff(keeper);
    for (const [id, input, was] of [[11, SHIRT, SHIRT], ["11", { ...SHIRT, active: "false" }, SHIRT], ["11", SHIRT, { ...SHIRT, price: "1e3" }], ["11", { ...SHIRT, price: 5 }, SHIRT], ["11", null, SHIRT]] as const) {
      expect(await changeStoreItemAction(id as never, input as never, was as never)).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    }
    asStaff(await staffWith("stranger@club.example", ["Store.Orders.Read"]));
    await expect(changeStoreItemAction("11", { ...SHIRT, price: "20" }, SHIRT)).rejects.toBeInstanceOf(AccessDenied);
    asStaff(keeper);
    await accountingOff();
    await expect(changeStoreItemAction("11", { ...SHIRT, price: "20" }, SHIRT)).rejects.toBeInstanceOf(AccessDenied);
    expect(posts()).toEqual([]);
  });
});
