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
import { auditLog, qboConnection, qboItem, requirement, season, seasonStep, storeItem, storeOption, storeOrder, storePhoto, writeQueue } from "@/lib/db/schema";
import { groupItems, ungroupItem } from "@/lib/store/groups";
import { myBag } from "@/lib/store/my-store";
import { syncCatalog } from "@/lib/store/sync";
import { storeWhere } from "@/lib/store/where";
import { quickbooks } from "@/plugins/quickbooks/plugin";
import { askItemChange } from "@/plugins/quickbooks/store/item-change";
import { bringBackStoreItemsAction, retireStoreItemsAction } from "@/plugins/quickbooks/store/item-actions";
import { askItemActive, sendItemActive } from "@/plugins/quickbooks/store/item-retire";
import { readItems } from "@/plugins/quickbooks/money/items";
import { giveUp, loadOpenWrites, runWriteQueue } from "@/plugins/quickbooks/writes/queue";
import { clearRosterOfOtherCompany } from "@/plugins/quickbooks/books/source";
import StoreItemsPage from "@/app/staff/(app)/store/items/page";
import { accountingOff, resetDb } from "../helpers/db";
import { connectCompany, RIVERA } from "../helpers/money";
import { seedSignedInParent } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { staffWith } from "../helpers/roster-writes";
import { seedBagLine, seedStoreOrder, seedStoreWhere } from "../helpers/store";

/**
 * Retire and Bring back (docs/superpowers/specs/2026-12-22-quickbooks-item-changes-design.md, slice I2): a retired item
 * can't be bought and its orders still name it; one brought back is the same row, hidden, with its photo and sizes; a
 * read or a lost answer never leaves the store and QuickBooks apart; and what must not be retired isn't.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const ITEM = (Id: string, Name: string, o: Record<string, unknown> = {}) => ({ Id, Name, FullyQualifiedName: Name, Type: "NonInventory", Active: true, UnitPrice: 18, Taxable: true, SyncToken: "3",
  Description: "Navy cotton.", IncomeAccountRef: { value: "80" }, ...o });
let keeper: Awaited<ReturnType<typeof staffWith>>;
const op = () => ({ actor: { door: "staff" as const, id: keeper.id, label: keeper.email }, ip: null, permission: "Store.Items.ReadWrite", staffUserId: keeper.id });
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const storeRow = async (sourceId: string) => (await db.select().from(storeItem).where(and(eq(storeItem.source, "quickbooks"), eq(storeItem.sourceId, sourceId))))[0]!;
const listRow = async (id: string) => (await db.select().from(qboItem).where(eq(qboItem.qboId, id)))[0];
const sizeOf = async (sourceId: string) => (await db.select().from(storeOption).where(eq(storeOption.sourceId, sourceId)))[0]!;
const queued = async () => (await db.select().from(writeQueue).orderBy(asc(writeQueue.createdAt))).at(-1)!;
const posts = () => stub.apiCalls().filter((c) => c.method === "POST" && c.path.endsWith("/item")).map((c) => JSON.parse(c.body) as Record<string, unknown>);
const there = (id: string) => stub.items.find((i) => i.Id === id)!;
const retire = async (sourceId: string) => askItemActive((await storeRow(sourceId)).id, false, op());
const bringBack = async (sourceId: string) => askItemActive((await storeRow(sourceId)).id, true, op());
/** The worker's next try, a minute on. */
const worker = async () => { await db.update(writeQueue).set({ nextTryAt: new Date(Date.now() - 1000) }).where(eq(writeQueue.state, "waiting")); await runWriteQueue(new Date(Date.now() + 60_000)); };
/** What QuickBooks' list answers: its active items alone. */
const listed = () => stub.items.filter((i) => i.Active !== false).map((i) => ({ ...i }));
const retiredPage = async (q = "") => renderPage(StoreItemsPage, { searchParams: { show: "retired", q } });

beforeEach(async () => {
  await resetDb();
  stub.reset();
  await connectCompany(stub);
  await seedStoreWhere("quickbooks");
  keeper = await staffWith("keeper@club.example", ["Store.Items.ReadWrite"]);
  stub.accounts = [{ Id: "80", Name: "Spirit wear sales", AccountType: "Income", Active: true }];
  stub.preferences = { ProductAndServicesPrefs: { QuantityOnHand: true }, TaxPrefs: { UsingSalesTax: true } };
  stub.items = [ITEM("11", "T-shirt"), ITEM("12", "Band camp", { Type: "Service", UnitPrice: 150, Taxable: false }),
    ITEM("13", "Sweatpants M", { Type: "Inventory", TrackQtyOnHand: true, QtyOnHand: 6 }), ITEM("14", "Sweatpants L", { Type: "Inventory", TrackQtyOnHand: true, QtyOnHand: 0 })];
  stub.beforeItemsAnswer = async () => listed();
  await syncCatalog(quickbooks);
  await db.update(storeItem).set({ shown: true }).where(eq(storeItem.sourceId, "11"));
});

describe("Retire", () => {
  it("makes the item inactive in QuickBooks, sending nothing else, and takes it out of the store, its orders still naming it", async () => {
    const a = await seedSignedInParent(RIVERA), row = await storeRow("11"), size = await sizeOf("11");
    const who = { familyId: a.identity.familyId, placedBy: a.identity.parentId };
    const orderId = await seedStoreOrder({ ...who, source: "quickbooks", lines: [{ optionId: size.id, itemName: "T-shirt", optionName: "One size", quantity: 1, priceCents: 1800, forName: "The family" }] });
    await seedBagLine({ familyId: who.familyId, optionId: size.id, quantity: 1, addedBy: who.placedBy });
    expect((await myBag(who.familyId, await storeWhere())).lines[0]!.problem).toBeNull();
    const from = stub.apiCalls().length;
    expect(await retire("11")).toEqual({ ok: true, waiting: false, message: "Retired." });
    expect(posts()).toEqual([{ Id: "11", SyncToken: "3", sparse: true, Active: false }]);
    expect(stub.apiCalls().slice(from).map((c) => c.method)).toEqual(["GET", "POST"]); // one read, then the write
    const after = await storeRow("11");
    expect(after).toMatchObject({ id: row.id, name: "T-shirt", shown: false }); // not QuickBooks' "T-shirt (deleted)"
    expect(after.goneAt).not.toBeNull();
    expect(after.retiredAt).not.toBeNull();
    expect(await listRow("11")).toMatchObject({ active: false });
    expect((await myBag(who.familyId, await storeWhere())).lines[0]!.problem).toEqual({ kind: "unavailable" });
    expect(await db.select().from(storeOrder).where(eq(storeOrder.id, orderId))).toMatchObject([{ state: "paid" }]);
    expect((await audits("quickbooks.item.change.asked"))[0]).toMatchObject({ targetId: row.id, permission: "Store.Items.ReadWrite", before: { inQuickBooks: "active" }, after: { inQuickBooks: "inactive", item: "T-shirt" } });
    expect((await audits("quickbooks.item.retired"))[0]).toMatchObject({ targetId: row.id, actorId: keeper.id, before: { inQuickBooks: "active" }, after: { inQuickBooks: "inactive", how: "sent" } });
    await syncCatalog(quickbooks); // the next read, which no longer gives it, changes nothing
    expect(await storeRow("11")).toMatchObject({ id: row.id, name: "T-shirt", retiredAt: after.retiredAt, shown: false });
  });

  it("is refused while an order for it isn't paid, counting each order once, and goes ahead once they are", async () => {
    const a = await seedSignedInParent(RIVERA), size = await sizeOf("11");
    const line = { optionId: size.id, itemName: "T-shirt", optionName: "One size", quantity: 1, priceCents: 1800, forName: "The family" };
    const order = (state: "waiting" | "table", lines = [line]) => seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, source: "quickbooks", state, lines });
    await order("waiting", [line, { ...line, forName: "Ana" }]);
    const from = stub.apiCalls().length;
    expect(await retire("11")).toEqual({ ok: false, errors: ["1 order for this isn't paid yet. Retire it once it is."] });
    await order("table"); await order("waiting");
    expect(await retire("11")).toEqual({ ok: false, errors: ["3 orders for this aren't paid yet. Retire it once they are."] });
    expect(stub.apiCalls()).toHaveLength(from);
    expect(await db.select().from(writeQueue)).toEqual([]);
    await db.update(storeOrder).set({ state: "paid", paidAt: new Date() });
    expect(await retire("11")).toMatchObject({ ok: true });
  });

  it("is refused while QuickBooks counts some, by its count now, and at 0 goes ahead", async () => {
    there("13").QtyOnHand = 4; // sold two since the last read
    expect(await retire("13")).toEqual({ ok: false, errors: ["QuickBooks still counts 4 of these. Set the count to 0 there first."] });
    expect(posts()).toEqual([]);
    expect(await queued()).toMatchObject({ state: "given_up", lastCode: "item_counted", sent: false });
    expect((await storeRow("13")).goneAt).toBeNull();
    expect(await retire("14")).toMatchObject({ ok: true });
  });

  it("is refused for a group, and for a size grouped while it was on its way, and goes ahead once ungrouped", async () => {
    const [m, l] = [await storeRow("11"), await storeRow("12")];
    stub.failNext = 1;
    expect(await retire("11")).toMatchObject({ ok: true, waiting: true });
    const g = await groupItems([m.id, l.id], "Sweatpants", ["M", "L"], op());
    expect(await askItemActive(g.itemId!, false, op())).toEqual({ ok: false, errors: ["This is a group of sizes. Ungroup the sizes first."] });
    await worker();
    expect(await queued()).toMatchObject({ state: "stuck", lastCode: "item_in_group" });
    expect(posts()).toEqual([]);
    await giveUp((await queued()).id, "Grouped since.", op());
    await ungroupItem(g.itemId!, op());
    expect(await retire("11")).toMatchObject({ ok: true, waiting: false });
  });

  it("already inactive in QuickBooks, it is done and nothing is sent", async () => {
    Object.assign(there("11"), { Active: false, Name: "T-shirt (deleted)" });
    expect(await retire("11")).toMatchObject({ ok: true, waiting: false });
    expect(posts()).toEqual([]);
    expect((await storeRow("11")).retiredAt).not.toBeNull();
    expect((await audits("quickbooks.item.retired"))[0]!.after).toMatchObject({ how: "found" });
  });

  it("a lost answer never leaves the two apart, nor is it sent twice, and no second change is taken meanwhile", async () => {
    stub.loseItemAnswer = true;
    expect(await retire("11")).toEqual({ ok: true, waiting: true, message: "On its way to QuickBooks. It stays in the store until QuickBooks has it." });
    expect((await storeRow("11")).goneAt).toBeNull();
    asStaff(keeper);
    expect(await renderPage(StoreItemsPage)).toContain("Change on its way");
    const was = { name: "T-shirt", price: "18.00", description: "Navy cotton.", tax: "taxable" };
    for (const r of [await retire("11"), await askItemChange("11", { ...was, price: "20" }, was, op())]) expect(r).toMatchObject({ ok: false, errors: [expect.stringContaining("already on its way to QuickBooks")] });
    await worker();
    expect(posts()).toHaveLength(1);
    expect(await queued()).toMatchObject({ state: "done" });
    expect((await storeRow("11")).retiredAt).not.toBeNull();
  });

  it("made active again there after a lost answer, it isn't retired over that: it waits on Reconciliation in words", async () => {
    stub.loseItemAnswer = true;
    await retire("11");
    Object.assign(there("11"), { Active: true, Name: "T-shirt", SyncToken: "9" });
    await worker();
    expect(posts()).toHaveLength(1);
    expect(await queued()).toMatchObject({ state: "stuck", lastCode: "item_moved_on" });
    expect((await loadOpenWrites())[0]!.words).toBe("Retire the store item “T-shirt”: make it inactive in QuickBooks");
    asStaff(keeper);
    const page = await renderPage(StoreItemsPage);
    expect(page).toContain("Changes QuickBooks hasn&#x27;t taken");
    expect(await retire("11")).toMatchObject({ ok: false, errors: ["An earlier change to T-shirt needs a look on Reconciliation first."] });
  });

  it("an order placed while it was on its way stops it before it is sent", async () => {
    stub.failNext = 1;
    await retire("11");
    const a = await seedSignedInParent(RIVERA);
    await seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, source: "quickbooks", state: "waiting",
      lines: [{ optionId: (await sizeOf("11")).id, itemName: "T-shirt", optionName: "One size", quantity: 1, priceCents: 1800, forName: "The family" }] });
    await worker();
    expect(posts()).toEqual([]);
    expect(await queued()).toMatchObject({ state: "stuck", lastCode: "item_unpaid", sent: false });
    expect((await storeRow("11")).goneAt).toBeNull();
  });

  it("one QuickBooks took, its answer lost, is finished over an order placed since, which its audit row counts; given up, it says where the item goes", async () => {
    const a = await seedSignedInParent(RIVERA);
    stub.loseItemAnswer = true;
    await retire("11");
    await seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, source: "quickbooks", state: "table",
      lines: [{ optionId: (await sizeOf("11")).id, itemName: "T-shirt", optionName: "One size", quantity: 1, priceCents: 1800, forName: "The family" }] });
    await worker();
    expect(await queued()).toMatchObject({ state: "done" });
    expect((await audits("quickbooks.item.retired"))[0]!.after).toMatchObject({ how: "found", unpaidOrders: 1 });
    stub.loseItemAnswer = true;
    await retire("12");
    expect(await giveUp((await queued()).id, "Not now.", op())).toEqual({ ok: true, message: "Given up, so nothing more will be sent. If QuickBooks did make the item inactive, it leaves the store after the next read, and isn't under Retired items: to bring it back, make it active in QuickBooks." });
  });

  it("changed there between the read and the write, it is refused as stale and tried again from the new version", async () => {
    stub.beforeItemUpdate = (held) => Object.assign(held, { UnitPrice: 30, SyncToken: "8" });
    expect(await retire("11")).toMatchObject({ ok: true, waiting: true });
    await worker();
    expect(posts().map((p) => p.SyncToken)).toEqual(["3", "8"]);
    expect(there("11")).toMatchObject({ Active: false, UnitPrice: 30 });
  });

  it("what QuickBooks refuses is told in words, and nothing changes", async () => {
    stub.itemFault = "6000";
    expect(await retire("11")).toEqual({ ok: false, errors: ["QuickBooks didn't take the change. Nothing changed. (6000)"] });
    expect(await storeRow("11")).toMatchObject({ goneAt: null, retiredAt: null, shown: true });
    expect((await audits("quickbooks.item.change.refused"))[0]!.after).toMatchObject({ code: "fault_6000", inQuickBooks: "inactive" });
  });
});

describe("a read of QuickBooks and a retire", () => {
  it("one that began before the retire doesn't bring the item back, and one after it that finds it active does, unmarked", async () => {
    stub.beforeItemsAnswer = async () => { const old = listed(); stub.beforeItemsAnswer = async () => listed(); expect(await retire("11")).toMatchObject({ ok: true }); return old; };
    expect(await syncCatalog(quickbooks)).toMatchObject({ ok: true });
    const row = await storeRow("11");
    expect(row.goneAt).not.toBeNull();
    expect(row.retiredAt).not.toBeNull();
    expect(await listRow("11")).toMatchObject({ active: false });
    Object.assign(there("11"), { Active: true, Name: "T-shirt", SyncToken: "9" }); // the treasurer
    await syncCatalog(quickbooks);
    expect(await storeRow("11")).toMatchObject({ id: row.id, goneAt: null, retiredAt: null, shown: false });
  });

  it("one that began before a bring back doesn't take the item away again", async () => {
    await retire("11");
    await syncCatalog(quickbooks);
    expect(await listRow("11")).toBeUndefined();
    stub.beforeItemsAnswer = async () => { const old = listed(); stub.beforeItemsAnswer = async () => listed(); expect(await bringBack("11")).toMatchObject({ ok: true }); return old; };
    expect(await syncCatalog(quickbooks)).toMatchObject({ ok: true });
    expect(await storeRow("11")).toMatchObject({ goneAt: null, retiredAt: null });
    expect(await listRow("11")).toMatchObject({ active: true, name: "T-shirt", unitPriceCents: 1800 });
  });

  it("the money's own read clears the mark of one made active there, and the last item retired leaves an empty list readable", async () => {
    await retire("11");
    Object.assign(there("11"), { Active: true, Name: "T-shirt", SyncToken: "9" });
    await readItems({ actor: op().actor, ip: null, reason: "staff" });
    expect(await storeRow("11")).toMatchObject({ retiredAt: null });
    stub.items = [ITEM("11", "T-shirt", { SyncToken: "9" })];
    await syncCatalog(quickbooks);
    expect(await retire("11")).toMatchObject({ ok: true });
    expect(await readItems({ actor: op().actor, ip: null, reason: "staff" })).toMatchObject({ ok: true, count: 0 });
  });
});

describe("Bring back", () => {
  it("gives back the same row, hidden, with its photo, sizes and place, following QuickBooks' answer", async () => {
    const row = await storeRow("11"), size = await sizeOf("11");
    const [photo] = await db.insert(storePhoto).values({ type: "png", size: 3, bytes: Buffer.from([1, 2, 3]) }).returning({ id: storePhoto.id });
    await db.update(storeItem).set({ photoId: photo!.id, ownDescription: "Runs small." }).where(eq(storeItem.id, row.id));
    await db.update(storeOption).set({ stock: 12 }).where(eq(storeOption.id, size.id));
    await retire("11");
    await syncCatalog(quickbooks);
    there("11").UnitPrice = 21; // changed there while it was inactive
    expect(await bringBack("11")).toEqual({ ok: true, waiting: false, message: "Brought back, hidden." });
    expect(posts().at(-1)).toEqual({ Id: "11", SyncToken: "4", sparse: true, Active: true });
    expect(await storeRow("11")).toMatchObject({ id: row.id, name: "T-shirt", photoId: photo!.id, ownDescription: "Runs small.", place: row.place, shown: false, goneAt: null, retiredAt: null });
    expect(await sizeOf("11")).toMatchObject({ id: size.id, priceCents: 2100, stock: 12, goneAt: null });
    expect((await audits("quickbooks.item.brought_back"))[0]).toMatchObject({ targetId: row.id, before: { inQuickBooks: "inactive" }, after: { inQuickBooks: "active", how: "sent" } });
    await syncCatalog(quickbooks);
    expect(await storeRow("11")).toMatchObject({ id: row.id, goneAt: null, shown: false });
  });

  it("gives back sizes kept in the store with their own prices, and a counted item with QuickBooks' count", async () => {
    const row = await storeRow("11");
    await db.update(storeItem).set({ ownSizes: true, sourcePriceCents: 1800 }).where(eq(storeItem.id, row.id));
    await db.update(storeOption).set({ sourceId: null, name: "Youth M" }).where(eq(storeOption.itemId, row.id));
    await db.insert(storeOption).values({ itemId: row.id, name: "Adult M", priceCents: 2100, place: 2 });
    await retire("11"); await retire("14");
    there("14").QtyOnHand = 5;
    expect(await bringBack("11")).toMatchObject({ ok: true });
    expect((await db.select().from(storeOption).where(eq(storeOption.itemId, row.id)).orderBy(asc(storeOption.place))).map((o) => [o.name, o.priceCents, o.goneAt])).toEqual([["Youth M", 1800, null], ["Adult M", 2100, null]]);
    expect(await bringBack("14")).toMatchObject({ ok: true });
    expect(await sizeOf("14")).toMatchObject({ stock: 5, stockAtSource: true });
  });

  it("never revives a size staff had removed, nor hides an item shown since a read brought it back", async () => {
    const row = await storeRow("11");
    await db.update(storeItem).set({ ownSizes: true, sourcePriceCents: 1800 }).where(eq(storeItem.id, row.id));
    await db.update(storeOption).set({ goneAt: new Date() }).where(eq(storeOption.itemId, row.id)); // removed in Change store details: its id stays
    await db.insert(storeOption).values([{ itemId: row.id, name: "Youth M", priceCents: 1800, place: 2 }, { itemId: row.id, name: "Adult M", priceCents: 2100, place: 3 }]);
    await retire("11");
    stub.loseItemAnswer = true;
    expect(await bringBack("11")).toMatchObject({ ok: true, waiting: true });
    await syncCatalog(quickbooks);
    await db.update(storeItem).set({ shown: true }).where(eq(storeItem.id, row.id));
    await worker();
    expect(await queued()).toMatchObject({ state: "done" });
    expect(await storeRow("11")).toMatchObject({ shown: true, goneAt: null, retiredAt: null });
    expect((await sizeOf("11")).goneAt).not.toBeNull();
  });

  it("is refused for one with no price now, one not retired here, and one the page wouldn't offer", async () => {
    await retire("11");
    there("11").UnitPrice = 0;
    expect(await bringBack("11")).toEqual({ ok: false, errors: ["It has no price in QuickBooks. Make it active and give it a price there, then read the items again."] });
    expect(posts()).toHaveLength(1);
    expect((await storeRow("11")).retiredAt).not.toBeNull();
    there("12").Active = false; // made inactive in QuickBooks itself
    await syncCatalog(quickbooks);
    for (const id of ["12", "14"]) expect(await bringBack(id)).toEqual({ ok: false, errors: ["It isn't a retired item any more. Reload the page."] });
  });
});

describe("Store items", () => {
  it("lists what was retired here under Retired items, by name, and never one made inactive in QuickBooks itself", async () => {
    await retire("11"); await retire("14");
    there("12").Active = false;
    await syncCatalog(quickbooks);
    asStaff(keeper);
    const html = await retiredPage();
    expect(html).toContain("Tick items to bring them back. They come back hidden.");
    for (const n of ["T-shirt", "Sweatpants L"]) expect(html).toContain(`Select ${n}`);
    for (const n of ["Band camp", "Sweatpants M"]) expect(html).not.toContain(`Select ${n}`);
    expect(await retiredPage("shirt")).not.toContain("Select Sweatpants L");
    expect(await retiredPage("nothing")).toContain("No retired item matches that.");
    expect(await renderPage(StoreItemsPage)).not.toContain("Select T-shirt");
    await bringBack("11"); await bringBack("14");
    expect(await retiredPage()).toContain("No retired items.");
  });

  it("each ticked item has its own answer, one refused doesn't stop the rest, and 25 are done at most", async () => {
    asStaff(keeper);
    const ids = [(await storeRow("13")).id, (await storeRow("11")).id, (await storeRow("12")).id];
    expect(await retireStoreItemsAction(ids)).toEqual({ ok: true, message: "2 items are retired. Find them under Retired items. 1 item wasn't retired.", left: [],
      rows: [{ id: ids[0], outcome: "skipped", why: "QuickBooks still counts 6 of these. Set the count to 0 there first." }, { id: ids[1], outcome: "done" }, { id: ids[2], outcome: "done" }] });
    expect(await bringBackStoreItemsAction([ids[1]])).toMatchObject({ ok: true, message: "1 item is back in the store, hidden." });
    const many = Array.from({ length: 27 }, (_, i) => `57a0e000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`);
    expect(await retireStoreItemsAction(many)).toMatchObject({ ok: true, left: many.slice(25), rows: { length: 25 } });
  });

  it("once QuickBooks doesn't answer, the rest are left for the worker, which does them", async () => {
    asStaff(keeper);
    stub.failNext = 1;
    const from = stub.apiCalls().length, ids = [(await storeRow("11")).id, (await storeRow("12")).id];
    const r = await retireStoreItemsAction(ids);
    expect(r).toMatchObject({ ok: true, message: "2 items are on the way to QuickBooks.", rows: ids.map((id) => ({ id, outcome: "done", said: expect.stringContaining("On its way to QuickBooks") })) });
    expect(stub.apiCalls()).toHaveLength(from + 1);
    await worker();
    for (const id of ["11", "12"]) expect((await storeRow(id)).retiredAt, id).not.toBeNull();
  });

  it("the dialog names what else an item is used for, and so does the audit row", async () => {
    const [s] = await db.insert(season).values({ name: "Spring 2027", isCurrent: true }).returning();
    const [step] = await db.insert(seasonStep).values({ seasonId: s!.id, name: "Dues", position: 1 }).returning();
    await db.insert(requirement).values({ stepId: step!.id, kind: "payment", title: "Band camp fee", appliesTo: "student", position: 1, itemQboId: "12" });
    const { RetirePress } = await import("@/plugins/quickbooks/store/retire-items");
    const press = await RetirePress({ items: [{ id: (await storeRow("12")).id, name: "Band camp" }, { id: (await storeRow("11")).id, name: "T-shirt" }] });
    expect((press!.props as { rows: { line: string }[] }).rows.map((r) => r.line)).toEqual(["Band camp is used for Band camp fee, Spring 2027. No new invoice for it can be made from the portal.", "T-shirt"]);
    await retire("12");
    expect((await audits("quickbooks.item.retired"))[0]!.after).toMatchObject({ usedFor: ["Band camp fee, Spring 2027"] });
  });

  it("is refused to staff without the permission, while QuickBooks is off or not connected, and for anything the page wouldn't send", async () => {
    const id = (await storeRow("11")).id, NOT = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
    asStaff(keeper);
    for (const raw of [[], "11", null, ["11"], [id, 5]]) for (const act of [retireStoreItemsAction, bringBackStoreItemsAction]) expect(await act(raw as never)).toEqual(NOT);
    await db.update(qboConnection).set({ lastError: "Intuit no longer accepts this connection. Connect QuickBooks again. (invalid_grant)" });
    expect(await retireStoreItemsAction([id])).toMatchObject({ rows: [{ outcome: "skipped", why: expect.stringContaining("QuickBooks needs to be connected") }] });
    asStaff(await staffWith("stranger@club.example", ["Store.Orders.Read"]));
    for (const act of [retireStoreItemsAction, bringBackStoreItemsAction]) await expect(act([id])).rejects.toBeInstanceOf(AccessDenied);
    asStaff(keeper);
    await accountingOff();
    for (const act of [retireStoreItemsAction, bringBackStoreItemsAction]) await expect(act([id])).rejects.toBeInstanceOf(AccessDenied);
    expect(posts()).toEqual([]);
  });

  it("the dialog says a group must be ungrouped first, and an item QuickBooks no longer has is refused in words", async () => {
    const { RetirePress } = await import("@/plugins/quickbooks/store/retire-items");
    const g = await groupItems([(await storeRow("13")).id, (await storeRow("14")).id], "Sweatpants", ["M", "L"], op());
    const press = await RetirePress({ items: [{ id: g.itemId!, name: "Sweatpants" }] });
    expect((press!.props as { rows: { line: string }[] }).rows.map((r) => r.line)).toEqual(["Sweatpants is a group of sizes. Ungroup the sizes first."]);
    stub.items = stub.items.filter((i) => i.Id !== "11");
    expect(await retire("11")).toEqual({ ok: false, errors: ["QuickBooks doesn't have this item any more."] });
  });

  it("Retired items leaves out the items from the portal's old store, whose card speaks of the items for sale", async () => {
    await db.insert(storeItem).values({ source: "portal", name: "Old scarf", shown: false });
    asStaff(keeper);
    expect(await renderPage(StoreItemsPage)).toContain("Old scarf");
    expect(await retiredPage()).not.toContain("Old scarf");
  });

  it("a change of company ends an open one unsent, and empties Retired items", async () => {
    await retire("14");
    stub.failNext = 1;
    await retire("11");
    const before = await queued(), sent = posts().length;
    await clearRosterOfOtherCompany("9130000000000099", { actor: op().actor, ip: null });
    expect(await queued()).toMatchObject({ state: "given_up" });
    await sendItemActive(before, new Date(), { mayWait: true });
    expect(posts()).toHaveLength(sent);
    expect((await db.select().from(storeItem)).filter((i) => i.retiredAt !== null)).toEqual([]);
  });
});
