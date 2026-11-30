import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, buyout, familyMoney, jobRun, requirement, setting } from "@/lib/db/schema";
import { toRequirement } from "@/lib/seasons/recorded";
import { checkBuyoutInvoices } from "@/plugins/quickbooks/buyouts/daily-check";
import { invoiceDueDates } from "@/plugins/quickbooks/money/calendar-items";
import { loadFamilyMoney, RETRY_AFTER_FAILURE_MS } from "@/plugins/quickbooks/money/family-money";
import { paymentStandings } from "@/plugins/quickbooks/money/payment-standings";
import { ALONE_AFTER_BAD_MS, MOST_APART, MONEY_JOB, RUN_KEY, runMoneyJob } from "@/plugins/quickbooks/money/sweep";
import { paidAsLastRead } from "@/plugins/quickbooks/turn-off";
import { seedBuyout, seedBuyoutRequirement } from "../helpers/buyouts";
import { resetDb } from "../helpers/db";
import { ageMoney, CHENOWETH, connectCompany, invoiceQueries, moneyRow, ownerQueries, RIVERA, setFreshSeconds, stubInvoice as inv } from "../helpers/money";
import { referenceRun } from "../helpers/money-reference";
import { seedSignedInParent, type SeededParent } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { seedSeason } from "../helpers/season";

/**
 * What sends a family back to being read alone (src/plugins/quickbooks/money/sweep.ts), and what doesn't: an invoice
 * the portal never stored that a query for many families leaves out, whatever reads the figures; the 30 days after a
 * refused answer; and an outage, a payment at the wrong moment or a one-time refusal, none of which is about a family.
 */
vi.setConfig({ testTimeout: 60_000 });

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());
beforeEach(async () => { await resetDb(); stub.reset(); });

type Row = Record<string, unknown>;
const HOUR = 3_600_000;
const FAMILY = RIVERA.family.qboId, OTHER = CHENOWETH.family.qboId, STUDENT = RIVERA.students[0]!.qboId;
const BAND_FEE = "41";
let day = 0;
const run = () => runMoneyJob({ paceMs: 0, now: new Date(Date.now() + ++day * 25 * HOUR) });
const lastAudit = async () => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action.startsWith("money.read_all")).at(-1)!.after as Row;
const isTogether = (q: string | null) => q !== null && q.startsWith("select * from Invoice") && q.includes(`'${FAMILY}'`) && q.includes(`'${OTHER}'`);
const isBalances = (q: string) => q.startsWith("select Id, Balance, ");
const queryOf = (c: { query: URLSearchParams }) => c.query.get("query") ?? "";
const daysAgo = (n: number) => new Date(Date.now() - n * 24 * HOUR).toISOString().slice(0, 10);
const bandFee = (id: string, customer: string, extra: Row = {}) =>
  inv(id, customer, { TxnDate: daysAgo(2), DueDate: daysAgo(-10), Line: [{ SalesItemLineDetail: { ItemRef: { value: BAND_FEE, name: "Band fee" } } }], ...extra });

let rivera: SeededParent;
/** Two families of four customers each, read once already, so that the next run reads them together. */
async function twoFamilies() {
  day = 0;
  rivera = await seedSignedInParent(RIVERA);
  await seedSignedInParent(CHENOWETH);
  await connectCompany(stub);
  stub.quirks.balances = true;
  stub.customers = [RIVERA, CHENOWETH].flatMap((f) => [{ Id: f.family.qboId }, ...[f.parent, ...f.students].map((c) => ({ Id: c.qboId, ParentRef: { value: f.family.qboId } }))]);
  stub.invoices = [inv("1", FAMILY), inv("2", OTHER)];
  await run();
  stub.calls.length = 0;
}

describe("an invoice never stored, left out of the answer about many families", () => {
  /** Everything that reads the family's stored figures, as it would say them. */
  async function whatEverythingSays(requirementId: string) {
    await setFreshSeconds(366 * 86_400);
    const [r] = await db.select().from(requirement).where(eq(requirement.id, requirementId));
    const familyId = rivera.identity.familyId;
    const figures = (await loadFamilyMoney(familyId)).figures!;
    const standing = (await paymentStandings([toRequirement(r!, []) as never], { families: [familyId], students: [] }, "all"))[0];
    await checkBuyoutInvoices();
    const said = {
      paid: figures.paid.map((i) => [i.qboId, i.title]), open: figures.open.map((i) => i.qboId), total: figures.totalCents, credit: figures.credit,
      requirement: standing?.standing, calendar: (await invoiceDueDates({ familyId, from: daysAgo(60), to: daysAgo(-60) })).map((i) => [i.key, i.state, i.title]),
      buyouts: (await db.select().from(buyout)).map((b) => [b.state, b.flag]), turnOff: (await paidAsLastRead([toRequirement(r!, []) as never])).map((p) => [p.requirementId, p.cents]),
    };
    return said;
  }
  async function withRequirementAndBuyout() {
    await twoFamilies();
    const { requirementIds } = await seedSeason({ name: "Fall", steps: [{ name: "Fees", requirements: [{ title: "Band fee", appliesTo: "family", kind: "payment", item: BAND_FEE }] }] });
    await seedBuyout({ requirementId: await seedBuyoutRequirement(), familyQboId: FAMILY, chosenBy: rivera.identity.parentId, invoiceQboId: "51" });
    return requirementIds["Band fee"]!;
  }

  it("paid already, so that no balance shows it, it is found and the family read alone: every page, requirement, buy-out, calendar day, title and carry-over is what the old run says", async () => {
    const requirementId = await withRequirementAndBuyout();
    // Since the last read: the band fee on the family and a buy-out's invoice, each made and paid. No balance moves.
    stub.invoices.push(bandFee("50", FAMILY, { Balance: 0 }), inv("51", FAMILY, { Balance: 0, TotalAmt: 100, TxnDate: daysAgo(1) }));
    const stored = await db.select().from(familyMoney), [state] = await db.select().from(setting).where(eq(setting.key, RUN_KEY));
    stub.onQuery = (q, rows) => (isTogether(q) ? rows.filter((r) => !["50", "51"].includes(String((r as Row).Id))) : rows);
    expect(await run()).toMatchObject({ finished: true, ok: true });
    expect(await lastAudit()).toMatchObject({ read: 2, readAgainAlone: 1, readTogether: 1 });
    expect(ownerQueries(stub)).toHaveLength(2);
    const now = await whatEverythingSays(requirementId);
    expect(now).toMatchObject({ requirement: { met: true, words: "Paid" }, buyouts: [["paid", null]], total: 8500 });
    expect(now.paid.map(([id]) => id)).toEqual(expect.arrayContaining(["50", "51"]));
    expect(now.calendar.map(([key]) => key)).toContain("invoice-50");
    expect(now.turnOff).toEqual([[requirementId, 8500]]);

    // The old run over the same books, from the same rows, says the same.
    await db.delete(familyMoney); await db.insert(familyMoney).values(stored);
    await db.delete(jobRun).where(eq(jobRun.job, MONEY_JOB));
    await db.delete(setting).where(eq(setting.key, RUN_KEY));
    if (state) await db.insert(setting).values(state);
    await db.update(buyout).set({ state: "invoiced", flag: null });
    await referenceRun();
    expect(await whatEverythingSays(requirementId)).toEqual(now);
  });

  it.each<[string, () => Row[]]>([
    ["on a student with no invoice before, as when QuickBooks answers only the start of the list", () => [bandFee("60", STUDENT, { Balance: 0 })]],
    ["an old one with an open balance, hidden by a credit of the same amount", () => [bandFee("61", FAMILY, { TxnDate: "2019-05-01", Balance: 85 })]],
    ["one dated on the first day a paid one is listed", () => [bandFee("62", FAMILY, { Balance: 0, TxnDate: new Date(Date.UTC(new Date().getUTCFullYear() - 1, new Date().getUTCMonth(), new Date().getUTCDate())).toISOString().slice(0, 10) })]],
  ])("%s", async (_what, made) => {
    await twoFamilies();
    const invoices = made();
    const ids = invoices.map((i) => String(i.Id));
    // Balances as they were, whatever the new invoice: a credit covers what it adds.
    stub.quirks.balances = false;
    for (const c of stub.customers) Object.assign(c, { Balance: ["7010", "8010"].includes(String(c.Id)) ? 85 : 0, BalanceWithJobs: ["7010", "8010"].includes(String(c.Id)) ? 85 : 0 });
    stub.invoices.push(...invoices as never[]);
    stub.onQuery = (q, rows) => (isTogether(q) ? rows.filter((r) => !ids.includes(String((r as Row).Id))) : rows);
    await run();
    expect((await moneyRow(FAMILY))!.invoices!.map((i) => i.qboId)).toEqual(expect.arrayContaining(ids));
    expect(await lastAudit()).toMatchObject({ readAgainAlone: 1 });
  });

  it("made and paid between the query and the lists: the family is read again, and has it", async () => {
    await twoFamilies();
    let done = false;
    stub.onApiRequest = (c) => { if (!done && queryOf(c).includes("Balance > '0'")) { done = true; stub.invoices.push(bandFee("70", STUDENT, { Balance: 0 })); } };
    await run();
    expect((await moneyRow(FAMILY))!.invoices!.map((i) => i.qboId)).toContain("70");
  });

  it.each<[string, (q: string, rows: Row[]) => unknown[] | { status: number; body: unknown }]>([
    ["refused", () => ({ status: 400, body: {} })],
    ["a server error", () => ({ status: 500, body: {} })],
    ["nothing to read", () => ({ status: 200, body: {} })],
    ["an invoice with no customer", (_q, rows) => [...rows, { Id: "999" }]],
    ["an invoice with no id", (_q, rows) => [...rows, { CustomerRef: { value: FAMILY } }]],
    ["an invoice twice", (_q, rows) => [...rows, rows[0]]],
  ])("the lists answered with %s: nothing read together is kept, and every family is read alone", async (_what, answer) => {
    for (const which of ["Balance > '0'", "TxnDate >="]) {
      await resetDb(); stub.reset();
      await twoFamilies();
      stub.invoices.push(bandFee("80", STUDENT, { Balance: 0 }));
      stub.onQuery = (q, rows) => (q.includes(which) ? answer(q, rows as Row[]) : rows);
      expect(await run()).toMatchObject({ finished: true, ok: true });
      expect((await moneyRow(FAMILY))!.invoices!.map((i) => i.qboId)).toContain("80");
      expect((await lastAudit()).couldNotRead).toBe(0);
      expect((await moneyRow(FAMILY))!.failedAt).toBeNull();
    }
  });

  it("keeps nothing of the lists: another customer's invoice is in no row, audit or setting, and gives nobody a reason to be read again", async () => {
    await twoFamilies();
    stub.invoices.push(inv("987654", "424242", { Balance: 12 }));
    await run();
    expect(await lastAudit()).toEqual({ families: 2, read: 2, couldNotRead: 0, readTogether: 2 });
    const said = JSON.stringify([await db.select().from(familyMoney), await db.select().from(auditLog), await db.select().from(setting)]);
    for (const s of ["987654", "424242"]) expect(said).not.toContain(s);
  });
});

describe("the 30 days a family is read alone after a refused answer", () => {
  const refuse = () => { stub.onQuery = (q, rows) => (isTogether(q) ? [...rows, inv("9001", "999")] : rows); };

  it("aren't ended by another failure, a good read or both, only by their own end", async () => {
    await twoFamilies();
    refuse();
    await run();
    expect(await lastAudit()).toMatchObject({ read: 0, couldNotRead: 2 });
    const until = (await moneyRow(FAMILY))!.readAloneUntil!;
    expect(until.getTime()).toBeGreaterThan(Date.now() + ALONE_AFTER_BAD_MS - 60_000);
    await run();
    expect(await lastAudit()).toMatchObject({ read: 2 });
    // A page load that fails in another way, and a later one that works.
    await setFreshSeconds(0);
    stub.dropApi = true;
    await loadFamilyMoney(rivera.identity.familyId);
    expect(await moneyRow(FAMILY)).toMatchObject({ failedCode: "unreachable", readAloneUntil: until });
    stub.dropApi = false;
    await ageMoney(FAMILY, RETRY_AFTER_FAILURE_MS + 1_000);
    await loadFamilyMoney(rivera.identity.familyId);
    expect((await moneyRow(FAMILY))!.readAloneUntil).toEqual(until);
    stub.calls.length = 0;
    await run();
    expect(invoiceQueries(stub).some(isTogether)).toBe(false);
  });

  it("aren't begun by a page load's bad answer, or by a family's own amount that can't be read", async () => {
    await twoFamilies();
    await setFreshSeconds(0);
    stub.oddInvoiceAnswer = { body: {} };
    await loadFamilyMoney(rivera.identity.familyId);
    stub.oddInvoiceAnswer = null;
    expect(await moneyRow(FAMILY)).toMatchObject({ failedCode: "bad_answer", readAloneUntil: null });
    stub.invoices.find((i) => i.Id === "2")!.TotalAmt = "a lot";
    await run(); await run();
    expect((await moneyRow(OTHER))!.readAloneUntil).toBeNull();
  });

  it("end with the same answer still wrong: the query is refused again, every figure is as last read, and nobody has another's", async () => {
    await twoFamilies();
    refuse();
    await run();
    stub.onQuery = null;
    await run();
    const before = new Map([FAMILY, OTHER].map((f) => [f, null as Row | null]));
    for (const f of before.keys()) { const { readAt, invoices, totalCents, customerChecks } = (await moneyRow(f))!; before.set(f, { readAt, invoices, totalCents, customerChecks }); }
    // However the 30 days end (here their own end; a family's deleted row, as at an unlink, is the only other way).
    await db.update(familyMoney).set({ readAloneUntil: new Date(Date.now() - 1) });
    stub.invoices.push(bandFee("90", FAMILY));
    refuse();
    await run();
    expect(await lastAudit()).toMatchObject({ read: 0, couldNotRead: 2 });
    for (const [f, was] of before) expect(await moneyRow(f)).toMatchObject(was!);
    // A day late, and no worse: the next run reads each alone.
    stub.calls.length = 0;
    await run();
    expect(invoiceQueries(stub).some(isTogether)).toBe(false);
    expect((await moneyRow(FAMILY))!.invoices!.map((i) => i.qboId).sort()).toEqual(["1", "90"]);
    expect((await moneyRow(OTHER))!.invoices!.map((i) => i.qboId)).toEqual(["2"]);
  });
});

describe("what isn't about any one family doesn't send them all to be read alone", () => {
  /** `n` more families of one customer each, read already. */
  async function withMore(n: number) {
    await twoFamilies();
    const { addToCache, fam } = await import("../helpers/roster-cache");
    const ids = Array.from({ length: n }, (_, i) => String(5000 + i));
    await addToCache(ids.map((id) => fam(id, `Family ${id}`)));
    stub.customers.push(...ids.map((Id) => ({ Id })));
    await run();
    stub.calls.length = 0;
    return ids;
  }

  it("an outage that families' page loads met: more than a few are read together as ever, and a few are read alone", async () => {
    const ids = await withMore(20);
    const fail = async (some: string[]) => { for (const id of some) await db.update(familyMoney).set({ failedAt: new Date(), failedCode: "timeout" }).where(eq(familyMoney.familyId, (await moneyRow(id))!.familyId)); };
    await fail(ids.slice(0, MOST_APART + 1));
    await run();
    expect(await lastAudit()).toMatchObject({ read: 22, readTogether: 22 });
    await fail(ids.slice(0, MOST_APART));
    await run();
    expect(await lastAudit()).toMatchObject({ read: 22, readTogether: 22 - MOST_APART });
  });

  it("a payment between the balances and the one customer read by id: both are read once more", async () => {
    await withMore(20);
    let paid = false;
    stub.onApiRequest = (c) => { if (!paid && /\/customer\/\d+$/.test(c.path)) { paid = true; stub.invoices[0]!.Balance = 40; stub.invoices[1]!.Balance = 50; } };
    await run();
    expect(paid).toBe(true);
    expect(await lastAudit()).toEqual({ families: 22, read: 22, couldNotRead: 0, readTogether: 22 });
    expect(stub.apiCalls().filter((c) => isBalances(queryOf(c)))).toHaveLength(3);
    expect((await moneyRow(FAMILY))!.totalCents).toBe(4000);
  });

  it("a one-time refusal of the balances, or of the lists: one family is read alone, and the rest together", async () => {
    for (const which of [isBalances, (q: string) => q.includes("TxnDate >=")]) {
      await resetDb(); stub.reset();
      await withMore(20);
      let refusals = 1;
      stub.onQuery = (q, rows) => (which(q) && refusals-- > 0 ? { status: 400, body: {} } : rows);
      await run();
      expect(await lastAudit()).toEqual({ families: 22, read: 22, couldNotRead: 0, readTogether: 21 });
      refusals = 99;
      await run();
      expect(await lastAudit()).toMatchObject({ read: 22, readOneAtATimeAfter: "http_400" });
    }
  });

  it("a new family, one made inactive, a lost place in the run and a new process: every other family is still read together", async () => {
    const ids = await withMore(20);
    const { addToCache, fam } = await import("../helpers/roster-cache");
    await addToCache([fam("6000", "New Family")]);
    stub.customers.push({ Id: "6000" });
    await run();
    expect(await lastAudit()).toMatchObject({ families: 23, read: 23, readTogether: 22 });
    await run();
    expect(await lastAudit()).toMatchObject({ read: 23, readTogether: 23 });
    const { qboCustomer } = await import("@/lib/db/schema");
    await db.update(qboCustomer).set({ active: false }).where(eq(qboCustomer.qboId, ids[3]!));
    await db.delete(setting).where(eq(setting.key, RUN_KEY));
    await run();
    expect(await lastAudit()).toMatchObject({ families: 22, read: 22, readTogether: 22 });
  });
});
