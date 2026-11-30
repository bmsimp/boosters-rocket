import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asParent, asStaff, renderPage } from "../helpers/signed-in";

// QuickBooks is the stub here, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { qboConnection, qboItem, qboStoreInvoice, storeBagLine, storeItem, storeOption, storeOrder, writeQueue } from "@/lib/db/schema";
import { applyOne } from "@/lib/store/apply";
import { runStoreJob, storeJobMark } from "@/lib/store/job";
import { paceState, waitAfter } from "@/lib/store/pace";
import { syncCatalog } from "@/lib/store/sync";
import { myBag } from "@/lib/store/my-store";
import { storeWhere } from "@/lib/store/where";
import { quickbooks } from "@/plugins/quickbooks/plugin";
import { square } from "@/plugins/square/plugin";
import { stripe } from "@/plugins/stripe/plugin";
import { storeBooks } from "@/plugins/quickbooks/store/catalog";
import { countsBefore, countsToAdd } from "@/plugins/quickbooks/store/counts";
import { askItemCreate } from "@/plugins/quickbooks/store/item-create";
import { runWriteQueue } from "@/plugins/quickbooks/writes/queue";
import { clearRosterOfOtherCompany, setRosterSource } from "@/plugins/quickbooks/books/source";
import { readItemsAction } from "@/app/staff/(app)/store/actions";
import { addToBagAction, checkoutAction } from "@/app/(parent)/store/actions";
import StoreItemsPage from "@/app/staff/(app)/store/items/page";
import { resetDb } from "../helpers/db";
import { RIVERA, connectCompany } from "../helpers/money";
import { MONEY_REALM, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { seedStoreWhere } from "../helpers/store";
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
    expect((await storeJobMark()).failing).toBe(true); // between tries too
    expect(waitAfter(HOUR, 1, 6 * HOUR)).toBe(HOUR);
    expect(waitAfter(HOUR, 9, 6 * HOUR)).toBe(6 * HOUR);
    expect(waitAfter(DAY, 9, 6 * HOUR)).toBe(DAY);

    stub.failQueryFrom = null;
    asStaff(keeper);
    expect((await readItemsAction()).ok).toBe(true);
    expect((await paceState(quickbooks))!.failures).toBe(0);
  });

  it("failing accounts or preferences are tried once a day, hold up no item, and are said to staff", async () => {
    stub.preferences = null; // answers 404
    await wakes(START, START + DAY);
    expect(reads()).toEqual({ ...NONE, items: 1, accounts: 1, preferences: 1 });
    expect(await db.select().from(storeItem)).toHaveLength(3);
    asStaff(keeper);
    expect(await readItemsAction()).toEqual({ ok: true, message: "Read 3 items from QuickBooks. QuickBooks didn't say whether it counts stock and taxes sales. Press Read items from QuickBooks again in a little while." });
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

  it("leaves Square's and Stripe's timing, and the portal's own store's, as they were", async () => {
    for (const p of [square, stripe]) expect((p.slots["store.catalog"] as { pace?: unknown; counts?: unknown })).not.toHaveProperty("pace");
    for (const p of [square, stripe]) expect((p.slots["store.catalog"] as { pace?: unknown; counts?: unknown })).not.toHaveProperty("counts");
    await seedStoreWhere("portal");
    await wakes(START, START + DAY);
    expect(total(reads())).toBe(0);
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
    expect(await checkout()).toEqual({ ok: false, errors: ["We couldn't check how many are left just now, so nothing was ordered. Your bag is as you left it. Try again in a few minutes."] });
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

  it("never counts an order's pieces twice when it is paid, or invoiced, while QuickBooks is being read", async () => {
    const pants = await optionOf("13");
    const order = async (invoiceState: "invoiced" | "being_invoiced") => {
      const [o] = await db.insert(storeOrder).values({ familyId: a.identity.familyId, placedBy: a.identity.parentId, source: "quickbooks", state: "waiting", totalCents: 4800, payPlugin: "quickbooks" }).returning();
      await db.execute(`insert into store_order_line (order_id, option_id, item_name, option_name, for_name, quantity, price_cents) values ('${o!.id}', '${pants.id}', 'Sweatpants', 'One size', 'The family', 2, 2400)`);
      await db.insert(qboStoreInvoice).values({ orderId: o!.id, familyId: a.identity.familyId, customerQboId: RIVERA.family.qboId, realmId: MONEY_REALM, state: invoiceState, invoiceQboId: invoiceState === "invoiced" ? "501" : null });
      return o!.id;
    };
    const added = async (during: () => Promise<unknown>) => { const before = await countsBefore(); await during(); return (await db.transaction((tx) => countsToAdd(tx, before))).get("13") ?? 0; };

    const one = await order("invoiced");
    expect(await added(async () => undefined)).toBe(2); // in QuickBooks' answer, and still held
    expect(await added(() => db.update(qboStoreInvoice).set({ state: "being_voided" }).where(eq(qboStoreInvoice.orderId, one)))).toBe(0); // may be back in its count
    await db.update(qboStoreInvoice).set({ state: "invoiced" }).where(eq(qboStoreInvoice.orderId, one));
    expect(await added(() => applyOne(one, { state: "paid", paidCents: 4800 }, new Date()))).toBe(0); // nothing held any more
    const two = await order("being_invoiced");
    expect(await added(() => db.update(qboStoreInvoice).set({ state: "invoiced", invoiceQboId: "502" }).where(eq(qboStoreInvoice.orderId, two)))).toBe(0); // its invoice may be after the answer
    await db.update(qboStoreInvoice).set({ state: "being_invoiced", invoiceQboId: null }).where(eq(qboStoreInvoice.orderId, two));
    expect(await added(async () => {
      await db.update(qboStoreInvoice).set({ state: "paid", invoiceQboId: "502" }).where(eq(qboStoreInvoice.orderId, two));
      await applyOne(two, { state: "paid", paidCents: 4800 }, new Date());
    })).toBe(-2); // paid before the count is saved, and maybe still in QuickBooks' answer
  });
});

describe("a create and the reads around it", () => {
  it("is never sent on accounts that changed since they were read, at the press or from the worker", async () => {
    await syncCatalog(quickbooks);
    const posts = () => stub.apiCalls().filter((c) => c.method === "POST" && c.path.endsWith("/item")).length;
    const changed = { ok: false, errors: ["The accounts changed in QuickBooks since they were read, so nothing was made. Press Read items from QuickBooks, then choose the income account again."] };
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

  it("sends the tax choice staff made, whatever the copy says", async () => {
    stub.preferences = { ProductAndServicesPrefs: { QuantityOnHand: true }, TaxPrefs: { UsingSalesTax: false } };
    await syncCatalog(quickbooks);
    expect((await askItemCreate({ ...ASK, tax: "taxable" }, op())).ok).toBe(true);
    expect(stub.items.find((i) => i.Name === "Band hoodie")!.Taxable).toBe(true);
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
    expect(await renderPage(StoreItemsPage, { searchParams: { create: "item" } })).toContain("accounts couldn&#x27;t be read, so no item can be created yet.");
  });
});
