import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, familyMoney, qboConnection, setting, type CustomerCheck } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { setRosterSource } from "@/plugins/quickbooks/books/source";
import { qboFamilyBalances } from "@/plugins/quickbooks/connection/client";
import { loadFamilyMoney, readFamilyForRun } from "@/plugins/quickbooks/money/family-money";
import { RUN_KEY, runMoneyJob } from "@/plugins/quickbooks/money/sweep";
import { resetDb, seedStaff } from "../helpers/db";
import { unlinkThroughThePress } from "../helpers/links";
import { connectCompany, familyRecordOf, invoiceQueries, moneyRow, setFreshSeconds, stubInvoice as inv } from "../helpers/money";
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

  it("a payment between the invoices and the balances is read by id, as ever", async () => {
    await threeFamilies();
    stub.onApiRequest = (c) => { if (of10(queryOf(c))) Object.assign(books("10"), { Balance: 0, BalanceWithJobs: 30 }); };
    await run();
    expect(byId()).toEqual(["10", "101", "102"]);
    expect(amountsOf(await moneyRow("10"))[0]).toEqual(["10", 0, 8_500, "USD"]);
  });
});

describe("a query that fails as a read by id may", () => {
  it.each<[string, number, () => void]>([
    ["a server error", 2, () => { stub.onQuery = (q, rows) => (of10(q) ? { status: 503, body: {} } : rows); }],
    ["too many requests", 2, () => { stub.onQuery = (q, rows) => (of10(q) ? { status: 429, body: {} } : rows); }],
    ["a token refused, and refused again once refreshed", 2, () => { stub.onQuery = (q, rows) => (of10(q) ? { status: 401, body: {} } : rows); }],
    ["no answer", 1, () => { stub.onApiRequest = (c) => { stub.dropApi = of10(queryOf(c)); }; }],
  ])("%s: the invoices are kept with no check, as when a read by id fails, nothing more is asked about it, and the next check is by id", async (_what, tries, fail) => {
    await threeFamilies();
    stub.invoices.push(inv("10009", "10"));
    fail();
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    expect([balances().length, byId()]).toEqual([tries + 2, []]);
    expect(await moneyRow("10")).toMatchObject({ totalCents: 20_000, balanceWithJobsCents: null, checkedAt: null, customerChecks: null, failedAt: null });
    expect(await lastRun()).toEqual({ families: 3, read: 3, couldNotRead: 0 });
    stub.onQuery = null; stub.onApiRequest = null; stub.dropApi = false;
    Object.assign(books("10"), { Balance: 170, BalanceWithJobs: 200 });
    stub.calls.length = 0;
    await run();
    expect([balances().length, byId()]).toEqual([2, ["10", "101", "102"]]);
  });

  it("an answer that takes too long", async () => {
    await threeFamilies();
    stub.onApiRequest = (c) => (isBalances(queryOf(c)) ? new Promise((r) => setTimeout(r, 1_500)) : undefined);
    expect(await readFamilyForRun(await family("10"), "10", { pace: async () => {}, timeoutMs: 500 })).toEqual({ ok: true });
    expect([balances().length, byId()]).toEqual([1, []]);
    expect(await moneyRow("10")).toMatchObject({ totalCents: 11_500, customerChecks: null });
    await stub.idle();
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
