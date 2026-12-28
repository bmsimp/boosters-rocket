import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { asStaff, pageOutcome, renderPage, type Page } from "../helpers/signed-in";

// Checking who to bill reads QuickBooks: here that is the stub, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accountingLink, auditLog, family, qboBill, qboBillCheck, qboCustomer, qboItem, requirement, requirementProgress, student, writeQueue } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { getRequirementSetup } from "@/lib/seasons/setup";
import { clubToday } from "@/lib/settings/club";
import { billThemAction, checkWhoAction } from "@/plugins/quickbooks/bills/actions";
import { BILL_COPY, CHANGED, checkWho } from "@/plugins/quickbooks/bills/check";
import { billThem, PRESS_COPY } from "@/plugins/quickbooks/bills/press";
import { billsView } from "@/plugins/quickbooks/bills/view";
import BillsPage from "@/app/staff/(app)/bills/[requirementId]/page";
import { resetDb, seedStaff } from "../helpers/db";
import { recordOfCustomer, subjectColumns, syncAppRecords } from "../helpers/app-records";
import { billsOf, checkOf, DUES_ITEM, FAR_OFF, invoiceFor, invoicesSent, OTHER_ITEM, seedBill, seedPayment, seedProducts } from "../helpers/bills";
import { CHENOWETH, connectCompany, invoiceQueries, RIVERA } from "../helpers/money";
import { MONEY_REALM, seedSignedInParent } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { addToCache, fam, moveInQuickBooksOnly } from "../helpers/roster-cache";
import { staffWith } from "../helpers/roster-writes";

/**
 * Bill families (docs/superpowers/specs/2026-12-21-bill-families-design.md, slice B2, issue #468): who the check says may
 * be billed, judged from QuickBooks' whole answer, and what the press saves. What the queue sends is in bills-queue.test.ts.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const R = RIVERA.family.qboId, C = CHENOWETH.family.qboId;
type Staff = Awaited<ReturnType<typeof seedStaff>>;
let staff: Staff, riverquill: string, chenoweth: string;
const op = (s: Staff = staff) => ({ actor: { door: "staff" as const, id: s.id, label: s.email }, staffUserId: s.id, ip: "203.0.113.9", permission: "Finance.Invoices.ReadWrite" });
const ASK = { amount: "150.00", dueOn: FAR_OFF, countFrom: "2025-07-01" };
const check = (id: string, ask: Partial<typeof ASK> = {}, s: Staff = staff, maySetCountFrom = true) => checkWho(id, { ...ASK, ...ask }, { ...op(s), maySetCountFrom });
const press = async (id: string, ids: string[], o: { s?: Staff; now?: Date; checkId?: string } = {}) =>
  billThem(id, o.checkId ?? (await checkOf(id, (o.s ?? staff).id))!.id, ids, op(o.s ?? staff), o.now);
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action));
const nothingSaved = async () => { expect(await db.select().from(qboBill)).toEqual([]); expect(await db.select().from(writeQueue)).toEqual([]); expect(await audits("bill.asked")).toEqual([]); };
const rowsBy = async (id: string, s: Staff = staff) => Object.fromEntries((await billsView(id, s.id))!.rows.map((r) => [r.id, r]));

beforeEach(async () => {
  await resetDb();
  stub.reset();
  await seedSignedInParent(RIVERA);
  await seedSignedInParent(CHENOWETH);
  await connectCompany(stub);
  await seedProducts();
  staff = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
  riverquill = String(await recordOfCustomer(R, "family"));
  chenoweth = String(await recordOfCustomer(C, "family"));
});

describe("checking who to bill", () => {
  it("reads several customers a request, and finds everyone with no invoice billable and ticked", async () => {
    const id = await seedPayment();
    expect(await check(id)).toEqual({ ok: true });
    const asked = invoiceQueries(stub);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(`'${R}'`);
    expect(asked[0]).toContain(`'${C}'`);
    const rows = await rowsBy(id);
    for (const f of [riverquill, chenoweth]) expect(rows[f]).toMatchObject({ now: { words: "Not billed" }, may: true, ticked: true });
    await nothingSaved();
  });

  it("doesn't bill a family that paid 13 months ago when that invoice counts, though its Payments page no longer shows it", async () => {
    const old = new Date(Date.now() - 395 * 86_400_000).toISOString().slice(0, 10), from = new Date(Date.now() - 430 * 86_400_000).toISOString().slice(0, 10);
    stub.invoices = [invoiceFor("9001", R, { date: old, balance: 0 })];
    const id = await seedPayment({ countFrom: from });
    expect(await check(id, { countFrom: from })).toEqual({ ok: true });
    expect((await rowsBy(id))[riverquill]).toMatchObject({ now: { words: "Paid", tone: "done" }, may: false, ticked: false });
    expect(await press(id, [riverquill])).toEqual({ ok: false, errors: [PRESS_COPY.notTheirs] });
    await nothingSaved();
    // The same invoice, dated before the day staff count from, is last year's.
    expect(await check(id, { countFrom: new Date(Date.now() - 300 * 86_400_000).toISOString().slice(0, 10) })).toEqual({ ok: true });
    expect((await rowsBy(id))[riverquill]).toMatchObject({ now: { words: "Not billed" }, ticked: true });
  });

  it("is stopped by an invoice staff made, open, part paid or paid, on the family or a student of it, and not by a voided one or another product's", async () => {
    const id = await seedPayment();
    const rowWith = async (...invoices: Record<string, unknown>[]) => { stub.invoices = invoices; expect(await check(id)).toEqual({ ok: true }); return (await rowsBy(id))[riverquill]!; };
    expect((await rowWith(invoiceFor("9001", R))).now.words).toBe("Invoice 9001, $150.00 to pay");
    expect((await rowWith(invoiceFor("9001", R, { balance: 40 }))).now.words).toBe("Invoice 9001, $40.00 to pay");
    expect((await rowWith(invoiceFor("9001", RIVERA.students[0]!.qboId))).may).toBe(false);
    expect((await rowWith(invoiceFor("9001", R, { balance: 0 }))).now.words).toBe("Paid");
    expect((await rowWith(invoiceFor("9001", R), invoiceFor("9002", R, { balance: 50 }))).now.words).toBe("2 invoices, $200.00 to pay");
    expect((await rowWith(invoiceFor("9001", R, { dollars: 0 }))).now.words).toBe("Not billed");
    expect((await rowWith(invoiceFor("9001", R, { item: OTHER_ITEM }))).now.words).toBe("Not billed");
    expect((await rowWith(invoiceFor("9001", R, { date: "2025-06-30" }))).now.words).toBe("Not billed");
  });

  it("is stopped by the portal's own invoice whatever its date, and ends a bill whose invoice was voided or is gone", async () => {
    const id = await seedPayment();
    const before = new Date(Date.now() - 60_000);
    const made = await seedBill({ requirementId: id, familyQboId: R, invoiceQboId: "9001", updatedAt: before }), gone = await seedBill({ requirementId: id, familyQboId: C, invoiceQboId: "9002", updatedAt: before });
    stub.invoices = [invoiceFor("9001", R, { date: "2025-01-01" }), invoiceFor("9002", C, { date: "2025-01-01" })];
    expect(await check(id)).toEqual({ ok: true });
    expect((await rowsBy(id))[riverquill]).toMatchObject({ now: { words: "Invoice 9001, $150.00 to pay" }, may: false });
    // Voided in QuickBooks, and one deleted there: both families are Not billed again, with the end on record.
    stub.invoices = [invoiceFor("9001", R, { dollars: 0 })];
    expect(await check(id)).toEqual({ ok: true });
    const rows = await rowsBy(id);
    expect(rows[riverquill]).toMatchObject({ now: { words: "Not billed" }, may: true });
    expect(rows[chenoweth]).toMatchObject({ now: { words: "Not billed" }, may: true });
    expect(Object.fromEntries((await billsOf(id)).map((b) => [b.id, [b.state, b.lastCode]]))).toEqual({ [made.id]: ["voided", "voided_in_quickbooks"], [gone.id]: ["voided", "gone_from_quickbooks"] });
    expect(await audits("bill.voided")).toHaveLength(2);
    expect(await press(id, [riverquill])).toMatchObject({ ok: true });
  });

  it("bills nobody when any part of the read fails, says so, and forgets the check before it", async () => {
    const id = await seedPayment();
    expect(await check(id)).toEqual({ ok: true });
    const old = (await checkOf(id, staff.id))!;
    stub.oddInvoiceAnswer = { body: { odd: true } };
    expect(await check(id)).toEqual({ ok: false, errors: [BILL_COPY.unread] });
    expect(BILL_COPY.unread).toContain("nobody can be billed");
    expect(await db.select().from(qboBillCheck)).toEqual([]);
    expect(await press(id, [riverquill], { checkId: old.id })).toEqual({ ok: false, errors: [PRESS_COPY.again] });
    // One invoice among many that can't be read is the same: who has it isn't known.
    stub.oddInvoiceAnswer = null;
    stub.invoices = [invoiceFor("9001", R, { TotalAmt: "a lot" })];
    expect(await check(id)).toEqual({ ok: false, errors: [BILL_COPY.unread] });
    // And a second request that fails after the first was answered.
    stub.invoices = [];
    await addToCache(Array.from({ length: 45 }, (_, i) => fam(String(20_000 + i), `Many ${i} Family`)));
    await syncAppRecords();
    let reads = 0;
    stub.onApiRequest = (c) => { if (c.path.endsWith("/query") && ++reads === 2) stub.oddInvoiceAnswer = { body: { odd: true } }; };
    expect(await check(id)).toEqual({ ok: false, errors: [BILL_COPY.unread] });
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(await db.select().from(qboBillCheck)).toEqual([]);
    await nothingSaved();
  });

  it("holds no lock and no transaction while QuickBooks is asked", async () => {
    const id = await seedPayment();
    let held: number | null = null;
    stub.onApiRequest = async (c) => {
      if (!c.path.endsWith("/query")) return;
      const [r] = await db.execute<{ n: number }>("select count(*)::int as n from pg_stat_activity where datname = current_database() and state = 'idle in transaction'") as unknown as { n: number }[];
      held = r!.n;
    };
    expect(await check(id)).toEqual({ ok: true });
    expect(held).toBe(0);
  });

  it("refuses an amount, a due date, a product or a day to count from that can't be billed, asking QuickBooks nothing", async () => {
    const id = await seedPayment(), none = await seedPayment({ title: "No product", item: null, position: 11 });
    const said = async (ask: Partial<typeof ASK>) => { const r = await check(id, ask); return r.ok ? null : r.errors[0]; };
    expect(await said({ amount: "0.00" })).toBe(BILL_COPY.amount);
    expect(await said({ amount: "-5" })).toBe(BILL_COPY.amount);
    expect(await said({ amount: "10,000.01" })).toBe(BILL_COPY.tooMuch);
    expect(await said({ dueOn: "" })).toBe(BILL_COPY.dueOn);
    expect(await said({ dueOn: "2026-02-30" })).toBe(BILL_COPY.dueOn);
    expect(await said({ dueOn: "2020-01-01" })).toBe(BILL_COPY.duePast);
    expect(await said({ countFrom: "" })).toBe(BILL_COPY.countFrom);
    expect(await said({ countFrom: "2098-01-01" })).toBe(BILL_COPY.countFromLater);
    expect(await check(none)).toEqual({ ok: false, errors: [BILL_COPY.noProduct] });
    await db.update(qboItem).set({ active: false }).where(eq(qboItem.qboId, DUES_ITEM));
    expect(await said({})).toBe(BILL_COPY.inactive);
    await db.update(qboItem).set({ active: true, taxable: true }).where(eq(qboItem.qboId, DUES_ITEM));
    expect(await said({})).toBe(BILL_COPY.taxable);
    expect(stub.apiCalls()).toEqual([]);
    // The most one bill can ask for is allowed.
    await db.update(qboItem).set({ taxable: false }).where(eq(qboItem.qboId, DUES_ITEM));
    expect(await said({ amount: "10,000.00" })).toBeNull();
  });

  it("saves a new day to count from only for someone who may change the season", async () => {
    const id = await seedPayment({ countFrom: null });
    const treasurer = await staffWith("treasurer@club.org", ["Finance.Invoices.ReadWrite", "Finance.Balance.Read"]);
    asStaff(treasurer);
    expect(await checkWhoAction(id, ASK)).toEqual({ ok: false, errors: [BILL_COPY.countFromSet] });
    const html = await renderPage(BillsPage, { params: { requirementId: id } });
    expect(html).toContain("Someone who can change the season sets it.");
    expect(html).not.toContain('id="bill-count-from"');
    expect(await check(id, { countFrom: "2026-03-01" })).toEqual({ ok: true });
    expect((await db.select().from(requirement).where(eq(requirement.id, id)))[0]!.countInvoicesFrom).toBe("2026-03-01");
    // What a treasurer's browser sends is passed over.
    expect(await checkWhoAction(id, { ...ASK, countFrom: "2020-01-01" })).toMatchObject({ ok: true });
    expect((await db.select().from(requirement).where(eq(requirement.id, id)))[0]!.countInvoicesFrom).toBe("2026-03-01");
  });
});

describe("billing the ticked ones", () => {
  it("saves a bill, its queued invoice and an audit row for each, together, and sends nothing itself", async () => {
    const id = await seedPayment();
    await db.update(qboCustomer).set({ email: "books@family-c.example, second@family-c.example" }).where(eq(qboCustomer.qboId, C));
    await check(id);
    const reads = stub.apiCalls().length;
    expect(await press(id, [riverquill, chenoweth])).toEqual({ ok: true, message: "2 invoices are on their way to QuickBooks." });
    expect(stub.apiCalls()).toHaveLength(reads);
    const bills = await billsOf(id), items = await db.select().from(writeQueue), today = await clubToday();
    expect(bills).toHaveLength(2);
    for (const b of bills) {
      expect(b).toMatchObject({ requirementId: id, studentId: null, amountCents: 15_000, dueOn: FAR_OFF, state: "being_made", realmId: MONEY_REALM, itemQboId: DUES_ITEM, askedBy: staff.id, words: null });
      expect(items.filter((i) => i.request.op === "bill_create" && i.request.billId === b.id)).toHaveLength(1);
    }
    // The customer's own address first, one of several; with none there, the guardian's sign-in address.
    const email = Object.fromEntries(items.map((i) => (i.request.op === "bill_create" ? [i.request.customerQboId, i.request.billEmail] : [])));
    expect(email).toEqual({ [C]: "books@family-c.example", [R]: RIVERA.parent.email });
    expect(items.every((i) => i.request.op === "bill_create" && i.request.billedOn === today && i.state === "waiting" && !i.sent)).toBe(true);
    const rows = await audits("bill.asked");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ permission: "Finance.Invoices.ReadWrite", actorId: staff.id });
    expect(JSON.stringify(rows.map((r) => r.after))).not.toContain("@");
    expect((await rowsBy(id))[riverquill]).toMatchObject({ now: { words: "Being made" }, may: false });
    expect(await press(id, [riverquill])).toEqual({ ok: false, errors: [PRESS_COPY.already] });
  });

  it("bills a student's payment on the student's own customer, and leaves one billed on the family for staff to look at", async () => {
    const id = await seedPayment({ appliesTo: "student" });
    const [first, second] = await Promise.all(RIVERA.students.map(async (s) => String(await recordOfCustomer(s.qboId, "student"))));
    const theirs = String(await recordOfCustomer(CHENOWETH.students[0]!.qboId, "student"));
    stub.invoices = [invoiceFor("9001", RIVERA.students[0]!.qboId), invoiceFor("9002", C)];
    await check(id);
    const rows = await rowsBy(id);
    expect(rows[first!]).toMatchObject({ family: "Riverquill Family", now: { words: "Invoice 9001, $150.00 to pay" }, may: false });
    expect(rows[second!]).toMatchObject({ now: { words: "Not billed" }, ticked: true });
    expect(rows[theirs]).toMatchObject({ now: { words: "On the family: Invoice 9002, $150.00 to pay" }, may: true, ticked: false });
    expect(rows[theirs]!.note).toContain("Tick them only if it was for someone else.");
    // A family's id is nobody this payment asks: refused, with nothing saved for the student beside it.
    expect(await press(id, [second!, riverquill])).toEqual({ ok: false, errors: [PRESS_COPY.notTheirs] });
    await nothingSaved();
    expect(await press(id, [second!, theirs])).toMatchObject({ ok: true });
    expect((await billsOf(id)).map((b) => b.customerQboId).sort()).toEqual([RIVERA.students[1]!.qboId, CHENOWETH.students[0]!.qboId].sort());
  });

  it("refuses a forged id, one another payment asks, and one no longer billable, saving nothing", async () => {
    const mine = await seedPayment({ chosen: [R] }), other = await seedPayment({ title: "Trip", chosen: [C], position: 11 });
    await check(mine); await check(other);
    const no = { ok: false, errors: [PRESS_COPY.notTheirs] };
    expect(await press(mine, ["7b0e7a52-0000-4000-8000-000000000000"])).toEqual(no);
    expect(await press(mine, [riverquill, chenoweth])).toEqual(no);
    expect(await press(mine, ["constructor"])).toEqual(no);
    expect(await press(mine, [])).toEqual({ ok: false, errors: [PRESS_COPY.nobody] });
    // Another payment's check, and another person's, are neither this page's.
    expect(await press(mine, [riverquill], { checkId: (await checkOf(other, staff.id))!.id })).toEqual({ ok: false, errors: [PRESS_COPY.again] });
    const second = await seedStaff({ email: "second@club.org", admin: true });
    expect(await billThem(mine, (await checkOf(mine, staff.id))!.id, [riverquill], op(second))).toEqual({ ok: false, errors: [PRESS_COPY.again] });
    // Waived, unlinked or made inactive since the check.
    await db.insert(requirementProgress).values({ requirementId: mine, ...(await subjectColumns(R, "family")), waivedAt: new Date(), waivedReason: "hardship" });
    expect(await press(mine, [riverquill])).toEqual(no);
    await db.delete(requirementProgress);
    const linked = await db.select().from(accountingLink).where(eq(accountingLink.customerId, R));
    await db.delete(accountingLink).where(eq(accountingLink.customerId, R));
    expect(await press(mine, [riverquill])).toEqual(no);
    expect((await rowsBy(mine))[riverquill]).toMatchObject({ now: { words: "Not linked to QuickBooks" }, fix: "link", may: false });
    await db.insert(accountingLink).values(linked);
    await db.update(family).set({ active: false }).where(eq(family.id, linked[0]!.familyId!));
    expect(await press(mine, [riverquill])).toEqual(no);
    await nothingSaved();
  });

  it("can't bill a student QuickBooks has under another family", async () => {
    const id = await seedPayment({ appliesTo: "student" }), s = RIVERA.students[0]!;
    const studentId = String(await recordOfCustomer(s.qboId, "student"));
    await check(id);
    await moveInQuickBooksOnly([s.qboId], C);
    expect(await press(id, [studentId])).toEqual({ ok: false, errors: [PRESS_COPY.notTheirs] });
    expect((await rowsBy(id))[studentId]).toMatchObject({ now: { words: "In another family in QuickBooks" }, may: false });
    await nothingSaved();
    expect((await db.select().from(student).where(eq(student.active, true))).length).toBeGreaterThan(0);
  });

  it("refuses in words when the payment has changed since the check: its product, its due date, its day to count from", async () => {
    const id = await seedPayment();
    const after = async (set: Partial<typeof requirement.$inferInsert>) => {
      await check(id);
      const [was] = await db.select().from(requirement).where(eq(requirement.id, id));
      await db.update(requirement).set(set).where(eq(requirement.id, id));
      const r = await press(id, [riverquill]);
      await db.update(requirement).set({ itemQboId: was!.itemQboId, dueOn: was!.dueOn, countInvoicesFrom: was!.countInvoicesFrom }).where(eq(requirement.id, id));
      return r;
    };
    for (const set of [{ itemQboId: OTHER_ITEM }, { dueOn: "2099-11-01" }, { countInvoicesFrom: "2025-08-01" }]) expect(await after(set)).toEqual({ ok: false, errors: [CHANGED] });
    // Another amount is another check: the page that showed the first one can't bill the second.
    await check(id);
    const first = (await checkOf(id, staff.id))!.id;
    await check(id, { amount: "95" });
    expect(await press(id, [riverquill], { checkId: first })).toEqual({ ok: false, errors: [PRESS_COPY.again] });
    // The product made inactive since.
    await db.update(qboItem).set({ active: false }).where(eq(qboItem.qboId, DUES_ITEM));
    expect(await press(id, [riverquill])).toEqual({ ok: false, errors: [BILL_COPY.inactive] });
    await nothingSaved();
  });

  it("reads QuickBooks again before it saves once the check is over 15 minutes old, and bills nobody who has an invoice by then", async () => {
    const id = await seedPayment(), in14 = () => new Date(Date.now() + 14 * 60_000), in16 = () => new Date(Date.now() + 16 * 60_000);
    await check(id);
    const reads = invoiceQueries(stub).length;
    expect(await press(id, [chenoweth], { now: in14() })).toMatchObject({ ok: true });
    expect(invoiceQueries(stub)).toHaveLength(reads);
    // Staff made one by hand meanwhile.
    stub.invoices = [invoiceFor("9001", R)];
    expect(await press(id, [riverquill], { now: in16() })).toEqual({ ok: false, errors: [PRESS_COPY.moved] });
    expect(invoiceQueries(stub)).toHaveLength(reads + 1);
    expect(await billsOf(id)).toHaveLength(1);
    expect((await rowsBy(id))[riverquill]).toMatchObject({ now: { words: "Invoice 9001, $150.00 to pay" }, may: false });
    // The read failing then bills nobody either.
    stub.invoices = [];
    await check(id);
    stub.oddInvoiceAnswer = { body: { odd: true } };
    expect(await press(id, [riverquill], { now: in16() })).toEqual({ ok: false, errors: [BILL_COPY.unread] });
    expect(await billsOf(id)).toHaveLength(1);
  });

  it("leaves one bill and one queue item a family when two people press at once", async () => {
    const id = await seedPayment(), second = await seedStaff({ email: "second@club.org", admin: true });
    await check(id); await check(id, {}, second);
    const answers = await Promise.all([press(id, [riverquill, chenoweth]), press(id, [chenoweth, riverquill], { s: second }), press(id, [riverquill])]);
    expect(answers.filter((r) => r.ok)).toHaveLength(1);
    for (const r of answers) if (!r.ok) expect(r.errors).toEqual([PRESS_COPY.already]);
    // One press may have been the single family's: either way nobody has two.
    const bills = await billsOf(id);
    expect(new Set(bills.map((b) => String(b.familyId))).size).toBe(bills.length);
    expect(await db.select().from(writeQueue)).toHaveLength(bills.length);
    // The database holds it too, whatever got past the code.
    await expect(seedBill({ requirementId: id, familyQboId: bills[0]!.customerQboId })).rejects.toThrow();
  });

  it("won't bill someone again after Give up until a check begun since has looked for its invoice", async () => {
    const id = await seedPayment();
    await check(id);
    const b = await seedBill({ requirementId: id, familyQboId: R, state: "refused", code: "given_up" });
    expect(await press(id, [riverquill])).toEqual({ ok: false, errors: [PRESS_COPY.ended] });
    // Given up two minutes ago, and QuickBooks did make it: the check finds it by its note, and the bill is made after all.
    await db.update(qboBill).set({ updatedAt: new Date(Date.now() - 120_000) }).where(eq(qboBill.id, b.id));
    stub.invoices = [invoiceFor("9001", R, { PrivateNote: `Boosters Rocket bill ${b.id}` })];
    await check(id);
    expect((await billsOf(id))[0]).toMatchObject({ state: "made", invoiceQboId: "9001", invoiceNumber: "9001", lastCode: null });
    expect(await press(id, [riverquill])).toEqual({ ok: false, errors: [PRESS_COPY.notTheirs] });
    expect(await audits("bill.made")).toHaveLength(1);
  });

  it("lets one given up be ticked again after a check that found nothing, not ticked to start", async () => {
    const id = await seedPayment();
    await seedBill({ requirementId: id, familyQboId: R, state: "refused", code: "given_up", updatedAt: new Date(Date.now() - 120_000) });
    await check(id);
    expect((await rowsBy(id))[riverquill]).toMatchObject({ now: { words: "Couldn't be made" }, note: "It was given up.", may: true, ticked: false });
    expect(await press(id, [riverquill])).toMatchObject({ ok: true });
    expect((await billsOf(id)).map((x) => x.state).sort()).toEqual(["being_made", "refused"]);
  });
});

describe("what a check doesn't answer for", () => {
  it("refuses someone linked to another customer since the check, whose invoices nobody read", async () => {
    const id = await seedPayment();
    await addToCache([fam("20001", "Riverquill again")]);
    await check(id);
    stub.invoices = [invoiceFor("9001", "20001")];
    await db.delete(accountingLink).where(eq(accountingLink.customerId, "20001"));
    await db.update(accountingLink).set({ customerId: "20001" }).where(eq(accountingLink.customerId, R));
    expect(await press(id, [riverquill])).toEqual({ ok: false, errors: [PRESS_COPY.relinked] });
    expect((await rowsBy(id))[riverquill]).toMatchObject({ now: { words: "Not checked yet" }, may: false });
    await nothingSaved();
    await check(id);
    expect((await rowsBy(id))[riverquill]).toMatchObject({ now: { words: "Invoice 9001, $150.00 to pay" }, may: false });
  });

  it("bills nobody for two payments with one product while the first one's invoice is on its way", async () => {
    const dues = await seedPayment(), trip = await seedPayment({ title: "Trip", position: 11 });
    await check(dues); await check(trip);
    // Pressed together, only one of them goes through: neither check knew of the other's bills.
    const both = await Promise.all([press(dues, [riverquill]), press(trip, [riverquill])]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both.find((r) => !r.ok)).toEqual({ ok: false, errors: [PRESS_COPY.elsewhere] });
    const [first, second, title] = both[0]!.ok ? [dues, trip, "Season dues"] : [trip, dues, "Trip"];
    await check(second);
    const row = (await rowsBy(second))[riverquill]!;
    expect(row).toMatchObject({ now: { words: "Being billed" }, may: false });
    expect(row.note).toContain(title);
    expect(await press(second, [riverquill])).toEqual({ ok: false, errors: [PRESS_COPY.elsewhere] });
    // Another family isn't held by it.
    expect(await press(second, [chenoweth])).toMatchObject({ ok: true });
    expect(await billsOf(first)).toHaveLength(1);
  });

  it("bills nobody for a payment on a check from before a bill for another with its product was given up", async () => {
    const dues = await seedPayment(), trip = await seedPayment({ title: "Trip", position: 11 });
    await check(trip);
    // The send of the one given up may have gone through: only a later check can say.
    await seedBill({ requirementId: dues, familyQboId: R, state: "refused", code: "given_up", updatedAt: new Date() });
    expect((await rowsBy(trip))[riverquill]).toMatchObject({ now: { words: "Not checked yet" }, note: "Check who to bill again to bill them.", may: false });
    expect(await press(trip, [riverquill])).toEqual({ ok: false, errors: [PRESS_COPY.ended] });
    expect(await billsOf(trip)).toEqual([]);
    await db.update(qboBill).set({ updatedAt: new Date(Date.now() - 120_000) }).where(eq(qboBill.requirementId, dues));
    await check(trip);
    expect(await press(trip, [riverquill])).toMatchObject({ ok: true });
  });

  it("ends a bill whose invoice was voided for someone the payment no longer asks, so its product can change", async () => {
    const id = await seedPayment({ chosen: [R] });
    await seedBill({ requirementId: id, familyQboId: C, invoiceQboId: "6001", updatedAt: new Date(Date.now() - 60_000) });
    stub.invoices = [invoiceFor("6001", C, { dollars: 0, balance: 0 })];
    await check(id);
    expect((await billsOf(id))[0]).toMatchObject({ state: "voided", lastCode: "voided_in_quickbooks" });
  });

  it("passes over the invoice numbers of an earlier company", async () => {
    const id = await seedPayment();
    await seedBill({ requirementId: id, familyQboId: C, state: "voided", code: "earlier_company", invoiceQboId: "145", realmId: "9130000000000555" });
    stub.invoices = [invoiceFor("145", R, { item: OTHER_ITEM })];
    await check(id);
    expect((await rowsBy(id))[riverquill]).toMatchObject({ now: { words: "Not billed" }, ticked: true });
  });

  it("bills nobody on an old check when a second invoice has appeared on the family", async () => {
    const id = await seedPayment({ appliesTo: "student" }), theirs = String(await recordOfCustomer(CHENOWETH.students[0]!.qboId, "student"));
    stub.invoices = [invoiceFor("9002", C)];
    await check(id);
    stub.invoices = [invoiceFor("9002", C), invoiceFor("9003", C)];
    expect(await press(id, [theirs], { now: new Date(Date.now() + 16 * 60_000) })).toEqual({ ok: false, errors: [PRESS_COPY.moved] });
    await nothingSaved();
  });
});

describe("the Bill families page and its actions", () => {
  const page = (id: string, s: Record<string, string> = {}) => renderPage(BillsPage as Page, { params: { requirementId: id }, searchParams: s });

  it("open only for someone who may bill families, for a payment, while QuickBooks is on", async () => {
    const id = await seedPayment();
    asStaff(staff);
    expect(await page(id)).toContain("Bill families for Season dues");
    expect(await pageOutcome(BillsPage as Page, { params: { requirementId: "nope" } })).toEqual({ notFound: true });
    expect(await pageOutcome(BillsPage as Page, { params: { requirementId: "7b0e7a52-0000-4000-8000-000000000000" } })).toEqual({ notFound: true });
    const reader = await staffWith("reader@club.org", ["Finance.Balance.Read", "Season.Steps.ReadWrite", "Roster.Read"]);
    asStaff(reader);
    expect(await pageOutcome(BillsPage as Page, { params: { requirementId: id } })).toEqual({ redirect: "/refused" });
    await expect(checkWhoAction(id, ASK)).rejects.toThrow(AccessDenied);
    await expect(billThemAction(id, id, [riverquill])).rejects.toThrow(AccessDenied);
    await nothingSaved();
  });

  it("refuse anything a browser could send in place of an id, a check or a list", async () => {
    const id = await seedPayment();
    asStaff(staff);
    const no = { ok: false, errors: [BILL_COPY.notFromPage] };
    for (const bad of [null, 7, "x", {}, []] as never[]) {
      expect(await checkWhoAction(bad, ASK)).toEqual(no);
      expect(await billThemAction(bad, id, [riverquill])).toEqual(no);
      expect(await billThemAction(id, bad, [riverquill])).toEqual(no);
    }
    for (const bad of [null, "x", { amount: 5, dueOn: FAR_OFF, countFrom: null }, { amount: "5".repeat(21), dueOn: FAR_OFF, countFrom: null }] as never[]) expect(await checkWhoAction(id, bad)).toEqual(no);
    for (const bad of [null, "x", [7], ["x"], {}] as never[]) expect(await billThemAction(id, id, bad)).toEqual(no);
    await nothingSaved();
  });

  it("say where everyone stands, with only the ones not billed ticked, and how the last bills are getting on", async () => {
    const id = await seedPayment(), other = await seedPayment({ title: "Late dues", position: 11 });
    asStaff(staff);
    expect(await page(id)).toContain("Late dues is billed as Season dues too, so an invoice for one counts for both.");
    // With no check yet, everyone is there and nobody can be ticked.
    const unread = await page(id, { who: "1" });
    expect(unread).toContain("Not checked yet");
    expect(unread).not.toContain("Bill 1 family");
    stub.invoices = [invoiceFor("1042", C)];
    expect(await checkWhoAction(id, ASK)).toEqual({ ok: true, message: "Checked with QuickBooks." });
    const html = await page(id, { who: "1" });
    expect(html).toContain("Invoice 1042, $150.00 to pay");
    expect(html).toContain("Not billed");
    expect(html).toContain("Bill 1 family");
    await billThemAction(id, (await checkOf(id, staff.id))!.id, [riverquill]);
    const after = await page(id, { who: "1" });
    expect(after).toContain("Being made");
    // Billed, it can't be removed, and its own page says so before anyone presses.
    expect((await getRequirementSetup(id))!.billed).toBe(1);
    // Its due date passed, reading QuickBooks again can't help: the way on is to change the day.
    expect(after).toContain("Check again");
    await db.update(qboBillCheck).set({ dueOn: "2026-01-02" });
    const late = await page(id, { who: "1" });
    expect(late).toContain("Change the due date");
    expect(late).not.toContain("Check again");
    expect(await billsOf(other)).toEqual([]);
  });

  it("say when nobody's address is on file, so the invoice will have no Pay button", async () => {
    await addToCache([fam("30001", "Quiet Family")]);
    await syncAppRecords();
    const id = await seedPayment({ chosen: ["30001"] });
    await check(id);
    const quiet = String(await recordOfCustomer("30001", "family"));
    expect((await rowsBy(id))[quiet]!.note).toBe("No email address is on file, so their invoice won't have a Pay button.");
    await press(id, [quiet]);
    const [item] = await db.select().from(writeQueue);
    expect(item!.request).not.toHaveProperty("billEmail");
    expect(invoicesSent(stub.apiCalls())).toEqual([]);
  });
});
