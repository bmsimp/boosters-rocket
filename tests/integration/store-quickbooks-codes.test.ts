import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";

// The store's invoices are made, read and voided in QuickBooks: here that is the stub, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accountingLink, auditLog, familyMoney, qboItem, qboStoreInvoice, setting, storeBagCode, storeCode, storeOption, storeOrder, writeQueue } from "@/lib/db/schema";
import { NO_CODE } from "@/lib/store/code-words";
import { codesForStaff } from "@/lib/store/staff-codes";
import { bagToPay, myBag } from "@/lib/store/my-store";
import { readBackOrders } from "@/lib/store/read-back";
import { storeWhere } from "@/lib/store/where";
import { qboCreateStoreInvoice } from "@/plugins/quickbooks/connection/client";
import { requestIdOf } from "@/plugins/quickbooks/connection/request-id";
import { clearRosterOfOtherCompany } from "@/plugins/quickbooks/books/source";
import { cancelStuckOrderAction } from "@/plugins/quickbooks/store/order-actions";
import { canTurnOff } from "@/plugins/quickbooks/turn-off";
import { giveUp, runWriteQueue } from "@/plugins/quickbooks/writes/queue";
import { checkOrderAction, checkoutAction, putCodeInBagAction, removeCodeAction } from "@/app/(parent)/store/actions";
import { endCodeAction, makeCodeAction } from "@/app/staff/(app)/store/codes/actions";
import BagPage from "@/app/(parent)/store/bag/page";
import PaymentsPage from "@/app/(parent)/payments/page";
import StoreOrderPage from "@/app/(parent)/store/orders/[orderId]/page";
import ReconciliationPage from "@/app/staff/(app)/reconciliation/page";
import DiscountCodesPage from "@/app/staff/(app)/store/codes/page";
import { resetDb, untilALockIsAwaited } from "../helpers/db";
import { CHENOWETH, RIVERA, connectCompany } from "../helpers/money";
import { MONEY_REALM, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { startQboStub, type QboStub, type StubCall } from "../helpers/qbo-stub";
import { staffWith } from "../helpers/roster-writes";
import { seedBagLine, seedStoreCode, seedStoreItem, seedStoreWhere } from "../helpers/store";

/**
 * A discount code on a store order paid through QuickBooks (issue #467, slice C3 of
 * docs/superpowers/specs/2026-12-22-store-discount-codes-design.md): one more line on the invoice takes it off; the
 * invoice's total before tax is checked against the order's on every path that takes one, and one that differs is never
 * the family's to pay and is voided; a free order has no invoice; and no code is taken while QuickBooks doesn't allow discounts.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const CAP = "72", TEE = "71", HOODIE = "73";
type Seeded = { itemId: string; optionIds: string[] };
type Staff = Awaited<ReturnType<typeof staffWith>>;
let a: SeededParent, b: SeededParent, keeper: Staff, tee: Seeded, cap: Seeded, hoodie: Seeded;

/** What the portal last read of the company's preferences. */
const booksSay = async (more: Record<string, unknown>) => {
  const value = { realmId: MONEY_REALM, readAt: new Date().toISOString(), accounts: [], tracksQuantity: true, salesTax: false, ...more };
  await db.insert(setting).values({ key: "quickbooks.store.books", value }).onConflictDoUpdate({ target: setting.key, set: { value } });
};

beforeEach(async () => {
  await resetDb();
  stub.reset();
  a = await seedSignedInParent(RIVERA);
  b = await seedSignedInParent(CHENOWETH);
  await connectCompany(stub);
  await seedStoreWhere("quickbooks");
  await booksSay({ allowsDiscounts: true });
  const item = { active: true, realmId: MONEY_REALM, taxable: false };
  await db.insert(qboItem).values([{ ...item, qboId: TEE, name: "Band T-shirt", type: "NonInventory", unitPriceCents: 1800 }, { ...item, qboId: CAP, name: "Club cap", type: "Service", unitPriceCents: 1200 },
    { ...item, qboId: HOODIE, name: "Band hoodie", type: "Inventory", unitPriceCents: 3000 }]);
  tee = await seedStoreItem({ name: "Band T-shirt", place: 1, source: "quickbooks", sourceId: TEE, options: [{ name: "Youth M", priceCents: 1800, stock: 5, sourceId: TEE }] });
  cap = await seedStoreItem({ name: "Club cap", place: 2, source: "quickbooks", sourceId: CAP, options: [{ name: "One size", priceCents: 1200, stock: 10, sourceId: CAP }] });
  hoodie = await seedStoreItem({ name: "Band hoodie", place: 3, source: "quickbooks", sourceId: HOODIE, options: [{ name: "Medium", priceCents: 3000, stock: 4, sourceId: HOODIE, stockAtSource: true }] });
  stub.items = [{ Id: TEE, Name: "Band T-shirt", FullyQualifiedName: "Band T-shirt", Type: "NonInventory", Active: true, UnitPrice: 18, SyncToken: "0" },
    { Id: CAP, Name: "Club cap", FullyQualifiedName: "Club cap", Type: "Service", Active: true, UnitPrice: 12, SyncToken: "0" },
    { Id: HOODIE, Name: "Band hoodie", FullyQualifiedName: "Band hoodie", Type: "Inventory", Active: true, UnitPrice: 30, TrackQtyOnHand: true, QtyOnHand: 4, SyncToken: "0" }];
  keeper = await staffWith("keeper@club.example", ["Store.Codes.ReadWrite", "Store.Orders.ReadWrite"]);
});

const invoicePosts = () => stub.apiCalls().filter((c) => c.method === "POST" && c.path.endsWith("/invoice"));
const isVoid = (c: { query: URLSearchParams }) => c.query.get("operation") === "void";
const createCalls = () => invoicePosts().filter((c) => !isVoid(c));
type Line = { DetailType: string; Amount: number; Description: string; SalesItemLineDetail?: { ItemRef: { value: string } } };
const creates = () => createCalls().map((c) => JSON.parse(c.body) as { Line: Line[]; CustomerRef: { value: string } });
const voids = () => invoicePosts().filter(isVoid);
const invoiceIn = (orderId: string) => stub.invoices.find((i) => String(i.PrivateNote).includes(orderId))!;
const orderOf = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
const orders = () => db.select().from(storeOrder).orderBy(asc(storeOrder.createdAt));
const rowOf = async (id: string) => (await db.select().from(qboStoreInvoice).where(eq(qboStoreInvoice.orderId, id)))[0]!;
const itemsOf = (id: string) => db.select().from(writeQueue).where(sql`${writeQueue.request}->>'orderId' = ${id}`).orderBy(asc(writeQueue.createdAt));
const stockOf = async (s: Seeded) => { const [o] = await db.select().from(storeOption).where(eq(storeOption.id, s.optionIds[0]!)); return [o!.stock, o!.held]; };
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const usesOf = async (words: string) => (await codesForStaff()).codes.find((c) => c.words === words)!.uses;
const later = (days: number) => new Date(Date.now() + days * 86_400_000);
const queueNow = async () => { await db.update(writeQueue).set({ nextTryAt: new Date() }).where(eq(writeQueue.state, "waiting")); await runWriteQueue(new Date()); };
const bagOf = async (p: SeededParent) => myBag(p.identity.familyId, await storeWhere());
const inBag = (p: SeededParent, s: Seeded, quantity = 1) => seedBagLine({ familyId: p.identity.familyId, optionId: s.optionIds[0]!, quantity, addedBy: p.identity.parentId });
const type = async (p: SeededParent, words: string) => { asParent(p.identity); return putCodeInBagAction(words); };
const bagPage = async (p: SeededParent) => { asParent(p.identity); return renderPage(BagPage); };
const orderPage = async (p: SeededParent, orderId: string) => { asParent(p.identity); return renderPage(StoreOrderPage, { params: { orderId } }); };
/** The bag as the page draws it, however this family pays, and its press. */
async function checkOut(p: SeededParent): Promise<{ ok: true; id: string } | { ok: false; errors: string[] }> {
  asParent(p.identity);
  const r = await checkoutAction((await bagToPay(p.identity.familyId, await storeWhere()))!.bag.stamp);
  return r.ok ? { ok: true, id: r.go.split("/").pop()! } : r;
}
/** Two shirts and a cap ($48.00) with a code in the bag, checked out. */
async function buy(p: SeededParent, words: string | null = "SAVE5") {
  await inBag(p, tee, 2); await inBag(p, cap);
  if (words) expect((await type(p, words)).ok).toBe(true);
  return checkOut(p);
}
async function bought(p: SeededParent, words: string | null = "SAVE5"): Promise<string> {
  const r = await buy(p, words);
  if (!r.ok) throw new Error(r.errors.join(" "));
  return r.id;
}
const REFUSED = { ok: false, errors: [expect.stringContaining("Nothing was charged; your bag is as it was.")] };
/** Every void is refused by a server error until it is let through. */
const holdVoids = () => { stub.onApiRequest = (c: StubCall) => { if (c.method === "POST" && isVoid(c)) stub.failNext = 1; }; };
/** As the invoice is next read, after it is made, this happens to it in QuickBooks. */
const onceMade = (change: (i: Record<string, unknown>) => void) => {
  stub.onApiRequest = (c: StubCall) => { const i = stub.invoices[0]; if (c.method === "GET" && i) { change(i); stub.onApiRequest = null; } };
};

describe("the invoice of an order with a code", () => {
  it("has its lines at full price and one discount line after them, at the lower total, on the family's own customer", async () => {
    await seedStoreCode({ words: "SAVE5" });
    await inBag(a, tee, 2); await inBag(a, cap);
    expect(await bagPage(a)).toContain("Discount code");
    expect(await type(a, "save5")).toEqual({ ok: true, message: "SAVE5 takes $5.00 off." });
    const bag = await bagPage(a);
    expect(bag).toContain("−$5.00");
    expect(bag).toContain("Pay $43.00 online");
    const r = await checkOut(a);
    if (!r.ok) throw new Error(r.errors.join(" "));
    const [sent] = creates();
    expect(creates()).toHaveLength(1);
    expect(sent!.CustomerRef).toEqual({ value: RIVERA.family.qboId });
    expect(sent!.Line.map((l) => [l.DetailType, l.Amount])).toEqual([["SalesItemLineDetail", 36], ["SalesItemLineDetail", 12], ["DiscountLineDetail", 5]]);
    expect(sent!.Line[2]).toEqual({ DetailType: "DiscountLineDetail", Amount: 5, Description: "SAVE5", DiscountLineDetail: { PercentBased: false } });
    // Nothing is said about tax: QuickBooks does as it does.
    expect(createCalls()[0]!.body).not.toContain("ApplyTaxAfterDiscount");

    const order = await orderOf(r.id);
    expect(order).toMatchObject({ state: "waiting", payPlugin: "quickbooks", totalCents: 4300, discountCents: 500, codeWords: "SAVE5" });
    expect(order.payUrl).toMatch(/^https:\/\/connect\.intuit\.com\//);
    expect(await rowOf(r.id)).toMatchObject({ state: "invoiced", flag: null });
    expect((await itemsOf(r.id))[0]!.request).toMatchObject({ discount: { cents: 500, description: "SAVE5" } });
    expect((await audits("quickbooks.store_invoice.asked"))[0]!.after).toMatchObject({ totalCents: 4300, discountCents: 500, codeWords: "SAVE5" });
    expect((await audits("quickbooks.store_invoice.made"))[0]!.after).toMatchObject({ totalCents: 4300 });
    const page = await orderPage(a, r.id);
    expect(page).toContain("Pay $43.00 online");
    expect(page).toContain("−$5.00");
    expect(await usesOf("SAVE5")).toBe(1);
    // Payments names it by its first product, never by the discount.
    asParent(a.identity);
    const payments = await renderPage(PaymentsPage);
    expect(payments).toContain("Band T-shirt");
    expect(payments).toContain("$43.00");
    expect(payments).not.toContain("SAVE5");
  });

  it("sends a percentage code's cents, worked out on its chosen items alone", async () => {
    await seedStoreCode({ words: "TEES15", percent: 15, itemIds: [tee.itemId] });
    const id = await bought(a, "TEES15");
    expect(creates()[0]!.Line[2]).toMatchObject({ DetailType: "DiscountLineDetail", Amount: 5.4, DiscountLineDetail: { PercentBased: false } });
    expect(await orderOf(id)).toMatchObject({ totalCents: 4260, discountCents: 540 });
  });

  it("with no code sends the same request, with the same ID, as before codes; one queued before the upgrade finishes the same", async () => {
    stub.onApiRequest = (c: StubCall) => { if (c.method === "POST") stub.failNext = 1; };
    const id = await bought(a, null);
    stub.onApiRequest = null;
    const [item] = await itemsOf(id);
    expect(Object.keys(item!.request).sort()).toEqual(["billEmail", "customerQboId", "lines", "op", "orderId"]);
    await queueNow();
    const w = item!.request as { customerQboId: string; lines: unknown; billEmail: string };
    const asBefore = requestIdOf(item!.requestKey, "invoice.storeCreate", { customerQboId: w.customerQboId, lines: w.lines, orderId: id, billEmail: w.billEmail });
    expect(createCalls().map((c) => c.query.get("requestid"))).toEqual([asBefore, asBefore]);
    for (const c of createCalls()) expect(c.body).not.toContain("Discount");
    expect(await orderOf(id)).toMatchObject({ state: "waiting", discountCents: null });
    expect((await orderOf(id)).payUrl).not.toBeNull();
  });

  it("is never sent for an order whose lines less its discount aren't its total", async () => {
    await seedStoreCode({ words: "SAVE5" });
    const id = await bought(a);
    const { beginStoreCheckout } = await import("@/plugins/quickbooks/store/writes");
    await db.delete(writeQueue); await db.delete(qboStoreInvoice);
    await db.update(storeOrder).set({ providerRef: null, payUrl: null, totalCents: 4299 }).where(eq(storeOrder.id, id));
    const before = createCalls().length;
    expect(await beginStoreCheckout({ reference: id, lines: [], totalCents: 4300 } as never)).toMatchObject({ ok: false });
    expect(createCalls()).toHaveLength(before);
    expect(await db.select().from(writeQueue)).toEqual([]);
  });
});

describe("the client", () => {
  it.each([["none taken off", 0], ["less than none", -100], ["part of a cent", 10.5], ["no number", Number.NaN], ["49 cents left", 1151], ["all of it", 1200], ["more than all", 1300]])("refuses a discount of %s before anything is sent", async (_n, cents) => {
    const ask = { customerQboId: RIVERA.family.qboId, orderId: "0b0e6c1e-0000-4000-8000-000000000001", billEmail: "someone@example.com", lines: [{ itemQboId: CAP, quantity: 1, unitCents: 1200, description: "Club cap" }], discount: { cents, description: "SAVE5" } };
    const o = { realmId: MONEY_REALM, reason: "store_orders" as const, mayWait: false, requestId: "0b0e6c1e-0000-8000-8000-000000000001" };
    await expect(qboCreateStoreInvoice(ask, o)).rejects.toMatchObject({ code: "bad_amount" });
    expect(invoicePosts()).toEqual([]);
  });
});

describe("every try", () => {
  it("sends the same discount with the same ID, though staff end the code meanwhile, and makes one invoice", async () => {
    const codeId = await seedStoreCode({ words: "SAVE5" });
    stub.onApiRequest = (c: StubCall) => { if (c.method === "POST") stub.failNext = 1; };
    const id = await bought(a);
    asStaff(keeper);
    expect((await endCodeAction(codeId)).ok).toBe(true);
    await db.update(storeCode).set({ amountCents: 900, words: "OTHER", capitals: "OTHER" }).where(eq(storeCode.id, codeId));
    await queueNow();
    stub.onApiRequest = null;
    await queueNow();
    expect(createCalls()).toHaveLength(3);
    expect(new Set(createCalls().map((c) => c.body)).size).toBe(1);
    expect(new Set(createCalls().map((c) => c.query.get("requestid"))).size).toBe(1);
    expect(stub.invoices).toHaveLength(1);
    expect(await rowOf(id)).toMatchObject({ state: "invoiced" });
  });

  it("after a lost answer looks for the order's note first: one invoice, one discount line", async () => {
    await seedStoreCode({ words: "SAVE5" });
    stub.loseInvoiceAnswer = true;
    const id = await bought(a);
    stub.loseInvoiceAnswer = false;
    expect((await orderOf(id)).payUrl).toBeNull();
    await queueNow();
    expect(createCalls()).toHaveLength(1);
    expect((invoiceIn(id).Line as Line[]).filter((l) => l.DetailType === "DiscountLineDetail")).toHaveLength(1);
    expect((await orderOf(id)).payUrl).not.toBeNull();
  });
});

describe("an invoice that comes to another total", () => {
  const wrong: [string, () => void, { totalCents: number; taxCents: number | null }][] = [
    ["QuickBooks left the discount out", () => { stub.quirks.discountLine = "drops"; }, { totalCents: 4800, taxCents: 0 }],
    ["a cent less", () => { stub.quirks.invoiceTotalCents = 4299; }, { totalCents: 4299, taxCents: 0 }],
    ["the right total, but part of it is tax", () => { stub.quirks.invoiceTotalCents = 4300; stub.quirks.invoiceTaxCents = 100; }, { totalCents: 4300, taxCents: 100 }],
    ["a tax that can't be read", () => { stub.quirks.invoiceTaxDetail = { TotalTax: "none" }; }, { totalCents: 4300, taxCents: null }],
    ["a tax detail that can't be read", () => { stub.quirks.invoiceTaxDetail = "none"; }, { totalCents: 4300, taxCents: null }],
  ];
  it.each(wrong)("%s: voided at once, the usual refusal, and the bag back with its code", async (_name, set, said) => {
    await seedStoreCode({ words: "SAVE5", usesMax: 1 });
    await db.insert(familyMoney).values({ familyId: a.identity.familyId, staleAt: null } as never);
    set();
    expect(await buy(a)).toEqual(REFUSED);
    expect(createCalls()).toHaveLength(1);
    expect(voids()).toHaveLength(1);
    expect(stub.invoices[0]).toMatchObject({ TotalAmt: 0, Balance: 0 });
    const [order] = await orders();
    expect(order).toMatchObject({ state: "cancelled", payUrl: null });
    expect(await rowOf(order!.id)).toMatchObject({ state: "voided", payUrl: null, invoiceQboId: String(stub.invoices[0]!.Id) });
    expect(await bagOf(a)).toMatchObject({ pieces: 3, totalCents: 4300, discount: { words: "SAVE5", cents: 500 } });
    expect(await usesOf("SAVE5")).toBe(0);
    expect(await stockOf(tee)).toEqual([5, 0]);
    const [row] = await audits("quickbooks.store_invoice.wrong_total");
    expect(row).toMatchObject({ targetId: order!.id, after: { orderCents: 4300, ...said } });
    expect(JSON.stringify(row!.after)).not.toMatch(/@|Rivera/i);
    expect((await audits("quickbooks.store_invoice.voided"))[0]!.after).toMatchObject({ why: "wrong_total" });
    expect((await db.select().from(familyMoney).where(eq(familyMoney.familyId, a.identity.familyId)))[0]!.staleAt).toBeInstanceOf(Date);
  });

  it("not voided yet: the order waits with no Pay button and no bag back, whatever reads it, and closes once it is", async () => {
    await seedStoreCode({ words: "SAVE5" });
    stub.quirks.discountLine = "drops";
    holdVoids();
    const id = await bought(a);
    const waits = async () => {
      expect(await orderOf(id)).toMatchObject({ state: "waiting", payUrl: null });
      expect(await rowOf(id)).toMatchObject({ state: "being_voided", payUrl: null });
      expect((await bagOf(a)).lines).toEqual([]);
      const page = await orderPage(a, id);
      expect(page).not.toContain("connect.intuit.com");
      expect(page).not.toMatch(/Pay \$[0-9.]+ online/);
      // The invoice is made, and is never coming: the page doesn't say it is on its way.
      expect(page).not.toContain("making your invoice");
      expect(page).toContain("Please don&#x27;t pay it. If you already have, ask the club.");
    };
    await waits();
    asParent(a.identity);
    await checkOrderAction(id);
    await readBackOrders(new Date());
    await waits();
    stub.onApiRequest = null; stub.failNext = 0;
    await queueNow();
    await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("expired");
    expect(await usesOf("SAVE5")).toBe(0);
    expect(await stockOf(tee)).toEqual([5, 0]);
    expect(createCalls()).toHaveLength(1);
  });

  it.each([["QuickBooks doesn't list it yet", () => {
    let gets = 0, kept: Record<string, unknown>[] = [];
    stub.onApiRequest = (c: StubCall) => {
      if (c.method === "GET" && stub.invoices.length && ++gets === 1) { kept = stub.invoices; stub.invoices = []; }
    };
    return () => { stub.invoices = kept; };
  }], ["QuickBooks refuses it", () => {
    stub.onApiRequest = (c: StubCall) => { stub.invoiceFault = isVoid(c) ? "6000" : null; };
    return () => { stub.invoiceFault = null; };
  }], ["its version moved", () => {
    stub.beforeVoid = (i) => { i.SyncToken = String(Number(i.SyncToken) + 1); };
    return () => { stub.beforeVoid = null; };
  }]] as [string, () => () => void][])("%s: the void isn't dropped but tried again, with no Pay button meanwhile", async (_n, trouble) => {
    await seedStoreCode({ words: "SAVE5" });
    stub.quirks.discountLine = "drops";
    const mend = trouble();
    const id = await bought(a);
    expect((await itemsOf(id))[1]).toMatchObject({ state: "waiting", tries: 1 });
    stub.onApiRequest = null; mend();
    await readBackOrders(new Date());
    expect(await orderOf(id)).toMatchObject({ state: "waiting", payUrl: null });
    await queueNow();
    expect(stub.invoices[0]).toMatchObject({ TotalAmt: 0 });
    await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("expired");
  });

  it("a void QuickBooks always refuses is stuck on Reconciliation, not closed; given up, the 7-day close voids it once it can", async () => {
    await seedStoreCode({ words: "SAVE5" });
    stub.quirks.discountLine = "drops";
    stub.onApiRequest = (c: StubCall) => { stub.invoiceFault = isVoid(c) ? "6000" : null; };
    const id = await bought(a);
    await db.update(writeQueue).set({ tries: 7 }).where(eq(writeQueue.state, "waiting"));
    await queueNow();
    const item = (await itemsOf(id))[1]!;
    expect(item).toMatchObject({ state: "stuck" });
    expect((await rowOf(id)).state).toBe("stuck");
    expect((await giveUp(item.id, "Looked at it.", { actor: { door: "staff", id: keeper.id, label: keeper.email }, ip: null, permission: "Roster.Family.ReadWrite" })).ok).toBe(true);
    stub.onApiRequest = null; stub.invoiceFault = null;
    await readBackOrders(later(8));
    expect((await rowOf(id)).state).toBe("voided");
    expect((await orderOf(id)).state).toBe("expired");
  });

  it("one QuickBooks never lists is stuck on Reconciliation, in words", async () => {
    await seedStoreCode({ words: "SAVE5" });
    stub.quirks.discountLine = "drops";
    stub.onApiRequest = (c: StubCall) => { if (c.method === "GET") stub.invoices = []; };
    const id = await bought(a);
    await db.update(writeQueue).set({ tries: 7 }).where(eq(writeQueue.state, "waiting"));
    await queueNow();
    expect((await itemsOf(id))[1]).toMatchObject({ state: "stuck", lastCode: "invoice_gone" });
    asStaff(await staffWith("books@club.example", ["Roster.Read"]));
    expect(await renderPage(ReconciliationPage)).toContain("QuickBooks doesn&#x27;t list this invoice for the family");
  });

  it("paid, with a tax that can't be read: not read as paid, and flagged once", async () => {
    await seedStoreCode({ words: "SAVE5" });
    const id = await bought(a);
    Object.assign(invoiceIn(id), { Balance: 0, TxnTaxDetail: { TotalTax: "none" } });
    await readBackOrders(new Date());
    await readBackOrders(new Date());
    expect(await orderOf(id)).toMatchObject({ state: "waiting", payUrl: null });
    expect((await rowOf(id)).flag).toBe("wrong_total");
    expect(await audits("quickbooks.store_invoice.wrong_total")).toHaveLength(1);
  });

  it("paid before the void: never voided, and flagged for the treasurer", async () => {
    await seedStoreCode({ words: "SAVE5" });
    stub.quirks.discountLine = "drops";
    onceMade((i) => { i.Balance = 0; });
    const id = await bought(a);
    expect(voids()).toHaveLength(0);
    expect(await rowOf(id)).toMatchObject({ state: "invoiced", flag: "wrong_total", payUrl: null });
    await readBackOrders(new Date());
    expect(await orderOf(id)).toMatchObject({ state: "paid", totalCents: 4300, takenCents: 4800 });
    expect((await rowOf(id)).flag).toBe("wrong_total");
  });

  it("part paid before the void: never voided, flagged, and still with no Pay button", async () => {
    await seedStoreCode({ words: "SAVE5" });
    stub.quirks.discountLine = "drops";
    onceMade((i) => { i.Balance = 20; });
    const id = await bought(a);
    await readBackOrders(later(8));
    expect(voids()).toHaveLength(0);
    expect(await rowOf(id)).toMatchObject({ state: "invoiced", flag: "part_paid", payUrl: null });
    expect(await orderOf(id)).toMatchObject({ state: "waiting", payUrl: null });
  });

  it("found after a lost answer: voided, never sent again, and the order closes", async () => {
    await seedStoreCode({ words: "SAVE5" });
    stub.quirks.discountLine = "drops";
    stub.loseInvoiceAnswer = true;
    const id = await bought(a);
    stub.loseInvoiceAnswer = false;
    await queueNow();
    expect(createCalls()).toHaveLength(1);
    expect(voids()).toHaveLength(1);
    await readBackOrders(new Date());
    expect(await orderOf(id)).toMatchObject({ state: "expired", payUrl: null });
    expect(await usesOf("SAVE5")).toBe(0);
  });

  it("found as staff press Cancel this order, after its create was given up: voided, never kept", async () => {
    await seedStoreCode({ words: "SAVE5" });
    stub.quirks.discountLine = "drops";
    stub.loseInvoiceAnswer = true;
    const id = await bought(a);
    stub.loseInvoiceAnswer = false;
    const [item] = await itemsOf(id);
    expect((await giveUp(item!.id, "Settled by hand.", { actor: { door: "staff", id: keeper.id, label: keeper.email }, ip: null, permission: "Roster.Family.ReadWrite" })).ok).toBe(true);
    await db.update(writeQueue).set({ finishedAt: new Date(Date.now() - 600_000) }).where(eq(writeQueue.id, item!.id));
    asStaff(keeper);
    expect((await cancelStuckOrderAction(id)).ok).toBe(false);
    expect(voids()).toHaveLength(1);
    expect(await rowOf(id)).toMatchObject({ state: "voided", payUrl: null });
    await readBackOrders(new Date());
    expect(await orderOf(id)).toMatchObject({ state: "expired", payUrl: null });
  });

  it("found in a missing invoice's place as staff press Cancel this order: voided, never kept", async () => {
    await seedStoreCode({ words: "SAVE5" });
    const id = await bought(a), was = invoiceIn(id);
    stub.invoices = [];
    await readBackOrders(new Date());
    expect((await rowOf(id)).flag).toBe("missing");
    stub.invoices = [{ ...was, Id: "9001", TotalAmt: 48, Balance: 48 }];
    asStaff(keeper);
    expect((await cancelStuckOrderAction(id)).ok).toBe(false);
    expect(voids()).toHaveLength(1);
    expect(await rowOf(id)).toMatchObject({ state: "voided", invoiceQboId: "9001", payUrl: null });
    expect((await orderOf(id)).payUrl).toBeNull();
  });

  it("changed in QuickBooks after it was right: voided at the next read, once, and the order closes with its code's use back", async () => {
    await seedStoreCode({ words: "SAVE5" });
    const id = await bought(a);
    Object.assign(invoiceIn(id), { TotalAmt: 40, Balance: 40 });
    await readBackOrders(new Date());
    await readBackOrders(new Date());
    expect(await orderOf(id)).toMatchObject({ state: "expired", payUrl: null });
    expect(await rowOf(id)).toMatchObject({ state: "voided", payUrl: null });
    expect(voids()).toHaveLength(1);
    expect(await audits("quickbooks.store_invoice.wrong_total")).toHaveLength(1);
    expect(await usesOf("SAVE5")).toBe(0);
  });

  it("lowered and paid in QuickBooks before a read: never read paid for less, and never voided", async () => {
    await seedStoreCode({ words: "SAVE5" });
    const id = await bought(a);
    Object.assign(invoiceIn(id), { TotalAmt: 40, Balance: 0 });
    await readBackOrders(new Date());
    await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("waiting");
    expect(voids()).toHaveLength(0);
  });

  it("QuickBooks refuses the discount: nothing is made or voided, and the bag is back with its code", async () => {
    await seedStoreCode({ words: "SAVE5" });
    stub.quirks.discountLine = "6000";
    expect(await buy(a)).toEqual(REFUSED);
    expect(stub.invoices).toHaveLength(0);
    expect(voids()).toHaveLength(0);
    expect(await bagOf(a)).toMatchObject({ pieces: 3, discount: { words: "SAVE5" } });
  });

  it("keeps the code a family put in its bag meanwhile, and gives back no second one", async () => {
    await seedStoreCode({ words: "SAVE5" });
    const other = await seedStoreCode({ words: "NEWER", amountCents: 100 });
    stub.quirks.discountLine = "6000";
    stub.onApiRequest = async (c: StubCall) => { if (c.method === "POST") await db.insert(storeBagCode).values({ familyId: a.identity.familyId, codeId: other, addedBy: a.identity.parentId }); };
    expect(await buy(a)).toEqual(REFUSED);
    expect((await db.select().from(storeBagCode)).map((r) => r.codeId)).toEqual([other]);
  });
});

describe("paid", () => {
  it("only once its invoice is paid, never for a cent less, and tax on top doesn't make it short or hide what is missing", async () => {
    await seedStoreCode({ words: "SAVE5" });
    stub.quirks.invoiceTaxCents = 301;
    const id = await bought(a), inv = invoiceIn(id);
    expect(inv.TotalAmt).toBe(46.01);
    expect((await orderOf(id)).payUrl).not.toBeNull();
    // Lowered in QuickBooks to a cent less than the order before tax, and paid: more than the order's total in all, and still short.
    Object.assign(inv, { TotalAmt: 46, Balance: 0 });
    await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("waiting");
    expect(await audits("store.order.paid_short")).toHaveLength(1);
    Object.assign(inv, { TotalAmt: 46.01, Balance: 0 });
    await readBackOrders(new Date());
    expect(await orderOf(id)).toMatchObject({ state: "paid", totalCents: 4300, takenCents: 4601 });
    expect(await stockOf(tee)).toEqual([3, 0]);
    expect(await usesOf("SAVE5")).toBe(1);
  });
});

describe("an order closed unpaid gives its code's use back", () => {
  it("after 7 days, its invoice voided", async () => {
    await seedStoreCode({ words: "SAVE5", usesMax: 1 });
    const id = await bought(a);
    await readBackOrders(later(8));
    expect(voids()).toHaveLength(1);
    expect((await orderOf(id)).state).toBe("expired");
    expect((await audits("quickbooks.store_invoice.voided"))[0]!.after).toMatchObject({ why: "not_paid_in_time" });
    expect(await usesOf("SAVE5")).toBe(0);
    await inBag(b, cap);
    expect((await type(b, "SAVE5")).ok).toBe(true);
  });

  it("when staff cancel it, its invoice gone from QuickBooks", async () => {
    await seedStoreCode({ words: "SAVE5" });
    const id = await bought(a);
    stub.invoices = [];
    await readBackOrders(new Date());
    asStaff(keeper);
    expect((await cancelStuckOrderAction(id)).ok).toBe(true);
    expect((await orderOf(id)).state).toBe("cancelled");
    expect(await usesOf("SAVE5")).toBe(0);
  });

  it("at a change of company; and QuickBooks can't be turned off while it waits", async () => {
    await seedStoreCode({ words: "SAVE5" });
    const id = await bought(a);
    expect((await canTurnOff()).map((x) => x.key)).toContain("store");
    await clearRosterOfOtherCompany("9130000000000999", { actor: { door: "system", id: null, label: "test" }, ip: null });
    expect((await rowOf(id)).state).toBe("ended");
    await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("expired");
    expect(await db.select().from(storeOrder).where(eq(storeOrder.state, "waiting"))).toEqual([]);
  });
});

describe("two at once, and two families", () => {
  it("two families can't both take the last use: one order and one invoice at the lower total", async () => {
    const codeId = await seedStoreCode({ words: "LAST", usesMax: 1 });
    await inBag(a, cap); await inBag(b, cap);
    await type(a, "LAST"); await type(b, "LAST");
    const seen = { a: (await bagOf(a)).stamp, b: (await bagOf(b)).stamp };
    let first: Promise<unknown> = Promise.resolve(), second: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      await tx.select().from(storeCode).where(eq(storeCode.id, codeId)).for("update");
      asParent(a.identity); first = checkoutAction(seen.a);
      await untilALockIsAwaited(15_000, 1);
      asParent(b.identity); second = checkoutAction(seen.b);
      await untilALockIsAwaited(15_000, 2);
    });
    const answers = await Promise.all([first, second]) as ({ ok: true } | { ok: false; errors: string[] })[];
    expect(answers.filter((r) => r.ok)).toHaveLength(1);
    expect(answers.find((r) => !r.ok)).toEqual({ ok: false, errors: ["Your bag changed since you opened it. The total is now $12.00. Check it, then check out again."] });
    expect((await orders()).map((o) => o.totalCents)).toEqual([700]);
    expect(createCalls()).toHaveLength(1);
  });

  it("two presses at once make one order and one invoice", async () => {
    await seedStoreCode({ words: "SAVE5" });
    await inBag(a, cap); await type(a, "SAVE5");
    const { stamp } = await bagOf(a);
    asParent(a.identity);
    const answers = await Promise.all([checkoutAction(stamp), checkoutAction(stamp)]);
    expect(answers.filter((r) => r.ok)).toHaveLength(1);
    expect(await orders()).toHaveLength(1);
    expect(createCalls()).toHaveLength(1);
  });

  it("family A never sees, uses or removes B's code, and each invoice is on its own family's customer", async () => {
    await seedStoreCode({ words: "FORA" });
    await seedStoreCode({ words: "FORB", amountCents: 100 });
    await inBag(a, cap); await inBag(b, cap);
    expect((await type(b, "FORB")).ok).toBe(true);
    expect(await bagPage(a)).not.toContain("FORB");
    expect((await bagOf(a)).discount).toBeNull();
    asParent(a.identity);
    await removeCodeAction();
    expect((await bagOf(b)).discount).toMatchObject({ words: "FORB" });
    expect((await type(a, "FORA")).ok).toBe(true);
    const ra = await checkOut(a), rb = await checkOut(b);
    if (!ra.ok || !rb.ok) throw new Error("not placed");
    expect(creates().map((c) => [c.CustomerRef.value, c.Line.at(-1)!.Description])).toEqual([[RIVERA.family.qboId, "FORA"], [CHENOWETH.family.qboId, "FORB"]]);
    asParent(a.identity);
    expect(await pageOutcome(StoreOrderPage, { params: { orderId: rb.id } })).toEqual({ notFound: true });
    expect(await orderPage(a, ra.id)).not.toContain("FORB");
  });
});

describe("a family that pays at the table while QuickBooks is on", () => {
  beforeEach(async () => { await db.delete(accountingLink).where(eq(accountingLink.familyId, a.identity.familyId)); });

  it("uses a code too, worked out on the lines it can take there, with nothing sent", async () => {
    await seedStoreCode({ words: "TENTH", percent: 10 });
    await inBag(a, tee); await inBag(a, cap);
    expect(await type(a, "TENTH")).toEqual({ ok: true, message: "TENTH takes $3.00 off." });
    // A size QuickBooks counts can't be paid for at the table: it is no part of the total, nor of what the code takes off.
    await inBag(a, hoodie);
    const page = await bagPage(a);
    expect(page).toContain("−$3.00");
    expect(page).toContain("$27.00");
    expect(await checkOut(a)).toMatchObject({ ok: false });
    await db.execute(sql`delete from store_bag_line where option_id = ${hoodie.optionIds[0]!}`);
    const r = await checkOut(a);
    if (!r.ok) throw new Error(r.errors.join(" "));
    expect(await orderOf(r.id)).toMatchObject({ state: "table", totalCents: 2700, discountCents: 300, payPlugin: null });
    expect(createCalls()).toHaveLength(0);
  });
});

describe("a code that covers everything", () => {
  it("makes a paid order with no plugin, invoice, queue item or call, its stock taken", async () => {
    await seedStoreCode({ words: "FREE", percent: 100 });
    await inBag(a, tee, 2); await type(a, "FREE");
    const page = await bagPage(a);
    expect(page).toContain("Place your order");
    expect(page).toContain("nothing to pay.");
    const calls = stub.apiCalls().length;
    const r = await checkOut(a);
    if (!r.ok) throw new Error(r.errors.join(" "));
    expect(await orderOf(r.id)).toMatchObject({ state: "paid", totalCents: 0, payPlugin: null, providerRef: null, paidBy: null });
    expect(await stockOf(tee)).toEqual([3, 0]);
    expect(stub.apiCalls()).toHaveLength(calls);
    expect(await db.select().from(writeQueue)).toEqual([]);
    expect(await db.select().from(qboStoreInvoice)).toEqual([]);
    expect(await orderPage(a, r.id)).toContain("There was nothing to pay.");
  });

  it("is refused for a size QuickBooks counts, in the bag and at checkout, with nothing ordered or held and the bag kept", async () => {
    await seedStoreCode({ words: "FREE", percent: 100 });
    await inBag(a, tee); await inBag(a, hoodie);
    const words = "Band hoodie, Medium can't be free. Remove the code to pay for it, or ask the club.";
    expect((await type(a, "FREE")).ok).toBe(true);
    const page = await bagPage(a);
    expect(page).toContain(words.replace("'", "&#x27;"));
    expect(page).toMatch(/<button[^>]*aria-disabled="true"[^>]*>(<[^>]+>)*Place your order/);
    const calls = stub.apiCalls().length;
    expect(await checkOut(a)).toEqual({ ok: false, errors: [words] });
    expect(stub.apiCalls()).toHaveLength(calls);
    expect(await orders()).toEqual([]);
    expect([await stockOf(tee), await stockOf(hoodie)]).toEqual([[5, 0], [4, 0]]);
    expect(await bagOf(a)).toMatchObject({ pieces: 2, discount: { words: "FREE" } });
    // With the code taken out the same bag is paid for as any other.
    asParent(a.identity);
    expect((await removeCodeAction()).ok).toBe(true);
    expect((await checkOut(a)).ok).toBe(true);
    expect(await stockOf(hoodie)).toEqual([4, 1]);
  });

  it("a code that leaves something to pay is fine on a size QuickBooks counts", async () => {
    await seedStoreCode({ words: "HALF", percent: 50 });
    await inBag(a, hoodie); await type(a, "HALF");
    expect((await checkOut(a)).ok).toBe(true);
    expect((await orders())[0]).toMatchObject({ state: "waiting", totalCents: 1500 });
  });

  it("a code that would leave under 50 cents makes it free, so no invoice for less is ever asked for", async () => {
    await seedStoreCode({ words: "NEARLY", amountCents: 1160 });
    await inBag(a, cap); await type(a, "NEARLY");
    expect((await checkOut(a)).ok).toBe(true);
    expect((await orders())[0]).toMatchObject({ state: "paid", totalCents: 0, discountCents: 1200 });
    expect(createCalls()).toHaveLength(0);
  });
});

describe("while QuickBooks doesn't allow discounts, or hasn't said", () => {
  const OFF = "QuickBooks isn&#x27;t set to allow discounts, so codes don&#x27;t work. Turn on Discount in QuickBooks, under Sales. Then press Read items from QuickBooks on Store items.";
  const UNKNOWN = "We haven&#x27;t been able to check whether QuickBooks allows discounts. Press Read items from QuickBooks on Store items.";
  const page = async () => { asStaff(keeper); return renderPage(DiscountCodesPage); };

  it.each([["off", { allowsDiscounts: false }, OFF], ["not said", { allowsDiscounts: null }, UNKNOWN], ["kept before it was read", {}, UNKNOWN], ["another company's", { realmId: "9130000000000999", allowsDiscounts: true }, UNKNOWN]] as const)(
    "%s: no field in the bag, a code there does nothing, and Discount codes says why while staff still make them", async (_n, books, words) => {
      await seedStoreCode({ words: "SAVE5" });
      await inBag(a, cap); await type(a, "SAVE5");
      expect(await page()).not.toMatch(/allow(s)? discounts/);
      await booksSay(books);
      const calls = stub.apiCalls().length;
      const said = await page();
      expect(said).toContain(words);
      expect(said).toContain("Not working yet");
      expect(said).not.toContain("Running");
      expect(said).toContain("Only staff who may change store items can press it.");
      expect(said).not.toContain("Go to Store items");
      asStaff(await staffWith("items@club.example", ["Store.Codes.ReadWrite", "Store.Items.ReadWrite"]));
      expect(await renderPage(DiscountCodesPage)).toContain("Go to Store items");
      asStaff(keeper);
      expect(await makeCodeAction({ words: "NEW", kind: "amount", off: "5", itemIds: null, endsOn: "", usesMax: "", onceEach: true })).toEqual({ ok: true, message: "NEW is saved. Families can't use it yet." });
      const bag = await bagPage(a);
      expect(bag).not.toContain("Discount code");
      expect(bag).not.toContain("SAVE5");
      expect(bag).toContain("Pay $12.00 online");
      expect((await type(a, "SAVE5")).ok).toBe(false);
      expect(stub.apiCalls()).toHaveLength(calls);
      const r = await checkOut(a);
      if (!r.ok) throw new Error(r.errors.join(" "));
      expect(await orderOf(r.id)).toMatchObject({ totalCents: 1200, discountCents: null });
      expect(createCalls()[0]!.body).not.toContain("Discount");
    });

  it("turned off since the total was shown: the family is told the new one, and nothing is ordered", async () => {
    await seedStoreCode({ words: "SAVE5" });
    await inBag(a, cap); await type(a, "SAVE5");
    const { stamp } = await bagOf(a);
    await booksSay({ allowsDiscounts: false });
    asParent(a.identity);
    expect(await checkoutAction(stamp)).toMatchObject({ ok: false, errors: [expect.stringContaining("The total is now $12.00.")] });
    expect(await orders()).toEqual([]);
  });

  it("a word that is no code gets the one answer", async () => {
    await inBag(a, cap);
    expect(await type(a, "NOTONE")).toEqual({ ok: false, errors: [NO_CODE] });
  });
});
