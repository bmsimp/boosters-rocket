import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";

// The store's invoices are made, read and voided in QuickBooks: here that is the stub, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, familyMoney, qboItem, qboStoreInvoice, qboStoreItem, setting, storeOption, storeOrder, storeOrderAddress, writeQueue, type StoreInvoiceWrite } from "@/lib/db/schema";
import { applyOne } from "@/lib/store/apply";
import { checkoutBag } from "@/lib/store/bag";
import { myBag, myOrderAddress } from "@/lib/store/my-store";
import { readBackOrders } from "@/lib/store/read-back";
import { addressesCsv } from "@/lib/store/sending";
import { shippingSetting } from "@/lib/store/shipping";
import type { ShipAddress } from "@/lib/store/shipping-rules";
import { storeWhere } from "@/lib/store/where";
import { loadFamilyMoney } from "@/plugins/quickbooks/money/family-money";
import { requestIdOf } from "@/plugins/quickbooks/connection/request-id";
import { clearRosterOfOtherCompany } from "@/plugins/quickbooks/books/source";
import { itemUses } from "@/plugins/quickbooks/store/item-change";
import { BOOKS_KEY } from "@/plugins/quickbooks/store/discounts";
import { lookForStoreInvoice } from "@/plugins/quickbooks/store/writes";
import { loadOpenWrites, runWriteQueue } from "@/plugins/quickbooks/writes/queue";
import { checkOrderAction, checkoutAction } from "@/app/(parent)/store/actions";
import BagPage from "@/app/(parent)/store/bag/page";
import StoreOrderPage from "@/app/(parent)/store/orders/[orderId]/page";
import { saveShippingAction } from "@/app/staff/(app)/settings/store/actions";
import StoreSettingsPage from "@/app/staff/(app)/settings/store/page";
import { resetDb, seedStaff } from "../helpers/db";
import { CHENOWETH, RIVERA, connectCompany } from "../helpers/money";
import { MONEY_REALM, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { seedBagLine, seedShipping, seedStoreItem, seedStoreWhere } from "../helpers/store";

/**
 * Shipping a store order paid through QuickBooks, slice H4 (docs/superpowers/specs/2026-12-22-store-shipping-design.md):
 * staff choose the product shipping is billed as; the invoice has the bag's lines and then one for shipping, with where
 * it goes; a shipped order's invoice whose total isn't the order's is voided and never payable; and an order to pick up
 * is sent exactly as before. Family A never sees, or is billed for, B's.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const SHIRT = "71", COUNTED = "73", POSTAGE = "90";
const PRODUCT = { id: POSTAGE, scope: MONEY_REALM };
const TO: ShipAddress = { name: "Pat Parcel", line1: "12 Example Street", line2: "Flat 4", city: "Springfield", state: "IL", zip: "62701" };
let a: SeededParent, b: SeededParent, shirt: string;

beforeEach(async () => {
  await resetDb();
  stub.reset();
  a = await seedSignedInParent(RIVERA);
  b = await seedSignedInParent(CHENOWETH);
  await connectCompany(stub);
  await seedStoreWhere("quickbooks");
  const item = (qboId: string, name: string, type: string, o: { active?: boolean; realmId?: string } = {}) => ({ qboId, name, type, active: o.active ?? true, unitPriceCents: 1800, taxable: true, realmId: o.realmId ?? MONEY_REALM });
  await db.insert(qboItem).values([item(SHIRT, "Band T-shirt", "NonInventory"), item(COUNTED, "Counted mug", "Inventory"), item("74", "Spirit wear", "Category"), item("75", "Fan bundle", "Group"),
    item("76", "Old postage", "Service", { active: false }), item(POSTAGE, "Postage", "Service")]);
  stub.items = [SHIRT, POSTAGE].map((Id) => ({ Id, Name: `Item ${Id}`, Type: "Service", Active: true, Taxable: true, SyncToken: "0" }));
  await seedShipping({ on: true, flatCents: 800, heavyCents: 300, product: PRODUCT });
  shirt = (await seedStoreItem({ name: "Band T-shirt", source: "quickbooks", sourceId: SHIRT, ownSizes: true, ships: "yes", options: [{ name: "Youth M", priceCents: 1800, stock: 50, sourceId: null }] })).optionIds[0]!;
});

const posts = () => stub.apiCalls().filter((c) => c.method === "POST" && c.path.endsWith("/invoice"));
const createCalls = () => posts().filter((c) => c.query.get("operation") === null);
type Body = { Line: { Amount: number; Description: string; SalesItemLineDetail: Record<string, unknown> }[]; ShipAddr?: unknown; CustomerRef: { value: string } };
const creates = () => createCalls().map((c) => JSON.parse(c.body) as Body);
const voids = () => posts().filter((c) => c.query.get("operation") === "void");
const orderOf = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
const only = async () => (await db.select().from(storeOrder))[0]!;
const rowOf = async (id: string) => (await db.select().from(qboStoreInvoice).where(eq(qboStoreInvoice.orderId, id)))[0]!;
const invoiceOf = (id: string) => stub.invoices.find((i) => String(i.PrivateNote).includes(id))!;
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const who = (p: SeededParent) => ({ familyId: p.identity.familyId, parentId: p.identity.parentId, email: p.identity.email, ip: null });
const bagOf = async (p: SeededParent) => myBag(p.identity.familyId, await storeWhere());
const add = (p: SeededParent, quantity = 2) => seedBagLine({ familyId: p.identity.familyId, optionId: shirt, quantity, addedBy: p.identity.parentId });
const later = (ms: number) => new Date(Date.now() + ms);
const HOUR = 3_600_000, DAY = 24 * HOUR;
/** The accounts and preferences as the store last read them, saying whether the company charges sales tax. */
const readTax = (salesTax: boolean | null, realmId = MONEY_REALM) => db.insert(setting).values({ key: BOOKS_KEY, value: { realmId, readAt: new Date().toISOString(), accounts: [], tracksQuantity: null, salesTax } })
  .onConflictDoUpdate({ target: setting.key, set: { value: { realmId, readAt: new Date().toISOString(), accounts: [], tracksQuantity: null, salesTax } } });
/** Family `p` has two shirts shipped, $36.00 and $8.00 to ship; the order's id. */
async function ship(p: SeededParent, cents = 800): Promise<string> {
  await add(p);
  const r = await checkoutBag(who(p), (await bagOf(p)).stampToShip(cents), TO);
  if (!r.ok) throw new Error(r.errors.join(" "));
  return (await db.select().from(storeOrder).where(eq(storeOrder.familyId, p.identity.familyId)))[0]!.id;
}
const admin = async () => { const s = await seedStaff({ email: "admin@club.example", admin: true }); asStaff(s); return s; };
const settingsPage = async () => { const p = await pageOutcome(StoreSettingsPage); if (!("html" in p)) throw new Error("the page must render"); return p.html; };

describe("the product shipping is billed as", () => {
  it("is needed to turn shipping on, and is only ever an active service or uncounted product of this company", async () => {
    await db.delete(setting).where(eq(setting.key, "store.shipping"));
    await db.insert(qboItem).values({ qboId: "99", name: "Another club's postage", type: "Service", active: true, unitPriceCents: 1, taxable: false, realmId: "another" });
    await admin();
    const html = await settingsPage();
    expect(html).toContain("QuickBooks product");
    expect(html).toContain("Shipping is billed as this product. Its sales tax setting in QuickBooks applies.");
    for (const name of ["Postage", "Band T-shirt"]) expect(html).toContain(`>${name}</option>`);
    for (const name of ["Counted mug", "Spirit wear", "Fan bundle", "Old postage", "Another club"]) expect(html).not.toContain(name);
    for (const none of [undefined, null, ""]) expect(await saveShippingAction(true, "8", "3", none)).toEqual({ ok: false, field: "product", errors: ["Choose the QuickBooks product shipping is billed as."] });
    for (const bad of [COUNTED, "74", "75", "76", "99", "12345", "x'; --"]) expect(await saveShippingAction(true, "8", "3", bad), bad).toMatchObject({ ok: false, field: "product" });
    expect(await saveShippingAction(true, "8", "3", 90)).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect((await shippingSetting()).on).toBe(false);

    expect(await saveShippingAction(true, "8", "3", POSTAGE)).toMatchObject({ ok: true });
    expect(await shippingSetting()).toEqual({ on: true, flatCents: 800, heavyCents: 300, product: PRODUCT });
    expect(await saveShippingAction(true, "8", "3", SHIRT)).toMatchObject({ ok: true });
    const [first, second] = await audits("store.shipping.changed");
    expect(first).toMatchObject({ before: { on: false }, after: { on: true, product: "Postage", productId: POSTAGE } });
    expect(second).toMatchObject({ before: { product: "Postage", productId: POSTAGE }, after: { product: "Band T-shirt", productId: SHIRT } });
  });

  it("gone from the list: the bag offers no shipping, a checkout already open is refused with the bag kept, Store settings says why, and it can still be turned off", async () => {
    await add(a);
    const seen = (await bagOf(a)).stampToShip(800);
    asParent(a.identity);
    expect(await renderPage(BagPage)).toContain("Ship it");
    await db.update(qboItem).set({ active: false }).where(eq(qboItem.qboId, POSTAGE));
    expect(await renderPage(BagPage)).not.toContain("Ship it");
    expect(await checkoutBag(who(a), seen, TO)).toEqual({ ok: false, errors: ["This order can't be shipped now. You can still pick it up."] });
    expect((await bagOf(a)).lines).toHaveLength(1);
    expect(await db.select().from(storeOrder)).toEqual([]);
    expect(createCalls()).toHaveLength(0);
    await admin();
    expect(await settingsPage()).toContain("Postage can&#x27;t be billed any more. Choose another product.");
    expect(await saveShippingAction(true, "8", "3", POSTAGE)).toMatchObject({ ok: false, field: "product" });
    expect(await saveShippingAction(false, "8", "3", POSTAGE)).toMatchObject({ ok: true });
  });

  it("from a setting saved before there was one reads as none, and nothing ships", async () => {
    await seedShipping({ on: true, flatCents: 800, heavyCents: 300 });
    await add(a);
    expect(await checkoutBag(who(a), (await bagOf(a)).stampToShip(800), TO)).toMatchObject({ ok: false });
    expect(await shippingSetting()).toEqual({ on: true, flatCents: 800, heavyCents: 300 });
  });

  it("is named among what the product is used for, and forgotten, with shipping off, at a change of company", async () => {
    expect((await itemUses([POSTAGE, SHIRT])).get(POSTAGE)).toEqual(["shipping store orders"]);
    expect((await itemUses([SHIRT])).size).toBe(0);
    const id = await ship(a);
    await clearRosterOfOtherCompany("another-company", { actor: { door: "system", id: null, label: "test" }, ip: null });
    expect(await shippingSetting()).toEqual({ on: false, flatCents: 800, heavyCents: 300 });
    expect((await audits("store.shipping.changed"))[0]).toMatchObject({ before: { on: true, product: "Postage", productId: POSTAGE }, after: { on: false } });
    await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("expired");
    expect(await db.select().from(storeOrderAddress)).toEqual([]);
  });
});

describe("a shipped order's invoice", () => {
  it("has the bag's lines, then shipping, and where it goes, and says nothing of tax or the parcel's name", async () => {
    const id = await ship(a);
    expect(createCalls()).toHaveLength(1);
    const body = creates()[0]!;
    expect(body.Line.map((l) => [l.SalesItemLineDetail, l.Amount])).toEqual([[{ ItemRef: { value: SHIRT }, Qty: 2, UnitPrice: 18 }, 36], [{ ItemRef: { value: POSTAGE }, Qty: 1, UnitPrice: 8 }, 8]]);
    expect(body.Line[0]!.Description).toContain("Band T-shirt");
    expect(body.Line[1]!.Description).toBe("Shipping");
    expect(body.ShipAddr).toEqual({ Line1: "12 Example Street", Line2: "Flat 4", City: "Springfield", CountrySubDivisionCode: "IL", PostalCode: "62701", Country: "USA" });
    expect(body.CustomerRef.value).toBe(RIVERA.family.qboId);
    for (const no of ["TaxCodeRef", "TxnTaxDetail", "ShipFromAddr", TO.name]) expect(createCalls()[0]!.body).not.toContain(no);
    expect(await orderOf(id)).toMatchObject({ state: "waiting", totalCents: 4400, shipCents: 800, payUrl: expect.stringMatching(/^https:/) });
    const [queued] = await db.select().from(writeQueue);
    expect((queued!.request as { shipTo?: unknown }).shipTo).toBe(true);
    // The address is with the order alone: in no queued write, audit row or invoice row.
    const elsewhere = JSON.stringify([await db.select().from(writeQueue), await db.select().from(auditLog), await db.select().from(qboStoreInvoice)]);
    for (const part of [TO.name, TO.line1, TO.line2, TO.city, TO.zip]) expect(elsewhere).not.toContain(part);
  });

  it("of an order to pick up is what it was before shipping: the same body, and the same request ID", async () => {
    await add(a);
    expect((await checkoutBag(who(a), (await bagOf(a)).stamp)).ok).toBe(true);
    const body = creates()[0]!;
    expect(Object.keys(body)).toEqual(["CustomerRef", "Line", "PrivateNote", "AllowOnlineACHPayment", "AllowOnlineCreditCardPayment", "EmailStatus", "BillEmail"]);
    expect(body.Line).toHaveLength(1);
    const [item] = await db.select().from(writeQueue);
    const w = item!.request as Extract<StoreInvoiceWrite, { op: "store_invoice_create" }>;
    expect(Object.keys(w).sort()).toEqual(["billEmail", "customerQboId", "lines", "op", "orderId"]);
    expect(createCalls()[0]!.query.get("requestid")).toBe(requestIdOf(item!.requestKey, "invoice.storeCreate", { customerQboId: w.customerQboId, lines: w.lines, orderId: w.orderId, billEmail: w.billEmail }));
  });

  it("carries no address when QuickBooks was last read to charge no sales tax, and does when that was another company's word", async () => {
    await readTax(false);
    await admin();
    expect(await settingsPage()).not.toContain("QuickBooks keeps it");
    await ship(a);
    expect(creates()[0]!.ShipAddr).toBeUndefined();
    expect(creates()[0]!.Line).toHaveLength(2);
    await readTax(false, "another-company");
    expect(await settingsPage()).toContain("Each shipped order&#x27;s address goes on its invoice, and QuickBooks keeps it.");
    await ship(b);
    expect(creates()[1]!.ShipAddr).toBeDefined();
  });

  it("with shipping at $0.00 has no line for it, and still says where it goes", async () => {
    await seedShipping({ on: true, flatCents: 0, heavyCents: 0, product: PRODUCT });
    const id = await ship(a, 0);
    expect(creates()[0]!.Line).toHaveLength(1);
    expect(creates()[0]!.ShipAddr).toBeDefined();
    expect(await rowOf(id)).toMatchObject({ state: "invoiced" });
  });

  it("carries a full bag, 30 lines, and shipping", async () => {
    const { optionIds } = await seedStoreItem({ name: "Patch", source: "quickbooks", sourceId: SHIRT + "0", ownSizes: true, ships: "yes", options: Array.from({ length: 30 }, (_, i) => ({ name: `Size ${i}`, priceCents: 100, stock: 5, sourceId: null })) });
    await db.insert(qboItem).values({ qboId: `${SHIRT}0`, name: "Patch", type: "Service", active: true, unitPriceCents: 100, taxable: false, realmId: MONEY_REALM });
    stub.items.push({ Id: `${SHIRT}0`, Name: "Patch", Active: true, Type: "Service" });
    for (const optionId of optionIds) await seedBagLine({ familyId: a.identity.familyId, optionId, quantity: 1, addedBy: a.identity.parentId });
    expect((await checkoutBag(who(a), (await bagOf(a)).stampToShip(800), TO)).ok).toBe(true);
    expect(creates()[0]!.Line).toHaveLength(31);
    expect((await only()).payUrl).not.toBeNull();
  });

  it("ships from the portal's own store too, paid through QuickBooks", async () => {
    await seedStoreWhere("portal");
    const own = await seedStoreItem({ name: "Portal scarf", ships: "yes", options: [{ name: "One size", priceCents: 1500, stock: 5 }] });
    await db.insert(qboStoreItem).values({ itemId: own.itemId, itemQboId: SHIRT, realmId: MONEY_REALM });
    await seedBagLine({ familyId: a.identity.familyId, optionId: own.optionIds[0]!, quantity: 1, addedBy: a.identity.parentId });
    expect((await checkoutBag(who(a), (await bagOf(a)).stampToShip(800), TO)).ok).toBe(true);
    expect(creates()[0]!.Line.map((l) => l.Amount)).toEqual([15, 8]);
  });

  it("is one for two presses at once, each family's on its own customer, and B reads nothing of A's", async () => {
    await add(a);
    const stamp = (await bagOf(a)).stampToShip(800);
    const both = await Promise.all([checkoutBag(who(a), stamp, TO), checkoutBag(who(a), stamp, TO)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await db.select().from(storeOrder)).toHaveLength(1);
    expect(createCalls()).toHaveLength(1);
    const aOrder = (await only()).id;
    await ship(b);
    expect(creates().map((x) => x.CustomerRef.value)).toEqual([RIVERA.family.qboId, CHENOWETH.family.qboId]);
    // B, with A's order in every field.
    asParent(b.identity);
    const before = await orderOf(aOrder);
    const calls = stub.apiCalls().length;
    await checkOrderAction(aOrder);
    expect(stub.apiCalls().length).toBe(calls);
    expect((await checkoutAction(stamp, { ...TO, orderId: aOrder })).ok).toBe(false);
    expect(await pageOutcome(StoreOrderPage, { params: { orderId: aOrder } })).not.toHaveProperty("html");
    expect(await myOrderAddress(b.identity.familyId, aOrder)).toBeNull();
    expect(await orderOf(aOrder)).toEqual(before);
  });

  it("is offered to no family without a QuickBooks link: it pays at the booster table", async () => {
    const { accountingLink } = await import("@/lib/db/schema");
    await db.delete(accountingLink);
    await add(a);
    expect(await checkoutBag(who(a), (await bagOf(a)).stampToShip(800), TO)).toMatchObject({ ok: false });
    expect(createCalls()).toHaveLength(0);
  });
});

describe("what a shipped order's invoice comes to", () => {
  it("is the order's before tax: tax by where it goes makes it neither short nor wrong, and it is to ship once paid in full", async () => {
    stub.salesTax = { company: "TX", rates: { IL: 0.1, TX: 0.05 } };
    const id = await ship(a);
    expect(invoiceOf(id)).toMatchObject({ TotalAmt: 48.4, TxnTaxDetail: { TotalTax: 4.4 } });
    expect((await orderOf(id)).payUrl).not.toBeNull();
    invoiceOf(id).Balance = 8; // short by the shipping
    await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("waiting");
    expect((await addressesCsv()).join()).not.toContain(TO.line1);
    invoiceOf(id).Balance = 0;
    await readBackOrders(new Date());
    expect(await orderOf(id)).toMatchObject({ state: "paid", takenCents: 4840 });
    expect((await addressesCsv()).join()).toContain(TO.line1);
    expect(voids()).toHaveLength(0);
    // With no ship-to, QuickBooks goes by the company's own address.
    await readTax(false);
    expect(invoiceOf(await ship(b)).TxnTaxDetail).toEqual({ TotalTax: 2.2 });
  });

  it("with no tax detail at all is an invoice with no tax", async () => {
    stub.afterInvoiceMade = (i) => { delete i.TxnTaxDetail; };
    expect((await orderOf(await ship(a))).payUrl).not.toBeNull();
  });

  it.each([
    ["without its shipping line", (i: Record<string, unknown>) => { i.TotalAmt = 36; i.Balance = 36; }],
    ["with its shipping hidden by tax", (i: Record<string, unknown>) => { i.TxnTaxDetail = { TotalTax: 8 }; }],
    ["with a tax that can't be read", (i: Record<string, unknown>) => { i.TxnTaxDetail = {}; }],
  ])("made %s, it is voided at once, the bag comes back, and no Pay link is ever kept", async (_why, change) => {
    stub.afterInvoiceMade = change;
    await add(a);
    const r = await checkoutBag(who(a), (await bagOf(a)).stampToShip(800), TO);
    expect(r.ok).toBe(false);
    expect(voids()).toHaveLength(1);
    const order = await only();
    expect(order).toMatchObject({ state: "cancelled", payUrl: null });
    expect(await rowOf(order.id)).toMatchObject({ state: "voided", payUrl: null });
    expect((await bagOf(a)).lines).toHaveLength(1);
    expect(await db.select().from(storeOrderAddress)).toEqual([]);
    expect((await db.select().from(storeOption).where(eq(storeOption.id, shirt)))[0]).toMatchObject({ stock: 50, held: 0 });
    const [wrong] = await audits("quickbooks.store_invoice.wrong_total");
    expect(wrong!.after).toMatchObject({ orderCents: 4400, invoiceQboId: expect.any(String), totalCents: expect.any(Number) });
    expect(JSON.stringify([wrong!.before, wrong!.after])).not.toMatch(/Parcel|Example Street|Springfield|62701|@/);
    expect((await audits("quickbooks.store_invoice.voided"))[0]!.after).toMatchObject({ why: "wrong_total" });
  });

  it("wrong, with its void not through yet: the order waits with no Pay link, the worker voids it, and then it closes", async () => {
    stub.afterInvoiceMade = (i) => { i.TotalAmt = 36; i.Balance = 36; stub.failNext = 9; };
    const id = await ship(a);
    expect(await orderOf(id)).toMatchObject({ state: "waiting", payUrl: null });
    expect(await rowOf(id)).toMatchObject({ state: "being_voided", payUrl: null });
    expect((await loadOpenWrites()).map((w) => w.words)).toEqual([expect.stringContaining("as its total isn't the order's")]);
    stub.failNext = 0;
    asParent(a.identity);
    const page = async () => ((await pageOutcome(StoreOrderPage, { params: { orderId: id } })) as { html: string }).html;
    expect(await page()).toContain("Please don&#x27;t pay it. If you already have, ask the club.");
    expect(await page()).not.toContain("making your invoice");
    // Payments reads the invoice with QuickBooks' own link on it, and offers no way to pay it.
    expect(stub.invoices.find((i) => String(i.PrivateNote).includes(id))!.InvoiceLink).toBeTruthy();
    const shown = (await loadFamilyMoney(a.identity.familyId)).figures!.open.find((i) => i.totalCents === 3600)!;
    expect(shown).toMatchObject({ balanceCents: 3600, payLink: null });
    asParent(a.identity);
    expect((await checkOrderAction(id)).ok).toBe(true);
    expect((await orderOf(id)).payUrl).toBeNull();
    await runWriteQueue(later(HOUR));
    expect(await rowOf(id)).toMatchObject({ state: "voided" });
    await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("expired");
    expect(await db.select().from(writeQueue).where(eq(writeQueue.state, "waiting"))).toEqual([]);
  });

  it("wrong for a tax that couldn't be read, then read right with its void on its way: no Pay link comes back", async () => {
    stub.afterInvoiceMade = (i) => { i.TxnTaxDetail = {}; stub.failNext = 9; };
    const id = await ship(a);
    expect(await rowOf(id)).toMatchObject({ state: "being_voided", payUrl: null });
    stub.failNext = 0;
    invoiceOf(id).TxnTaxDetail = { TotalTax: 0 };
    await readBackOrders(new Date());
    expect((await orderOf(id)).payUrl).toBeNull();
    expect((await rowOf(id)).payUrl).toBeNull();
    expect((await loadFamilyMoney(a.identity.familyId)).figures!.open.find((i) => i.totalCents === 4400)).toMatchObject({ payLink: null });
  });

  it("made with its answer lost, Payments offers no way to pay it until the portal has checked it", async () => {
    stub.loseInvoiceAnswer = true;
    const id = await ship(a);
    stub.loseInvoiceAnswer = false;
    expect(await rowOf(id)).toMatchObject({ state: "being_invoiced", invoiceQboId: null });
    const onPayments = async () => (await loadFamilyMoney(a.identity.familyId)).figures!.open.find((i) => i.totalCents === 4400);
    expect(await onPayments()).toMatchObject({ payLink: null });
    asParent(a.identity);
    expect(JSON.stringify(await pageOutcome(StoreOrderPage, { params: { orderId: id } }))).toContain("making your invoice"); // not known to be wrong
    await runWriteQueue(later(HOUR));
    expect(await rowOf(id)).toMatchObject({ state: "invoiced" });
    expect((await onPayments())!.payLink).not.toBeNull();
  });

  it("part paid while right, then wrong: its Pay link goes, once, and the treasurer has it", async () => {
    const id = await ship(a);
    Object.assign(invoiceOf(id), { Balance: 34 });
    await readBackOrders(new Date());
    expect(await rowOf(id)).toMatchObject({ flag: "part_paid", payUrl: expect.any(String) });
    Object.assign(invoiceOf(id), { TotalAmt: 36, Balance: 26 });
    for (let i = 0; i < 3; i++) await readBackOrders(new Date());
    expect(await rowOf(id)).toMatchObject({ state: "invoiced", flag: "part_paid", payUrl: null });
    expect((await orderOf(id)).payUrl).toBeNull();
    expect(await audits("quickbooks.store_invoice.wrong_total")).toHaveLength(1);
    expect(voids()).toHaveLength(0);
    asParent(a.identity);
    expect(JSON.stringify(await pageOutcome(StoreOrderPage, { params: { orderId: id } }))).toContain("t pay it. If you already have, ask the club.");
  });

  it("right, part paid, with no link from QuickBooks: its family isn't told it is wrong", async () => {
    stub.quirks.invoiceLinkHost = null;
    const id = await ship(a);
    Object.assign(invoiceOf(id), { Balance: 34 });
    await readBackOrders(new Date());
    expect(await rowOf(id)).toMatchObject({ flag: "part_paid", payUrl: null });
    asParent(a.identity);
    expect(JSON.stringify(await pageOutcome(StoreOrderPage, { params: { orderId: id } }))).not.toContain("t pay it");
  });

  it("wrong and paid meanwhile: kept for the treasurer, never voided, never read as paid until its total is right", async () => {
    const id = await ship(a);
    Object.assign(invoiceOf(id), { TotalAmt: 36, Balance: 0 });
    await db.update(familyMoney).set({ staleAt: null });
    for (let i = 0; i < 3; i++) await readBackOrders(new Date());
    expect(voids()).toHaveLength(0);
    expect(await rowOf(id)).toMatchObject({ state: "invoiced", flag: "wrong_total", payUrl: null });
    expect(await orderOf(id)).toMatchObject({ state: "waiting", payUrl: null });
    expect(await audits("quickbooks.store_invoice.wrong_total")).toHaveLength(1);
    expect(await audits("store.order.paid_short")).toHaveLength(0);
    expect((await addressesCsv()).join()).not.toContain(TO.line1);
    invoiceOf(id).TotalAmt = 44;
    await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("paid");
  });

  it("wrong at a later read: its Pay link goes, it is voided, and the order closes with its stock back", async () => {
    const id = await ship(a);
    expect((await orderOf(id)).payUrl).not.toBeNull();
    Object.assign(invoiceOf(id), { TotalAmt: 40, Balance: 40 });
    asParent(a.identity);
    await checkOrderAction(id);
    expect(voids()).toHaveLength(1);
    expect(await orderOf(id)).toMatchObject({ state: "expired" });
    expect(await rowOf(id)).toMatchObject({ state: "voided", payUrl: null });
    expect((await db.select().from(storeOption).where(eq(storeOption.id, shirt)))[0]).toMatchObject({ held: 0 });
  });

  it("isn't checked for an order to pick up, which is as it was", async () => {
    stub.afterInvoiceMade = (i) => { i.TotalAmt = 50; i.Balance = 50; i.TxnTaxDetail = {}; };
    await add(a);
    expect((await checkoutBag(who(a), (await bagOf(a)).stamp)).ok).toBe(true);
    expect((await only()).payUrl).not.toBeNull();
    expect(voids()).toHaveLength(0);
  });
});

describe("a shipped order's create that didn't finish", () => {
  it("is found by its note after a lost answer, and never made twice", async () => {
    stub.loseInvoiceAnswer = true;
    const id = await ship(a);
    expect((await orderOf(id)).payUrl).toBeNull();
    stub.loseInvoiceAnswer = false;
    await runWriteQueue(later(HOUR));
    expect(createCalls()).toHaveLength(1);
    expect(await rowOf(id)).toMatchObject({ state: "invoiced" });
    expect((await orderOf(id)).payUrl).not.toBeNull();
  });

  it("that never arrived is sent again exactly as it was, whatever is read or chosen meanwhile", async () => {
    stub.loseInvoiceAnswer = true;
    await ship(a);
    stub.loseInvoiceAnswer = false;
    stub.invoices = [];
    await readTax(false);
    await seedShipping({ on: true, flatCents: 100, heavyCents: 0, product: { id: SHIRT, scope: MONEY_REALM } });
    await runWriteQueue(later(HOUR));
    const [first, second] = createCalls();
    expect(second!.body).toBe(first!.body);
    expect(second!.query.get("requestid")).toBe(first!.query.get("requestid"));
    expect(stub.invoices).toHaveLength(1);
  });

  it("found with the wrong total is voided, with no Pay link", async () => {
    stub.loseInvoiceAnswer = true;
    stub.afterInvoiceMade = (i) => { i.TotalAmt = 36; i.Balance = 36; };
    const id = await ship(a);
    stub.loseInvoiceAnswer = false;
    await runWriteQueue(later(HOUR));
    expect(voids()).toHaveLength(1);
    expect(await rowOf(id)).toMatchObject({ state: "voided", payUrl: null });
    expect((await orderOf(id)).payUrl).toBeNull();
  });

  it("found with the wrong total once its create has left the queue is voided too, and never the order's to pay", async () => {
    stub.loseInvoiceAnswer = true;
    stub.afterInvoiceMade = (i) => { i.TotalAmt = 36; i.Balance = 36; };
    const id = await ship(a);
    stub.loseInvoiceAnswer = false;
    await db.delete(writeQueue);
    await db.update(qboStoreInvoice).set({ state: "stuck" }).where(eq(qboStoreInvoice.orderId, id));
    expect(await rowOf(id)).toMatchObject({ invoiceQboId: null });
    expect(await lookForStoreInvoice(id, { door: "system", id: null, label: "test" })).toBe("stands");
    expect(voids()).toHaveLength(1);
    expect(await rowOf(id)).toMatchObject({ state: "voided", payUrl: null });
    expect((await orderOf(id)).payUrl).toBeNull();
    expect(await audits("quickbooks.store_invoice.wrong_total")).toHaveLength(1);
  });

  it("of an order closed since, its address gone, makes nothing; one QuickBooks has already is voided", async () => {
    stub.loseInvoiceAnswer = true;
    const first = await ship(a), second = await ship(b);
    stub.loseInvoiceAnswer = false;
    stub.invoices = stub.invoices.filter((i) => !String(i.PrivateNote).includes(first)); // A's never arrived
    for (const id of [first, second]) await applyOne(id, { state: "expired", paidCents: null }, new Date());
    expect(await db.select().from(storeOrderAddress)).toEqual([]);
    await runWriteQueue(later(HOUR));
    expect(createCalls()).toHaveLength(2);
    expect(await rowOf(first)).toMatchObject({ state: "refused" });
    expect(await rowOf(second)).toMatchObject({ state: "voided" });
    expect(invoiceOf(second).TotalAmt).toBe(0);
  });

  it("refused by QuickBooks closes the order, gives the bag back and removes the address", async () => {
    stub.items = stub.items.filter((i) => i.Id !== POSTAGE); // the product isn't there any more
    await add(a);
    expect((await checkoutBag(who(a), (await bagOf(a)).stampToShip(800), TO)).ok).toBe(false);
    expect((await only()).state).toBe("cancelled");
    expect((await bagOf(a)).lines).toHaveLength(1);
    expect(await db.select().from(storeOrderAddress)).toEqual([]);
  });

  it("made and left unpaid for 7 days is voided as any other", async () => {
    const id = await ship(a);
    await db.update(familyMoney).set({ staleAt: null });
    await readBackOrders(later(8 * DAY));
    expect(voids()).toHaveLength(1);
    expect((await orderOf(id)).state).toBe("expired");
    expect((await audits("quickbooks.store_invoice.voided"))[0]!.after).toMatchObject({ why: "not_paid_in_time" });
    expect(await db.select().from(storeOrderAddress)).toEqual([]);
  });
});
