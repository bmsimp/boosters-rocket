import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asParent, asStaff, renderPage, type Page } from "../helpers/signed-in";

// A bill's invoice is made in QuickBooks: here that is the stub, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accountingLink, auditLog, qboBill, qboBillCheck, requirement, requirementProgress, seasonStep, writeQueue } from "@/lib/db/schema";
import { rosterTagOf } from "@/lib/seasons/roster-lock";
import { deleteSeason, removeRequirement, removeStep } from "@/lib/seasons/setup";
import { clubToday } from "@/lib/settings/club";
import { giveUpBillAction, tryBillAgainAction } from "@/plugins/quickbooks/bills/actions";
import { checkWho } from "@/plugins/quickbooks/bills/check";
import { billThem } from "@/plugins/quickbooks/bills/press";
import { billsView } from "@/plugins/quickbooks/bills/view";
import { beginSwitchConnect, completeConnect, disconnect } from "@/plugins/quickbooks/connection/connection";
import { ROSTER_LOCK } from "@/plugins/quickbooks/books/shape";
import { chooseItem, PRODUCT_BILLED } from "@/plugins/quickbooks/money/items";
import { loadFamilyMoney } from "@/plugins/quickbooks/money/family-money";
import { canTurnOff } from "@/plugins/quickbooks/turn-off";
import { BILL_GIVEN_UP, BILL_NEEDS_BILLING, giveUp, runWriteQueue, TRY_AGAIN_BUSY, tryAgainNow } from "@/plugins/quickbooks/writes/queue";
import ReconciliationPage from "@/app/staff/(app)/reconciliation/page";
import ProgressPage from "@/app/staff/(app)/seasons/progress/[requirementId]/page";
import SeasonPage from "@/app/(parent)/season/page";
import { resetDb, seedStaff } from "../helpers/db";
import { recordOfCustomer, subjectColumns, syncAppRecords } from "../helpers/app-records";
import { billsOf, checkOf, DUES_ITEM, FAR_OFF, invoiceFor, invoicesSent, OTHER_ITEM, seedBill, seedBillItem, seedPayment, seedProducts } from "../helpers/bills";
import { connectCompany, invoiceQueries, moneyRow, RIVERA } from "../helpers/money";
import { MONEY_REALM, seedFamilyMoney, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { addToCache, fam, moveInCache } from "../helpers/roster-cache";
import { seedQueued, staffWith } from "../helpers/roster-writes";

/**
 * What becomes of a bill once it is asked for (the billing spec, slice B2, issue #468): the write queue makes one
 * invoice a bill, whatever is lost on the way, and what the rest of the portal does around one. Who may be billed is in
 * bills.test.ts.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const R = RIVERA.family.qboId;
let staff: Awaited<ReturnType<typeof seedStaff>>, p: SeededParent, riverquill: string, payment: string;
const op = () => ({ actor: { door: "staff" as const, id: staff.id, label: staff.email }, staffUserId: staff.id, ip: "203.0.113.9", permission: "Finance.Invoices.ReadWrite" });
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action));
const wake = (now = new Date()) => runWriteQueue(now);
const theItem = async () => (await db.select().from(writeQueue))[0]!;
const theBill = async () => (await billsOf(payment))[0]!;
/** Makes a waiting item's next try due now. */
const due = () => db.update(writeQueue).set({ nextTryAt: new Date() }).where(eq(writeQueue.state, "waiting"));
const sent = () => invoicesSent(stub.apiCalls());
async function ask(ids: string[] = [riverquill], id = payment) {
  expect(await checkWho(id, { amount: "150.00", dueOn: FAR_OFF, countFrom: "2025-07-01" }, { ...op(), maySetCountFrom: true })).toEqual({ ok: true });
  expect(await billThem(id, (await checkOf(id, staff.id))!.id, ids, op())).toMatchObject({ ok: true });
}

beforeEach(async () => {
  await resetDb();
  stub.reset();
  p = await seedSignedInParent(RIVERA);
  await connectCompany(stub);
  await seedProducts();
  staff = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
  riverquill = String(await recordOfCustomer(R, "family"));
  payment = await seedPayment();
});

describe("making a bill's invoice", () => {
  it("sends one line of the product, both dates, the bill's note, bank payment only and nothing to email, and marks the family's figures stale", async () => {
    await seedFamilyMoney({ ...RIVERA });
    await ask();
    expect(await wake()).toMatchObject({ ran: true, ok: true });
    const b = await theBill();
    expect(sent()).toEqual([{
      CustomerRef: { value: R }, Line: [{ DetailType: "SalesItemLineDetail", Amount: 150, SalesItemLineDetail: { ItemRef: { value: DUES_ITEM }, Qty: 1, UnitPrice: 150 } }],
      TxnDate: await clubToday(), DueDate: FAR_OFF, PrivateNote: `Boosters Rocket bill ${b.id}`, AllowOnlineACHPayment: true, AllowOnlineCreditCardPayment: false, EmailStatus: "NotSet", BillEmail: { Address: RIVERA.parent.email },
    }]);
    expect(stub.invoices[0]).toMatchObject({ DueDate: FAR_OFF });
    expect(b).toMatchObject({ state: "made", invoiceQboId: "5001", invoiceNumber: "5001", invoiceSyncToken: "0", lastCode: null });
    expect(await theItem()).toMatchObject({ state: "done", resultQboId: "5001" });
    const [made] = await audits("bill.made");
    expect(made!.after).toMatchObject({ state: "made", invoiceQboId: "5001", totalCents: 15_000, how: "sent" });
    expect(JSON.stringify(made)).not.toContain("@family");
    // Stale: read again the next time anyone looks.
    expect((await moneyRow(R))!.staleAt).not.toBeNull();
    expect((await billsView(payment, staff.id))!.rows[0]!.now.words).toBe("Invoice 5001 for $150.00");
    await wake();
    expect(sent()).toHaveLength(1);
  });

  it("makes one invoice when the answer is lost: it looks for the bill's note before it sends anything again", async () => {
    await ask();
    stub.loseInvoiceAnswer = true;
    await wake();
    expect(await theItem()).toMatchObject({ state: "waiting", sent: true, tries: 1 });
    expect((await theBill()).state).toBe("being_made");
    stub.loseInvoiceAnswer = false;
    // The look itself failing sends nothing.
    stub.oddInvoiceAnswer = { body: { odd: true } };
    await due(); await wake();
    expect(sent()).toHaveLength(1);
    expect(await theItem()).toMatchObject({ state: "waiting", sent: true, tries: 2 });
    stub.oddInvoiceAnswer = null;
    await due(); await wake();
    expect(sent()).toHaveLength(1);
    expect(stub.invoices).toHaveLength(1);
    expect(await theBill()).toMatchObject({ state: "made", invoiceQboId: "5001" });
    expect((await audits("bill.made"))[0]!.after).toMatchObject({ how: "found" });
  });

  it("makes one invoice when the worker stopped after the mark, whether or not the request had gone", async () => {
    await ask();
    await db.update(writeQueue).set({ sent: true });
    const reads = invoiceQueries(stub).length;
    await due(); await wake();
    expect(invoiceQueries(stub).length).toBeGreaterThan(reads);
    expect(stub.invoices).toHaveLength(1);
    expect((await theBill()).state).toBe("made");
    // And where the invoice was there already.
    await db.delete(writeQueue); await db.delete(qboBill);
    const b = await seedBill({ requirementId: payment, familyQboId: R, state: "being_made" });
    await seedBillItem(b, { sent: true });
    stub.invoices = [invoiceFor("7007", R, { PrivateNote: `Boosters Rocket bill ${b.id}` })];
    await wake();
    expect(sent()).toHaveLength(1);
    expect(await theBill()).toMatchObject({ state: "made", invoiceQboId: "7007" });
  });

  it("makes one invoice for a family two people bill at once", async () => {
    const second = await seedStaff({ email: "second@club.org", admin: true }), as = { ...op(), staffUserId: second.id };
    const terms = { amount: "150.00", dueOn: FAR_OFF, countFrom: "2025-07-01" };
    await checkWho(payment, terms, { ...op(), maySetCountFrom: true }); await checkWho(payment, terms, { ...as, maySetCountFrom: true });
    await Promise.all([billThem(payment, (await checkOf(payment, staff.id))!.id, [riverquill], op()), billThem(payment, (await checkOf(payment, second.id))!.id, [riverquill], as)]);
    await Promise.all([wake(), wake()]);
    expect(sent()).toHaveLength(1);
    expect(stub.invoices).toHaveLength(1);
    expect(await billsOf(payment)).toHaveLength(1);
  });

  it("records the invoice on a bill given up while it was being sent", async () => {
    await ask();
    const item = await theItem();
    let gaveUp: unknown = null;
    stub.onApiRequest = async (c) => { if (c.method === "POST" && c.path.endsWith("/invoice")) gaveUp = await giveUp(item.id, "Billed by hand", { ...op(), mayBill: true }); };
    await wake();
    expect(gaveUp).toMatchObject({ ok: true });
    expect(await theBill()).toMatchObject({ state: "made", invoiceQboId: "5001", lastCode: null });
    expect(stub.invoices).toHaveLength(1);
  });

  it("looks for an invoice made by hand before it sends one that waited over an hour, and sends none if that look fails", async () => {
    await ask();
    await db.update(qboBill).set({ createdAt: new Date(Date.now() - 2 * 3_600_000) });
    stub.oddInvoiceAnswer = { body: { odd: true } };
    await wake();
    expect(sent()).toEqual([]);
    expect(await theItem()).toMatchObject({ state: "waiting", sent: false });
    stub.oddInvoiceAnswer = null;
    stub.invoices = [invoiceFor("9001", R)];
    await due(); await wake();
    expect(sent()).toEqual([]);
    expect(await theBill()).toMatchObject({ state: "refused", lastCode: "invoiced_since" });
  });

  it("looks at the family's invoices too for a student who waited over an hour, unless staff ticked them knowing of one", async () => {
    const id = await seedPayment({ appliesTo: "student" }), theirs = String(await recordOfCustomer(RIVERA.students[0]!.qboId, "student"));
    const late = () => db.update(qboBill).set({ createdAt: new Date(Date.now() - 2 * 3_600_000) });
    await ask([theirs], id); await late();
    stub.invoices = [invoiceFor("9001", R)];
    await wake();
    expect(sent()).toEqual([]);
    expect((await billsOf(id))[0]).toMatchObject({ state: "refused", lastCode: "invoiced_since" });
    // Checked again, the family's invoice is seen, and staff tick them all the same.
    await ask([theirs], id); await late();
    await wake();
    expect(sent()).toHaveLength(1);
  });

  it("answers Try again now in words while the roster is being read, and holds up no other kind of change", async () => {
    await ask();
    const item = await theItem(), rename = await seedQueued({ op: "rename", role: "parent", qboId: RIVERA.parent.qboId, syncToken: "0", name: "New", was: "Old" }, { state: "stuck", nextTryAt: null });
    let release!: () => void, held!: () => void;
    const holding = new Promise<void>((r) => { held = r; }), until = new Promise<void>((r) => { release = r; });
    const read = db.transaction(async (tx) => { await tx.execute(sql`select pg_advisory_xact_lock(${ROSTER_LOCK})`); held(); await until; });
    await holding;
    expect(await tryAgainNow(rename.id, { ...op(), mayBill: true })).toMatchObject({ ok: true });
    expect(await tryAgainNow(item.id, { ...op(), mayBill: true })).toEqual({ ok: false, errors: [TRY_AGAIN_BUSY] });
    release(); await read;
    expect(await tryAgainNow(item.id, { ...op(), mayBill: true })).toMatchObject({ ok: true });
  }, 30_000);

  it("sends none whose due date has passed, and waits when QuickBooks asks it to slow down, whatever comes with the answer", async () => {
    await ask();
    stub.rateLimitNext = 1;
    await wake();
    expect(await theItem()).toMatchObject({ state: "waiting", lastCode: "http_429" });
    expect((await theBill()).state).toBe("being_made");
    stub.rateLimitNext = 0;
    await db.update(qboBill).set({ dueOn: "2026-01-02" });
    await due(); await wake();
    expect(sent().length).toBeLessThanOrEqual(1); // the one turned away
    expect(stub.invoices).toEqual([]);
    expect(await theBill()).toMatchObject({ state: "refused", lastCode: "due_past" });
  });

  it("carries the address that is theirs when it goes, not one of a guardian removed since", async () => {
    await ask();
    const [item] = await db.select().from(writeQueue);
    await db.update(writeQueue).set({ request: { ...item!.request, billEmail: "removed@example.com" } as never });
    await wake();
    expect(JSON.stringify(sent())).not.toContain("removed@example.com");
    expect(sent()).toHaveLength(1);
  });

  it("says so when QuickBooks made the invoice for another amount", async () => {
    await ask();
    const b = await theBill();
    await db.update(writeQueue).set({ sent: true });
    stub.invoices = [invoiceFor("7007", R, { dollars: 162, balance: 162, PrivateNote: `Boosters Rocket bill ${b.id}` })];
    await due(); await wake();
    expect(await theBill()).toMatchObject({ state: "made", lastCode: "other_total" });
    expect((await billsView(payment, staff.id))!.rows.find((r) => r.id === riverquill)!.note).toContain("a different amount");
  });

  it("makes one invoice from Try again now, pressed on a stuck one whose first try got through", async () => {
    const b = await seedBill({ requirementId: payment, familyQboId: R, state: "stuck" });
    const item = await seedBillItem(b, { state: "stuck", sent: true, tries: 8, code: "timeout" });
    stub.invoices = [invoiceFor("7007", R, { PrivateNote: `Boosters Rocket bill ${b.id}` })];
    asStaff(staff);
    expect(await tryBillAgainAction(item.id)).toMatchObject({ ok: true });
    expect((await theBill()).state).toBe("being_made");
    await due(); await wake();
    expect(sent()).toEqual([]);
    expect(await theBill()).toMatchObject({ state: "made", invoiceQboId: "7007" });
  });

  it("marks only the row QuickBooks refuses and makes the others, and waits with every one while QuickBooks is down", async () => {
    await addToCache([fam("20001", "Ashgrove Family"), fam("20002", "Birchall Family")]);
    await syncAppRecords();
    const [ash, birch] = [String(await recordOfCustomer("20001", "family")), String(await recordOfCustomer("20002", "family"))];
    await ask([riverquill, ash, birch]);
    stub.dropApi = true;
    await wake();
    expect((await billsOf(payment)).map((b) => b.state)).toEqual(["being_made", "being_made", "being_made"]);
    expect((await db.select().from(writeQueue)).every((i) => i.state === "waiting")).toBe(true);
    stub.dropApi = false;
    stub.onApiRequest = (c) => { if (c.method === "POST" && c.path.endsWith("/invoice")) stub.invoiceFault = c.body.includes('"value":"20001"') ? "2500" : null; };
    await due(); await wake();
    const by = Object.fromEntries((await billsOf(payment)).map((b) => [b.customerQboId, b]));
    expect(by["20001"]).toMatchObject({ state: "refused", lastCode: "fault_2500", invoiceQboId: null });
    expect(by[R]!.state).toBe("made");
    expect(by["20002"]!.state).toBe("made");
    const rows = Object.fromEntries((await billsView(payment, staff.id))!.rows.map((r) => [r.id, r]));
    expect(rows[ash]).toMatchObject({ now: { words: "Couldn't be made" }, note: "The customer or the product is inactive in QuickBooks. Check who to bill again to bill them." });
    expect(await audits("bill.refused")).toHaveLength(1);
  });

  it("sends nothing for a bill that no longer fits when its turn comes, and its row says why", async () => {
    const student = RIVERA.students[0]!.qboId, perStudent = await seedPayment({ title: "Uniform fee", appliesTo: "student", position: 11 });
    await addToCache([fam("20001", "Ashgrove Family")]);
    await syncAppRecords();
    const row = async (id: string, who: string) => (await billsView(id, staff.id))!.rows.find((r) => r.id === who)!;
    // Waived since it was asked for.
    await ask();
    await db.insert(requirementProgress).values({ requirementId: payment, ...(await subjectColumns(R, "family")), waivedAt: new Date(), waivedReason: "hardship" });
    await wake();
    expect(await theBill()).toMatchObject({ state: "refused", lastCode: "waived" });
    // Unlinked since.
    await db.delete(requirementProgress); await db.delete(writeQueue); await db.delete(qboBill);
    await ask();
    const linked = await db.select().from(accountingLink).where(eq(accountingLink.customerId, R));
    await db.delete(accountingLink).where(eq(accountingLink.customerId, R));
    await wake();
    expect(await theBill()).toMatchObject({ state: "refused", lastCode: "unlinked" });
    await db.insert(accountingLink).values(linked);
    // The student in another family since: the row stands beside the family it was asked for.
    const studentId = String(await recordOfCustomer(student, "student"));
    await ask([studentId], perStudent);
    await moveInCache([student], "20001");
    await syncAppRecords();
    await due(); await wake();
    expect((await billsOf(perStudent))[0]).toMatchObject({ state: "refused", lastCode: "moved" });
    expect(await row(perStudent, studentId)).toMatchObject({ now: { words: "Couldn't be made" }, note: expect.stringContaining("The student had moved to another family.") });
    expect(sent()).toEqual([]);
  });

  it("lets every other change go first, on both ways through a wake", async () => {
    const many = Array.from({ length: 11 }, (_, i) => String(20_001 + i));
    await addToCache(many.map((id) => fam(id, `Family ${id}`)));
    await syncAppRecords();
    const rename = (name: string, o: { sent?: boolean } = {}) => seedQueued({ op: "rename", role: "parent", qboId: RIVERA.parent.qboId, syncToken: "0", name, was: RIVERA.parent.name }, { tries: o.sent ? 1 : 0, sent: o.sent });
    const order = () => stub.apiCalls().filter((c) => c.method === "POST").map((c) => c.path.split("/").pop());
    stub.customers = [{ Id: RIVERA.parent.qboId, DisplayName: RIVERA.parent.name, SyncToken: "0", Active: true, ParentRef: { value: R } }];
    await ask(await Promise.all(many.map(async (id) => String(await recordOfCustomer(id, "family")))));
    await rename("Rosalind First");
    await wake();
    expect(order()[0]).toBe("customer");
    expect(order().filter((x) => x === "invoice")).toHaveLength(9);
    // With an item waiting on a roster read that fails, the wake looks for its items a second time: the rename still goes first.
    stub.calls.length = 0;
    await db.delete(writeQueue); await db.delete(qboBill); stub.invoices = [];
    await ask(await Promise.all(many.map(async (id) => String(await recordOfCustomer(id, "family")))));
    stub.oddRosterAnswer = { customers: { odd: true } };
    await rename("Rosalind Waiting", { sent: true });
    await rename("Rosalind Second");
    await wake();
    expect(order()[0]).toBe("customer");
    expect(order().filter((x) => x === "invoice")).toHaveLength(9);
  });
});

describe("a bill that is stuck", () => {
  const stuck = async () => { const b = await seedBill({ requirementId: payment, familyQboId: R, state: "stuck" }); return { b, item: await seedBillItem(b, { state: "stuck", sent: true, tries: 8, code: "timeout" }) }; };

  it("shows on Reconciliation with its presses for who may bill families, and says who can for anyone else", async () => {
    const { item } = await stuck();
    asStaff(await staffWith("treasurer@club.org", ["Roster.Read", "Finance.Balance.Read", "Finance.Invoices.ReadWrite"]));
    const mine = await renderPage(ReconciliationPage as Page);
    expect(mine).toContain("for a payment");
    expect(mine).toContain("$150.00");
    expect(mine).toContain("Try again now");
    expect(mine).not.toContain(BILL_NEEDS_BILLING.replace("'", "&#x27;"));
    const registrar = await staffWith("registrar@club.org", ["Roster.Read", "Roster.Family.ReadWrite"]);
    asStaff(registrar);
    await seedQueued({ op: "rename", role: "parent", qboId: RIVERA.parent.qboId, syncToken: "0", name: "New", was: "Old" }, { state: "stuck", nextTryAt: null });
    const registrars = await renderPage(ReconciliationPage as Page);
    expect(registrars).toContain(BILL_NEEDS_BILLING.replace("'", "&#x27;"));
    expect(registrars.match(/>Settle this change/g)).toHaveLength(2); // the bill's row has the menu too, its entries gray
    // The library refuses them too, whatever page sent the press.
    const theirs = { actor: { door: "staff" as const, id: registrar.id, label: registrar.email }, ip: null, permission: "Roster.Family.ReadWrite" };
    expect(await tryAgainNow(item.id, theirs)).toEqual({ ok: false, errors: [BILL_NEEDS_BILLING] });
    expect(await giveUp(item.id, "no", theirs)).toEqual({ ok: false, errors: [BILL_NEEDS_BILLING] });
    expect((await theBill()).state).toBe("stuck");
  });

  it("gives a treasurer's press nothing but bills", async () => {
    const other = await seedQueued({ op: "rename", role: "parent", qboId: RIVERA.parent.qboId, syncToken: "0", name: "New", was: "Old" }, { state: "stuck", nextTryAt: null });
    asStaff(staff);
    expect(await tryBillAgainAction(other.id)).toMatchObject({ ok: false });
    expect(await giveUpBillAction(other.id, "")).toMatchObject({ ok: false });
    expect((await db.select().from(writeQueue).where(eq(writeQueue.id, other.id)))[0]!.state).toBe("stuck");
  });

  it("isn't live for good once given up: the family can be billed after the next check", async () => {
    const { item } = await stuck();
    asStaff(staff);
    expect(await giveUpBillAction(item.id, "made by hand")).toEqual({ ok: true, message: BILL_GIVEN_UP });
    expect(await theBill()).toMatchObject({ state: "refused", lastCode: "given_up" });
    expect(await audits("bill.given_up")).toHaveLength(1);
    await db.update(qboBill).set({ updatedAt: new Date(Date.now() - 120_000) });
    await ask();
    expect((await billsOf(payment)).map((x) => x.state).sort()).toEqual(["being_made", "refused"]);
  });

  it("is stuck, with its bill, after the queue's last try", async () => {
    await ask();
    await db.update(writeQueue).set({ tries: 7 });
    stub.dropApi = true;
    await wake();
    expect(await theItem()).toMatchObject({ state: "stuck", tries: 8 });
    expect((await theBill()).state).toBe("stuck");
    expect(await audits("bill.stuck")).toHaveLength(1);
  });
});

describe("around a bill", () => {
  it("keeps the payment's product while a bill stands, and lets it change once none does", async () => {
    const b = await seedBill({ requirementId: payment, familyQboId: R });
    const change = () => chooseItem(payment, rosterTagOf(MONEY_REALM), { itemQboId: OTHER_ITEM }, op());
    expect(await change()).toEqual({ ok: false, errors: [PRODUCT_BILLED] });
    await db.update(qboBill).set({ state: "voided" }).where(eq(qboBill.id, b.id));
    expect(await change()).toMatchObject({ ok: true });
    expect((await db.select().from(requirement).where(eq(requirement.id, payment)))[0]!.itemQboId).toBe(OTHER_ITEM);
  });

  it("refuses to remove a billed payment, its step or its season, in words", async () => {
    await seedBill({ requirementId: payment, familyQboId: R, state: "voided", invoiceQboId: "6001" });
    const [r] = await db.select().from(requirement).where(eq(requirement.id, payment));
    const [step] = await db.select().from(seasonStep).where(eq(seasonStep.id, r!.stepId));
    const said = async (x: Promise<{ ok: boolean; errors?: string[] }>) => (await x).errors?.join(" ") ?? "";
    expect(await said(removeRequirement(payment, op()))).toContain("a bill is on record for it");
    expect(await said(removeStep(step!.id, op()))).toContain("a bill is on record for its payments");
    expect(await said(deleteSeason(step!.seasonId, op()))).toContain("bills");
    expect(await billsOf(payment)).toHaveLength(1);
  });

  it("refuses to turn QuickBooks off or change its company while a bill is being made, and not for one made", async () => {
    const b = await seedBill({ requirementId: payment, familyQboId: R, state: "being_made" });
    const keys = async () => (await canTurnOff()).map((x) => x.key);
    expect(await keys()).toContain("bills");
    expect(await beginSwitchConnect(staff.id, op())).toEqual({ ok: false, reason: "bills_under_way" });
    await db.update(qboBill).set({ state: "made", invoiceQboId: "6001" }).where(eq(qboBill.id, b.id));
    expect(await keys()).not.toContain("bills");
    expect(await beginSwitchConnect(staff.id, op())).toMatchObject({ ok: true });
  });

  it("ends every live bill at a change of company, voiding nothing in QuickBooks", async () => {
    await ask([riverquill]);
    await wake();
    expect((await theBill()).state).toBe("made");
    const posts = sent().length;
    await disconnect(op());
    const asked = await beginSwitchConnect(staff.id, op());
    if (!asked.ok) throw new Error(asked.reason);
    stub.codes.add("code-other");
    expect(await completeConnect({ code: "code-other", state: new URL(asked.url).searchParams.get("state"), realmId: "9130000000000555", error: null }, { ...op() })).toEqual({ ok: true });
    expect(await theBill()).toMatchObject({ state: "voided", lastCode: "earlier_company", invoiceQboId: "5001" });
    expect(sent()).toHaveLength(posts);
    expect(stub.invoices[0]).toMatchObject({ TotalAmt: 150 });
    expect(await db.select().from(qboBillCheck)).toEqual([]);
    expect(await audits("bill.company_ended")).toHaveLength(1);
  });

  it("says on the waive form what a waiver leaves in QuickBooks", async () => {
    await seedBill({ requirementId: payment, familyQboId: R, number: "1042" });
    asStaff(staff);
    const html = await renderPage(ProgressPage as Page, { params: { requirementId: payment } });
    expect(html).toContain("Invoice 1042 stays in QuickBooks until you void it.");
  });

  it("shows the family what it owes as any invoice does, met by the portal's own whatever its date, and nothing of the bill", async () => {
    await ask();
    await wake();
    // Staff date it before the day they count from: the portal made it for this payment, so it still counts.
    stub.invoices[0]!.TxnDate = "2025-01-01";
    await loadFamilyMoney(p.identity.familyId);
    asParent(p.identity);
    const html = await renderPage(SeasonPage as Page);
    expect(html).toContain("Not paid yet ($150.00 left to pay)");
    const b = await theBill();
    for (const hidden of [b.id, staff.email, staff.id]) expect(html).not.toContain(hidden);
  });
});
