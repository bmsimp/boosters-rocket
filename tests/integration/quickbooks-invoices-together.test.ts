import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asStaff, renderPage } from "../helpers/signed-in";

// The store's invoices are made, read and voided in QuickBooks: here that is the stub, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { qboBill, qboItem, qboStoreInvoice, setting, storeOrder, writeQueue } from "@/lib/db/schema";
import { bagToPay } from "@/lib/store/my-store";
import { checkoutBag } from "@/lib/store/bag";
import { readBackOrders } from "@/lib/store/read-back";
import { storeWhere } from "@/lib/store/where";
import { checkWho } from "@/plugins/quickbooks/bills/check";
import { billThem } from "@/plugins/quickbooks/bills/press";
import { beginSwitchConnect, completeConnect, disconnect } from "@/plugins/quickbooks/connection/connection";
import { BOOKS_KEY } from "@/plugins/quickbooks/store/discounts";
import { switchPreview } from "@/plugins/quickbooks/switch/switch";
import { canTurnOff } from "@/plugins/quickbooks/turn-off";
import { giveUp, giveUpEach, runWriteQueue } from "@/plugins/quickbooks/writes/queue";
import ReconciliationPage from "@/app/staff/(app)/reconciliation/page";
import { recordOfCustomer, syncAppRecords } from "../helpers/app-records";
import { billsOf, checkOf, DUES_ITEM, FAR_OFF, seedPayment, seedProducts } from "../helpers/bills";
import { resetDb, seedStaff } from "../helpers/db";
import { RIVERA, connectCompany } from "../helpers/money";
import { MONEY_REALM, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { startQboStub, type QboStub, type StubCall } from "../helpers/qbo-stub";
import { addToCache, fam } from "../helpers/roster-cache";
import { seedBagCode, seedBagLine, seedShipping, seedStoreCode, seedStoreItem, seedStoreWhere } from "../helpers/store";

/**
 * The three kinds of invoice write on the one queue together: a store order's create, with a discount code and
 * shipping (issues #467 and #469), its void, and a bill's create (issue #468). Each keeps its place, waits and is
 * looked for by itself, and QuickBooks can't be turned off, nor its company changed unsaid, over any of them.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const SHIRT = "71", POSTAGE = "90", TO = { name: "Pat Parcel", line1: "12 Example Street", line2: "", city: "Springfield", state: "IL", zip: "62701" };
let a: SeededParent, staff: Awaited<ReturnType<typeof seedStaff>>, payment: string, shirt: string, code: string | null;
const op = () => ({ actor: { door: "staff" as const, id: staff.id, label: staff.email }, staffUserId: staff.id, ip: null, permission: "Finance.Invoices.ReadWrite" });

beforeEach(async () => {
  await resetDb();
  stub.reset();
  a = await seedSignedInParent(RIVERA);
  await connectCompany(stub);
  await seedStoreWhere("quickbooks");
  await seedProducts();
  await db.insert(setting).values({ key: BOOKS_KEY, value: { realmId: MONEY_REALM, readAt: new Date().toISOString(), accounts: [], tracksQuantity: false, salesTax: true, allowsDiscounts: true } });
  await db.insert(qboItem).values([[SHIRT, "Band T-shirt"], [POSTAGE, "Postage"]].map(([qboId, name]) => ({ qboId: qboId!, name: name!, type: "Service", active: true, unitPriceCents: 1800, taxable: false, realmId: MONEY_REALM })));
  stub.items = [SHIRT, POSTAGE, DUES_ITEM].map((Id) => ({ Id, Name: `Item ${Id}`, Type: "Service", Active: true, SyncToken: "0" }));
  await seedShipping({ on: true, flatCents: 800, heavyCents: 0, product: { id: POSTAGE, scope: MONEY_REALM } });
  shirt = (await seedStoreItem({ name: "Band T-shirt", source: "quickbooks", sourceId: SHIRT, ownSizes: true, ships: "yes", options: [{ name: "Youth M", priceCents: 1800, stock: 50, sourceId: null }] })).optionIds[0]!;
  staff = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
  payment = await seedPayment();
  code = null;
});

const items = () => db.select().from(writeQueue).orderBy(asc(writeQueue.createdAt));
const itemOf = async (what: string) => (await items()).find((i) => i.request.op === what)!;
const only = async () => (await db.select().from(storeOrder))[0]!;
const row = async () => (await db.select().from(qboStoreInvoice))[0]!;
const theBill = async () => (await billsOf(payment))[0]!;
const isVoid = (c: StubCall) => c.query.get("operation") === "void";
/** Every invoice write QuickBooks was sent, in order: which kind each is. */
const sent = () => stub.apiCalls().filter((c) => c.method === "POST" && c.path.endsWith("/invoice"))
  .map((c) => (isVoid(c) ? "void" : String((JSON.parse(c.body) as { PrivateNote: string }).PrivateNote).startsWith("Boosters Rocket bill ") ? "bill" : "store"));
const wake = async () => { await db.update(writeQueue).set({ nextTryAt: new Date() }).where(eq(writeQueue.state, "waiting")); await runWriteQueue(new Date()); };
/** Bills these families, by QuickBooks id. */
async function bill(families: string[] = [RIVERA.family.qboId]): Promise<void> {
  const ids = await Promise.all(families.map(async (id) => String(await recordOfCustomer(id, "family"))));
  expect(await checkWho(payment, { amount: "150.00", dueOn: FAR_OFF, countFrom: "2025-07-01" }, { ...op(), maySetCountFrom: true })).toEqual({ ok: true });
  expect(await billThem(payment, (await checkOf(payment, staff.id))!.id, ids, op())).toMatchObject({ ok: true });
}
/** The family's order of two shirts, $5.00 off and $8.00 to ship: $39.00. `during` holds while it is checked out. */
async function order(during: (c: StubCall) => void = () => {}): Promise<void> {
  const familyId = a.identity.familyId;
  await seedBagLine({ familyId, optionId: shirt, quantity: 2, addedBy: a.identity.parentId });
  await seedBagCode({ familyId, codeId: (code ??= await seedStoreCode({ words: "SAVE5" })), addedBy: a.identity.parentId });
  const { bag } = (await bagToPay(familyId, await storeWhere()))!;
  stub.onApiRequest = during;
  expect(await checkoutBag({ familyId, parentId: a.identity.parentId, email: a.identity.email, ip: null }, bag.stampToShip(800), TO)).toMatchObject({ ok: true });
  stub.onApiRequest = null; stub.failNext = 0; stub.rateLimitNext = 0;
}
const createFails = (c: StubCall) => { if (c.method === "POST") stub.failNext = 1; };
const voidFails = (c: StubCall) => { if (c.method === "POST" && isVoid(c)) stub.failNext = 1; };
/** The order's invoice made with a wrong total, and its void not through. */
async function wrongOrder(): Promise<void> {
  stub.afterInvoiceMade = (i) => { if (String(i.PrivateNote).includes("store order")) Object.assign(i, { TotalAmt: 36, Balance: 36 }); };
  await order(voidFails);
  stub.afterInvoiceMade = null;
  expect(await row()).toMatchObject({ state: "being_voided", payUrl: null });
}

describe("their places in a wake", () => {
  const many = Array.from({ length: 11 }, (_, i) => String(20_001 + i));
  beforeEach(async () => { await addToCache(many.map((id) => fam(id, `Family ${id}`))); await syncAppRecords(); });

  it("a store order's invoice goes before any bill asked for sooner, and leaves the bills the rest", async () => {
    await bill(many);
    await order(createFails);
    stub.calls.length = 0;
    await wake();
    expect(sent()).toEqual(["store", ...Array.from({ length: 9 }, () => "bill")]);
    expect((await only()).payUrl).not.toBeNull();
  });

  it("a store order's void does too, and the last bills go in the next wake, one invoice each", async () => {
    await bill(many);
    await wrongOrder();
    stub.calls.length = 0;
    await wake();
    expect(sent()).toEqual(["void", ...Array.from({ length: 9 }, () => "bill")]);
    expect((await row()).state).toBe("voided");
    await wake(); await wake();
    expect(sent().filter((k) => k === "bill")).toHaveLength(11);
    expect(new Set(stub.invoices.map((i) => i.PrivateNote)).size).toBe(stub.invoices.length);
  });
});

describe("a try that didn't finish", () => {
  it("asked to slow down, whatever Fault comes with it, all three wait, and each is made or voided once", async () => {
    await wrongOrder();
    await bill();
    // Between here and there a second order's create waits too.
    await order(createFails);
    stub.calls.length = 0;
    stub.rateLimitNext = 50;
    await wake();
    stub.rateLimitNext = 0;
    expect((await items()).filter((i) => i.state === "waiting").map((i) => i.request.op).sort()).toEqual(["bill_create", "store_invoice_create", "store_invoice_void"]);
    expect((await db.select().from(qboStoreInvoice)).map((r) => r.state).sort()).toEqual(["being_invoiced", "being_voided"]);
    expect(await theBill()).toMatchObject({ state: "being_made" });
    await wake(); await wake();
    expect((await items()).every((i) => i.state === "done")).toBe(true);
    const live = stub.invoices.filter((i) => i.TotalAmt !== 0).map((i) => [String(i.PrivateNote).split(" ").slice(0, 3).join(" "), i.TotalAmt]);
    expect(live.sort()).toEqual([["Boosters Rocket bill", 150], ["Boosters Rocket store", 39]]);
    expect(stub.invoices).toHaveLength(3);
  });

  it("with both answers lost, each is found by its own note: never the other's, and never a second", async () => {
    stub.loseInvoiceAnswer = true;
    await order();
    await bill();
    await wake();
    stub.loseInvoiceAnswer = false;
    await wake(); await wake();
    expect(stub.invoices).toHaveLength(2);
    const noted = (words: string) => stub.invoices.find((i) => String(i.PrivateNote).startsWith(words))!.Id;
    expect(await row()).toMatchObject({ state: "invoiced", invoiceQboId: noted("Boosters Rocket store order") });
    expect(await theBill()).toMatchObject({ state: "made", invoiceQboId: noted("Boosters Rocket bill") });
  });
});

describe("giving up", () => {
  it("each on its own leaves the others on their way, and only who may bill gives up a bill", async () => {
    await wrongOrder();
    await bill();
    const press = { ...op(), permission: "Roster.Family.ReadWrite" };
    expect(await giveUp((await itemOf("bill_create")).id, "No.", press)).toMatchObject({ ok: false });
    expect(await giveUp((await itemOf("store_invoice_void")).id, "Settled there.", press)).toMatchObject({ ok: true });
    expect((await row()).state).toBe("stuck");
    expect((await theBill()).state).toBe("being_made");
    await wake();
    expect(await theBill()).toMatchObject({ state: "made" });
    expect(sent().filter((k) => k === "void")).toHaveLength(1); // the try at checkout, refused
  });

  it("many at once gives up a store write and a bill together, each told in its own table", async () => {
    await order(createFails);
    await bill();
    asStaff(staff);
    const html = await renderPage(ReconciliationPage);
    expect(html).toMatch(/Invoice [^<]* \$39\.00 for a store order/);
    expect(html).toMatch(/Invoice [^<]* \$150\.00 for a payment/);
    const r = await giveUpEach((await items()).map((i) => i.id), "Both by hand.", { ...op(), mayBill: true });
    expect(r.ok && r.rows.every((x) => x.outcome === "done")).toBe(true);
    expect((await items()).map((i) => i.state)).toEqual(["given_up", "given_up"]);
    expect([(await row()).state, (await theBill()).state]).toEqual(["stuck", "refused"]);
    stub.calls.length = 0;
    await wake();
    expect(sent()).toEqual([]);
  });
});

describe("turning QuickBooks off, and changing its company", () => {
  const keys = async () => (await canTurnOff()).map((b) => b.key).sort();

  it("is refused while any of them is on its way, saying how many, and not once all are settled", async () => {
    expect(await keys()).toEqual([]);
    await wrongOrder();
    expect(await keys()).toEqual(["store", "writes"]);
    await bill();
    expect(await keys()).toEqual(["bills", "store", "writes"]);
    expect((await canTurnOff()).find((b) => b.key === "writes")!.words).toContain("2 changes are still being sent");
    // The page counts both; only a bill, whose invoice nobody could look for afterwards, holds the change of company.
    expect(await switchPreview()).toMatchObject({ waitingRequests: 2, halfDoneBills: 1 });
    expect(await beginSwitchConnect(staff.id, op())).toEqual({ ok: false, reason: "bills_under_way" });
    await wake();
    await readBackOrders(new Date());
    expect((await only()).state).toBe("expired");
    expect(await theBill()).toMatchObject({ state: "made" });
    expect(await keys()).toEqual([]);
  });

  it("a change of company ends what is left of all three, and sends the new company nothing", async () => {
    await wrongOrder();
    await bill();
    await db.update(qboBill).set({ state: "made", invoiceQboId: "6001" });
    await disconnect(op());
    const asked = await beginSwitchConnect(staff.id, op());
    if (!asked.ok) throw new Error(asked.reason);
    stub.codes.add("code-other");
    expect(await completeConnect({ code: "code-other", state: new URL(asked.url).searchParams.get("state"), realmId: "9130000000000555", error: null }, op())).toEqual({ ok: true });
    stub.calls.length = 0;
    await wake(); await readBackOrders(new Date());
    expect(sent()).toEqual([]);
    expect((await items()).filter((i) => i.state === "waiting" || i.state === "stuck")).toEqual([]);
    expect([(await row()).state, (await theBill()).state, (await only()).state]).toEqual(["ended", "voided", "expired"]);
  });
});
