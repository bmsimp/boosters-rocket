import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asParent, asStaff, renderPage } from "../helpers/signed-in";

// The store's invoices are made and read in QuickBooks: here that is the stub, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, qboConnection, qboItem, qboStoreInvoice, role, roleAssignment, roleRule, storeOption, storeOrder, writeQueue } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { myBag } from "@/lib/store/my-store";
import { storeWhere } from "@/lib/store/where";
import { readBackOrders } from "@/lib/store/read-back";
import { runCleanup } from "@/lib/jobs/cleanup";
import { giveUp } from "@/plugins/quickbooks/writes/queue";
import { CLOSE_ORDER_COPY, stuckOrders } from "@/plugins/quickbooks/store/close";
import { cancelStuckOrderAction } from "@/plugins/quickbooks/store/order-actions";
import { addToBagAction, checkoutAction } from "@/app/(parent)/store/actions";
import StoreOrderPage from "@/app/(parent)/store/orders/[orderId]/page";
import StoreOrdersPage from "@/app/staff/(app)/store/orders/page";
import { accountingOff, resetDb, seedStaff } from "../helpers/db";
import { CHENOWETH, RIVERA, connectCompany } from "../helpers/money";
import { MONEY_REALM, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { seedStoreItem, seedStoreWhere } from "../helpers/store";

/**
 * Cancel this order on Store orders (issue #188), for an order paid through QuickBooks that can't close itself: its
 * invoice is gone from its customer there, or its create was given up. QuickBooks is asked first; the order is
 * cancelled and its stock given back only while it holds no invoice for it, and nothing is ever sent.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

type Staff = { id: string; name: string; email: string };
const CAP = "72";
const CANCELLED = { ok: true, message: "Cancelled. Its items are back in the store." };
const refused = (words: string) => ({ ok: false, errors: [words] });
let a: SeededParent, b: SeededParent, keeper: Staff, cap: { itemId: string; optionIds: string[] };

async function staffWith(email: string, ...patterns: string[]): Promise<Staff> {
  const s = await seedStaff({ email, name: email.split("@")[0] });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}

beforeEach(async () => {
  await resetDb();
  stub.reset();
  a = await seedSignedInParent(RIVERA);
  b = await seedSignedInParent(CHENOWETH);
  await connectCompany(stub);
  await seedStoreWhere("quickbooks");
  await db.insert(qboItem).values({ qboId: CAP, name: "Club cap", type: "Service", active: true, unitPriceCents: 1200, taxable: false, realmId: MONEY_REALM });
  cap = await seedStoreItem({ name: "Club cap", place: 1, source: "quickbooks", sourceId: CAP, options: [{ name: "One size", priceCents: 1200, stock: 10, sourceId: CAP }] });
  keeper = await staffWith("keeper@club.example", "Store.Orders.ReadWrite");
});

const orderOf = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
const rowOf = async (id: string) => (await db.select().from(qboStoreInvoice).where(eq(qboStoreInvoice.orderId, id)))[0]!;
const itemOf = async (id: string) => (await db.select().from(writeQueue).where(sql`${writeQueue.request}->>'orderId' = ${id}`))[0]!;
const stock = async () => { const [o] = await db.select().from(storeOption).where(eq(storeOption.id, cap.optionIds[0]!)); return [o!.stock, o!.held]; };
const cancels = () => db.select().from(auditLog).where(eq(auditLog.action, "store.order.cancelled"));
const posts = () => stub.apiCalls().filter((c) => c.method === "POST").length;
const invoiceOf = (id: string) => stub.invoices.find((i) => String(i.PrivateNote).includes(id))!;

/** Two caps for the family, checked out: the order's id. */
async function buy(p: SeededParent): Promise<string> {
  asParent(p.identity);
  expect((await addToBagAction(cap.itemId, [{ optionId: cap.optionIds[0]!, quantity: 2 }], "family")).ok).toBe(true);
  const r = await checkoutAction((await myBag(p.identity.familyId, await storeWhere())).stamp);
  if (!r.ok) throw new Error(r.errors.join(" "));
  return r.go.split("/").pop()!;
}
/** An order whose invoice was deleted in QuickBooks, as the store job reads it. */
async function missing(): Promise<{ id: string; invoice: Record<string, unknown> }> {
  const id = await buy(a), invoice = invoiceOf(id);
  stub.invoices = stub.invoices.filter((i) => i !== invoice);
  await readBackOrders(new Date());
  expect((await rowOf(id)).flag).toBe("missing");
  return { id, invoice };
}
/** An order whose create went, its answer lost, and was given up on Reconciliation `minutes` ago. */
async function givenUp(minutes = 10): Promise<string> {
  stub.loseInvoiceAnswer = true;
  const id = await buy(a);
  stub.loseInvoiceAnswer = false;
  const item = await itemOf(id);
  expect(item).toMatchObject({ state: "waiting", sent: true });
  expect((await giveUp(item.id, "Settled by hand.", { actor: { door: "staff", id: keeper.id, label: keeper.email }, ip: null, permission: "Roster.Family.ReadWrite" })).ok).toBe(true);
  await db.update(writeQueue).set({ finishedAt: new Date(Date.now() - minutes * 60_000) }).where(eq(writeQueue.id, item.id));
  return id;
}
/** The press is refused in these words, and the order, its stock and the audit log stay as they were. */
async function expectKept(id: string, words: string): Promise<void> {
  asStaff(keeper);
  const before = [await stock(), posts()];
  expect(await cancelStuckOrderAction(id)).toEqual(refused(words));
  expect((await orderOf(id)).state).toBe("waiting");
  expect([await stock(), posts()]).toEqual(before);
  expect(await cancels()).toHaveLength(0);
}

describe("an order whose invoice is gone from QuickBooks", () => {
  it("is cancelled with its stock given back, audited, and the family reads it cancelled; nothing is sent", async () => {
    const { id } = await missing();
    expect(await stock()).toEqual([10, 2]);
    const sent = posts();
    asStaff(keeper);
    expect(await cancelStuckOrderAction(id)).toEqual(CANCELLED);
    expect(await orderOf(id)).toMatchObject({ state: "cancelled", cancelledBy: keeper.id, paidAt: null });
    expect((await rowOf(id)).state).toBe("ended");
    expect(await stock()).toEqual([10, 0]);
    expect(posts()).toBe(sent);
    const rows = await cancels();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetId: id, actorId: keeper.id, permission: "Store.Orders.ReadWrite", before: { state: "waiting" }, after: { state: "cancelled", why: "by_staff", stuck: "invoice_missing" } });
    // Pressed again, from a page shown before: nothing more is given back.
    expect(await cancelStuckOrderAction(id)).toEqual(refused(CLOSE_ORDER_COPY.changed));
    expect(await stock()).toEqual([10, 0]);
    await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("cancelled");
    asParent(a.identity);
    const page = await renderPage(StoreOrderPage, { params: { orderId: id } });
    expect(page).toContain("This order was cancelled, and its items went back to the store.");
    expect(page).not.toContain("nothing was charged");
  });

  it("is kept when QuickBooks holds the invoice again, and is paid by it as any other", async () => {
    const { id, invoice } = await missing();
    stub.invoices.push(invoice);
    await expectKept(id, CLOSE_ORDER_COPY.stands);
    invoice.Balance = 5;
    await expectKept(id, CLOSE_ORDER_COPY.stands);
    invoice.Balance = 0;
    await expectKept(id, CLOSE_ORDER_COPY.stands);
    await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("paid");
    expect(await stock()).toEqual([8, 0]);
  });

  it("is cancelled when the invoice is there again but voided", async () => {
    const { id, invoice } = await missing();
    stub.invoices.push(Object.assign(invoice, { TotalAmt: 0, Balance: 0 }));
    asStaff(keeper);
    expect(await cancelStuckOrderAction(id)).toEqual(CANCELLED);
    expect((await orderOf(id)).state).toBe("cancelled");
    expect(await stock()).toEqual([10, 0]);
  });

  it("is kept when another invoice took the missing one's place, and is paid by that one", async () => {
    const { id, invoice } = await missing();
    const link = "https://connect.intuit.com/t/scs-v1-stub-replacement";
    const copy: Record<string, unknown> = { ...invoice, Id: "8801", InvoiceLink: link };
    stub.invoices.push(copy);
    await expectKept(id, CLOSE_ORDER_COPY.stands);
    expect(await rowOf(id)).toMatchObject({ state: "invoiced", invoiceQboId: "8801", flag: null, payUrl: link });
    expect((await orderOf(id)).payUrl).toBe(link);
    copy.Balance = 0;
    await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("paid");
  });

  it("is kept when anything of it changed while QuickBooks was being asked", async () => {
    const { id } = await missing();
    asStaff(keeper);
    const pressWhile = async (change: () => Promise<unknown>) => {
      const calls = stub.apiCalls().length;
      stub.queryDelayMs = 1500;
      const press = cancelStuckOrderAction(id);
      await vi.waitFor(() => expect(stub.apiCalls().length).toBeGreaterThan(calls), { timeout: 10_000, interval: 20 });
      await change();
      const r = await press;
      stub.queryDelayMs = 0;
      return r;
    };
    // The store job found the invoice again.
    expect(await pressWhile(() => db.update(qboStoreInvoice).set({ flag: null }).where(eq(qboStoreInvoice.orderId, id)))).toEqual(refused(CLOSE_ORDER_COPY.changed));
    await db.update(qboStoreInvoice).set({ flag: "missing" }).where(eq(qboStoreInvoice.orderId, id));
    // The order closed meanwhile.
    expect(await pressWhile(() => db.update(storeOrder).set({ state: "expired", closedAt: new Date() }).where(eq(storeOrder.id, id)))).toEqual(refused(CLOSE_ORDER_COPY.changed));
    expect(await stock()).toEqual([10, 2]);
    expect(await cancels()).toHaveLength(0);
  });

  it("is never offered for an invoice known to be on another customer", async () => {
    const id = await buy(a);
    await db.update(qboStoreInvoice).set({ flag: "other_customer" }).where(eq(qboStoreInvoice.orderId, id));
    const [invoice] = stub.invoices.splice(0, 1);
    await readBackOrders(new Date());
    expect((await rowOf(id)).flag).toBe("other_customer");
    await expectKept(id, CLOSE_ORDER_COPY.changed);
    // Moved to the family's own customer: an order as any other.
    stub.invoices.push(invoice!);
    await readBackOrders(new Date());
    expect((await rowOf(id)).flag).toBeNull();
  });

  it("is kept while QuickBooks can't be asked, or answers an invoice the portal can't read", async () => {
    const { id, invoice } = await missing();
    stub.failNext = 20;
    await expectKept(id, CLOSE_ORDER_COPY.unreadable);
    stub.failNext = 0;
    stub.invoices.push({ ...invoice, TotalAmt: "not an amount" });
    await expectKept(id, CLOSE_ORDER_COPY.unreadable);
    stub.invoices = [];
    // The connection ended, found out by this very read, and known from then on.
    await db.update(qboConnection).set({ accessExpiresAt: new Date(0) });
    stub.failToken = "invalid_grant";
    await expectKept(id, CLOSE_ORDER_COPY.unconnected);
    stub.failToken = null;
    await db.update(qboConnection).set({ lastError: "The connection to QuickBooks needs an Admin (invalid_grant)" });
    await expectKept(id, CLOSE_ORDER_COPY.unconnected);
  });
});

describe("an order whose invoice's create was given up", () => {
  it("is cancelled when QuickBooks never made the invoice", async () => {
    const id = await givenUp();
    stub.invoices = [];
    asStaff(keeper);
    expect(await cancelStuckOrderAction(id)).toEqual(CANCELLED);
    expect(await stock()).toEqual([10, 0]);
    expect((await cancels())[0]!.after).toMatchObject({ stuck: "create_given_up" });
  });

  it("is kept when QuickBooks made it after all, and carries on by that invoice", async () => {
    const id = await givenUp();
    await expectKept(id, CLOSE_ORDER_COPY.stands);
    expect(await rowOf(id)).toMatchObject({ state: "invoiced", invoiceQboId: invoiceOf(id).Id });
    expect((await orderOf(id)).payUrl).toMatch(/^https:\/\//);
    expect((await stuckOrders([id])).size).toBe(0);
    invoiceOf(id).Balance = 0;
    await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("paid");
  });

  it("still waits after the clean-up, 31 days on: the store job never closes it on a guess, and Cancel this order finds its invoice", async () => {
    const id = await givenUp(31 * 24 * 60);
    await db.update(storeOrder).set({ createdAt: new Date(Date.now() - 32 * 86_400_000) }).where(eq(storeOrder.id, id));
    expect((await runCleanup()).ok).toBe(true);
    const asked = stub.apiCalls().length;
    await readBackOrders(new Date());
    // The store job asks QuickBooks nothing for it.
    expect(stub.apiCalls().length).toBe(asked);
    expect((await orderOf(id)).state).toBe("waiting");
    expect((await rowOf(id)).state).toBe("stuck");
    expect(await stock()).toEqual([10, 2]);
    expect((await stuckOrders([id])).has(id)).toBe(true);
    await expectKept(id, CLOSE_ORDER_COPY.stands);
    expect(await rowOf(id)).toMatchObject({ state: "invoiced", invoiceQboId: invoiceOf(id).Id });
    invoiceOf(id).Balance = 0;
    await readBackOrders(new Date());
    expect((await orderOf(id)).state).toBe("paid");
  });

  it("is never closed by the store job with no create left on the queue: staff cancel it, or it carries on by the invoice found", async () => {
    const id = await givenUp();
    await db.update(storeOrder).set({ createdAt: new Date(Date.now() - 32 * 86_400_000) }).where(eq(storeOrder.id, id));
    await db.delete(writeQueue);
    const asked = stub.apiCalls().length;
    await readBackOrders(new Date());
    expect(stub.apiCalls().length).toBe(asked);
    expect((await orderOf(id)).state).toBe("waiting");
    expect(await stock()).toEqual([10, 2]);
    const invoice = invoiceOf(id);
    await expectKept(id, CLOSE_ORDER_COPY.stands);
    expect(await rowOf(id)).toMatchObject({ state: "invoiced", invoiceQboId: invoice.Id, flag: null });
    expect((await orderOf(id)).payUrl).toMatch(/^https:\/\//);
    // The same, with nothing in QuickBooks: the audit row claims no give-up it can't know of.
    await db.update(qboStoreInvoice).set({ state: "stuck", invoiceQboId: null, payUrl: null }).where(eq(qboStoreInvoice.orderId, id));
    stub.invoices = [];
    asStaff(keeper);
    expect(await cancelStuckOrderAction(id)).toEqual(CANCELLED);
    expect(await stock()).toEqual([10, 0]);
    expect((await cancels())[0]!.after).toMatchObject({ stuck: "create_unknown" });
  });

  it("is kept for a few minutes after the give-up, while a try may still be on its way", async () => {
    const id = await givenUp(1);
    stub.invoices = [];
    await expectKept(id, CLOSE_ORDER_COPY.tooSoon);
  });
});

describe("who and what the press is for", () => {
  it("refuses an order that can still close itself: one with its invoice, and one still on the queue", async () => {
    await expectKept(await buy(a), CLOSE_ORDER_COPY.changed);
    stub.loseInvoiceAnswer = true;
    const queued = await buy(b);
    stub.loseInvoiceAnswer = false;
    stub.invoices = [];
    await expectKept(queued, CLOSE_ORDER_COPY.changed);
  });

  it("refuses staff who may only see orders, what no page sends, and any press while QuickBooks is off", async () => {
    const { id } = await missing();
    asStaff(await staffWith("reader@club.example", "Store.Orders.Read"));
    await expect(cancelStuckOrderAction(id)).rejects.toBeInstanceOf(AccessDenied);
    asStaff(keeper);
    const notFromPage = refused("That didn't go through. Reload the page and try again.");
    expect(await cancelStuckOrderAction("not-an-id")).toEqual(notFromPage);
    expect(await cancelStuckOrderAction(42)).toEqual(notFromPage);
    expect(await cancelStuckOrderAction("57a0e000-0000-4000-8000-00000000dead")).toEqual(refused(CLOSE_ORDER_COPY.changed));
    await accountingOff();
    const calls = stub.apiCalls().length;
    await expect(cancelStuckOrderAction(id)).rejects.toBeInstanceOf(AccessDenied);
    expect(stub.apiCalls().length).toBe(calls);
    expect((await orderOf(id)).state).toBe("waiting");
  });

  it("is drawn on Store orders only on an order that can't close itself, for staff who may change orders", async () => {
    const ordinary = await buy(b);
    asStaff(keeper);
    expect(await renderPage(StoreOrdersPage, { searchParams: { show: "waiting" } })).not.toContain("Cancel this order");
    const { id } = await missing();
    expect([...(await stuckOrders([ordinary, id]))]).toEqual([id]);
    asStaff(keeper);
    const html = await renderPage(StoreOrdersPage, { searchParams: { show: "waiting" } });
    expect(html).toContain("Cancel this order");
    asStaff(await staffWith("reader2@club.example", "Store.Orders.Read"));
    expect(await renderPage(StoreOrdersPage, { searchParams: { show: "waiting" } })).not.toContain("Cancel this order");
  });
});
