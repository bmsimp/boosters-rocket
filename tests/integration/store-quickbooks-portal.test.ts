import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";

// The store's invoices are made, read and voided in QuickBooks: here that is the stub, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { and, asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accountingLink, auditLog, qboConnection, qboItem, qboStoreInvoice, qboStoreItem, storeOption, storeOrder, writeQueue } from "@/lib/db/schema";
import { myBag, myOrder } from "@/lib/store/my-store";
import { storeWhere } from "@/lib/store/where";
import { saveItem } from "@/lib/store/catalog";
import { readBackOrders } from "@/lib/store/read-back";
import { runWriteQueue } from "@/plugins/quickbooks/writes/queue";
import { clearRosterOfOtherCompany } from "@/plugins/quickbooks/books/source";
import { canTurnOff } from "@/plugins/quickbooks/turn-off";
import { addToBagAction, checkOrderAction, checkoutAction } from "@/app/(parent)/store/actions";
import StoreOrderPage from "@/app/(parent)/store/orders/[orderId]/page";
import BagPage from "@/app/(parent)/store/bag/page";
import StoreItemsPage from "@/app/staff/(app)/store/items/page";
import { accountingOff, resetDb } from "../helpers/db";
import { CHENOWETH, RIVERA, connectCompany } from "../helpers/money";
import { MONEY_REALM, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { seedStoreItem, seedStoreWhere } from "../helpers/store";
import { recordOfCustomer } from "../helpers/app-records";
import { staffWith } from "../helpers/roster-writes";

/**
 * The portal's own store paid through QuickBooks, slice P3 (docs/superpowers/specs/2026-11-29-store-plugin-design.md):
 * checkout makes one invoice on the family's own customer, a line per bag line with each item's product, through the
 * write queue; the family's order page shows its Pay online link; the order reads paid when QuickBooks shows the
 * invoice paid; unpaid after 7 days the invoice is voided and the stock given back. A family with no link, an item with
 * no product, or QuickBooks off: pay at the booster table. Family A never sees, checks or bills B's order.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const SHIRT_PRODUCT = "71", CAP_PRODUCT = "72";
let a: SeededParent, b: SeededParent, shirt: { itemId: string; optionIds: string[] }, cap: { itemId: string; optionIds: string[] };

beforeEach(async () => {
  await resetDb();
  stub.reset();
  a = await seedSignedInParent(RIVERA);
  b = await seedSignedInParent(CHENOWETH);
  await connectCompany(stub);
  await seedStoreWhere("portal");
  await db.insert(qboItem).values([
    { qboId: SHIRT_PRODUCT, name: "Spirit wear sales", type: "Service", active: true, realmId: MONEY_REALM },
    { qboId: CAP_PRODUCT, name: "Fundraiser sales", type: "Service", active: true, realmId: MONEY_REALM },
  ]);
  shirt = await seedStoreItem({ name: "Band T-shirt", place: 1, options: [{ name: "Youth M", priceCents: 1800, stock: 5 }, { name: "Adult L", priceCents: 2000 }] });
  cap = await seedStoreItem({ name: "Club cap", place: 2, options: [{ name: "One size", priceCents: 1200, stock: 10 }] });
  await db.insert(qboStoreItem).values([{ itemId: shirt.itemId, itemQboId: SHIRT_PRODUCT, realmId: MONEY_REALM }, { itemId: cap.itemId, itemQboId: CAP_PRODUCT, realmId: MONEY_REALM }]);
});

const invoicePosts = () => stub.apiCalls().filter((c) => c.method === "POST" && c.path.endsWith("/invoice"));
const creates = () => invoicePosts().filter((c) => c.query.get("operation") === null).map((c) => JSON.parse(c.body) as Record<string, unknown>);
const voids = () => invoicePosts().filter((c) => c.query.get("operation") === "void");
const orderOf = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
const invoiceRow = async (id: string) => (await db.select().from(qboStoreInvoice).where(eq(qboStoreInvoice.orderId, id)))[0];
const option = async (id: string) => (await db.select().from(storeOption).where(eq(storeOption.id, id)))[0]!;
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const later = (days: number) => new Date(Date.now() + days * 86_400_000);

/** Family `p` puts two shirts for its first student and a cap for the family in its bag. */
async function fill(p: SeededParent): Promise<void> {
  asParent(p.identity);
  const student = String(await recordOfCustomer(p.spec.students[0]!.qboId, "student"));
  expect((await addToBagAction(shirt.itemId, [{ optionId: shirt.optionIds[0]!, quantity: 2 }], student)).ok).toBe(true);
  expect((await addToBagAction(cap.itemId, [{ optionId: cap.optionIds[0]!, quantity: 1 }], "family")).ok).toBe(true);
}
/** Family `p` fills its bag (unless it is filled already) and checks out. */
async function buy(p: SeededParent, o: { filled?: boolean } = {}): Promise<{ ok: boolean; go?: string; errors?: string[]; orderId?: string }> {
  if (!o.filled) await fill(p);
  asParent(p.identity);
  const r = await checkoutAction((await myBag(p.identity.familyId, await storeWhere())).stamp);
  return r.ok ? { ok: true, go: r.go, orderId: r.go.split("/").pop() } : { ok: false, errors: r.errors };
}

describe("checking out the portal's store through QuickBooks", () => {
  it("makes one invoice on the family's own customer, a line per bag line with its product, billed to the guardian, and emails nothing", async () => {
    await fill(a);
    const bag = await renderPage(BagPage);
    expect(bag).toContain("Pay $48.00 online");
    expect(bag).toContain("We&#x27;ll make an invoice from the club for you to pay.");
    const r = await buy(a, { filled: true });
    expect(r.ok).toBe(true);
    expect(r.go).toBe(`/store/orders/${r.orderId}`);
    const sent = creates();
    expect(sent).toHaveLength(1);
    const body = sent[0]!;
    expect(body.CustomerRef).toEqual({ value: RIVERA.family.qboId });
    expect(body.BillEmail).toEqual({ Address: RIVERA.parent.email });
    expect(body.EmailStatus).toBe("NotSet");
    expect(body.AllowOnlineACHPayment).toBe(true);
    expect(body.AllowOnlineCreditCardPayment).toBe(true);
    expect(body.PrivateNote).toBe(`Boosters Rocket store order ${r.orderId}`);
    const lines = body.Line as { Amount: number; Description: string; SalesItemLineDetail: { ItemRef: { value: string }; Qty: number; UnitPrice: number } }[];
    expect(lines.map((l) => [l.SalesItemLineDetail.ItemRef.value, l.SalesItemLineDetail.Qty, l.SalesItemLineDetail.UnitPrice, l.Amount])).toEqual([[SHIRT_PRODUCT, 2, 18, 36], [CAP_PRODUCT, 1, 12, 12]]);
    expect(lines[0]!.Description).toBe("Band T-shirt, Youth M, for Rafferty");
    expect(lines[1]!.Description).toBe("Club cap, One size, for The family");
    // Nothing of the other family, and no family name, goes to QuickBooks.
    // The order's own id is left out: it is random, so it can hold any four digits by chance.
    const said = JSON.stringify(body).replaceAll(r.orderId!, "");
    expect(said).not.toContain(CHENOWETH.family.qboId);
    expect(said).not.toContain(RIVERA.family.name);

    const order = await orderOf(r.orderId!);
    expect(order).toMatchObject({ state: "waiting", payPlugin: "quickbooks", providerRef: r.orderId, totalCents: 4800, familyId: a.identity.familyId });
    expect(order.payUrl).toMatch(/^https:\/\/connect\.intuit\.com\/t\/scs-v1-stub-/);
    expect(await invoiceRow(r.orderId!)).toMatchObject({ state: "invoiced", customerQboId: RIVERA.family.qboId, familyId: a.identity.familyId, realmId: MONEY_REALM });
    expect((await option(shirt.optionIds[0]!))).toMatchObject({ stock: 5, held: 2 });
    const [queued] = await db.select().from(writeQueue);
    expect(queued).toMatchObject({ state: "done", familyId: a.identity.familyId, realmId: MONEY_REALM });
    expect((await audits("quickbooks.store_invoice.asked"))).toHaveLength(1);
    expect((await audits("quickbooks.store_invoice.made"))).toHaveLength(1);
    // The bill-to address is in no audit row.
    expect(JSON.stringify(await db.select({ after: auditLog.after }).from(auditLog).where(eq(auditLog.action, "quickbooks.store_invoice.asked")))).not.toContain(RIVERA.parent.email);

    // The order's own page is the Pay online step, with the invoice's link as its button.
    const page = await renderPage(StoreOrderPage, { params: { orderId: r.orderId! } });
    expect(page).toContain("Pay $48.00 online");
    expect(page).toContain(order.payUrl!.replaceAll("&", "&amp;"));
    expect(page).toContain("Check again");
  });

  it("reads the order paid once QuickBooks shows the invoice paid, by Check again and by the store job, taking the pieces out of stock", async () => {
    const r = await buy(a);
    const inv = stub.invoices.find((i) => String(i.PrivateNote).includes(r.orderId!))!;
    // Part paid: still waiting.
    inv.Balance = 10;
    asParent(a.identity);
    expect((await checkOrderAction(r.orderId!)).ok).toBe(true);
    expect((await orderOf(r.orderId!)).state).toBe("waiting");
    expect((await invoiceRow(r.orderId!))?.flag).toBe("part_paid");
    inv.Balance = 0;
    await readBackOrders(new Date());
    expect((await orderOf(r.orderId!)).state).toBe("paid");
    expect(await option(shirt.optionIds[0]!)).toMatchObject({ stock: 3, held: 0 });
    expect(await renderPage(StoreOrderPage, { params: { orderId: r.orderId! } })).toContain("Thank you. Your order is paid.");
    expect(await audits("store.order.paid")).toHaveLength(1);
    // A paid one is not read from QuickBooks again.
    const before = stub.apiCalls().length;
    await readBackOrders(new Date());
    expect(stub.apiCalls().length).toBe(before);
  });

  it("voids an invoice left unpaid for 7 days, through the queue, and gives the stock back; a part-paid one is never voided", async () => {
    const r = await buy(a);
    await readBackOrders(later(2));
    expect(voids()).toHaveLength(0);
    expect((await orderOf(r.orderId!)).state).toBe("waiting");
    await readBackOrders(later(8));
    expect(voids()).toHaveLength(1);
    expect(await invoiceRow(r.orderId!)).toMatchObject({ state: "voided" });
    expect((await orderOf(r.orderId!)).state).toBe("expired");
    expect(await option(shirt.optionIds[0]!)).toMatchObject({ stock: 5, held: 0 });
    expect(await audits("quickbooks.store_invoice.voided")).toHaveLength(1);

    const second = await buy(b);
    stub.invoices.find((i) => String(i.PrivateNote).includes(second.orderId!))!.Balance = 20;
    await readBackOrders(later(8));
    expect(voids()).toHaveLength(1);
    expect((await orderOf(second.orderId!)).state).toBe("waiting");
  });

  it("never reads an invoice lowered below the order's total as paid, however often it is read", async () => {
    const r = await buy(a);
    Object.assign(stub.invoices.find((i) => String(i.PrivateNote).includes(r.orderId!))!, { TotalAmt: 30, Balance: 0 });
    await readBackOrders(new Date());
    await readBackOrders(new Date());
    expect((await orderOf(r.orderId!)).state).toBe("waiting");
    expect((await audits("store.order.paid_short")).length).toBeGreaterThanOrEqual(2);
  });

  it("tries no void while only an Admin can mend the connection, and voids once it is mended", async () => {
    const r = await buy(a);
    await db.update(qboConnection).set({ lastError: "The connection to QuickBooks needs an Admin (invalid_grant)" });
    await readBackOrders(later(8));
    expect(voids()).toHaveLength(0);
    expect(await invoiceRow(r.orderId!)).toMatchObject({ state: "invoiced", flag: null });
    await db.update(qboConnection).set({ lastError: null });
    await readBackOrders(later(8));
    expect(voids()).toHaveLength(1);
    expect((await orderOf(r.orderId!)).state).toBe("expired");
  });

  it("finds an invoice whose answer was lost before sending it again, and shows its link once found", async () => {
    stub.loseInvoiceAnswer = true;
    const r = await buy(a);
    expect(r.ok).toBe(true);
    expect((await orderOf(r.orderId!)).payUrl).toBeNull();
    expect(await renderPage(StoreOrderPage, { params: { orderId: r.orderId! } })).toContain("Making your invoice");
    stub.loseInvoiceAnswer = false;
    await db.update(writeQueue).set({ nextTryAt: new Date() });
    await runWriteQueue(new Date());
    expect(creates()).toHaveLength(1);
    expect(await invoiceRow(r.orderId!)).toMatchObject({ state: "invoiced" });
    expect((await orderOf(r.orderId!)).payUrl).toMatch(/^https:\/\//);
  });

  it("gives the bag back, with nothing billed, when QuickBooks refuses the invoice", async () => {
    stub.invoiceFault = "6000";
    const r = await buy(a);
    expect(r.ok).toBe(false);
    expect(r.errors!.join(" ")).toContain("Nothing was charged; your bag is as it was.");
    expect((await myBag(a.identity.familyId, await storeWhere())).pieces).toBe(3);
    expect(await option(shirt.optionIds[0]!)).toMatchObject({ held: 0 });
  });
});

describe("paying at the booster table instead", () => {
  it("for a family with no link to QuickBooks, an item with no product, and with QuickBooks off, sending nothing", async () => {
    await db.delete(accountingLink).where(and(eq(accountingLink.familyId, a.identity.familyId)));
    asParent(a.identity);
    const r = await buy(a);
    expect(await orderOf(r.orderId!)).toMatchObject({ state: "table", payPlugin: null });

    await db.delete(qboStoreItem).where(eq(qboStoreItem.itemId, cap.itemId));
    await fill(b);
    expect(await renderPage(BagPage)).toContain("Order now, pay at the booster table");
    const r2 = await buy(b, { filled: true });
    expect(await orderOf(r2.orderId!)).toMatchObject({ state: "table", payPlugin: null });

    await db.insert(qboStoreItem).values({ itemId: cap.itemId, itemQboId: CAP_PRODUCT, realmId: MONEY_REALM });
    await accountingOff();
    await db.update(storeOption).set({ stock: 20 }).where(eq(storeOption.id, shirt.optionIds[0]!));
    const r3 = await buy(b);
    expect(await orderOf(r3.orderId!)).toMatchObject({ state: "table", payPlugin: null });
    expect(invoicePosts()).toHaveLength(0);
  });
});

describe("privacy", () => {
  it("never lets family B see, check or change family A's order, and bills each family its own customer", async () => {
    const ra = await buy(a);
    const rb = await buy(b);
    expect(creates().map((c) => (c.CustomerRef as { value: string }).value)).toEqual([RIVERA.family.qboId, CHENOWETH.family.qboId]);
    expect(creates()[1]!.BillEmail).toEqual({ Address: CHENOWETH.parent.email });
    asParent(b.identity);
    expect(await myOrder(b.identity.familyId, ra.orderId!)).toBeNull();
    expect("notFound" in (await pageOutcome(StoreOrderPage, { params: { orderId: ra.orderId! } }))).toBe(true);
    stub.invoices.find((i) => String(i.PrivateNote).includes(ra.orderId!))!.Balance = 0;
    const calls = stub.apiCalls().length;
    await checkOrderAction(ra.orderId!);
    expect(stub.apiCalls().length).toBe(calls);
    expect((await orderOf(ra.orderId!)).state).toBe("waiting");
    // B's own page shows B's invoice link, never A's.
    const page = await renderPage(StoreOrderPage, { params: { orderId: rb.orderId! } });
    expect(page).toContain((await orderOf(rb.orderId!)).payUrl!);
    expect(page).not.toContain((await orderOf(ra.orderId!)).payUrl!);
  });

  it("keeps QuickBooks' text as text: an invoice link that isn't https is never kept or drawn", async () => {
    stub.quirks.invoiceLinkHost = "evil.example/\"><script>";
    const r = await buy(a);
    const order = await orderOf(r.orderId!);
    expect(order.payUrl === null || order.payUrl.startsWith("https://")).toBe(true);
    expect(await renderPage(StoreOrderPage, { params: { orderId: r.orderId! } })).not.toContain("<script>");
  });
});

describe("the item's QuickBooks product, a change of company, and turning QuickBooks off", () => {
  it("is saved with the item, audited, refused when it isn't in the list, and drawn on Store items", async () => {
    const keeper = await staffWith("keeper@club.example", ["Store.Items.ReadWrite"]);
    const op = { actor: { door: "staff" as const, id: keeper.id, label: keeper.email }, ip: null, permission: "Store.Items.ReadWrite" };
    const input = { name: "Club scarf", description: "", photo: null, sizes: [{ id: null, name: "One size", price: "10", stock: "", stockWas: null }] };
    const made = await saveItem(null, { ...input, product: SHIRT_PRODUCT }, keeper.id, op);
    expect(made.ok).toBe(true);
    const itemId = (made as { itemId: string }).itemId;
    expect((await db.select().from(qboStoreItem).where(eq(qboStoreItem.itemId, itemId)))[0]).toMatchObject({ itemQboId: SHIRT_PRODUCT, realmId: MONEY_REALM });
    expect((await audits("store.item.saved")).at(-1)!.after).toMatchObject({ product: SHIRT_PRODUCT });
    const refused = await saveItem(itemId, { ...input, name: "Renamed", product: "999" }, keeper.id, op);
    expect(refused.ok).toBe(false);
    expect((await db.select().from(qboStoreItem).where(eq(qboStoreItem.itemId, itemId)))[0]?.itemQboId).toBe(SHIRT_PRODUCT);
    const cleared = await saveItem(itemId, { ...input, product: null }, keeper.id, op);
    expect(cleared.ok).toBe(true);
    expect(await db.select().from(qboStoreItem).where(eq(qboStoreItem.itemId, itemId))).toEqual([]);

    asStaff(keeper);
    const html = await renderPage(StoreItemsPage, { searchParams: { "change-item": shirt.itemId } });
    expect(html).toContain("QuickBooks product");
    expect(html).toContain("Spirit wear sales");
  });

  it("ends every live store invoice of the earlier company, clears the products, and the orders close unpaid", async () => {
    const r = await buy(a);
    await clearRosterOfOtherCompany("9130000000000999", { actor: { door: "system", id: null, label: "test" }, ip: null });
    expect(await invoiceRow(r.orderId!)).toMatchObject({ state: "ended" });
    expect(await db.select().from(qboStoreItem)).toEqual([]);
    expect(await audits("quickbooks.store_invoices.ended")).toHaveLength(1);
  });

  it("is refused while a store order waits to be paid through QuickBooks", async () => {
    await buy(a);
    expect((await canTurnOff()).map((x) => x.key)).toContain("store");
  });
});
