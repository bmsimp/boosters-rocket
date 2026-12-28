import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asParent, asStaff, renderPage } from "../helpers/signed-in";

// QuickBooks is the stub here, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { qboCallCount, qboConnection, qboItem, qboStoreInvoice, setting, storeBagLine, storeItem, storeOption, storeOrder, writeQueue } from "@/lib/db/schema";
import { applyOne } from "@/lib/store/apply";
import { runStoreJob, storeJobMark } from "@/lib/store/job";
import { paceState, readCatalogNow, readCatalogWhenDue, waitAfter } from "@/lib/store/pace";
import { groupItems, ungroupItem } from "@/lib/store/groups";
import { healthReport } from "@/lib/health/report";
import { syncCatalog } from "@/lib/store/sync";
import { checkoutBag } from "@/lib/store/bag";
import { myBag } from "@/lib/store/my-store";
import { storeWhere } from "@/lib/store/where";
import { installedPlugin, PLUGINS_ON_KEY } from "@/plugins/index";
import { quickbooks } from "@/plugins/quickbooks/plugin";
import { square } from "@/plugins/square/plugin";
import { stripe } from "@/plugins/stripe/plugin";
import { storeBooks } from "@/plugins/quickbooks/store/catalog";
import { countsBefore, countsLeft } from "@/plugins/quickbooks/store/counts";
import { readItems } from "@/plugins/quickbooks/money/items";
import { saveCallCounts } from "@/plugins/quickbooks/connection/call-counts";
import { askItemCreate } from "@/plugins/quickbooks/store/item-create";
import { runWriteQueue } from "@/plugins/quickbooks/writes/queue";
import { clearRosterOfOtherCompany, setRosterSource } from "@/plugins/quickbooks/books/source";
import { readItemsAction, showItemsAction } from "@/app/staff/(app)/store/actions";
import { addToBagAction, checkoutAction, putCodeInBagAction } from "@/app/(parent)/store/actions";
import StoreItemsPage from "@/app/staff/(app)/store/items/page";
import { resetDb } from "../helpers/db";
import { CHENOWETH, RIVERA, connectCompany } from "../helpers/money";
import { MONEY_REALM, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { seedShipping, seedStoreCode, seedStoreWhere } from "../helpers/store";
import { staffWith } from "../helpers/roster-writes";

/**
 * What the store in QuickBooks asks of Intuit, which meters every read for all the clubs on Boosters Rocket Connect
 * together (the store spec, section 9.8). Each count is of the requests that reached the stub, over a simulated day of
 * the worker's wakes; nothing is worked out from the code. And what the slower reads must not cost: a
 * counted size is never sold on an old count, and an item made while a read is under way is never lost to it.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const START = Date.parse("2026-12-01T06:00:00Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ITEM = (Id: string, Name: string, o: Record<string, unknown> = {}) => ({ Id, Name, FullyQualifiedName: Name, Type: "NonInventory", Active: true, UnitPrice: 10, Taxable: true, SyncToken: "0", ...o });
const ACCOUNTS = [
  { Id: "80", Name: "Spirit wear sales", AccountType: "Income", Active: true },
  { Id: "81", Name: "Inventory Asset", AccountType: "Other Current Asset", Active: true },
  { Id: "82", Name: "Cost of Goods Sold", AccountType: "Cost of Goods Sold", Active: true },
];
let keeper: Awaited<ReturnType<typeof staffWith>>;

type Reads = { items: number; itemsById: number; accounts: number; accountsById: number; preferences: number; invoices: number; other: number };
/** The reads that reached the stub since `from`, by what they read. */
function reads(from = 0): Reads {
  const r: Reads = { items: 0, itemsById: 0, accounts: 0, accountsById: 0, preferences: 0, invoices: 0, other: 0 };
  for (const c of stub.apiCalls().slice(from).filter((x) => x.method === "GET")) {
    const q = c.query.get("query") ?? "";
    if (c.path.endsWith("/preferences")) r.preferences++;
    else if (/from Item where Id in/.test(q)) r.itemsById++;
    else if (/from Item\b/.test(q)) r.items++;
    else if (/from Account where Id in/.test(q)) r.accountsById++;
    else if (/from Account\b/.test(q)) r.accounts++;
    else if (/from Invoice\b/.test(q)) r.invoices++;
    else r.other++;
  }
  return r;
}
const NONE: Reads = { items: 0, itemsById: 0, accounts: 0, accountsById: 0, preferences: 0, invoices: 0, other: 0 };
const total = (r: Reads) => Object.values(r).reduce((n, x) => n + x, 0);
/**
 * The worker's wakes from `from` up to (not at) `to`: five minutes apart, as the store job acts every 15 minutes at most,
 * or a minute apart, as the worker really wakes, where one test says so.
 */
async function wakes(from: number, to: number, every = 5 * MIN): Promise<void> {
  for (let t = from; t < to; t += every) await runStoreJob(new Date(t));
}
/** A simulated day is hundreds of job runs, each its own reads and writes of Postgres. */
const DAY_TEST_MS = 120_000;
const show = (sourceId: string, shown = true) => db.update(storeItem).set({ shown }).where(eq(storeItem.sourceId, sourceId));
const optionOf = async (sourceId: string) => (await db.select().from(storeOption).where(eq(storeOption.sourceId, sourceId)))[0]!;
const left = async (sourceId: string) => { const o = await optionOf(sourceId); return o.stock! - o.held; };
const ASK = { name: "Band hoodie", price: "32", description: "", incomeAccount: "80", tax: "exempt", kind: "product", onHand: "", fromItemId: null };
const op = () => ({ actor: { door: "staff" as const, id: keeper.id, label: keeper.email }, ip: null, permission: "Store.Items.ReadWrite", staffUserId: keeper.id });

beforeEach(async () => {
  await resetDb();
  stub.reset();
  await connectCompany(stub);
  await seedStoreWhere("quickbooks");
  keeper = await staffWith("keeper@club.example", ["Store.Items.ReadWrite"]);
  stub.accounts = ACCOUNTS.map((a) => ({ ...a }));
  stub.preferences = { ProductAndServicesPrefs: { QuantityOnHand: true }, TaxPrefs: { UsingSalesTax: true } };
  stub.items = [ITEM("11", "T-shirt"), ITEM("12", "Ticket", { Type: "Service" }), ITEM("13", "Sweatpants", { Type: "Inventory", TrackQtyOnHand: true, QtyOnHand: 5, UnitPrice: 24 })];
});

describe("reads of QuickBooks over 24 hours", { timeout: DAY_TEST_MS }, () => {
  it("nothing shown: the items, accounts and preferences once each", async () => {
    await wakes(START, START + DAY);
    expect(reads()).toEqual({ ...NONE, items: 1, accounts: 1, preferences: 1 });
    // And the next day the same again, not more.
    const from = stub.apiCalls().length;
    await wakes(START + DAY, START + 2 * DAY);
    expect(reads(from)).toEqual({ ...NONE, items: 1, accounts: 1, preferences: 1 });
  });

  it("one item shown: the items each hour, the accounts and preferences once", async () => {
    await syncCatalog(quickbooks, undefined, { now: new Date(START - DAY) });
    await show("11");
    const from = stub.apiCalls().length;
    await wakes(START, START + DAY, MIN); // the worker's real pace
    expect(reads(from)).toEqual({ ...NONE, items: 24, accounts: 1, preferences: 1 });
  });

  it("reads within the job's next run of the first item being shown, and daily again once none is", async () => {
    await wakes(START, START + 3 * HOUR);
    expect(reads().items).toBe(1);
    await show("11");
    await wakes(START + 3 * HOUR, START + 3 * HOUR + 15 * MIN);
    expect(reads().items).toBe(2);
    await show("11", false);
    await wakes(START + 3 * HOUR + 15 * MIN, START + DAY);
    expect(reads().items).toBe(2);
  });

  it("a failing item read waits longer each time, each one request, and changes nothing; a staff press ends the wait", async () => {
    await syncCatalog(quickbooks, undefined, { now: new Date(START - DAY) });
    await show("11");
    const items = await db.select().from(storeItem).orderBy(asc(storeItem.id)), options = await db.select().from(storeOption).orderBy(asc(storeOption.id));
    const from = stub.apiCalls().length;
    stub.failQueryFrom = 1;
    await wakes(START, START + DAY); // tried at 0, 1, 3, 7, 13 and 19 hours
    expect(reads(from)).toEqual({ ...NONE, items: 6 });
    expect(await db.select().from(storeItem).orderBy(asc(storeItem.id))).toEqual(items);
    expect(await db.select().from(storeOption).orderBy(asc(storeOption.id))).toEqual(options);
    expect((await paceState(quickbooks))!.failed).toBe(true); // between tries too
    expect((await storeJobMark()).failing).toBe(false); // the orders' own check worked throughout
    const health = async () => (await healthReport(new Date())).find((l) => l.key === "store")!;
    expect(await health()).toMatchObject({ state: "attention", says: expect.stringContaining("The last read of the store's items (QuickBooks Online) failed"), fix: { href: "/staff/store/items", label: "Open Store items" } });
    expect(waitAfter(HOUR, 1, 6 * HOUR)).toBe(HOUR);
    expect(waitAfter(HOUR, 9, 6 * HOUR)).toBe(6 * HOUR);
    expect(waitAfter(DAY, 9, 6 * HOUR)).toBe(DAY);

    stub.failQueryFrom = null;
    asStaff(keeper);
    expect((await readItemsAction()).ok).toBe(true);
    expect((await paceState(quickbooks))!).toMatchObject({ failures: 0, failed: false });
    expect(await health()).toMatchObject({ state: "ok" }); // at once, not at the next failure-free mark
  });

  it("failing accounts or preferences are tried once a day, hold up no item, and are said to staff", async () => {
    stub.preferences = null; // answers 404
    await wakes(START, START + DAY);
    expect(reads()).toEqual({ ...NONE, items: 1, accounts: 1, preferences: 1 });
    expect(await db.select().from(storeItem)).toHaveLength(3);
    asStaff(keeper);
    expect(await readItemsAction()).toEqual({ ok: true, status: "attention", message: "Read 3 items from QuickBooks. Whether QuickBooks counts stock, taxes sales and allows discounts couldn't be read, so what it last said is used." });
  });

  it("failing accounts keep the copy there was, tried once a day", async () => {
    await syncCatalog(quickbooks, undefined, { now: new Date(START - DAY) });
    await show("11");
    const had = await storeBooks();
    const from = stub.apiCalls().length;
    stub.failAccounts = true;
    await wakes(START, START + DAY);
    expect(reads(from)).toEqual({ ...NONE, items: 24, accounts: 1, preferences: 1 });
    expect(await storeBooks()).toEqual(had);
    asStaff(keeper);
    expect(await readItemsAction()).toMatchObject({ ok: true, message: expect.stringContaining("QuickBooks' accounts couldn't be read, so the ones last read are used.") });
  });

  it("another company is read at the next run, and the old company's accounts are never offered", async () => {
    const other = "9130000000000999", at = START + 5 * HOUR;
    await wakes(START, at);
    expect(reads()).toEqual({ ...NONE, items: 1, accounts: 1, preferences: 1 });
    await clearRosterOfOtherCompany(other, { actor: { door: "system", id: null, label: "test" }, ip: null });
    expect(await storeBooks()).toBeNull();
    await db.update(qboConnection).set({ realmId: other });
    await db.transaction((tx) => setRosterSource(tx, other));
    const from = stub.apiCalls().length;
    await wakes(at, START + DAY);
    expect(reads(from)).toEqual({ ...NONE, items: 1, accounts: 1, preferences: 1 });
    expect((await storeBooks())!.realmId).toBe(other);
  });

  it("a staff press reads all three at once, and counts as the day's", async () => {
    asStaff(keeper);
    expect((await readItemsAction()).ok).toBe(true);
    expect(reads()).toEqual({ ...NONE, items: 1, accounts: 1, preferences: 1 });
    const from = stub.apiCalls().length, now = Date.now();
    await wakes(now, now + 23 * HOUR);
    expect(reads(from)).toEqual(NONE);
  });

  it("a create reads only the accounts it names, and nothing is read again after it", async () => {
    await wakes(START, START + HOUR);
    const from = stub.apiCalls().length;
    expect((await askItemCreate(ASK, op())).ok).toBe(true);
    expect(reads(from)).toEqual({ ...NONE, accountsById: 1 });
    const made = String(stub.items.find((i) => i.Name === "Band hoodie")!.Id);
    expect((await db.select().from(qboItem).where(eq(qboItem.qboId, made)))[0]).toMatchObject({ name: "Band hoodie", unitPriceCents: 3200, taxable: false, active: true });
    expect(await optionOf(made)).toMatchObject({ priceCents: 3200 });
    await wakes(START + HOUR, START + DAY);
    expect(reads(from)).toEqual({ ...NONE, accountsById: 1 });
  });

  it("a waiting order is checked every 15 minutes whatever the items do, and a failing item read never delays it", async () => {
    const a = await seedSignedInParent(RIVERA);
    await syncCatalog(quickbooks, undefined, { now: new Date(START - DAY) });
    await show("11");
    const [order] = await db.insert(storeOrder).values({ familyId: a.identity.familyId, placedBy: a.identity.parentId, source: "quickbooks", state: "waiting", totalCents: 1000, payPlugin: "quickbooks",
      createdAt: new Date(START) }).returning();
    await db.update(storeOrder).set({ providerRef: order!.id }).where(eq(storeOrder.id, order!.id));
    await db.insert(qboStoreInvoice).values({ orderId: order!.id, familyId: a.identity.familyId, customerQboId: RIVERA.family.qboId, realmId: MONEY_REALM, state: "invoiced", invoiceQboId: "500" });
    stub.invoices = [{ Id: "500", SyncToken: "0", CustomerRef: { value: RIVERA.family.qboId }, TotalAmt: 10, Balance: 10, PrivateNote: `Boosters Rocket store order ${order!.id}` }];
    const from = stub.apiCalls().length;
    await wakes(START, START + DAY);
    expect(reads(from)).toEqual({ ...NONE, items: 24, accounts: 1, preferences: 1, invoices: 96 });

    // With the item read failing, the same run still finds the order paid.
    stub.invoices[0]!.Balance = 0;
    stub.failItems = true;
    expect(await runStoreJob(new Date(START + DAY))).toEqual({ ok: false });
    expect((await db.select().from(storeOrder).where(eq(storeOrder.id, order!.id)))[0]!.state).toBe("paid");
  });

  it("preferences that can't be read keep what QuickBooks last said", async () => {
    await syncCatalog(quickbooks, undefined, { now: new Date(START - DAY) });
    stub.preferences = null;
    await wakes(START, START + HOUR);
    expect(await storeBooks()).toMatchObject({ tracksQuantity: true, salesTax: true });
  });

  it("a wake and staff's press never repeat each other: one claim each, and a wake that began just before a press does nothing", async () => {
    const now = Date.now();
    await Promise.all([1, 2, 3].map(() => readCatalogWhenDue(quickbooks, new Date(now))));
    expect(reads().items).toBe(1);
    const from = stub.apiCalls().length;
    const press = new Date();
    expect((await readCatalogNow(quickbooks, { door: "staff", id: keeper.id, label: keeper.email })).ok).toBe(true);
    expect(await readCatalogWhenDue(quickbooks, new Date(press.getTime() - MIN))).toBeNull();
    expect(reads(from).items).toBe(1);
    // A clock put back a long way doesn't hold reads off until it comes round again.
    expect((await readCatalogWhenDue(quickbooks, new Date(press.getTime() - 2 * HOUR)))!.ok).toBe(true);
  });

  it("the first item shown after a long gap is read first, so it isn't sold at an old price; a failed read still shows it", async () => {
    await wakes(START, START + 15 * MIN);
    const backdate = (ms: number) => db.execute(sql`update setting set value = value || ${JSON.stringify({ triedAt: new Date(Date.now() - ms).toISOString() })}::jsonb where key = 'store.catalog.pace.quickbooks'`);
    await backdate(5 * HOUR);
    stub.items[0]!.UnitPrice = 12;
    asStaff(keeper);
    const id = async (q: string) => (await db.select().from(storeItem).where(eq(storeItem.sourceId, q)))[0]!.id;
    const from = stub.apiCalls().length;
    expect((await showItemsAction([await id("11")])).ok).toBe(true);
    expect(reads(from)).toMatchObject({ items: 1 });
    expect(await optionOf("11")).toMatchObject({ priceCents: 1200 });
    expect((await showItemsAction([await id("12")])).ok).toBe(true); // not due again
    expect(reads(from).items).toBe(1);
    await backdate(5 * HOUR);
    stub.failItems = true;
    expect((await showItemsAction([await id("13")])).ok).toBe(true);
    expect((await db.select().from(storeItem).where(eq(storeItem.sourceId, "13")))[0]!.shown).toBe(true);
  });

  it("another company connected while QuickBooks answers: nothing of the old one's answer is kept, and it isn't the new one's read", async () => {
    await syncCatalog(quickbooks);
    const other = "9130000000000999";
    stub.beforeItemsAnswer = async () => {
      stub.beforeItemsAnswer = null;
      await clearRosterOfOtherCompany(other, { actor: { door: "system", id: null, label: "test" }, ip: null });
      await db.transaction((tx) => setRosterSource(tx, other));
      return [ITEM("77", "Old company's item")];
    };
    expect((await readCatalogNow(quickbooks, { door: "staff", id: keeper.id, label: keeper.email })).ok).toBe(false);
    expect(await db.select().from(storeItem).where(eq(storeItem.sourceId, "77"))).toEqual([]);
    expect(await db.select().from(qboItem).where(eq(qboItem.qboId, "77"))).toEqual([]);
    expect((await paceState(quickbooks))!.scope).toBe(MONEY_REALM); // another scope, so the new company is due at once
  });

  it("another company connected after the items are read and before the store saves them: none of them is kept", async () => {
    await syncCatalog(quickbooks);
    const other = "9130000000000999", catalog = quickbooks.slots["store.catalog"], real = catalog.read;
    stub.items.push(ITEM("78", "Old company's mug"));
    const read = vi.spyOn(catalog, "read").mockImplementation(async (o) => {
      const items = await real(o);
      await clearRosterOfOtherCompany(other, { actor: { door: "system", id: null, label: "test" }, ip: null });
      await db.transaction((tx) => setRosterSource(tx, other));
      return items;
    });
    try { expect(await syncCatalog(quickbooks)).toEqual({ ok: false, why: "moved" }); } finally { read.mockRestore(); }
    expect(await db.select().from(storeItem).where(eq(storeItem.sourceId, "78"))).toEqual([]);
  });

  it("an older answer that comes back last changes nothing a newer one kept", async () => {
    await syncCatalog(quickbooks);
    const old = stub.items.map((i) => ({ ...i }));
    stub.beforeItemsAnswer = async () => {
      stub.beforeItemsAnswer = null;
      Object.assign(stub.items[0]!, { UnitPrice: 15, Name: "New shirt" });
      stub.items.push(ITEM("14", "Mug"));
      expect((await syncCatalog(quickbooks)).ok).toBe(true); // asked for later, back first
      return old;
    };
    expect((await syncCatalog(quickbooks)).ok).toBe(true);
    expect(await optionOf("11")).toMatchObject({ priceCents: 1500, goneAt: null });
    expect((await db.select().from(qboItem).where(eq(qboItem.qboId, "11")))[0]).toMatchObject({ name: "New shirt", unitPriceCents: 1500 });
    expect((await db.select().from(qboItem).where(eq(qboItem.qboId, "14")))).toHaveLength(1);
    expect((await db.select().from(storeItem).where(eq(storeItem.sourceId, "14")))[0]!.goneAt).toBeNull();
  });

  it("an older list that comes back last never brings back an item a newer one no longer has, whoever read the newer one", async () => {
    await syncCatalog(quickbooks);
    for (const newer of [() => syncCatalog(quickbooks), () => readItems({ reason: "money_run", actor: { door: "system", id: null, label: "test" }, ip: null })]) {
      stub.items.find((i) => i.Id === "12")!.Active = true;
      await syncCatalog(quickbooks);
      const old = stub.items.map((i) => ({ ...i }));
      stub.beforeItemsAnswer = async () => {
        stub.beforeItemsAnswer = null;
        stub.items = stub.items.filter((i) => i.Id !== "12"); // what QuickBooks answers once it is inactive
        expect((await newer()).ok).toBe(true);
        return old;
      };
      expect((await syncCatalog(quickbooks)).ok).toBe(true);
      expect(await db.select().from(qboItem).where(eq(qboItem.qboId, "12"))).toEqual([]);
      expect((await db.select().from(storeItem).where(eq(storeItem.sourceId, "12")))[0]!.goneAt).not.toBeNull();
      stub.items = old;
    }
  });

  it("a checkout's newer count stands while an older list's words are still kept, and a time ahead of the clock holds nothing", async () => {
    await syncCatalog(quickbooks);
    stub.beforeItemsAnswer = async () => {
      stub.beforeItemsAnswer = null;
      await db.update(qboItem).set({ qtyOnHand: 1, readAt: sql`clock_timestamp()` }).where(eq(qboItem.qboId, "13"));
      return stub.items.map((i) => (i.Id === "13" ? { ...i, Name: "Joggers" } : i));
    };
    await syncCatalog(quickbooks);
    expect((await db.select().from(qboItem).where(eq(qboItem.qboId, "13")))[0]).toMatchObject({ name: "Joggers", qtyOnHand: 1 });
    expect(await left("13")).toBe(1);
    // The database's clock was fast when these were kept, then put right.
    await db.update(qboItem).set({ qtyOnHand: 9, readAt: sql`clock_timestamp() + interval '1 day'` });
    await db.execute(sql`update setting set value = value || jsonb_build_object('at', (clock_timestamp() + interval '1 day')::text) where key in ('quickbooks.items.read', 'store.catalog.saved.quickbooks')`);
    stub.items[0]!.UnitPrice = 17;
    stub.items.find((i) => i.Id === "13")!.QtyOnHand = 2;
    await syncCatalog(quickbooks);
    expect(await left("13")).toBe(2);
    expect(await optionOf("11")).toMatchObject({ priceCents: 1700 });
  });

  it("an answer with nothing to sell saves nothing, not even that it was read", async () => {
    await syncCatalog(quickbooks);
    const old = stub.items.slice();
    stub.beforeItemsAnswer = async () => {
      stub.beforeItemsAnswer = null;
      const read = vi.spyOn(quickbooks.slots["store.catalog"], "read").mockResolvedValueOnce([]);
      try { expect(await syncCatalog(quickbooks)).toEqual({ ok: false, why: "empty_answer" }); } finally { read.mockRestore(); }
      return old.map((i) => (i.Id === "11" ? { ...i, UnitPrice: 19 } : i));
    };
    expect((await syncCatalog(quickbooks)).ok).toBe(true);
    expect(await optionOf("11")).toMatchObject({ priceCents: 1900 });
  });

  it("an item priced here, with no price in QuickBooks, comes back when it is made active again", async () => {
    await syncCatalog(quickbooks);
    await db.update(storeItem).set({ ownSizes: true }).where(eq(storeItem.sourceId, "11"));
    Object.assign(stub.items[0]!, { UnitPrice: 0, Active: false });
    await syncCatalog(quickbooks);
    const gone = async () => (await db.select().from(storeItem).where(eq(storeItem.sourceId, "11")))[0]!.goneAt;
    expect(await gone()).not.toBeNull();
    stub.items[0]!.Active = true;
    await syncCatalog(quickbooks);
    expect(await gone()).toBeNull();
  });

  it("leaves Square's and Stripe's timing as it was, a read at every store job, and asks nothing for a portal's store with no books on", async () => {
    for (const p of [installedPlugin(square.key)!, installedPlugin(stripe.key)!]) {
      await db.update(setting).set({ value: [p.key] }).where(eq(setting.key, PLUGINS_ON_KEY));
      await seedStoreWhere(p.key);
      const catalog = p.slots["store.catalog"]!;
      expect(catalog).not.toHaveProperty("pace");
      expect(catalog).not.toHaveProperty("counts");
      const read = vi.spyOn(catalog, "read").mockResolvedValue([]);
      const status = vi.spyOn(p.slots["store.connect"]!, "status").mockResolvedValue({ connected: true } as never);
      const from = p.key === square.key ? START : START + 10 * DAY;
      try { await wakes(from, from + DAY); expect(read).toHaveBeenCalledTimes(96); } finally { read.mockRestore(); status.mockRestore(); }
      expect(await paceState(p)).toBeNull();
    }
    await seedStoreWhere("portal");
    await wakes(START + 20 * DAY, START + 21 * DAY);
    expect(total(reads())).toBe(0);
  });
});

describe("the count of calls", () => {
  it("keeps every call for the store's items as store_items, its new item as a write, and an order's as store_orders", async () => {
    const rows = async () => {
      await saveCallCounts();
      return (await db.select().from(qboCallCount)).filter((r) => r.outcome === "2xx").map((r) => `${r.kind} ${r.reason} ${r.count}`).sort();
    };
    await saveCallCounts();
    await db.delete(qboCallCount);
    asStaff(keeper);
    expect((await readItemsAction()).ok).toBe(true);
    expect(await rows()).toEqual(["preferences store_items 1", "query store_items 2"]); // the items and the accounts
    expect((await askItemCreate(ASK, op())).ok).toBe(true);
    expect(await rows()).toEqual(["preferences store_items 1", "query store_items 3", "write store_items 1"]); // the accounts it names
    await db.update(storeItem).set({ shown: true });
    const a = await seedSignedInParent(RIVERA);
    asParent(a.identity);
    const size = await optionOf("13");
    expect((await addToBagAction(size.itemId, [{ optionId: size.id, quantity: 1 }], "family")).ok).toBe(true);
    expect((await checkoutAction((await myBag(a.identity.familyId, await storeWhere())).stamp)).ok).toBe(true);
    const after = await rows();
    expect(after).toEqual(expect.arrayContaining(["preferences store_items 1", "query store_items 4", "write store_items 1", "write store_orders 1"])); // the bag's count, and the invoice
    expect(after.every((r) => / store_(items|orders) /.test(r))).toBe(true);
  });

  it("a shipped checkout costs what one to pick up does, all of it store_orders; only a wrong total adds its void's", async () => {
    await syncCatalog(quickbooks);
    await db.update(storeItem).set({ shown: true, ships: "yes" });
    await seedShipping({ on: true, flatCents: 800, heavyCents: 0, product: { id: "12", scope: MONEY_REALM } });
    const a = await seedSignedInParent(RIVERA), size = await optionOf("11");
    asParent(a.identity);
    const cost = async (shipped: boolean) => {
      expect((await addToBagAction(size.itemId, [{ optionId: size.id, quantity: 1 }], "family")).ok).toBe(true);
      const bag = await myBag(a.identity.familyId, await storeWhere());
      await saveCallCounts();
      await db.delete(qboCallCount);
      const r = await checkoutAction(shipped ? bag.stampToShip(800) : bag.stamp, shipped ? { name: "Pat Parcel", line1: "12 Example Street", line2: "", city: "Springfield", state: "IL", zip: "62701" } : null);
      await saveCallCounts();
      return { ok: r.ok, calls: (await db.select().from(qboCallCount)).map((c) => `${c.kind} ${c.reason} ${c.count}`).sort() };
    };
    const pickup = await cost(false);
    expect(pickup).toEqual({ ok: true, calls: ["write store_orders 1"] }); // the invoice, its Pay link in this stub's answer
    expect(await cost(true)).toEqual(pickup);
    // The create, then the void's own read and write.
    stub.afterInvoiceMade = (i) => { i.TotalAmt = 1; i.Balance = 1; };
    expect(await cost(true)).toEqual({ ok: false, calls: ["query store_orders 1", "write store_orders 2"] });
  });
});

describe("a discount code (issue #467)", () => {
  const add = async (words: string | null) => {
    const size = await optionOf("13");
    expect((await addToBagAction(size.itemId, [{ optionId: size.id, quantity: 1 }], "family")).ok).toBe(true);
    if (words) expect((await putCodeInBagAction(words)).ok).toBe(true);
  };
  /** Every request a checkout makes, by its method and what it asks. */
  const asked = async () => {
    const from = stub.apiCalls().length;
    const ok = (await checkoutAction((await myBag(a.identity.familyId, await storeWhere())).stamp)).ok;
    return { ok, calls: stub.apiCalls().slice(from).map((c) => `${c.method} ${/from (\w+)/.exec(c.query.get("query") ?? "")?.[1] ?? c.path.split("/").pop()}${c.query.get("operation") ?? ""}`) };
  };
  let a: SeededParent;
  beforeEach(async () => {
    stub.preferences = { ...stub.preferences, SalesFormsPrefs: { AllowDiscount: true } };
    await syncCatalog(quickbooks);
    await db.update(storeItem).set({ shown: true });
    await seedStoreCode({ words: "SAVE5" });
    a = await seedSignedInParent(RIVERA);
    asParent(a.identity);
  });

  it("reads whether discounts are allowed with the day's one read of the preferences, and typing a code asks nothing", async () => {
    expect((await storeBooks())!).toMatchObject({ allowsDiscounts: true });
    expect(reads()).toMatchObject({ items: 1, accounts: 1, preferences: 1 });
    const from = stub.apiCalls().length;
    await add("SAVE5");
    expect(stub.apiCalls()).toHaveLength(from);
  });

  it("costs a checkout nothing more, and only a wrong total adds its void's, all counted for the store", async () => {
    await add(null);
    const plain = await asked();
    await add("SAVE5");
    const coded = await asked();
    expect(coded).toEqual(plain);
    expect(plain.ok).toBe(true);
    await saveCallCounts();
    await db.delete(qboCallCount);
    stub.quirks.discountLine = "drops";
    await add("SAVE5");
    const wrong = await asked();
    expect(wrong).toEqual({ ok: false, calls: [...plain.calls, "GET Invoice", "POST invoicevoid"] });
    await saveCallCounts();
    const counted = await db.select().from(qboCallCount);
    expect(counted.length).toBeGreaterThan(0);
    expect(counted.every((r) => r.reason === "store_items" || r.reason === "store_orders")).toBe(true);
  });

  it("a failed read of the preferences keeps what was said last", async () => {
    stub.preferences = null;
    await syncCatalog(quickbooks);
    expect((await storeBooks())!).toMatchObject({ allowsDiscounts: true });
  });
});

describe("a counted size at checkout", () => {
  let a: SeededParent;
  beforeEach(async () => {
    await syncCatalog(quickbooks);
    await db.update(storeItem).set({ shown: true });
    a = await seedSignedInParent(RIVERA);
    asParent(a.identity);
  });
  const add = async (sourceId: string, quantity: number) => {
    const o = await optionOf(sourceId);
    expect((await addToBagAction(o.itemId, [{ optionId: o.id, quantity }], "family")).ok).toBe(true);
  };
  const checkout = async () => checkoutAction((await myBag(a.identity.familyId, await storeWhere())).stamp);

  it("asks QuickBooks for that item alone, in one read, and orders on what it says", async () => {
    await add("13", 2);
    const from = stub.apiCalls().length;
    expect((await checkout()).ok).toBe(true);
    const r = reads(from);
    expect(r).toMatchObject({ items: 0, itemsById: 1, accounts: 0, preferences: 0 });
    expect(stub.apiCalls().slice(from).find((c) => /where Id in/.test(c.query.get("query") ?? ""))!.query.get("query")).toContain("where Id in ('13')");
  });

  it("asks nothing more for a bag with nothing counted in it", async () => {
    await add("11", 2);
    const from = stub.apiCalls().length;
    expect((await checkout()).ok).toBe(true);
    expect(reads(from).itemsById).toBe(0);
  });

  it("refuses what was sold elsewhere since the last read, keeping the bag, and the bag then says what is left", async () => {
    await add("13", 3);
    stub.items.find((i) => i.Id === "13")!.QtyOnHand = 1;
    expect(await checkout()).toMatchObject({ ok: false, errors: [expect.stringContaining("Only 1 of Sweatpants"), expect.any(String)] });
    expect(await db.select().from(storeOrder)).toEqual([]);
    expect((await myBag(a.identity.familyId, await storeWhere())).lines[0]!.problem).toEqual({ kind: "short", left: 1 });
    // And one made inactive there can't be ordered at all.
    stub.items.find((i) => i.Id === "13")!.Active = false;
    await db.update(storeBagLine).set({ quantity: 1 });
    expect((await checkout()).ok).toBe(false);
    expect(await db.select().from(storeOrder)).toEqual([]);
  });

  it("orders nothing when QuickBooks can't be asked: nothing held, the bag kept, one request", async () => {
    await add("13", 2);
    stub.failItems = true;
    const from = stub.apiCalls().length;
    expect(await checkout()).toEqual({ ok: false, errors: ["We couldn't check how many are left, so nothing was ordered and your bag is as you left it. Try again in a few minutes."] });
    expect(reads(from)).toEqual({ ...NONE, itemsById: 1 });
    expect(await db.select().from(storeOrder)).toEqual([]);
    expect((await optionOf("13")).held).toBe(0);
    expect((await myBag(a.identity.familyId, await storeWhere())).pieces).toBe(2);
  });

  it("holds the store's own orders exactly, from checkout to invoice to paid, whenever the count is read", async () => {
    await add("13", 2);
    const r = await checkout();
    expect(r.ok).toBe(true);
    const orderId = (r as { go: string }).go.split("/").pop()!;
    expect((await db.select().from(qboStoreInvoice))[0]).toMatchObject({ state: "invoiced" });
    stub.items.find((i) => i.Id === "13")!.QtyOnHand = 3; // QuickBooks took the two out at the invoice
    await syncCatalog(quickbooks);
    expect(await left("13")).toBe(3);
    await db.update(qboStoreInvoice).set({ state: "paid" });
    await applyOne(orderId, { state: "paid", paidCents: 4800 }, new Date());
    expect(await left("13")).toBe(3);
    await syncCatalog(quickbooks);
    expect(await left("13")).toBe(3);
  });

  type Pay = { pay?: string | null; state?: "waiting" | "table" };
  const order = async (invoice: "invoiced" | "being_invoiced" | null, o: Pay & { optionId?: string; hold?: boolean } = {}) => {
    const optionId = o.optionId ?? (await optionOf("13")).id, pay = o.pay === undefined ? "quickbooks" : o.pay;
    const [row] = await db.insert(storeOrder).values({ familyId: a.identity.familyId, placedBy: a.identity.parentId, source: "quickbooks", state: o.state ?? "waiting", totalCents: 4800, payPlugin: pay }).returning();
    await db.execute(sql`insert into store_order_line (order_id, option_id, item_name, option_name, for_name, quantity, price_cents) values (${row!.id}, ${optionId}, 'Sweatpants', 'One size', 'The family', 2, 2400)`);
    await db.update(storeOption).set({ held: sql`${storeOption.held} + 2` }).where(eq(storeOption.id, optionId));
    if (invoice) {
      await db.insert(qboStoreInvoice).values({ orderId: row!.id, familyId: a.identity.familyId, customerQboId: RIVERA.family.qboId, realmId: MONEY_REALM, state: invoice, invoiceQboId: invoice === "invoiced" ? `5${Math.floor(Math.random() * 1e6)}` : null });
    }
    return row!.id;
  };
  const createSent = (orderId: string) => db.insert(writeQueue).values({ realmId: MONEY_REALM, request: { op: "store_invoice_create", orderId, customerQboId: RIVERA.family.qboId, lines: [], billEmail: "x@example.com" },
    sent: true, tries: 1, nextTryAt: new Date(Date.now() + DAY), askedBy: null, askedByLabel: "x" } as never);
  const invoiceOf = (orderId: string, set: Partial<typeof qboStoreInvoice.$inferInsert>) => db.update(qboStoreInvoice).set(set).where(eq(qboStoreInvoice.orderId, orderId));

  it("takes off every piece QuickBooks may not have taken out of its count, and knows when it can't be sure", async () => {
    // QuickBooks answers 5; `during` happens between the portal's look at its orders and its use of the answer.
    const leftAfter = async (during: () => Promise<unknown>) => {
      const before = await countsBefore();
      await during();
      const [{ at }] = await db.execute<{ at: string }>(sql`select (clock_timestamp() + interval '1 hour')::text as at`) as unknown as [{ at: string }];
      return (await db.transaction((tx) => countsLeft(tx, before, { at, scope: "another read's", counts: new Map([["13", 5]]) }))).get("13");
    };
    const nothing = async () => undefined;
    const paid = (id: string) => applyOne(id, { state: "paid", paidCents: 4800 }, new Date());
    const fresh = async () => { await db.delete(writeQueue); await db.execute(sql`delete from store_order_line`); await db.delete(qboStoreInvoice); await db.delete(storeOrder); await db.update(storeOption).set({ held: 0 }); };

    expect(await leftAfter(nothing)).toEqual({ left: 5, sure: true });
    let id = await order("invoiced"); // its invoice kept before QuickBooks was asked: already in the count
    expect(await leftAfter(nothing)).toEqual({ left: 5, sure: true });
    expect(await leftAfter(() => invoiceOf(id, { state: "paid" }))).toEqual({ left: 5, sure: true }); // paid there, not yet here
    expect(await leftAfter(() => invoiceOf(id, { state: "being_voided" }))).toEqual({ left: 3, sure: true }); // maybe put back
    expect(await leftAfter(() => invoiceOf(id, { state: "stuck" }))).toEqual({ left: 3, sure: true });
    await invoiceOf(id, { state: "invoiced" });
    await invoiceOf(id, { flag: "missing" }); // gone from QuickBooks at the last check, so maybe put back
    expect(await leftAfter(nothing)).toEqual({ left: 3, sure: true }); // low, and kept, so a restock still reaches families
    await invoiceOf(id, { flag: null });
    expect(await leftAfter(() => invoiceOf(id, { flag: "missing" }))).toEqual({ left: 3, sure: true });
    await invoiceOf(id, { flag: null });
    expect(await leftAfter(() => paid(id))).toEqual({ left: 5, sure: true });

    await fresh(); id = await order("invoiced");
    expect(await leftAfter(() => applyOne(id, { state: "expired", paidCents: null }, new Date()))).toEqual({ left: 5, sure: false });

    await fresh(); id = await order("being_invoiced"); // nothing sent: surely not in the count
    expect(await leftAfter(nothing)).toEqual({ left: 3, sure: true });
    await createSent(id); // sent, its answer not kept yet: in it or not
    expect(await leftAfter(nothing)).toEqual({ left: 3, sure: false });
    expect(await leftAfter(() => invoiceOf(id, { state: "invoiced", invoiceQboId: "901" }))).toEqual({ left: 3, sure: false });

    await fresh(); id = await order("being_invoiced");
    expect(await leftAfter(async () => { await invoiceOf(id, { state: "paid", invoiceQboId: "902" }); await paid(id); })).toEqual({ left: 3, sure: false });

    await fresh(); // placed, invoiced and paid all while QuickBooks was being asked
    expect(await leftAfter(async () => { id = await order("invoiced"); await paid(id); })).toEqual({ left: 3, sure: false });
    expect(await leftAfter(nothing)).toEqual({ left: 5, sure: true }); // and closed before the next read

    await fresh(); // no invoice ever takes out what is paid for at the booster table, ordered before QuickBooks counted it
    await order(null, { pay: null, state: "table" });
    expect(await leftAfter(nothing)).toEqual({ left: 3, sure: true });
  });

  it("takes off the pieces of a booster table order placed before QuickBooks counted the size, at a read and at checkout", async () => {
    await order(null, { pay: null, state: "table" });
    await syncCatalog(quickbooks);
    expect(await left("13")).toBe(3);
    await add("13", 3);
    await db.update(storeBagLine).set({ quantity: 4 });
    expect(await checkout()).toMatchObject({ ok: false, errors: [expect.stringContaining("Only 3 of Sweatpants"), expect.any(String)] });
    expect(await left("13")).toBe(3);
  });

  it("an order whose invoice may be on its way never makes another sold out: that checkout is refused for now, and no low count is kept", async () => {
    await add("13", 4);
    const id = await order("being_invoiced");
    await db.update(storeOption).set({ stock: 10 }).where(eq(storeOption.sourceId, "13"));
    await createSent(id);
    expect(await checkout()).toEqual({ ok: false, errors: ["We couldn't check how many are left, so nothing was ordered and your bag is as you left it. Try again in a few minutes."] });
    expect(await optionOf("13")).toMatchObject({ stock: 10, held: 2 });
    await syncCatalog(quickbooks); // nor does a whole read keep it
    expect(await optionOf("13")).toMatchObject({ stock: 10, held: 2 });
    expect(await db.select().from(storeOrder)).toHaveLength(1);
    // Written down, and in QuickBooks' count: the next read is right, and kept.
    await invoiceOf(id, { state: "invoiced", invoiceQboId: "903" });
    stub.items.find((i) => i.Id === "13")!.QtyOnHand = 8;
    await syncCatalog(quickbooks);
    expect(await left("13")).toBe(8);
    expect((await checkout()).ok).toBe(true);
  });

  it("goes by QuickBooks' answer at checkout over a kept count dated ahead of the clock", async () => {
    await add("13", 4);
    await db.update(qboItem).set({ qtyOnHand: 9, readAt: sql`clock_timestamp() + interval '1 day'` }).where(eq(qboItem.qboId, "13"));
    stub.items.find((i) => i.Id === "13")!.QtyOnHand = 2;
    expect(await checkout()).toMatchObject({ ok: false, errors: [expect.stringContaining("Only 2 of Sweatpants"), expect.any(String)] });
    expect(await db.select().from(storeOrder)).toEqual([]);
  });

  it("a missing invoice never freezes its item: a restock shows at the next read, and the flag goes once it is found", async () => {
    const id = await order("invoiced");
    const invoiceQboId = (await db.select().from(qboStoreInvoice))[0]!.invoiceQboId!;
    await db.update(storeOrder).set({ providerRef: id }).where(eq(storeOrder.id, id));
    stub.invoices = [];
    await runStoreJob(new Date(START));
    expect((await db.select().from(qboStoreInvoice))[0]!.flag).toBe("missing");
    stub.items.find((i) => i.Id === "13")!.QtyOnHand = 25;
    await syncCatalog(quickbooks);
    expect(await left("13")).toBe(23);
    stub.invoices = [{ Id: invoiceQboId, SyncToken: "0", CustomerRef: { value: RIVERA.family.qboId }, TotalAmt: 48, Balance: 48, PrivateNote: `Boosters Rocket store order ${id}` }];
    await runStoreJob(new Date(START + 15 * MIN));
    expect((await db.select().from(qboStoreInvoice))[0]!.flag).toBeNull();
    await syncCatalog(quickbooks);
    expect(await left("13")).toBe(25);
  });

  it("a higher kept count never beats a lower answer, even one that looks newer", async () => {
    const before = await countsBefore();
    const [{ at }] = await db.execute<{ at: string }>(sql`select clock_timestamp()::text as at`) as unknown as [{ at: string }];
    await db.update(qboItem).set({ qtyOnHand: 5, readAt: sql`clock_timestamp()` }).where(eq(qboItem.qboId, "13"));
    expect((await db.transaction((tx) => countsLeft(tx, before, { at, scope: MONEY_REALM, counts: new Map([["13", 4]]) }))).get("13")).toEqual({ left: 4, sure: false });
  });

  it("two families' checkouts at once never sell more than QuickBooks has", async () => {
    const b = await seedSignedInParent(CHENOWETH);
    await add("13", 3);
    asParent(b.identity);
    await add("13", 3);
    const buy = async (p: SeededParent) => checkoutBag({ familyId: p.identity.familyId, parentId: p.identity.parentId, email: p.spec.parent.email, ip: null },
      (await myBag(p.identity.familyId, await storeWhere())).stamp);
    const results = await Promise.all([buy(a), buy(b)]); // 5 in QuickBooks, 3 wanted by each
    expect(results.filter((x) => x.ok)).toHaveLength(1);
    expect((await optionOf("13")).held).toBe(3);
    expect(await db.select().from(storeOrder)).toHaveLength(1);
  });

  it("a group can't be ended while a size marked gone is held, and its sizes go back to their own rows, so what they hold stays counted", async () => {
    stub.items.push(ITEM("15", "Sweatpants L", { Type: "Inventory", TrackQtyOnHand: true, QtyOnHand: 4, UnitPrice: 24 }));
    await syncCatalog(quickbooks);
    const itemId = async (q: string) => (await optionOf(q)).itemId;
    const g = await groupItems([await itemId("13"), await itemId("15")], "Sweatpants all", ["M", "L"], op());
    expect(g.ok).toBe(true);
    const size = await optionOf("15");
    const id = await order("invoiced", { optionId: size.id });
    stub.items.find((i) => i.Id === "15")!.Active = false;
    await syncCatalog(quickbooks);
    expect((await optionOf("15")).goneAt).not.toBeNull();
    expect(await ungroupItem(g.itemId!, op())).toMatchObject({ ok: false, errors: [expect.stringContaining("An order not paid yet holds one of its sizes.")] });
    await applyOne(id, { state: "expired", paidCents: null }, new Date());
    expect((await ungroupItem(g.itemId!, op())).ok).toBe(true);
    const rows = await db.select().from(storeOption).where(eq(storeOption.sourceId, "15"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: size.id, name: "One size" });
    stub.items.find((i) => i.Id === "15")!.Active = true;
    await syncCatalog(quickbooks);
    const back = await db.select().from(storeOption).where(eq(storeOption.sourceId, "15"));
    expect(back.map((x) => [x.id, x.goneAt])).toEqual([[size.id, null]]);
  });
});

describe("a create and the reads around it", () => {
  it("is never sent on accounts that changed since they were read, at the press or from the worker", async () => {
    await syncCatalog(quickbooks);
    const posts = () => stub.apiCalls().filter((c) => c.method === "POST" && c.path.endsWith("/item")).length;
    const changed = { ok: false, errors: ["The accounts changed in QuickBooks, so nothing was made. Press Read items from QuickBooks, then check this form and try again."] };
    stub.accounts[0]!.Name = "Fundraising";
    expect(await askItemCreate(ASK, op())).toEqual(changed);
    Object.assign(stub.accounts[0]!, { Name: "Spirit wear sales", Active: false });
    expect(await askItemCreate(ASK, op())).toEqual(changed);
    Object.assign(stub.accounts[0]!, { Active: true, AccountType: "Expense" });
    expect(await askItemCreate(ASK, op())).toEqual(changed);
    Object.assign(stub.accounts[0]!, { AccountType: "Income" });
    stub.accounts[2]!.Active = false; // a counted product names the cost account too
    expect(await askItemCreate({ ...ASK, kind: "counted", onHand: "4" }, op())).toEqual(changed);
    expect(posts()).toBe(0);

    // The accounts can't be read: nothing is sent, it waits; changed by the time the worker tries, it is stuck, unsent.
    stub.failAccounts = true;
    expect((await askItemCreate(ASK, op())).ok).toBe(true);
    const row = async () => (await db.select().from(writeQueue).orderBy(asc(writeQueue.createdAt))).at(-1)!;
    expect(await row()).toMatchObject({ state: "waiting", sent: false });
    stub.failAccounts = false;
    stub.accounts[0]!.Name = "Fundraising";
    await db.update(writeQueue).set({ nextTryAt: new Date(Date.now() - 1000) }).where(eq(writeQueue.id, (await row()).id));
    await runWriteQueue(new Date(Date.now() + MIN));
    expect(await row()).toMatchObject({ state: "stuck", sent: false, lastCode: "accounts_changed" });
    expect(posts()).toBe(0);
  });

  it("looks for a create whose answer was lost with one read of that name alone, never the whole list, and never makes it twice", async () => {
    await syncCatalog(quickbooks);
    stub.loseItemAnswer = true;
    const name = "Band's \\ hoodie";
    const asked = await askItemCreate({ ...ASK, name }, op());
    expect(asked.ok).toBe(true);
    const row = async () => (await db.select().from(writeQueue))[0]!;
    expect(await row()).toMatchObject({ state: "waiting", sent: true });
    stub.loseItemAnswer = false;
    const retry = async () => {
      await db.update(writeQueue).set({ nextTryAt: new Date(Date.now() - 1000) });
      const from = stub.apiCalls().length;
      await runWriteQueue(new Date(Date.now() + MIN));
      return stub.apiCalls().slice(from);
    };
    // Looking fails: nothing is sent again.
    stub.failItems = true;
    expect((await retry()).filter((c) => c.method === "POST")).toEqual([]);
    expect(await row()).toMatchObject({ state: "waiting", sent: true });
    stub.failItems = false;
    const calls = await retry();
    expect(calls.map((c) => c.query.get("query"))).toEqual(["select * from Item where Name = 'Band\\'s \\\\ hoodie' and Active in (true, false) startposition 1 maxresults 10"]);
    expect(await row()).toMatchObject({ state: "done" });
    expect(stub.items.filter((i) => i.Name === name)).toHaveLength(1);
  });

  it("never takes another item of that name for the one that was asked for: it waits for staff, and nothing more is sent", async () => {
    await syncCatalog(quickbooks);
    const other = ITEM("88", "Band hoodie", { UnitPrice: 32, Taxable: false, IncomeAccountRef: { value: "80" } });
    for (const odd of [{ Active: false }, { Type: "Inventory" }, { UnitPrice: 33 }, { Taxable: true }, { IncomeAccountRef: { value: "99" } }]) {
      await db.delete(writeQueue);
      stub.items = stub.items.filter((i) => i.Name !== "Band hoodie");
      stub.loseItemAnswer = true;
      expect((await askItemCreate(ASK, op())).ok).toBe(true);
      stub.items = [...stub.items.filter((i) => i.Name !== "Band hoodie"), { ...other, ...odd }]; // it never got there; this one did
      await db.update(writeQueue).set({ nextTryAt: new Date(Date.now() - 1000) });
      const from = stub.apiCalls().length;
      await runWriteQueue(new Date(Date.now() + MIN));
      expect(stub.apiCalls().slice(from).filter((c) => c.method === "POST"), JSON.stringify(odd)).toEqual([]);
      expect((await db.select().from(writeQueue))[0], JSON.stringify(odd)).toMatchObject({ state: "stuck", lastCode: "Taxable" in odd ? "item_tax" : "other_item" });
      expect(await db.select().from(storeItem).where(eq(storeItem.sourceId, "88"))).toEqual([]);
    }
  });

  it("finds its own item among others of the name, and leaves a choice of two, one in a category, or another tax to staff", async () => {
    stub.preferences = { ProductAndServicesPrefs: { QuantityOnHand: true }, TaxPrefs: { UsingSalesTax: false } };
    const lost = async (change: (own: Record<string, unknown>) => Record<string, unknown>[]) => {
      await db.delete(writeQueue);
      stub.items = stub.items.filter((i) => i.Name !== "Band hoodie");
      await db.delete(qboItem).where(eq(qboItem.name, "Band hoodie"));
      stub.loseItemAnswer = true;
      expect((await askItemCreate({ ...ASK, tax: "taxable" }, op())).ok).toBe(true);
      const own = stub.items.pop()!;
      stub.items.push(...change(own));
      await db.update(writeQueue).set({ nextTryAt: new Date(Date.now() - 1000) });
      const from = stub.apiCalls().length;
      await runWriteQueue(new Date(Date.now() + MIN));
      expect(stub.apiCalls().slice(from).filter((c) => c.method === "POST")).toEqual([]);
      return { own, row: (await db.select().from(writeQueue))[0]! };
    };
    await syncCatalog(quickbooks);
    const stuck = (lastCode: string) => ({ state: "stuck", lastCode });
    expect((await lost((own) => [own, { ...own, Id: "88" }])).row).toMatchObject(stuck("items_alike"));
    expect((await lost((own) => [{ ...own, SubItem: true, ParentRef: { value: "7" } }])).row).toMatchObject(stuck("item_in_category"));
    expect((await lost((own) => [{ ...own, Taxable: false }])).row).toMatchObject(stuck("item_tax")); // even where sales tax is off
    const found = await lost((own) => [ITEM("88", "Band hoodie", { UnitPrice: 5 }), own]);
    expect(found.row).toMatchObject({ state: "done", resultQboId: String(found.own.Id) });
  });

  it("makes no counted product while two accounts have a stock account's name", async () => {
    stub.accounts.push({ Id: "83", Name: "Inventory Asset", AccountType: "Other Current Asset", Active: true });
    await syncCatalog(quickbooks);
    expect((await askItemCreate({ ...ASK, kind: "counted", onHand: "4" }, op())).ok).toBe(false);
    expect(await db.select().from(writeQueue)).toEqual([]);
  });

  it("makes a product QuickBooks counts only on its own two stock accounts, by name, checked again before it is sent", async () => {
    const counted = { ...ASK, kind: "counted", onHand: "4" };
    const posts = () => stub.apiCalls().filter((c) => c.method === "POST" && c.path.endsWith("/item")).length;
    for (const [n, name] of [[1, "Prepaid expenses"], [2, "Freight"]] as const) {
      stub.accounts = ACCOUNTS.map((x, i) => (i === n ? { ...x, Name: name } : { ...x }));
      await syncCatalog(quickbooks, undefined, { asked: true });
      expect(await askItemCreate(counted, op())).toMatchObject({ ok: false, errors: [expect.stringContaining("QuickBooks needs an Inventory Asset account and a Cost of Goods Sold account")] });
      stub.accounts = ACCOUNTS.map((x) => ({ ...x }));
      await syncCatalog(quickbooks, undefined, { asked: true });
      stub.accounts[n]!.Name = name; // renamed since it was read
      expect(await askItemCreate(counted, op())).toMatchObject({ ok: false, errors: [expect.stringContaining("The accounts changed in QuickBooks")] });
    }
    expect(posts()).toBe(0);
  });

  it("sends the tax choice staff made, whatever the copy says", async () => {
    for (const [says, tax, name] of [[false, "taxable", "Cap"], [true, "exempt", "Scarf"]] as const) {
      stub.preferences = { ProductAndServicesPrefs: { QuantityOnHand: true }, TaxPrefs: { UsingSalesTax: says } };
      await syncCatalog(quickbooks, undefined, { asked: true });
      expect((await storeBooks())!.salesTax).toBe(says);
      stub.preferences = { TaxPrefs: { UsingSalesTax: !says } }; // changed there since
      expect((await askItemCreate({ ...ASK, name, tax }, op())).ok).toBe(true);
      expect(stub.items.find((i) => i.Name === name)!.Taxable).toBe(tax === "taxable");
    }
  });

  it("keeps an item made while a read is under way, in the store and in QuickBooks' list, though the answer began before it", async () => {
    await syncCatalog(quickbooks);
    const old = stub.items.slice();
    stub.beforeItemsAnswer = async () => {
      stub.beforeItemsAnswer = null;
      expect((await askItemCreate(ASK, op())).ok).toBe(true);
      return old; // the answer as it was when it was asked for
    };
    expect((await syncCatalog(quickbooks)).ok).toBe(true);
    const made = String(stub.items.find((i) => i.Name === "Band hoodie")!.Id);
    expect((await db.select().from(storeItem).where(eq(storeItem.sourceId, made)))[0]).toMatchObject({ goneAt: null });
    expect((await db.select().from(qboItem).where(eq(qboItem.qboId, made)))[0]).toMatchObject({ active: true });
    // One QuickBooks really stopped selling still goes.
    stub.items.find((i) => i.Id === "12")!.Active = false;
    await syncCatalog(quickbooks);
    expect((await db.select().from(storeItem).where(eq(storeItem.sourceId, "12")))[0]!.goneAt).not.toBeNull();
  });

  it("says on the create Drawer why no item can be made when the accounts were never read", async () => {
    stub.failAccounts = true;
    await syncCatalog(quickbooks);
    asStaff(keeper);
    expect(await renderPage(StoreItemsPage, { searchParams: { create: "item" } })).toContain("accounts couldn&#x27;t be read, so no item can be created until you press Read items from QuickBooks again.");
  });
});
