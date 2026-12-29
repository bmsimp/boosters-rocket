import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asParent, renderPage } from "../helpers/signed-in";

// The store's invoices are made, read and voided in QuickBooks: here that is the stub, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, qboItem, qboStoreInvoice, setting, storeOption, storeOrder, storeOrderAddress, writeQueue, type StoreInvoiceWrite } from "@/lib/db/schema";
import { bagToPay } from "@/lib/store/my-store";
import { checkoutBag } from "@/lib/store/bag";
import { readBackOrders } from "@/lib/store/read-back";
import type { ShipAddress } from "@/lib/store/shipping-rules";
import { storeWhere } from "@/lib/store/where";
import { loadFamilyMoney } from "@/plugins/quickbooks/money/family-money";
import { requestIdOf } from "@/plugins/quickbooks/connection/request-id";
import { BOOKS_KEY } from "@/plugins/quickbooks/store/discounts";
import { billsTheOrder, isHeld, taxIn } from "@/plugins/quickbooks/store/total";
import { giveUp, runWriteQueue } from "@/plugins/quickbooks/writes/queue";
import StoreOrderPage from "@/app/(parent)/store/orders/[orderId]/page";
import { resetDb, seedStaff } from "../helpers/db";
import { RIVERA, connectCompany } from "../helpers/money";
import { MONEY_REALM, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { startQboStub, type QboStub, type StubCall } from "../helpers/qbo-stub";
import { seedBagCode, seedBagLine, seedShipping, seedStoreCode, seedStoreItem, seedStoreWhere } from "../helpers/store";

/**
 * The one check of what a store order's QuickBooks invoice comes to (src/plugins/quickbooks/store/total.ts), for an
 * order with a discount code (issue #467), one that ships (issue #469), and one with both: a wrong total is never
 * payable from the order's page or Payments, is voided once, and is never voided once anything was paid. An order with
 * neither is sent, and taken, exactly as it was before either.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const SHIRT = "71", POSTAGE = "90";
const TO: ShipAddress = { name: "Pat Parcel", line1: "12 Example Street", line2: "", city: "Springfield", state: "IL", zip: "62701" };
let a: SeededParent, shirt: string;

beforeEach(async () => {
  await resetDb();
  stub.reset();
  a = await seedSignedInParent(RIVERA);
  await connectCompany(stub);
  await seedStoreWhere("quickbooks");
  await db.insert(setting).values({ key: BOOKS_KEY, value: { realmId: MONEY_REALM, readAt: new Date().toISOString(), accounts: [], tracksQuantity: false, salesTax: true, allowsDiscounts: true } });
  await db.insert(qboItem).values([[SHIRT, "Band T-shirt", "NonInventory"], [POSTAGE, "Postage", "Service"]].map(([qboId, name, type]) => ({ qboId: qboId!, name: name!, type: type!, active: true, unitPriceCents: 1800, taxable: true, realmId: MONEY_REALM })));
  stub.items = [SHIRT, POSTAGE].map((Id) => ({ Id, Name: `Item ${Id}`, Type: "Service", Active: true, Taxable: true, SyncToken: "0" }));
  await seedShipping({ on: true, flatCents: 800, heavyCents: 0, product: { id: POSTAGE, scope: MONEY_REALM } });
  shirt = (await seedStoreItem({ name: "Band T-shirt", source: "quickbooks", sourceId: SHIRT, ownSizes: true, ships: "yes", options: [{ name: "Youth M", priceCents: 1800, stock: 50, sourceId: null }] })).optionIds[0]!;
});

/** What an order has, and its total: two shirts, $36.00, with $5.00 off, $8.00 to ship, both, or neither. */
type Kind = { name: string; code: boolean; ship: boolean; cents: number };
const HELD: Kind[] = [{ name: "a code", code: true, ship: false, cents: 3100 }, { name: "shipping", code: false, ship: true, cents: 4400 }, { name: "a code and shipping", code: true, ship: true, cents: 3900 }];
const PLAIN: Kind = { name: "neither", code: false, ship: false, cents: 3600 };
const TAXES: [string, (s: QboStub) => void, number][] = [["no sales tax", () => {}, 0], ["sales tax", (s) => { s.salesTax = { company: "IL", rates: { IL: 0.1 } }; }, 1]];

const posts = () => stub.apiCalls().filter((c) => c.method === "POST" && c.path.endsWith("/invoice"));
const isVoid = (c: StubCall) => c.query.get("operation") === "void";
const creates = () => posts().filter((c) => !isVoid(c));
const voids = () => posts().filter(isVoid);
const invoiceOf = (id: string) => stub.invoices.find((i) => String(i.PrivateNote).includes(id))!;
const orderOf = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
const rowOf = async (id: string) => (await db.select().from(qboStoreInvoice).where(eq(qboStoreInvoice.orderId, id)))[0]!;
const items = () => db.select().from(writeQueue).orderBy(asc(writeQueue.createdAt));
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const HOUR = 3_600_000, later = (ms: number) => new Date(Date.now() + ms);

async function checkOut(k: Kind) {
  const familyId = a.identity.familyId;
  await seedBagLine({ familyId, optionId: shirt, quantity: 2, addedBy: a.identity.parentId });
  if (k.code) await seedBagCode({ familyId, codeId: await seedStoreCode({ words: "SAVE5" }), addedBy: a.identity.parentId });
  const { bag } = (await bagToPay(familyId, await storeWhere()))!;
  return checkoutBag({ familyId, parentId: a.identity.parentId, email: a.identity.email, ip: null }, k.ship ? bag.stampToShip(800) : bag.stamp, k.ship ? TO : null);
}
const only = async () => (await db.select().from(storeOrder))[0]!;
async function bought(k: Kind): Promise<string> {
  const r = await checkOut(k);
  if (!r.ok) throw new Error(r.errors.join(" "));
  return (await only()).id;
}
/** What the family can press: the order page's Pay button, and Payments' for the invoice as QuickBooks has it now. */
async function payable(id: string): Promise<{ page: boolean; payments: boolean }> {
  asParent(a.identity);
  const page = await renderPage(StoreOrderPage, { params: { orderId: id } });
  const inv = invoiceOf(id), open = (await loadFamilyMoney(a.identity.familyId)).figures!.open.find((i) => i.number === inv.DocNumber);
  if (Number(inv.Balance) > 0) expect(open).toBeDefined();
  return { page: page.includes("connect.intuit.com"), payments: open !== undefined && open.payLink !== null };
}

describe("the check itself", () => {
  it("holds an order with a code or shipping, free shipping too, and no other; and never takes a tax it can't read for none", () => {
    expect([{ discountCents: null, shipCents: null }, { discountCents: 500, shipCents: null }, { discountCents: null, shipCents: 0 }, { discountCents: 500, shipCents: 800 }].map(isHeld)).toEqual([false, true, true, true]);
    expect([undefined, null, { TotalTax: 0 }, { TotalTax: 3.1 }].map(taxIn)).toEqual([0, 0, 0, 310]);
    expect([{}, { TotalTax: null }, { TotalTax: "none" }, { TotalTax: -1 }, "none", []].map(taxIn)).toEqual([null, null, null, null, null, null]);
    expect([[3900, 0], [4300, 400], [3900, 400], [3900, null]].map(([totalCents, taxCents]) => billsTheOrder({ totalCents: totalCents!, taxCents: taxCents! }, 3900))).toEqual([true, true, false, false]);
  });
});

describe.each(HELD)("an order with $name", (k) => {
  it.each(TAXES)("right, with %s: one invoice, its parts in their places, payable from both pages, and paid once paid", async (_n, tax, taxed) => {
    tax(stub);
    const id = await bought(k);
    expect(await only()).toMatchObject({ totalCents: k.cents, discountCents: k.code ? 500 : null, shipCents: k.ship ? 800 : null });
    const body = JSON.parse(creates()[0]!.body) as { Line: { DetailType: string; Amount: number; Description: string }[]; ShipAddr?: unknown };
    expect(body.Line.map((l) => [l.DetailType, l.Amount])).toEqual([["SalesItemLineDetail", 36], ...(k.ship ? [["SalesItemLineDetail", 8]] : []), ...(k.code ? [["DiscountLineDetail", 5]] : [])]);
    expect(body.ShipAddr !== undefined).toBe(k.ship);
    const inv = invoiceOf(id), taxCents = taxed * (3600 + (k.ship ? 800 : 0)) / 10;
    expect(inv.TotalAmt).toBe((k.cents + taxCents) / 100);
    expect(await payable(id)).toEqual({ page: true, payments: true });
    // Short by a cent it isn't paid; in full it is, for what QuickBooks took.
    inv.Balance = 0.01;
    await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("waiting");
    inv.Balance = 0;
    await readBackOrders(new Date());
    expect(await orderOf(id)).toMatchObject({ state: "paid", takenCents: k.cents + taxCents });
    expect([creates().length, voids().length]).toEqual([1, 0]);
  });

  // What each part going missing leaves, with and without added tax to make up for it, and the discount taken twice.
  it.each<[string, (i: Record<string, unknown>) => void]>([
    ["at the items' full price", (i) => Object.assign(i, { TotalAmt: 36, Balance: 36 })],
    ["with tax hiding what is missing", (i) => Object.assign(i, { TxnTaxDetail: { TotalTax: 5 } })],
    ["a cent over", (i) => Object.assign(i, { TotalAmt: k.cents / 100 + 0.01, Balance: k.cents / 100 + 0.01 })],
    ["with a tax that can't be read", (i) => Object.assign(i, { TxnTaxDetail: {} })],
  ])("made %s: voided once, at once, and the bag is back", async (_n, change) => {
    stub.afterInvoiceMade = change;
    expect(await checkOut(k)).toMatchObject({ ok: false });
    const order = await only();
    expect(order).toMatchObject({ state: "cancelled", payUrl: null });
    expect(await rowOf(order.id)).toMatchObject({ state: "voided", payUrl: null });
    await readBackOrders(new Date()); await runWriteQueue(later(HOUR));
    expect([creates().length, voids().length]).toEqual([1, 1]);
    expect(await audits("quickbooks.store_invoice.wrong_total")).toHaveLength(1);
    expect((await audits("quickbooks.store_invoice.wrong_total"))[0]!.after).toMatchObject({ why: "wrong_total", orderCents: k.cents });
    expect((await bagToPay(a.identity.familyId, await storeWhere()))!.bag).toMatchObject({ pieces: 2, totalCents: k.code ? 3100 : 3600 });
    expect(await db.select().from(storeOrderAddress)).toEqual([]);
  });

  it("wrong, its void not through: never payable from either page, whatever reads it, and one void once QuickBooks answers", async () => {
    stub.afterInvoiceMade = (i) => { Object.assign(i, { TotalAmt: 36, Balance: 36 }); stub.failNext = 9; };
    const id = await bought(k);
    stub.failNext = 0;
    for (let n = 0; n < 2; n++) {
      expect(await payable(id)).toEqual({ page: false, payments: false });
      await readBackOrders(new Date());
    }
    expect(await rowOf(id)).toMatchObject({ state: "being_voided", payUrl: null });
    expect(voids()).toHaveLength(0);
    expect((await items()).map((i) => [i.request.op, i.state])).toEqual([["store_invoice_create", "done"], ["store_invoice_void", "waiting"]]);
    await runWriteQueue(later(HOUR)); await readBackOrders(new Date()); await runWriteQueue(later(2 * HOUR));
    expect((await orderOf(id)).state).toBe("expired");
    expect([creates().length, voids().length]).toEqual([1, 1]);
  });

  it("made wrong with its answer lost: not payable from Payments before the portal has looked, nor after; one invoice, one void", async () => {
    stub.afterInvoiceMade = (i) => { Object.assign(i, { TotalAmt: 36, Balance: 36 }); };
    stub.loseInvoiceAnswer = true;
    const id = await bought(k);
    stub.loseInvoiceAnswer = false;
    expect(await payable(id)).toEqual({ page: false, payments: false });
    await runWriteQueue(later(HOUR));
    expect(await rowOf(id)).toMatchObject({ state: "voided", payUrl: null });
    expect([creates().length, voids().length]).toEqual([1, 1]);
  });

  it("changed in QuickBooks after it was right: its link goes from both pages, and it is voided once", async () => {
    const id = await bought(k);
    Object.assign(invoiceOf(id), { TotalAmt: 20, Balance: 20 });
    stub.onApiRequest = (c) => { if (isVoid(c)) stub.failNext = 1; };
    await readBackOrders(new Date());
    expect(await payable(id)).toEqual({ page: false, payments: false });
    stub.onApiRequest = null; stub.failNext = 0;
    await runWriteQueue(later(HOUR)); await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("expired");
    expect((await items()).filter((i) => i.request.op === "store_invoice_void")).toHaveLength(1);
    expect(invoiceOf(id)).toMatchObject({ TotalAmt: 0 });
  });

  it.each([["in part", 10, "part_paid"], ["in full", 0, "wrong_total"]] as const)("wrong, and paid %s as its void goes: never voided, never payable, and the treasurer's", async (_n, balance, flag) => {
    stub.afterInvoiceMade = (i) => { Object.assign(i, { TotalAmt: 20, Balance: 20 }); };
    stub.onApiRequest = (c) => { const i = stub.invoices[0]; if (c.method === "GET" && i) i.Balance = balance; };
    const id = await bought(k);
    for (let n = 0; n < 3; n++) { await readBackOrders(new Date()); await runWriteQueue(later((n + 1) * HOUR)); }
    expect(voids()).toHaveLength(0);
    expect(await rowOf(id)).toMatchObject({ state: "invoiced", flag, payUrl: null });
    expect(await orderOf(id)).toMatchObject({ state: "waiting", payUrl: null });
    expect(await payable(id)).toEqual({ page: false, payments: false });
    expect((await items()).filter((i) => i.request.op === "store_invoice_void")).toHaveLength(1);
  });

  it("a void staff gave up isn't asked for again at the next read, and the invoice is still not payable", async () => {
    const admin = await seedStaff({ email: "admin@club.example", admin: true });
    stub.afterInvoiceMade = (i) => { Object.assign(i, { TotalAmt: 20, Balance: 20 }); stub.failNext = 9; };
    const id = await bought(k);
    stub.failNext = 0;
    const [, item] = await items();
    expect((await giveUp(item!.id, "Settled by hand.", { actor: { door: "staff", id: admin.id, label: admin.email }, ip: null, permission: "Roster.Family.ReadWrite" })).ok).toBe(true);
    for (let n = 0; n < 2; n++) await readBackOrders(new Date());
    expect(await items()).toHaveLength(2);
    expect(voids()).toHaveLength(0);
    expect(await payable(id)).toEqual({ page: false, payments: false });
    // Put right by the treasurer, it is the family's to pay again.
    Object.assign(invoiceOf(id), { TotalAmt: k.cents / 100, Balance: k.cents / 100 });
    await readBackOrders(new Date());
    expect((await payable(id)).page).toBe(true);
  });
});

describe("an order with neither a code nor shipping", () => {
  it("sends the very body and request ID it always did", async () => {
    const id = await bought(PLAIN), [item] = await items(), w = item!.request as Extract<StoreInvoiceWrite, { op: "store_invoice_create" }>;
    const line = { itemQboId: SHIRT, quantity: 2, unitCents: 1800, description: w.lines[0]!.description };
    expect(w).toEqual({ op: "store_invoice_create", orderId: id, customerQboId: w.customerQboId, lines: [line], billEmail: a.identity.email });
    // Written out as it was sent before either: every key, in its order, and nothing more.
    expect(creates().map((c) => c.body)).toEqual([`{"CustomerRef":{"value":"${w.customerQboId}"},"Line":[{"DetailType":"SalesItemLineDetail","Amount":36,"Description":${JSON.stringify(line.description)},`
      + `"SalesItemLineDetail":{"ItemRef":{"value":"${SHIRT}"},"Qty":2,"UnitPrice":18}}],"PrivateNote":"Boosters Rocket store order ${id}","AllowOnlineACHPayment":true,"AllowOnlineCreditCardPayment":true,`
      + `"EmailStatus":"NotSet","BillEmail":{"Address":"${a.identity.email}"}}`]);
    expect(creates()[0]!.query.get("requestid")).toBe(requestIdOf(item!.requestKey, "invoice.storeCreate", { customerQboId: w.customerQboId, lines: [line], orderId: id, billEmail: a.identity.email }));
  });

  it("is taken at whatever QuickBooks makes it, and never voided for its total", async () => {
    stub.afterInvoiceMade = (i) => { Object.assign(i, { TotalAmt: 50, Balance: 50, TxnTaxDetail: {} }); };
    const id = await bought(PLAIN);
    await readBackOrders(new Date());
    expect(await payable(id)).toEqual({ page: true, payments: true });
    expect(voids()).toHaveLength(0);
  });
});

it("an order's total that isn't its lines, less its discount, with its shipping, is never sent", async () => {
  const { beginStoreCheckout } = await import("@/plugins/quickbooks/store/writes");
  const id = await bought(HELD[2]!);
  await db.delete(writeQueue); await db.delete(qboStoreInvoice);
  for (const totalCents of [3899, 3600, 4400, 3100]) {
    await db.update(storeOrder).set({ providerRef: null, payUrl: null, totalCents }).where(eq(storeOrder.id, id)).catch(() => undefined);
    expect(await beginStoreCheckout({ reference: id } as never)).toMatchObject({ ok: false });
  }
  expect(creates()).toHaveLength(1);
  expect((await db.select().from(storeOption).where(eq(storeOption.id, shirt)))[0]).toMatchObject({ held: 2 });
});
