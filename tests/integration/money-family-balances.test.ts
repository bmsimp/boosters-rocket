import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accountingLink, auditLog, familyMoney, qboConnection, setting, type CustomerCheck } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { SHAPE_KEY } from "@/plugins/quickbooks/books/shape";
import { setRosterSource } from "@/plugins/quickbooks/books/source";
import { qboFamilyBalances } from "@/plugins/quickbooks/connection/client";
import { loadFamilyMoney, readFamilyForRun } from "@/plugins/quickbooks/money/family-money";
import { RUN_KEY, runMoneyJob } from "@/plugins/quickbooks/money/sweep";
import { resetDb, seedStaff } from "../helpers/db";
import { unlinkThroughThePress } from "../helpers/links";
import { connectCompany, familyRecordOf, invoiceQueries, moneyRow, setFreshSeconds, stubInvoice as inv } from "../helpers/money";
import { seedClub } from "../helpers/money-club";
import { referenceRun } from "../helpers/money-reference";
import { startQboStub, type QboStub, type StubCall } from "../helpers/qbo-stub";
import { addToCache, fam, par, seedShape, stu } from "../helpers/roster-cache";

/**
 * The worker's one query for a family's own balances (checkForRun() in src/plugins/quickbooks/money/family-money.ts): it
 * may only confirm what the last check found, that every balance agrees with the invoices just read. Whatever else it
 * says, and whatever is wrong with its answer, the family's customers are read by id and nothing of it is used. Over
 * the same books it says what reading each by id says: tests/integration/money-same-results.test.ts.
 */
vi.setConfig({ testTimeout: 60_000 });

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());
beforeEach(async () => { await resetDb(); stub.reset(); day = 0; });

type Row = Record<string, unknown>;
type Answer = unknown[] | { status: number; body: unknown };
const HOUR = 3_600_000;
let day = 0;
const run = (o: Parameters<typeof runMoneyJob>[0] = {}) => runMoneyJob({ paceMs: 0, now: new Date(Date.now() + ++day * 25 * HOUR), ...o });
const queryOf = (c: StubCall) => c.query.get("query") ?? "";
const isBalances = (q: string) => q.startsWith("select Id, Balance, ");
/** The balances query about family 10. */
const of10 = (q: string) => isBalances(q) && q.includes("'10'");
const balances = () => stub.apiCalls().map(queryOf).filter(isBalances);
const byId = () => stub.apiCalls().flatMap((c) => /\/customer\/(\d+)$/.exec(c.path)?.[1] ?? []);
const audits = async (action: string) => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action === action);
const lastRun = async () => (await audits("money.read_all")).at(-1)!.after;
const family = async (customer: string) => (await familyRecordOf(customer)) as AppFamilyId;
const books = (id: string) => stub.customers.find((c) => c.Id === id)!;
const amountsOf = (row: { customerChecks: CustomerCheck[] | null } | undefined) => row!.customerChecks!.map((c) => [c.customerQboId, c.balanceCents, c.invoicesCents, c.currency]);

const FAMILIES = ["10", "20", "30"];
/** Three families with a parent and a student each, whose balances agree with their invoices, each read by id once. */
async function threeFamilies() {
  await seedShape();
  await addToCache(FAMILIES.flatMap((f) => [fam(f, `Family ${f}`), par(`${f}1`, `Parent ${f}`, f, null), stu(`${f}2`, `Student ${f}`, f)]));
  await connectCompany(stub);
  stub.customers = FAMILIES.flatMap((f) => [{ Id: f, Balance: 85, BalanceWithJobs: 115 }, { Id: `${f}1`, Balance: 0, BalanceWithJobs: 0, ParentRef: { value: f } }, { Id: `${f}2`, Balance: 30, BalanceWithJobs: 30, ParentRef: { value: f } }]);
  stub.invoices = FAMILIES.flatMap((f) => [inv(`${f}001`, f), inv(`${f}002`, `${f}2`, { Balance: 30 })]);
  expect(await run()).toEqual({ ran: true, finished: true, ok: true });
  expect([balances(), byId()]).toEqual([[], ["10", "101", "102", "20", "201", "202", "30", "301", "302"]]); // each family's first check is by id
  stub.calls.length = 0;
}

describe("one family at a time", () => {
  it("reads a family's invoices and then, in one query, its own customers' balances, inactive ones too", async () => {
    await threeFamilies();
    books("102").Active = false;
    await run();
    const of = (f: string) => `('${f}','${f}1','${f}2')`;
    expect(stub.apiCalls().map(queryOf)).toEqual(FAMILIES.flatMap((f) => [
      `select * from Invoice where CustomerRef in ${of(f)} orderby Id startposition 1 maxresults 1000`,
      `select Id, Balance, BalanceWithJobs, CurrencyRef from Customer where Id in ${of(f)} and Active in (true, false)`,
    ]));
    expect(await moneyRow("10")).toMatchObject({ totalCents: 11_500, balanceWithJobsCents: 11_500 });
    expect(amountsOf(await moneyRow("10"))).toEqual([["10", 8_500, 8_500, "USD"], ["101", 0, 0, "USD"], ["102", 3_000, 3_000, "USD"]]);
    expect(await audits("money.balance_mismatch")).toEqual([]);
  });

  it("never names two families' customers in one request, whatever the answers", async () => {
    await threeFamilies();
    let n = 0;
    const odd: ((rows: Row[]) => Answer)[] = [(rows) => rows, (rows) => rows.slice(1), () => ({ status: 400, body: {} }), () => ({ status: 500, body: {} }), (rows) => rows.map((r) => ({ ...r, Balance: 1 }))];
    stub.onQuery = (q, rows) => (isBalances(q) ? odd[n++ % odd.length]!(rows) : rows);
    for (let i = 0; i < 5; i++) await run();
    expect(n).toBeGreaterThan(odd.length);
    for (const q of stub.apiCalls().map(queryOf).filter(Boolean)) {
      const ids = [...q.matchAll(/'(\d+)'/g)].map((m) => m[1]!);
      expect(ids.length).toBeGreaterThan(0);
      expect(new Set(ids.map((id) => id.slice(0, 2))).size, q).toBe(1);
    }
  });

  it("names only a family's own linked customers in each kind of club: a family under another, others under a family, a grouping customer, and nobody for a family with no record", async () => {
    await seedShape();
    const others = { active: false };
    await addToCache([
      fam("10", "Family 10"), stu("11", "Student 11", "10"), par("12", "Parent 12", "10", null), stu("13", "Inactive 13", "10", others),
      fam("20", "Nested in 10", { parentQboId: "10" }), stu("21", "Student 21", "20"),
      { qboId: "14", displayName: "A sponsor under 10", typeQboId: "M", parentQboId: "10" }, stu("111", "Under a student", "11"),
      { qboId: "90", displayName: "A group of families", typeQboId: "M" }, fam("30", "Family 30", { parentQboId: "90" }), stu("31", "Student 31", "30"), stu("91", "Under the group", "90"),
    ]);
    await connectCompany(stub);
    stub.quirks.balances = true;
    const under = (id: string) => ({ ParentRef: { value: id } });
    stub.customers = [{ Id: "10" }, { Id: "11", ...under("10") }, { Id: "12", ...under("10") }, { Id: "13", ...under("10"), Active: false }, { Id: "20", ...under("10") }, { Id: "21", ...under("20") },
      { Id: "14", ...under("10") }, { Id: "111", ...under("11") }, { Id: "90" }, { Id: "30", ...under("90") }, { Id: "31", ...under("30") }, { Id: "91", ...under("90") }];
    stub.invoices = [inv("1", "11"), inv("2", "21"), inv("3", "31"), inv("4", "14"), inv("5", "91")];
    await run();
    stub.calls.length = 0;
    await run();
    const idsIn = (qs: (string | null)[]) => qs.map((q) => [...q!.matchAll(/'(\d+)'/g)].map((m) => m[1]!));
    expect(idsIn(balances())).toEqual([["10", "11", "12"], ["20", "21"], ["30", "31"]]);
    expect(idsIn(invoiceQueries(stub))).toEqual(idsIn(balances()));
    expect(byId()).toEqual([]);
    // A family whose link was taken away is asked nothing about, and nor is anyone once the club's shape is gone.
    await db.delete(accountingLink).where(eq(accountingLink.familyId, await family("20")));
    stub.calls.length = 0;
    await run();
    expect(idsIn(balances())).toEqual([["10", "11", "12"], ["30", "31"]]);
    await db.delete(setting).where(eq(setting.key, SHAPE_KEY));
    stub.calls.length = 0;
    expect(await run()).toEqual({ ran: false });
    expect(stub.apiCalls()).toEqual([]);
  });

  it("in a flat club asks for no balances in a query: each family is one customer", async () => {
    await seedShape({ kind: "flat", memberTypeIds: ["M"] });
    await addToCache([{ qboId: "10", displayName: "Member 10", typeQboId: "M" }, { qboId: "11", displayName: "Under a member", typeQboId: "M", parentQboId: "10" }, { qboId: "20", displayName: "Another", typeQboId: "V" }]);
    await connectCompany(stub);
    stub.quirks.balances = true;
    stub.customers = [{ Id: "10" }, { Id: "11", ParentRef: { value: "10" } }, { Id: "20" }];
    for (let i = 0; i < 2; i++) { stub.calls.length = 0; await run(); }
    expect([balances(), byId()]).toEqual([[], ["10", "11"]]);
  });

  it("reads a family of one customer by id, which costs the same", async () => {
    await seedShape();
    await addToCache([fam("40", "Family 40")]);
    await connectCompany(stub);
    stub.customers = [{ Id: "40", Balance: 85, BalanceWithJobs: 85 }];
    stub.invoices = [inv("1", "40")];
    await run();
    stub.calls.length = 0;
    await run();
    expect([balances(), byId()]).toEqual([[], ["40"]]);
  });

  it("a parent's page reads as it always has: its invoices, and its own customer by id", async () => {
    await threeFamilies();
    await setFreshSeconds(0);
    expect((await loadFamilyMoney(await family("10"))).figures!.current).toBe(true);
    expect([invoiceQueries(stub).length, balances(), byId()]).toEqual([1, [], ["10"]]);
  });
});

describe("the answer is all of it or none of it", () => {
  const read = (ids: string[]) => qboFamilyBalances(ids, { reason: "money_run" });
  const IDS = ["10", "101", "102"];
  const other = { Id: "20", Balance: 777.77, BalanceWithJobs: 777.77 };
  const ODD: [string, (rows: Row[]) => unknown[]][] = [
    ["a customer missing", (rows) => rows.slice(1)],
    ["no customers", () => []],
    ["a customer of another family as well", (rows) => [...rows, other]],
    ["a customer of another family instead of one of its own", (rows) => [...rows.slice(1), other]],
    ["a customer twice and another missing", (rows) => [rows[0], rows[0], rows[1]]],
    ["a customer twice", (rows) => [...rows, rows[0]]],
    ["something that isn't a record", (rows) => [...rows.slice(1), null]],
    ["a record with no id", (rows) => rows.map((r, i) => (i ? r : { ...r, Id: undefined }))],
    ["an id that isn't text", (rows) => rows.map((r, i) => (i ? r : { ...r, Id: 10 }))],
    ["a balance left out", (rows) => rows.map((r, i) => (i === 1 ? { ...r, Balance: undefined } : r))],
    ["a balance that can't be read", (rows) => rows.map((r, i) => (i === 1 ? { ...r, Balance: "a lot" } : r))],
    ["a balance with jobs that can't be read", (rows) => rows.map((r, i) => (i === 1 ? { ...r, BalanceWithJobs: null } : r))],
  ];

  it.each(ODD)("with %s, nothing of the answer is used", async (_what, change) => {
    await threeFamilies();
    expect((await read(IDS))!.size).toBe(3);
    stub.onQuery = (q, rows) => (of10(q) ? change(rows) : rows);
    expect(await read(IDS)).toBeNull();
  });

  it.each<[string, (rows: Row[]) => Answer]>([
    ...ODD,
    ["refused", () => ({ status: 400, body: {} })],
    ["refused as too long", () => ({ status: 414, body: {} })],
    ["refused as too large", () => ({ status: 413, body: {} })],
    ["a Fault sent as if it worked", () => ({ status: 200, body: { Fault: {}, QueryResponse: { Customer: [other] } } })],
    ["not a query's answer", () => ({ status: 200, body: {} })],
    ["two customers' balances swapped, with the same total", (rows) => rows.map((r) => ({ ...r, Balance: r.Id === "10" ? 30 : r.Id === "102" ? 85 : 0 }))],
    ["another total, with each customer's own balance right", (rows) => rows.map((r) => (r.Id === "10" ? { ...r, BalanceWithJobs: 777.77 } : r))],
    ["another currency, where nothing is owed", (rows) => rows.map((r) => (r.Id === "101" ? { ...r, CurrencyRef: { value: "CAD" } } : r))],
    ["another currency than its invoices', which the check would leave out", (rows) => rows.map((r) => (r.Id === "102" ? { ...r, CurrencyRef: { value: "CAD" } } : r))],
  ])("the run, answered with %s, reads that family by id, and what is kept is what that says", async (_what, change) => {
    await threeFamilies();
    const before = (await moneyRow("10"))!;
    stub.onQuery = (q, rows) => (of10(q) ? change(rows) : rows);
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    expect([balances().length, byId()]).toEqual([3, IDS]);
    const after = (await moneyRow("10"))!;
    expect([after.totalCents, after.balanceWithJobsCents, after.customerChecks, after.mismatchAuditedAt, after.failedAt])
      .toEqual([before.totalCents, before.balanceWithJobsCents, before.customerChecks, null, null]);
    expect(await audits("money.balance_mismatch")).toEqual([]);
    expect(await lastRun()).toEqual({ families: 3, read: 3, couldNotRead: 0 });
    // Another family's amount, sent in this one's answer, is nowhere: not stored, audited or in the run's place.
    const kept = JSON.stringify([await db.select().from(familyMoney), await db.select().from(auditLog), await db.select().from(setting)], (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v));
    expect(kept).not.toMatch(/777\.77|77777/);
  });

  it("more customers than one query takes are asked about in several, in an address under 2,000 characters, and all of them or none are used", async () => {
    await connectCompany(stub);
    const ids = Array.from({ length: 60 }, (_, i) => String(BigInt("1000000000000000000") + BigInt(i)));
    stub.customers = ids.map((Id) => ({ Id, Balance: 1, BalanceWithJobs: 1 }));
    expect((await read(ids))!.size).toBe(60);
    const sent = stub.apiCalls();
    expect(sent.map((c) => [...queryOf(c).matchAll(/'(\d+)'/g)].length)).toEqual([50, 10]);
    for (const c of sent) expect(`https://quickbooks.api.intuit.com${c.path}?${c.query.toString()}`.length).toBeLessThan(2_000);
    stub.onQuery = (q, rows) => (q.includes(ids[59]!) ? rows.slice(1) : rows);
    expect(await read(ids)).toBeNull();
    stub.onQuery = (q, rows) => (q.includes(ids[59]!) ? { status: 400, body: {} } : rows);
    await expect(read(ids)).rejects.toMatchObject({ code: "http_400" });
    await expect(read(["10", "x"])).rejects.toMatchObject({ code: "bad_id" });
  });
});

describe("it may only confirm that there is still no difference", () => {
  it.each<[string, (row: typeof familyMoney.$inferSelect) => Partial<typeof familyMoney.$inferInsert>]>([
    ["a customer's difference on record", (r) => ({ customerChecks: r.customerChecks!.map((c, i) => (i === 1 ? { ...c, balanceCents: -500 } : c)) })],
    ["the total's difference on record", () => ({ balanceWithJobsCents: 11_000 })],
    ["no finished check on record, as after one that failed", () => ({ customerChecks: null, checkedAt: null })],
    ["a customer that wasn't in the last check", (r) => ({ customerChecks: r.customerChecks!.slice(0, 2) })],
    ["no balance for the whole family on record, as after a page's read of it failed", () => ({ balanceWithJobsCents: null })],
    ["a check of another company", () => ({ realmId: "9130000000000999" })],
  ])("with %s, the family is read by id, and no query is sent about its balances", async (_what, change) => {
    await threeFamilies();
    const id = await family("10");
    const [row] = await db.select().from(familyMoney).where(eq(familyMoney.familyId, id));
    await db.update(familyMoney).set(change(row!)).where(eq(familyMoney.familyId, id));
    await run();
    expect([balances().length, byId()]).toEqual([2, ["10", "101", "102"]]);
    stub.calls.length = 0;
    await run(); // which agreed, so the next is a query
    expect([balances().length, byId()]).toEqual([3, []]);
  });

  it("with invoices in two currencies, so that there is no total to compare, the family is read by id", async () => {
    await threeFamilies();
    stub.invoices.find((i) => i.Id === "10002")!.CurrencyRef = { value: "CAD" };
    books("102").CurrencyRef = { value: "CAD" };
    await run();
    stub.calls.length = 0;
    await run();
    expect([balances().length, byId()]).toEqual([2, ["10", "101", "102"]]);
    expect(await moneyRow("10")).toMatchObject({ currency: null, balanceWithJobsCents: 11_500 });
    // Once the other currency's is paid there is a total again, but the last check never compared one.
    stub.invoices.find((i) => i.Id === "10002")!.Balance = 0;
    Object.assign(books("102"), { Balance: 0, BalanceWithJobs: 0 });
    books("10").BalanceWithJobs = 85;
    stub.calls.length = 0;
    await run();
    expect([balances().length, byId()]).toEqual([2, ["10", "101", "102"]]);
    expect(await moneyRow("10")).toMatchObject({ currency: "USD", balanceWithJobsCents: 8_500 });
    stub.calls.length = 0;
    await run();
    expect([balances().length, byId()]).toEqual([3, []]);
  });

  it("a new difference is read by id before it is recorded, stays by id while it is on record, and is cleared by id", async () => {
    await threeFamilies();
    Object.assign(books("10"), { Balance: 65, BalanceWithJobs: 95 }); // a $20 credit
    await run();
    expect([balances().length, byId()]).toEqual([3, ["10", "101", "102"]]);
    expect(amountsOf(await moneyRow("10"))[0]).toEqual(["10", 6_500, 8_500, "USD"]);
    expect(await audits("money.balance_mismatch")).toHaveLength(1);
    // A query that says it is gone isn't believed, or sent.
    stub.calls.length = 0;
    stub.onQuery = (q, rows) => (of10(q) ? rows.map((r) => (r.Id === "10" ? { ...r, Balance: 85, BalanceWithJobs: 115 } : r)) : rows);
    await run();
    expect([balances().length, byId()]).toEqual([2, ["10", "101", "102"]]);
    expect(await moneyRow("10")).toMatchObject({ balanceWithJobsCents: 9_500 });
    stub.onQuery = null;
    Object.assign(books("10"), { Balance: 85, BalanceWithJobs: 115 });
    stub.calls.length = 0;
    await run();
    expect([balances().length, byId()]).toEqual([2, ["10", "101", "102"]]);
    expect(amountsOf(await moneyRow("10"))[0]).toEqual(["10", 8_500, 8_500, "USD"]);
    stub.calls.length = 0;
    await run();
    expect([balances().length, byId()]).toEqual([3, []]);
  });

  it("the known risk: a query that is wrong and agrees hides a new difference, until one that is right", async () => {
    await threeFamilies();
    Object.assign(books("10"), { Balance: 65, BalanceWithJobs: 95 });
    stub.onQuery = (q, rows) => (of10(q) ? rows.map((r) => (r.Id === "10" ? { ...r, Balance: 85, BalanceWithJobs: 115 } : r)) : rows);
    await run();
    expect(byId()).toEqual([]);
    expect(await audits("money.balance_mismatch")).toEqual([]);
    stub.onQuery = null;
    await run();
    expect(await moneyRow("10")).toMatchObject({ balanceWithJobsCents: 9_500 });
    expect(await audits("money.balance_mismatch")).toHaveLength(1);
  });

  it("the known risk ends once a parent's page has found the total different: the next run reads by id, however the query answers", async () => {
    await threeFamilies();
    Object.assign(books("10"), { Balance: 65, BalanceWithJobs: 95 });
    stub.onQuery = (q, rows) => (of10(q) ? rows.map((r) => (r.Id === "10" ? { ...r, Balance: 85, BalanceWithJobs: 115 } : r)) : rows);
    await run();
    expect(amountsOf(await moneyRow("10"))[0]).toEqual(["10", 8_500, 8_500, "USD"]);
    await setFreshSeconds(0);
    expect((await loadFamilyMoney(await family("10"))).figures!.credit).toBe(true);
    stub.calls.length = 0;
    await run();
    expect([balances().length, byId()]).toEqual([2, ["10", "101", "102"]]);
    expect(amountsOf(await moneyRow("10"))[0]).toEqual(["10", 6_500, 8_500, "USD"]);
  });

  it("a payment between the invoices and the balances is read by id, as ever", async () => {
    await threeFamilies();
    stub.onApiRequest = (c) => { if (of10(queryOf(c))) Object.assign(books("10"), { Balance: 0, BalanceWithJobs: 30 }); };
    await run();
    expect(byId()).toEqual(["10", "101", "102"]);
    expect(amountsOf(await moneyRow("10"))[0]).toEqual(["10", 0, 8_500, "USD"]);
  });
});

describe("a query that isn't answered", () => {
  /** How many times each failure is sent, at most, for one read: the one retry is for a server error, as for every read. */
  const FAILS: [string, number, (fails: (c: StubCall) => boolean) => void][] = [
    ["a server error", 2, (fails) => { stub.onApiRequest = (c) => { if (fails(c)) stub.failNext = 1; }; }],
    ["no answer", 1, (fails) => { stub.onApiRequest = (c) => { stub.dropApi = fails(c); }; }],
  ];
  const isRecord = (c: StubCall) => /\/customer\/\d+$/.test(c.path);
  const about10 = (c: StubCall) => of10(queryOf(c));
  const of10ById = (c: StubCall) => /\/customer\/10[12]?$/.test(c.path);
  const mended = () => { stub.onQuery = null; stub.onApiRequest = null; stub.dropApi = false; stub.failNext = 0; stub.calls.length = 0; };

  it.each(FAILS)("%s, with reads by id working: the check is made by id, whole, in the same run, and never missed in the next", async (_what, tries, fail) => {
    await threeFamilies();
    stub.invoices.push(inv("10009", "10"));
    Object.assign(books("10"), { Balance: 150, BalanceWithJobs: 180 }); // a $20 credit, new
    fail(about10);
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    expect([balances().length, byId()]).toEqual([tries + 2, ["10", "101", "102"]]);
    expect(await moneyRow("10")).toMatchObject({ totalCents: 20_000, balanceWithJobsCents: 18_000, failedAt: null });
    expect(amountsOf(await moneyRow("10"))).toEqual([["10", 15_000, 17_000, "USD"], ["101", 0, 0, "USD"], ["102", 3_000, 3_000, "USD"]]);
    expect(await audits("money.balance_mismatch")).toHaveLength(1);
    // With no difference, the query is asked again and fails again in each run, and the check is made in each.
    Object.assign(books("10"), { Balance: 170, BalanceWithJobs: 200 });
    for (let i = 0; i < 4; i++) {
      await run();
      expect((await moneyRow("10"))!.customerChecks, `run ${i}`).toHaveLength(3);
      expect((await moneyRow("10"))!.checkedAt, `run ${i}`).not.toBeNull();
    }
    expect(await lastRun()).toEqual({ families: 3, read: 3, couldNotRead: 0 });
  });

  it.each(FAILS)("%s, and the same for the first read by id: it stops there, nothing more is asked, and what is kept is what a failed read by id leaves", async (_what, tries, fail) => {
    await threeFamilies();
    stub.invoices.push(inv("10009", "10"));
    fail((c) => about10(c) || of10ById(c));
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    expect([balances().length, byId()]).toEqual([tries + 2, Array.from({ length: tries }, () => "10")]);
    const now = (await moneyRow("10"))!;
    expect(now).toMatchObject({ totalCents: 20_000, balanceWithJobsCents: null, checkedAt: null, customerChecks: null, failedAt: null, failedCode: null });
    expect(await lastRun()).toEqual({ families: 3, read: 3, couldNotRead: 0 });
    // The run as it was leaves the same, with the same failure of its first read by id.
    await referenceRun();
    const before = (await moneyRow("10"))!;
    const kept = (r: typeof now) => [r.invoices, r.totalCents, r.currency, r.balanceWithJobsCents, r.customerChecks, r.checkedAt, r.failedAt, r.failedCode, r.mismatchAuditedAt];
    expect(kept(now)).toEqual(kept(before));
    // And the next check is by id alone: with none on record, nothing says the query may be used.
    mended();
    Object.assign(books("10"), { Balance: 170, BalanceWithJobs: 200 });
    await run();
    expect([balances().length, byId()]).toEqual([2, ["10", "101", "102"]]);
  });

  it.each(FAILS)("%s, and the same for a later read by id: it stops there, with the family's own balance kept as ever", async (_what, tries, fail) => {
    await threeFamilies();
    fail((c) => about10(c) || c.path.endsWith("/customer/101"));
    await run();
    expect([balances().length, byId()]).toEqual([tries + 2, ["10", ...Array.from({ length: tries }, () => "101")]]);
    expect(await moneyRow("10")).toMatchObject({ balanceWithJobsCents: 11_500, customerChecks: null, checkedAt: null });
  });

  it.each([["too many requests", 429], ["a token refused, and refused again once refreshed", 401]])("%s: no read by id follows, the invoices are kept with no check, and the next check is by id", async (_what, status) => {
    await threeFamilies();
    stub.onQuery = (q, rows) => (of10(q) ? { status, body: {} } : rows);
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    expect([balances().length, byId()]).toEqual([4, []]); // twice for 10, as each of these is for every read
    expect(await moneyRow("10")).toMatchObject({ totalCents: 11_500, balanceWithJobsCents: null, checkedAt: null, customerChecks: null, failedAt: null });
    mended();
    await run();
    expect([balances().length, byId()]).toEqual([2, ["10", "101", "102"]]);
  });

  it("too many requests at the first read by id, after a server error: it stops there", async () => {
    await threeFamilies();
    stub.onQuery = (q, rows) => (of10(q) ? { status: 503, body: {} } : rows);
    stub.onApiRequest = (c) => { if (of10ById(c)) stub.rateLimitNext = 1; };
    await run();
    expect([balances().length, byId()]).toEqual([4, ["10", "10"]]);
    expect((await moneyRow("10"))!.customerChecks).toBeNull();
  });

  it.each([[false, ["10", "101", "102"]], [true, ["10"]]])("an answer that takes too long, with reads by id as slow: %s", async (slow, asked) => {
    await threeFamilies();
    stub.onApiRequest = (c) => (isBalances(queryOf(c)) || (slow && isRecord(c)) ? new Promise((r) => setTimeout(r, 1_500)) : undefined);
    expect(await readFamilyForRun(await family("10"), "10", { pace: async () => {}, timeoutMs: 500 })).toEqual({ ok: true });
    expect([balances().length, byId()]).toEqual([1, asked]);
    const row = (await moneyRow("10"))!;
    expect([row.totalCents, row.customerChecks?.length ?? null]).toEqual([11_500, slow ? null : 3]);
    await stub.idle();
  });

  it("the wake's time run out between the query and the reads by id: the family in hand is finished, and the next wake starts after it", async () => {
    await threeFamilies();
    const real = Date.now.bind(Date);
    let ahead = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
    try {
      stub.onQuery = (q, rows) => { if (!of10(q)) return rows; ahead = 5 * 60_000; return { status: 503, body: {} }; };
      expect(await run()).toEqual({ ran: true, finished: false, ok: true });
    } finally { clock.mockRestore(); }
    expect(byId()).toEqual(["10", "101", "102"]);
    expect((await moneyRow("10"))!.customerChecks).toHaveLength(3);
    expect((await db.select().from(setting).where(eq(setting.key, RUN_KEY)))[0]!.value).toMatchObject({ after: "10", read: 1, failed: 0 });
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    expect(invoiceQueries(stub).map((q) => /'(\d+)'/.exec(q!)![1])).toEqual(["10", "20", "30"]);
  });

  it("a parent's page opened while the family's query is timing out never waits for it: it shows what was last read, and asks nothing", async () => {
    await threeFamilies();
    await setFreshSeconds(0);
    const id = await family("10");
    let answered = false, page: { current: boolean; beforeTheAnswer: boolean } | null = null;
    stub.onApiRequest = async (c) => {
      if (!of10(queryOf(c))) return;
      const opened = loadFamilyMoney(id).then((m) => { page = { current: m.figures!.current, beforeTheAnswer: !answered }; });
      await new Promise((r) => setTimeout(r, 4_000));
      answered = true;
      await opened;
    };
    expect(await readFamilyForRun(id, "10", { pace: async () => {}, timeoutMs: 2_500 })).toEqual({ ok: true });
    expect(page).toEqual({ current: false, beforeTheAnswer: true });
    // The run's own requests alone, and it finished the check by id.
    expect([invoiceQueries(stub).length, balances().length, byId()]).toEqual([1, 1, ["10", "101", "102"]]);
    expect((await moneyRow("10"))!.customerChecks).toHaveLength(3);
    await stub.idle();
  });

  it("every query timing out, for two runs: each check is made by id, each wake keeps its deadline and moves on, and the run finishes", async () => {
    // The clock moves 15 seconds at each query, as its timeout would; the requests' own timeouts are shortened.
    const ids = await seedClub(stub, 40, 144);
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const shortened = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms === 15_000 ? 400 : ms));
    const real = Date.now.bind(Date);
    let ahead = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
    try {
      for (let i = 0; i < 2; i++) {
        stub.calls.length = 0;
        stub.onApiRequest = (c) => { if (!isBalances(queryOf(c))) return; ahead += 15_000; return new Promise((r) => setTimeout(r, 900)); };
        const now = new Date(Date.now() + ++day * 25 * HOUR);
        const wakes: { seconds: number; families: number; after: string | null }[] = [];
        for (let finished = false; !finished;) {
          expect(wakes.length).toBeLessThan(10);
          const started = Date.now(), before = invoiceQueries(stub).length;
          const answer = await runMoneyJob({ paceMs: 0, now });
          expect(answer).toMatchObject({ ran: true, ok: true });
          finished = (answer as { finished: boolean }).finished;
          const place = (await db.select().from(setting).where(eq(setting.key, RUN_KEY)))[0]!.value as { after: string | null };
          wakes.push({ seconds: (Date.now() - started) / 1_000, families: invoiceQueries(stub).length - before, after: place.after });
        }
        // At most the wake's four minutes and the family in hand, as ever, with at least one family kept in each.
        for (const w of wakes) {
          expect(w.seconds).toBeLessThan(4 * 60 + 15 + 5);
          expect(w.families).toBeGreaterThan(0);
        }
        expect(wakes.length).toBeGreaterThan(1);
        expect(wakes.at(-1)!.after).toBeNull();
        let done = 0;
        for (const w of wakes.slice(0, -1)) { done += w.families; expect(w.after).toBe(ids[done - 1]); }
        // Each family once, in order, with one query that timed out and then each of its customers by id.
        expect(invoiceQueries(stub).map((q) => /'(\d+)'/.exec(q!)![1])).toEqual(ids);
        expect([balances().length, byId().length]).toEqual([40, 144]);
        expect((await db.select().from(familyMoney)).filter((r) => r.customerChecks === null || r.checkedAt === null)).toEqual([]);
        expect(await lastRun()).toEqual({ families: 40, read: 40, couldNotRead: 0 });
        await stub.idle();
      }
    } finally { clock.mockRestore(); shortened.mockRestore(); }
  });

  it("keeps the gentle pace between the query, its retry and each read by id", async () => {
    await threeFamilies();
    const at: number[] = [];
    stub.onApiRequest = () => { at.push(Date.now()); };
    stub.onQuery = (q, rows) => (of10(q) ? { status: 503, body: {} } : rows);
    await run({ paceMs: 150 });
    expect(stub.peakApi).toBe(1);
    expect(at).toHaveLength(10); // six, the retry, and three by id
    expect(Math.min(...at.slice(1).map((t, i) => t - at[i]!))).toBeGreaterThanOrEqual(100);
  });

  it("one refused token is refreshed and the query sent again", async () => {
    await threeFamilies();
    let once = true;
    stub.onApiRequest = (c) => { if (once && of10(queryOf(c))) { once = false; stub.accessTokens.clear(); } };
    await run();
    expect([balances().length, byId()]).toEqual([4, []]);
    expect((await moneyRow("10"))!.customerChecks).toHaveLength(3);
  });
});

describe("what changes between a family's invoices and its balances", () => {
  /** As family 10's balances are asked for. */
  const atBalances = (change: () => unknown) => { let done = false; stub.onApiRequest = async (c) => { if (!done && of10(queryOf(c))) { done = true; await change(); } }; };

  it("the roster another company's: nothing read is kept", async () => {
    await threeFamilies();
    const id = await family("10"); // no link answers once the roster is another company's
    const row = async () => (await db.select().from(familyMoney).where(eq(familyMoney.familyId, id)))[0]!;
    const before = await row();
    stub.invoices.push(inv("10009", "10"));
    atBalances(() => db.transaction((tx) => setRosterSource(tx, "9130000000000999")));
    await run();
    const after = await row();
    expect([after.readAt, after.invoices, after.customerChecks, after.failedCode]).toEqual([before.readAt, before.invoices, before.customerChecks, "other_company"]);
  });

  it("another company connected: no balance is asked of it", async () => {
    await threeFamilies();
    let done = false;
    stub.onApiRequest = async () => { if (!done) { done = true; await db.update(qboConnection).set({ realmId: "9130000000000999" }); } };
    await run();
    expect([balances(), byId()]).toEqual([[], []]);
  });

  it("the family unlinked: the unlink waits for the read, and then no figures are left", async () => {
    await threeFamilies();
    const id = await family("10"), staff = await seedStaff({ email: "links@club.org" });
    let unlinked: Promise<unknown> | null = null;
    atBalances(() => { unlinked = unlinkThroughThePress(id, staff); });
    await run();
    await unlinked;
    expect(await db.select().from(familyMoney).where(eq(familyMoney.familyId, id))).toEqual([]);
  });

  it("its page loaded: it finds the family being read, asks QuickBooks nothing, and the run's figures are kept", async () => {
    await threeFamilies();
    await setFreshSeconds(0);
    const id = await family("10");
    stub.invoices.find((i) => i.Id === "10001")!.DueDate = "2027-03-04";
    let current: boolean | undefined;
    atBalances(async () => { current = (await loadFamilyMoney(id)).figures!.current; });
    await run();
    expect(current).toBe(false);
    expect([invoiceQueries(stub).length, balances().length, byId()]).toEqual([3, 3, []]);
    expect((await moneyRow("10"))!.invoices!.find((i) => i.qboId === "10001")!.dueDate).toBe("2027-03-04");
  });

  it("the wake's time run out: the family in hand is kept, and the next wake starts after it", async () => {
    await threeFamilies();
    const real = Date.now.bind(Date);
    let ahead = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
    try {
      atBalances(() => { ahead = 5 * 60_000; });
      expect(await run()).toEqual({ ran: true, finished: false, ok: true });
    } finally { clock.mockRestore(); }
    expect((await db.select().from(setting).where(eq(setting.key, RUN_KEY)))[0]!.value).toMatchObject({ after: "10", read: 1 });
    expect((await moneyRow("10"))!.customerChecks).toHaveLength(3);
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    expect(invoiceQueries(stub).map((q) => /'(\d+)'/.exec(q!)![1])).toEqual(["10", "20", "30"]);
    expect(await lastRun()).toEqual({ families: 3, read: 3, couldNotRead: 0 });
  });

  it("QuickBooks gone from then on: the run stops at the next family, and the unfinished check is never taken for one that agreed", async () => {
    await threeFamilies();
    stub.onApiRequest = (c) => { if (of10(queryOf(c))) stub.dropApi = true; };
    expect(await run()).toEqual({ ran: true, finished: true, ok: false });
    expect((await audits("money.read_all.failed")).at(-1)!.after).toEqual({ families: 3, read: 1, couldNotRead: 0, stoppedBy: "unreachable" });
    expect(await moneyRow("10")).toMatchObject({ customerChecks: null, totalCents: 11_500 });
    stub.onApiRequest = null; stub.dropApi = false;
    stub.calls.length = 0;
    await run();
    expect(invoiceQueries(stub).map((q) => /'(\d+)'/.exec(q!)![1])).toEqual(["20", "30"]);
    stub.calls.length = 0;
    await run();
    expect([balances().length, byId()]).toEqual([2, ["10", "101", "102"]]);
  });
});
