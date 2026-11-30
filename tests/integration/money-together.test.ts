import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, eq, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { auditLog, familyMoney, jobRun, qboConnection, qboCustomer, setting } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { invoiceDueDates } from "@/plugins/quickbooks/money/calendar-items";
import { loadFamilyMoney, RETRY_AFTER_FAILURE_MS } from "@/plugins/quickbooks/money/family-money";
import { ALONE_AFTER_BAD_MS, MONEY_JOB, MOST_AGAIN, RUN_KEY, runMoneyJob, WAKE_RESERVE_MS } from "@/plugins/quickbooks/money/sweep";
import { clearRosterOfOtherCompany, setRosterSource } from "@/plugins/quickbooks/books/source";
import { linksOfCustomers } from "@/plugins/quickbooks/links/links";
import { accountingOff, resetDb, seedStaff, untilALockIsAwaited } from "../helpers/db";
import { connectCompany, familyRecordOf, invoiceQueries, moneyRow, setFreshSeconds, stubInvoice as inv } from "../helpers/money";
import { MONEY_REALM } from "../helpers/parent";
import { startQboStub, type QboStub, type StubCall } from "../helpers/qbo-stub";
import { addToCache, fam, par, seedShape, stu } from "../helpers/roster-cache";
import { relinkFamily, unlinkThroughThePress } from "../helpers/links";

/**
 * The worker's read of many families together (src/plugins/quickbooks/money/sweep.ts, kept by keepBatchedRead()): that
 * no family ever gets another's, whatever QuickBooks answers; that nothing uncertain is kept; every step failing and
 * every race with a page load, a change of link, roster or company; the run's place; and the requests made. That it
 * says what a read of each family alone says is tests/integration/money-same-results.test.ts.
 */
vi.setConfig({ testTimeout: 60_000 });

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());
beforeEach(async () => { await resetDb(); stub.reset(); });

type Row = Record<string, unknown>;
const HOUR = 3_600_000;
let day = 0;
/** One whole run, a day after the last. */
const run = (o: Parameters<typeof runMoneyJob>[0] = {}) => runMoneyJob({ paceMs: 0, now: new Date(Date.now() + ++day * 25 * HOUR), ...o });
const audits = async (action: string) => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action === action);
const lastAudit = async () => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action.startsWith("money.read_all")).at(-1)!.after as Row;
/** What that run kept from reading families together, taken out of what the rest of it says. */
const rest = (said: Row) => Object.fromEntries(Object.entries(said).filter(([key]) => key !== "readTogether"));
const queryOf = (c: StubCall) => c.query.get("query") ?? "";
const isBalances = (q: string) => q.startsWith("select Id, Balance, BalanceWithJobs, CurrencyRef from Customer");
const isTogether = (q: string) => /from Invoice/.test(q) && q.includes("'10'") && q.includes("'402'");
/** The requests since the last time, by kind. */
const asked = () => {
  const calls = stub.apiCalls();
  const said = { balances: calls.filter((c) => isBalances(queryOf(c))).length, byId: calls.filter((c) => /\/customer\/\d+$/.test(c.path)).length, invoices: invoiceQueries(stub).length, all: calls.length };
  stub.calls.length = 0;
  return said;
};
const ids = async () => (await db.select({ id: familyMoney.familyId, invoices: familyMoney.invoices }).from(familyMoney));
const invoicesOf = async (family: string) => ((await moneyRow(family))?.invoices ?? []).map((i) => i.qboId);

const FAMILIES = ["10", "20", "30", "40"];
/** Four families with a parent and a student each, read once already, so the next run reads them together. */
async function fourFamilies() {
  day = 0;
  await seedShape();
  await addToCache(FAMILIES.flatMap((f) => [fam(f, `Family ${f}`), par(`${f}1`, `Parent ${f}`, f, null), stu(`${f}2`, `Student ${f}`, f)]));
  await connectCompany(stub);
  stub.quirks.balances = true;
  stub.customers = FAMILIES.flatMap((f) => [{ Id: f, DisplayName: `Secret Name ${f}` }, ...["1", "2"].map((k) => ({ Id: `${f}${k}`, DisplayName: `Secret Name ${f}${k}`, ParentRef: { value: f } }))]);
  stub.invoices = [inv("1001", "10", { CustomerMemo: { value: "Title of ten" } }), inv("1002", "102", { Balance: 30 }), inv("2001", "202", { CustomerMemo: { value: "Title of twenty" } }), inv("3001", "30"), inv("4001", "402")];
  expect(await run()).toEqual({ ran: true, finished: true, ok: true });
  expect(asked()).toEqual({ balances: 0, byId: 12, invoices: 4, all: 16 }); // the first read of each family is always alone
}
const family = async (customer: string) => (await familyRecordOf(customer)) as AppFamilyId;
const unlink = async (customer: string) => unlinkThroughThePress(await family(customer), await seedStaff({ email: "links@club.org" }));

describe("a family's first read is alone, and after it families are read together", () => {
  it("in one query, between two reads of the balances, with one customer read by id", async () => {
    await fourFamilies();
    stub.invoices.push(inv("2002", "20", { Balance: 10 }));
    stub.invoices[0]!.Balance = 0;
    const before = Date.now();
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    expect(stub.peakApi).toBe(1);
    expect(stub.apiCalls().map((c) => queryOf(c) || c.path.split("/").pop())).toEqual([
      "select Id, Balance, BalanceWithJobs, CurrencyRef from Customer orderby Id startposition 1 maxresults 1000", "10",
      `select * from Invoice where CustomerRef in (${FAMILIES.flatMap((f) => [f, `${f}1`, `${f}2`]).map((id) => `'${id}'`).join(",")}) orderby Id startposition 1 maxresults 1000`,
      // The list of every invoice, from its last row again, and what comes after it: nothing, so that is its end.
      "select Id, CustomerRef from Invoice orderby Id startposition 1 maxresults 1000",
      `select Id, CustomerRef from Invoice orderby Id startposition ${stub.invoices.length} maxresults 1000`,
      `select Id, CustomerRef from Invoice orderby Id startposition ${stub.invoices.length + 1} maxresults 1000`,
      "select Id, Balance, BalanceWithJobs, CurrencyRef from Customer orderby Id startposition 1 maxresults 1000",
    ]);
    expect(stub.apiCalls()[2]!.query.get("include")).toBe("invoiceLink");
    expect(await moneyRow("10")).toMatchObject({ totalCents: 3000, realmId: MONEY_REALM, balanceWithJobsCents: 3000 });
    expect(await moneyRow("20")).toMatchObject({ totalCents: 9500 });
    const row = (await moneyRow("20"))!;
    expect(row.customerChecks).toHaveLength(3);
    // The figures are as of when the query was sent, and the check as of when both reads of the balances were in.
    expect(row.readAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(row.checkedAt!.getTime()).toBeGreaterThanOrEqual(row.readAt!.getTime());
    expect(row.updatedAt.getTime()).toBeGreaterThanOrEqual(row.checkedAt!.getTime());
    expect((await db.select().from(jobRun)).at(-1)!.detail).toBe("Read 4 families.");
    expect(await lastAudit()).toEqual({ families: 4, read: 4, couldNotRead: 0, readTogether: 4 });
  });

  it("keeps the gentle pace between every two requests", async () => {
    await fourFamilies();
    const at: number[] = [];
    stub.onApiRequest = () => { at.push(Date.now()); };
    await run({ paceMs: 150 });
    expect(at).toHaveLength(7);
    expect(Math.min(...at.slice(1).map((t, i) => t - at[i]!))).toBeGreaterThanOrEqual(100);
  });
});

describe("no family ever gets another's", () => {
  /** What each family's row, page and calendar hold, as text. */
  const everything = async () => {
    await setFreshSeconds(366 * 86_400); // a page shows what is stored
    return new Map(await Promise.all(FAMILIES.map(async (f) => {
      const id = await family(f);
      return [f, JSON.stringify([await moneyRow(f), await loadFamilyMoney(id), await invoiceDueDates({ familyId: id, from: "2026-01-01", to: "2027-12-31" })])] as const;
    })));
  };
  const own: Record<string, string[]> = { 10: ["1001", "1002", "Title of ten"], 20: ["2001", "Title of twenty"], 30: ["3001"], 40: ["4001"] };
  const noneOfAnothers = async () => {
    for (const [f, text] of await everything()) for (const [other, theirs] of Object.entries(own)) if (other !== f) for (const s of theirs) expect(text, `${f} holds ${s} of ${other}`).not.toContain(s);
  };

  it("when QuickBooks answers as it should", async () => {
    await fourFamilies();
    await run();
    expect(asked().all).toBe(7);
    await noneOfAnothers();
    expect((await everything()).get("10")).toContain("Title of ten");
  });

  const odd: [string, (rows: Row[]) => unknown[]][] = [
    ["an invoice of a customer nobody asked about", (rows) => [...rows, inv("9001", "999", { CustomerMemo: { value: "A stranger's" } })]],
    ["an invoice with no customer", (rows) => [...rows.slice(1), { ...rows[0], CustomerRef: undefined }]],
    ["an invoice whose customer is a number", (rows) => [...rows.slice(1), { ...rows[0], CustomerRef: { value: 10 } }]],
    ["an invoice with no id", (rows) => [...rows.slice(1), { ...rows[0], Id: undefined }]],
    ["an invoice twice", (rows) => [...rows, rows[0]]],
    ["one invoice for two families", (rows) => [...rows, { ...rows[0], CustomerRef: { value: "20" } }]],
    ["something that isn't an invoice", (rows) => [...rows, null]],
  ];
  it.each(odd)("with %s: nothing is kept for anyone in the query, all are counted as not read, and tomorrow's run asks about each alone", async (_what, change) => {
    await fourFamilies();
    const before = new Map(await Promise.all(FAMILIES.map(async (f) => [f, (await moneyRow(f))!] as const)));
    stub.invoices.push(inv("2003", "20"));
    stub.onQuery = (q, rows) => (isTogether(q) ? change(rows) : rows);
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    expect(asked()).toMatchObject({ invoices: 1, byId: 1 }); // nobody is read alone on the strength of it
    for (const f of FAMILIES) {
      const now = (await moneyRow(f))!, was = before.get(f)!;
      expect(now).toEqual({ ...was, failedAt: now.failedAt, failedCode: "bad_together", updatedAt: now.updatedAt, readAloneUntil: now.readAloneUntil });
      expect(now.readAloneUntil!.getTime() - now.failedAt!.getTime()).toBeGreaterThan(ALONE_AFTER_BAD_MS - 60_000);
      expect(now.failedAt!.getTime()).toBeGreaterThan(was.readAt!.getTime());
    }
    expect(rest(await lastAudit())).toEqual({ families: 4, read: 0, couldNotRead: 4 });
    // Nothing of the answer is in the audit log, the run's record or its place.
    const said = JSON.stringify([await db.select().from(auditLog), await db.select().from(jobRun), await db.select().from(setting).where(eq(setting.key, RUN_KEY))]);
    for (const s of ["9001", "999", "stranger", "Title of", "Secret Name"]) expect(said).not.toContain(s);

    await run();
    expect(asked()).toMatchObject({ invoices: 4, byId: 12 });
    expect(rest(await lastAudit())).toEqual({ families: 4, read: 4, couldNotRead: 0 });
    expect(await invoicesOf("20")).toContain("2003");
    await noneOfAnothers();

    // Read well alone, they still aren't read together for 30 days: only then might the same answer spoil them again.
    await run();
    expect(asked()).toMatchObject({ balances: 0, invoices: 4 });
    await db.update(familyMoney).set({ readAloneUntil: new Date(Date.now() - HOUR) });
    stub.onQuery = null;
    await run();
    expect(asked().all).toBe(7);
  });

  it("with every answer about many families refused: two queries' families at most aren't read, and the rest of the run reads alone", async () => {
    await fourFamilies();
    const more = Array.from({ length: 110 }, (_, i) => String(5000 + i));
    await addToCache(more.map((id) => fam(id, `Family ${id}`)));
    stub.customers.push(...more.map((Id) => ({ Id })));
    await run(); asked();
    stub.onQuery = (q, rows) => ((/in \(([^)]*)\)/.exec(q)?.[1] ?? "").split(",").length > 3 ? [...rows, inv("9001", "999")] : rows);
    await run();
    // Fifty customers a query: the four families and 38 more, then 50; the other 22 are read alone and kept.
    expect(rest(await lastAudit())).toEqual({ families: 114, read: 22, couldNotRead: 92, readOneAtATimeAfter: "bad_answer" });
    expect((await moneyRow("5109"))!.failedAt).toBeNull();
    stub.onQuery = null;
    await run();
    expect(rest(await lastAudit())).toEqual({ families: 114, read: 114, couldNotRead: 0 });
  });

  /** The four families and 110 more of one customer each: three queries, of which the second asks about 5038 to 5087. */
  async function threeQueries() {
    await fourFamilies();
    const more = Array.from({ length: 110 }, (_, i) => String(5000 + i));
    await addToCache(more.map((id) => fam(id, `Family ${id}`)));
    stub.customers.push(...more.map((Id) => ({ Id })));
    await run(); asked();
  }
  const isSecondQuery = (q: string) => q.includes("'5050'") && q.split("','").length > 3;
  const savedBatch = async () => ((await db.select().from(setting).where(eq(setting.key, RUN_KEY)))[0]!.value as { batch?: { refused: { id: string; version: string }[] } }).batch;

  it("a refused answer is stamped at once, and a run that stops before its families keeps them apart in the next one", async () => {
    await threeQueries();
    stub.onQuery = (q, rows) => (isSecondQuery(q) ? [...rows, inv("9001", "999")] : rows);
    // QuickBooks goes out of reach once the three queries have been answered.
    stub.onApiRequest = (c) => { if (isBalances(queryOf(c)) && stub.apiCalls().some((x) => queryOf(x).includes("'5109'"))) stub.dropApi = true; };
    expect(await run()).toEqual({ ran: true, finished: true, ok: false });
    for (const id of ["5038", "5050", "5087"]) expect(await moneyRow(id)).toMatchObject({ failedCode: "bad_together" });
    expect((await moneyRow("5037"))!.failedAt).toBeNull();
    expect(await lastAudit()).toMatchObject({ stoppedBy: "unreachable", read: 0 });
    stub.onApiRequest = null; stub.dropApi = false; stub.onQuery = null;
    stub.calls.length = 0;
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    const together = invoiceQueries(stub).filter((q) => q!.split("','").length > 3).join(" ");
    for (const id of ["'5038'", "'5050'", "'5087'"]) expect(together).not.toContain(id);
    expect(await lastAudit()).toMatchObject({ read: 114, couldNotRead: 0 });
  });

  it("a refused answer is counted by a later wake of the same run, which asks nothing about its families, and only the portal's own ids are kept for it", async () => {
    await threeQueries();
    const real = Date.now.bind(Date);
    let ahead = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
    try {
      stub.onQuery = (q, rows) => {
        if (isSecondQuery(q)) return [...rows, inv("9001", "999")];
        // The round is dropped at its second balances, as the wake's time runs out.
        if (isBalances(q) && stub.apiCalls().some((c) => queryOf(c).includes("'5109'"))) { ahead = 5 * 60_000; return { status: 500, body: {} }; }
        return rows;
      };
      expect(await run()).toEqual({ ran: true, finished: false, ok: true });
    } finally { clock.mockRestore(); }
    const expected = await Promise.all(Array.from({ length: 50 }, (_, i) => family(String(5038 + i))));
    expect((await savedBatch())!.refused.map((r) => r.id).sort()).toEqual(expected.map(String).sort());
    for (const r of (await savedBatch())!.refused) expect([Object.keys(r).sort(), r.version]).toEqual([["id", "version"], expect.stringMatching(/^\d+$/)]);
    // Every id kept is one of the portal's own (above), and the rest of it is counts: nothing QuickBooks sent.
    const counts = Object.fromEntries(Object.entries((await savedBatch())!).filter(([key]) => key !== "refused"));
    expect(counts).toEqual({ most: 50, failed: 1, again: 0, bad: 1, kept: 0, off: null });
    stub.onQuery = null;
    stub.calls.length = 0;
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    for (const id of ["'5038'", "'5050'", "'5087'"]) expect(invoiceQueries(stub).join(" ")).not.toContain(id);
    expect(await lastAudit()).toMatchObject({ families: 114, read: 64, couldNotRead: 50 });
    expect(await savedBatch()).toBeUndefined();
  });

  it("a refusal saved for a later wake is dropped for a family relinked, or read by its page, since: it is read for what it is now", async () => {
    await threeQueries();
    await setFreshSeconds(0);
    const real = Date.now.bind(Date);
    let ahead = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
    try {
      stub.onQuery = (q, rows) => {
        if (isSecondQuery(q)) return [...rows, inv("9001", "999")];
        if (isBalances(q) && stub.apiCalls().some((c) => queryOf(c).includes("'5109'"))) { ahead = 5 * 60_000; return { status: 500, body: {} }; }
        return rows;
      };
      expect(await run()).toEqual({ ran: true, finished: false, ok: true });
    } finally { clock.mockRestore(); }
    stub.onQuery = null;
    const relinked = await family("5050"), paged = await family("5060");
    await relinkFamily(relinked, { qboId: "6000", name: "The New Customer", typeQboId: "F" });
    stub.customers.push({ Id: "6000" });
    stub.invoices.push(inv("7001", "6000"), inv("7002", "5060", { Balance: 40 }));
    // A page asks again once the wait after a failed try, the refusal's stamp, is over.
    const later = vi.spyOn(Date, "now").mockImplementation(() => real() + RETRY_AFTER_FAILURE_MS + 5_000);
    try { expect((await loadFamilyMoney(paged)).figures).toMatchObject({ totalCents: 4000 }); } finally { later.mockRestore(); }
    stub.invoices.find((i) => i.Id === "7002")!.Balance = 30;
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    expect(await db.select().from(familyMoney).where(eq(familyMoney.familyId, relinked))).toMatchObject([{ totalCents: 8500, failedCode: null }]);
    expect((await moneyRow("5060"))!.totalCents).toBe(3000);
    // The 48 others are counted; so is 5050, a customer with no family now.
    expect(await lastAudit()).toMatchObject({ families: 115, read: 66, couldNotRead: 49, passedOverWithNoRecord: 1 });
  });

  it("with the rows deleted by a change of shape after an answer was refused, its families are read, not counted as refused", async () => {
    await threeQueries();
    let deleted = false;
    stub.onQuery = (q, rows) => (isSecondQuery(q) ? [...rows, inv("9001", "999")] : rows);
    stub.onApiRequest = async (c) => { if (!deleted && queryOf(c).includes("'5109'")) { deleted = true; await db.delete(familyMoney); } };
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    expect(deleted).toBe(true);
    expect(await lastAudit()).toMatchObject({ families: 114, read: 114, couldNotRead: 0 });
    expect(await moneyRow("5050")).toMatchObject({ totalCents: 0, failedAt: null });
  });

  it("with the first answer refused and then QuickBooks out of reach, its families are counted and the run stops at the next one, as it would have", async () => {
    await threeQueries();
    stub.onQuery = (q, rows) => (isTogether(q) ? [...rows, inv("9001", "999")] : rows);
    stub.onApiRequest = (c) => { if (stub.apiCalls().some((x) => isTogether(queryOf(x))) && !isTogether(queryOf(c))) stub.dropApi = true; };
    expect(await run()).toEqual({ ran: true, finished: true, ok: false });
    expect(await lastAudit()).toMatchObject({ read: 0, couldNotRead: 42, stoppedBy: "unreachable" });
    expect((await db.select().from(setting).where(eq(setting.key, RUN_KEY)))[0]!.value).toMatchObject({ after: "5037", stoppedAt: { qboId: "5038", times: 1 } });
    expect(await moneyRow("5038")).toMatchObject({ failedCode: "unreachable" });
    stub.onApiRequest = null; stub.dropApi = false;
  });

  it("a refused answer counts as a failure for its families even when the round it came in is dropped", async () => {
    await threeQueries();
    let failures = 2; // the second balances, and its second try
    stub.onQuery = (q, rows) => {
      if (isSecondQuery(q)) return [...rows, inv("9001", "999")];
      if (isBalances(q) && stub.apiCalls().some((c) => isTogether(queryOf(c))) && failures-- > 0) return { status: 500, body: {} };
      return rows;
    };
    await run();
    // The second query's 50 families; the first's and the third's are read again, the first family alone.
    expect(rest(await lastAudit())).toEqual({ families: 114, read: 64, couldNotRead: 50 });
    expect(await moneyRow("5050")).toMatchObject({ failedCode: "bad_together" });
    expect((await moneyRow("20"))!.failedAt).toBeNull();
    expect((await moneyRow("5109"))!.failedAt).toBeNull();
  });

  it("with another family's invoice under this family's customer, as QuickBooks says it is: it is the customer's family's and nobody else's", async () => {
    await fourFamilies();
    stub.invoices[0]!.CustomerRef = { value: "30" };
    await run();
    expect(await invoicesOf("10")).toEqual(["1002"]);
    expect(await invoicesOf("30")).toEqual(["1001", "3001"]);
  });

  it("with an amount of one family's that can't be read: that family alone isn't read", async () => {
    await fourFamilies();
    stub.invoices[0]!.TotalAmt = "a lot";
    await run();
    expect(asked().all).toBe(8); // its own read, which judges it
    expect((await moneyRow("10"))!).toMatchObject({ failedCode: "bad_answer", totalCents: 11500 });
    expect((await moneyRow("20"))!.failedAt).toBeNull();
    expect(rest(await lastAudit())).toEqual({ families: 4, read: 3, couldNotRead: 1, readAgainAlone: 1 });
  });

  it("asks only about linked families' own customers: none unlinked, inactive, or of another kind", async () => {
    await fourFamilies();
    await addToCache([{ qboId: "109", displayName: "A Sponsor", typeQboId: "M", parentQboId: "10" }, stu("108", "Left Last Year", "10", { active: false })]);
    stub.customers.push({ Id: "109", ParentRef: { value: "10" } }, { Id: "108", ParentRef: { value: "10" }, Active: false });
    await unlink("20");
    stub.calls.length = 0;
    await run();
    const sent = invoiceQueries(stub).join(" ");
    expect(sent).toContain("'10','101','102'");
    for (const id of ["'108'", "'109'", "'20'", "'201'", "'202'"]) expect(sent).not.toContain(id);
  });

  it("keeps in memory only the balances it needs, and stores and audits none of the others", async () => {
    await fourFamilies();
    stub.customers.push({ Id: "777", DisplayName: "A Vendor", Balance: 77777.77 });
    await run();
    const said = JSON.stringify([await db.select().from(familyMoney), await db.select().from(auditLog), await db.select().from(setting)]);
    expect(said).not.toContain("7777777");
    expect(said).not.toContain("77777.77");
  });
});

describe("a payment or a change between the reads", () => {
  /** Runs `change` once, as the first request `when` picks arrives. */
  const once = (when: (c: StubCall) => boolean, change: () => unknown) => {
    let done = false;
    stub.onApiRequest = async (c) => { if (!done && when(c)) { done = true; await change(); } };
  };
  const pay = () => { stub.invoices.find((i) => i.Id === "3001")!.Balance = 0; };

  it.each<[string, (c: StubCall) => boolean]>([
    ["between the balances and the invoices", (c) => isTogether(queryOf(c))],
    ["between the invoices and the balances again", () => isBalances(queryOf(stub.apiCalls().at(-1)!)) && stub.apiCalls().some((c) => isTogether(queryOf(c)))],
  ])("%s raises no false difference: that family alone is read again, and the others keep theirs", async (_when, when) => {
    await fourFamilies();
    once(when, pay);
    await run();
    expect(asked()).toMatchObject({ balances: 2, invoices: 2, byId: 1 + 3 });
    expect(await moneyRow("30")).toMatchObject({ totalCents: 0, balanceWithJobsCents: 0 });
    expect((await moneyRow("30"))!.customerChecks!.every((c) => c.balanceCents === c.invoicesCents)).toBe(true);
    expect(await audits("money.balance_mismatch")).toEqual([]);
    expect(rest(await lastAudit())).toEqual({ families: 4, read: 4, couldNotRead: 0, readAgainAlone: 1 });
  });

  it("hides no real difference: a payment that leaves a credit, seen half way, is read again", async () => {
    await fourFamilies();
    // $85 open, then: the balances say $85, a $50 payment is made and $50 of an old credit appears, then the invoices.
    once((c) => isTogether(queryOf(c)), () => { stub.quirks.balances = false; for (const c of stub.customers) Object.assign(c, { Balance: c.Id === "30" ? 35 : 0, BalanceWithJobs: c.Id === "30" ? 35 : 0 }); });
    await run();
    expect((await moneyRow("30"))!.customerChecks!.find((c) => c.customerQboId === "30")).toMatchObject({ balanceCents: 3500, invoicesCents: 8500 });
    expect((await audits("money.balance_mismatch")).map((a) => a.targetId)).toContain(String(await family("30")));
  });

  it("reads a family with a new difference again before it says so, and one whose difference is on record no more", async () => {
    await fourFamilies();
    const credit = () => { stub.quirks.balances = false; for (const c of stub.customers) Object.assign(c, { Balance: 0, BalanceWithJobs: 0 }); for (const [id, own, all] of [["10", 85, 115], ["102", 30, 30], ["202", 85, 85], ["20", 0, 85], ["30", 60, 60], ["40", 0, 85], ["402", 85, 85]] as const) Object.assign(stub.customers.find((c) => c.Id === id)!, { Balance: own, BalanceWithJobs: all }); };
    credit(); // 30 has a $25 credit
    await run();
    expect(asked()).toMatchObject({ invoices: 2, byId: 4 });
    expect(await audits("money.balance_mismatch")).toHaveLength(1);
    await db.update(familyMoney).set({ mismatchAuditedAt: new Date(Date.now() - 48 * HOUR) });
    await run();
    expect(asked().all).toBe(7);
    expect(await audits("money.balance_mismatch")).toHaveLength(2); // a day later it is audited again, as ever
    stub.quirks.balances = true; // the credit is gone: a fresh read says so, too
    await run();
    expect(asked()).toMatchObject({ invoices: 2, byId: 4 });
    expect((await moneyRow("30"))!.customerChecks!.every((c) => c.balanceCents === c.invoicesCents)).toBe(true);
  });

  it(`reads at most ${MOST_AGAIN} again and then stops reading together, so it never asks much more than it once did`, async () => {
    await fourFamilies();
    await addToCache(Array.from({ length: 60 }, (_, i) => fam(String(5000 + i), `Family ${5000 + i}`)));
    stub.customers.push(...Array.from({ length: 60 }, (_, i) => ({ Id: String(5000 + i), DisplayName: "x" })));
    stub.invoices.push(...Array.from({ length: 60 }, (_, i) => inv(String(6000 + i), String(5000 + i))));
    await run();
    asked();
    // Every query about several families loses these families' invoices: each stored one is missing from it.
    stub.onQuery = (q, rows) => ((/in \(([^)]*)\)/.exec(q)?.[1] ?? "").split(",").length > 3 ? rows.filter((r) => !String((r as Row).Id).startsWith("6")) : rows);
    await run();
    const after = asked();
    expect(rest(await lastAudit())).toEqual({ families: 64, read: 64, couldNotRead: 0, readAgainAlone: 60, readOneAtATimeAfter: "read_again" });
    expect(after.all).toBeLessThanOrEqual(12 + 4 + 120 + 5);
    expect(await moneyRow("5059")).toMatchObject({ totalCents: 8500 });
    // The next run starts afresh, and reads together.
    stub.onQuery = null;
    await run();
    expect(asked().all).toBe(8);
  });

  it("never takes an invoice as gone because a query for many families left it out", async () => {
    await fourFamilies();
    stub.onQuery = (q, rows) => (isTogether(q) ? rows.filter((r) => (r as Row).Id !== "1001" && (r as Row).Id !== "2001") : rows);
    stub.invoices[2]!.Balance = 0; // a paid one, which no balance would miss
    await run();
    expect(await invoicesOf("10")).toEqual(["1001", "1002"]);
    expect(await invoicesOf("20")).toEqual(["2001"]);
    expect(await lastAudit()).toMatchObject({ read: 4, readAgainAlone: 2 });
  });
});

describe("a page load and the run", () => {
  const whileAsking = (change: () => Promise<unknown>) => {
    let done = false;
    stub.onApiRequest = async (c) => { if (!done && isTogether(queryOf(c))) { done = true; await change(); } };
  };

  // Each of these changes a due date, which moves no balance, once the query for many families has answered: so nothing
  // but the version of the family's row can tell that its part of that answer is the older one.
  const OLD = "2026-12-01", NEW = "2027-03-04";
  const moveDueDate = () => { stub.invoices.find((i) => i.Id === "3001")!.DueDate = NEW; };
  const dueDate = async () => (await moneyRow("30"))!.invoices!.find((i) => i.qboId === "3001")!.dueDate;
  const isSecondBalances = (c: StubCall) => isBalances(queryOf(c)) && stub.apiCalls().some((x) => isTogether(queryOf(x)));
  const isPages = (c: StubCall) => queryOf(c).includes("in ('30','301','302')");
  const atSecondBalances = (change: () => Promise<unknown>) => {
    let done = false;
    const before = stub.onApiRequest;
    stub.onApiRequest = async (c) => { await before?.(c); if (!done && isSecondBalances(c)) { done = true; await change(); } };
  };
  const readAgain = async () => {
    expect(await dueDate()).toBe(NEW);
    expect(rest(await lastAudit())).toEqual({ families: 4, read: 4, couldNotRead: 0, readAgainAlone: 1 });
    expect(asked().invoices).toBe(3); // the query for many, the page's, and the family's own
  };

  it.each([0, -HOUR, HOUR])("a page load begun after the query and kept before the family's turn is never replaced, its clock %i ms from the worker's", async (skew) => {
    await fourFamilies();
    await setFreshSeconds(0);
    expect(await dueDate()).toBe(OLD);
    atSecondBalances(async () => {
      moveDueDate();
      await loadFamilyMoney(await family("30"));
      const at = new Date(Date.now() + skew);
      await db.update(familyMoney).set({ readAt: at, updatedAt: at }).where(eq(familyMoney.familyId, await family("30")));
    });
    await run();
    await readAgain();
  });

  /** A page load whose own request is held until release(); it holds its family's lock from before that. */
  async function heldPage() {
    await setFreshSeconds(0);
    const id = await family("30");
    let release!: () => void, sent!: () => void;
    const held = new Promise<void>((r) => { release = r; }), asking = new Promise<void>((r) => { sent = r; });
    let first = true;
    stub.onApiRequest = async (c) => { if (first && isPages(c)) { first = false; sent(); await held; } };
    const page = loadFamilyMoney(id);
    await asking;
    return { page, release };
  }

  it("a page load begun before the query, answered after it and kept before the family's turn, is never replaced", async () => {
    await fourFamilies();
    const { page, release } = await heldPage();
    atSecondBalances(async () => { moveDueDate(); release(); await page; });
    await run();
    await readAgain();
  });

  it("a page load begun before the query that still holds the family's lock at its turn is waited for, and never replaced", async () => {
    await fourFamilies();
    const { page, release } = await heldPage();
    let waited = false;
    atSecondBalances(async () => {
      moveDueDate();
      // Let the run go on to the family's turn, where it waits for the lock the page holds.
      void untilALockIsAwaited().then(() => { waited = true; release(); });
    });
    await run();
    expect((await page).figures!.open.find((i) => i.qboId === "3001")!.dueDate).toBe(NEW);
    expect(waited).toBe(true);
    await readAgain();
  });

  // These write the row without the family's lock: each is under way, not committed, when the family's turn comes.
  it.each<[string, (tx: Tx, id: AppFamilyId) => Promise<unknown>]>([
    ["a stale mark, its clock an hour behind", (tx, id) => tx.update(familyMoney).set({ staleAt: new Date(Date.now() - HOUR) }).where(eq(familyMoney.familyId, id))],
    ["the rows deleted, as a change of shape does, with a name changed", async (tx) => {
      await tx.delete(familyMoney);
      await tx.update(qboCustomer).set({ displayName: "A New Name" }).where(eq(qboCustomer.qboId, "302"));
    }],
  ])("%s, under way at the family's turn, is waited for and seen", async (what, change) => {
    await fourFamilies();
    const id = await family("30");
    let waited = false, committed: Promise<unknown> = Promise.resolve();
    atSecondBalances(async () => {
      moveDueDate();
      await new Promise<void>((changed) => {
        committed = db.transaction(async (tx) => {
          await change(tx, id);
          changed();
          await untilALockIsAwaited();
          waited = true;
        });
      });
    });
    await run();
    await committed;
    expect(waited).toBe(true);
    expect(await dueDate()).toBe(NEW);
    if (what.startsWith("the rows")) expect((await moneyRow("30"))!.customerChecks!.find((c) => c.customerQboId === "302")!.name).toBe("A New Name");
  });

  it("a page load that answered before the query was sent is older, and the query's figures replace it", async () => {
    await fourFamilies();
    await setFreshSeconds(0);
    await loadFamilyMoney(await family("30"));
    stub.invoices.find((i) => i.Id === "3001")!.Balance = 40;
    asked();
    await run();
    expect(asked().all).toBe(7);
    expect((await moneyRow("30"))!.totalCents).toBe(4000);
  });

  it("a buy-out invoice made while the families are read together sends that family to be read again", async () => {
    await fourFamilies();
    whileAsking(async () => { await db.update(familyMoney).set({ staleAt: new Date() }).where(eq(familyMoney.familyId, await family("20"))); });
    await run();
    const row = (await moneyRow("20"))!;
    expect(row.readAt!.getTime()).toBeGreaterThanOrEqual(row.staleAt!.getTime());
    expect((await lastAudit()).readAgainAlone).toBe(1);
  });

  it("holds no family's lock while QuickBooks is asked about many: a page load goes through at once", async () => {
    await fourFamilies();
    await setFreshSeconds(0);
    let current: boolean | undefined;
    whileAsking(async () => { current = (await loadFamilyMoney(await family("40"))).figures!.current; });
    await run();
    expect(current).toBe(true);
  });
});

describe("what changes while the families are read together", () => {
  const during = (change: () => Promise<unknown>, when: (q: string) => boolean = isTogether) => {
    let done = false;
    stub.onApiRequest = async (c) => { if (!done && when(queryOf(c))) { done = true; await change(); } };
  };

  it("an unlinked family is passed over, and no row is made for it again", async () => {
    await fourFamilies();
    const id = await family("20");
    during(() => unlink("20"));
    await run();
    expect(await db.select().from(familyMoney).where(eq(familyMoney.familyId, id))).toEqual([]);
    expect(rest(await lastAudit())).toEqual({ families: 4, read: 3, couldNotRead: 1, readAgainAlone: 1 });
  });

  it("a student moved to another family takes its invoices with it, and neither family keeps what was read before", async () => {
    await fourFamilies();
    during(() => db.update(qboCustomer).set({ parentQboId: "30" }).where(eq(qboCustomer.qboId, "102")));
    await run();
    expect(await invoicesOf("10")).toEqual(["1001"]);
    expect(await invoicesOf("30")).toEqual(["1002", "3001"]);
    expect((await lastAudit()).readAgainAlone).toBe(2);
  });

  it("a family made inactive is passed over with nothing stamped", async () => {
    await fourFamilies();
    during(() => db.update(qboCustomer).set({ active: false }).where(eq(qboCustomer.qboId, "20")));
    const before = await moneyRow("20");
    await run();
    expect(await moneyRow("20")).toEqual(before);
    expect(rest(await lastAudit())).toEqual({ families: 4, read: 3, couldNotRead: 1, readAgainAlone: 1 });
  });

  it.each<[string, () => Promise<unknown>]>([
    ["QuickBooks disconnected", () => db.update(qboConnection).set({ realmId: null, refreshTokenCiphertext: null, refreshTokenKeyId: null })],
    ["QuickBooks turned off", async () => { await accountingOff(); await db.update(qboConnection).set({ realmId: null, refreshTokenCiphertext: null, refreshTokenKeyId: null }); }],
    ["another company connected", () => db.update(qboConnection).set({ realmId: "9130000000000999" })],
    ["the roster another company's", () => db.transaction((tx) => setRosterSource(tx, "9130000000000999"))],
    ["a change of company", () => clearRosterOfOtherCompany("9130000000000999", { actor: { door: "system", id: null, label: "test" }, ip: null })],
  ])("%s: nothing more is asked and nothing read is kept, whichever request it comes at", async (what, change) => {
    for (const at of [isBalances, isTogether, (q: string) => isBalances(q) && stub.apiCalls().some((c) => isTogether(queryOf(c)))]) {
      await resetDb(); stub.reset();
      await fourFamilies();
      const before = new Map((await db.select().from(familyMoney)).map((r) => [String(r.familyId), r]));
      for (const i of stub.invoices) i.Balance = 1;
      let sentBefore = 0;
      during(async () => { await change(); sentBefore = stub.apiCalls().length; }, at);
      // With another company than the roster's connected, no family's link answers: each is passed over, as ever.
      expect(await run()).toEqual({ ran: true, finished: true, ok: what === "another company connected" || what === "the roster another company's" });
      expect(stub.apiCalls()).toHaveLength(sentBefore);
      for (const r of await db.select().from(familyMoney)) expect([r.readAt, r.invoices, r.customerChecks]).toEqual([before.get(String(r.familyId))!.readAt, before.get(String(r.familyId))!.invoices, before.get(String(r.familyId))!.customerChecks]);
      stub.onApiRequest = null;
    }
  });

  it.each<[string, (q: string) => boolean]>([
    ["while the invoices are asked for", isTogether],
    ["after everything has been asked for", (q) => isBalances(q) && stub.apiCalls().some((c) => isTogether(queryOf(c)))],
  ])("QuickBooks turned off alone, its connection not yet forgotten, %s: nothing more is asked and nothing is kept", async (_when, when) => {
    await fourFamilies();
    for (const i of stub.invoices) i.DueDate = "2027-03-04";
    const before = await db.select().from(familyMoney).orderBy(asc(familyMoney.familyId));
    let sentBefore = 0;
    during(async () => { await accountingOff(); sentBefore = stub.apiCalls().length; }, when);
    expect(await run()).toEqual({ ran: true, finished: true, ok: false });
    expect(stub.apiCalls()).toHaveLength(sentBefore);
    expect(await db.select().from(familyMoney).orderBy(asc(familyMoney.familyId))).toEqual(before);
  });

  it("a run ended from outside keeps no place and no outcome", async () => {
    await fourFamilies();
    during(async () => {
      await db.update(jobRun).set({ finishedAt: new Date(), outcome: "failed", detail: "ended" }).where(isNull(jobRun.outcome));
      await db.delete(setting).where(eq(setting.key, RUN_KEY));
    });
    const before = await ids();
    expect(await run()).toEqual({ ran: true, finished: true, ok: false });
    expect(await ids()).toEqual(before);
    expect(await db.select().from(setting).where(eq(setting.key, RUN_KEY))).toEqual([]);
    expect((await db.select().from(jobRun).where(eq(jobRun.job, MONEY_JOB))).at(-1)!.detail).toBe("ended");
  });
});

describe("the run's place, held against whatever ends the run", () => {
  it("no run starts, and no place is kept, when another company is connected just as it would", async () => {
    await fourFamilies();
    const place = { runId: null, after: "30", startedAfter: null, read: 0, failed: 0, requested: null, stoppedAt: null };
    await db.insert(setting).values({ key: RUN_KEY, value: place }).onConflictDoUpdate({ target: setting.key, set: { value: place } });
    const runs = await db.select().from(jobRun);
    // The new company is stored, and its clear has looked for a run to end, before this run's row is there: hold the
    // insert back until then, as the clear would be under way.
    let insertWaits!: () => void;
    const waiting = new Promise<void>((r) => { insertWaits = r; });
    const holding = db.transaction(async (tx) => {
      await tx.execute(sql`lock table job_run in share row exclusive mode`);
      insertWaits();
      await untilALockIsAwaited();
      await db.update(qboConnection).set({ realmId: "9130000000000999" });
    });
    await waiting;
    expect(await run()).toEqual({ ran: false });
    await holding;
    expect(await db.select().from(jobRun)).toEqual(runs);
    expect((await db.select().from(setting).where(eq(setting.key, RUN_KEY)))[0]!.value).toMatchObject({ runId: null, after: "30" });
    expect(stub.apiCalls()).toEqual([]);
  });

  it("a run being ended, not yet committed, as its place is saved is waited for, and its place stays forgotten", async () => {
    await fourFamilies();
    let waited = false, committed: Promise<unknown> = Promise.resolve(), done = false;
    stub.onApiRequest = async (c) => {
      if (done || !isBalances(queryOf(c)) || !stub.apiCalls().some((x) => isTogether(queryOf(x)))) return;
      done = true;
      await new Promise<void>((changed) => {
        // As clearMoneyRecords() does: the run's row, and then the place.
        committed = db.transaction(async (tx) => {
          await tx.update(jobRun).set({ finishedAt: new Date(), outcome: "failed", detail: "ended" }).where(isNull(jobRun.outcome));
          changed(); // the run still sees itself open
          await untilALockIsAwaited();
          waited = true;
          await tx.delete(setting).where(eq(setting.key, RUN_KEY));
        });
      });
    };
    expect(await run()).toEqual({ ran: true, finished: true, ok: false });
    await committed;
    expect(waited).toBe(true);
    expect(await db.select().from(setting).where(eq(setting.key, RUN_KEY))).toEqual([]);
  });

  it("is saved after each family a round keeps, and a whole round forgets the failures before it", async () => {
    await fourFamilies();
    await run({ budgetMs: 0 });
    const [state] = await db.select().from(setting).where(eq(setting.key, RUN_KEY));
    await db.update(setting).set({ value: { ...(state!.value as Row), batch: { most: 50, failed: 2, again: 0, bad: 0, kept: 0, refused: [], off: null } } }).where(eq(setting.key, RUN_KEY));
    stub.invoices = stub.invoices.filter((i) => i.Id !== "3001"); // 30 is to be read again alone
    let place: Row | undefined;
    // As its own request arrives, what a crash here would leave.
    stub.onApiRequest = async (c) => { if (queryOf(c).includes("in ('30','301','302')")) place = (await db.select().from(setting).where(eq(setting.key, RUN_KEY)))[0]!.value as Row; };
    await run();
    expect(place).toMatchObject({ after: "20", read: 2, batch: { failed: 0, kept: 2 } });
  });
});

describe("every request failing", () => {
  it.each<[string, (q: string) => boolean]>([
    ["the first balances", (q) => isBalances(q) && !stub.apiCalls().some((c) => isTogether(queryOf(c)))],
    ["the invoices", isTogether],
    ["the second balances", (q) => isBalances(q) && stub.apiCalls().some((c) => isTogether(queryOf(c)))],
  ])("%s: nothing is kept of them, and every family is read alone as ever", async (_what, failing) => {
    for (const answer of [{ status: 500, body: {} }, { status: 503, body: {} }, { status: 400, body: {} }, { status: 200, body: {} }, { status: 200, body: { Fault: { Error: [] } } }]) {
      await resetDb(); stub.reset();
      await fourFamilies();
      stub.invoices.push(inv("2004", "20", { Balance: 5 }));
      const failsAll = { n: 0 };
      stub.onQuery = (q, rows) => {
        if (isTogether(q)) setImmediate(() => { stub.invoices.find((i) => i.Id === "1001")!.DueDate = "2027-03-04"; });
        if (failing(q)) { failsAll.n++; return answer; }
        return rows;
      };
      const first = (f: (q: string) => boolean) => f !== isTogether && failsAll.n > 0 && stub.apiCalls().some((c) => isTogether(queryOf(c)));
      expect(await run()).toEqual({ ran: true, finished: true, ok: true });
      // Nothing came that could be read, so it is nobody's failure: none is stamped.
      expect(await lastAudit()).toMatchObject({ read: 4, couldNotRead: 0 });
      expect(await invoicesOf("20")).toContain("2004");
      for (const f of FAMILIES) expect((await moneyRow(f))!.failedAt).toBeNull();
      // Nothing the many were read by is what is stored: the invoice's due date moved after their query, moving no balance.
      if (failing !== isTogether && first(failing)) expect((await moneyRow("10"))!.invoices!.find((i) => i.qboId === "1001")!.dueDate).toBe("2027-03-04");
      expect((await moneyRow("20"))!.customerChecks).toHaveLength(3);
      expect(await audits("money.balance_mismatch")).toEqual([]);
    }
  });

  it("the read by id: with it failing, or saying something else than the query, no family is read together", async () => {
    await fourFamilies();
    stub.onQuery = (q, rows) => (isBalances(q) ? rows.map((r) => ({ ...r, BalanceWithJobs: (r as Row).Balance })) : rows); // a query that gives another figure
    await run();
    expect(rest(await lastAudit())).toEqual({ families: 4, read: 4, couldNotRead: 0, readOneAtATimeAfter: "balances_differ" });
    expect((await moneyRow("10"))!.balanceWithJobsCents).toBe(11500);
    // A query that leaves out a currency the read by id has.
    for (const c of stub.customers) c.CurrencyRef = { value: "CAD" };
    for (const i of stub.invoices) i.CurrencyRef = { value: "CAD" };
    stub.onQuery = (q, rows) => (isBalances(q) ? rows.map((r) => ({ ...r, CurrencyRef: undefined })) : rows);
    await run();
    expect(await lastAudit()).toMatchObject({ readOneAtATimeAfter: "balances_differ" });
    expect((await moneyRow("10"))!.customerChecks!.map((c) => c.currency)).toEqual(["CAD", "CAD", "CAD"]);
  });

  it("QuickBooks out of reach: the run stops at the family it would have, and only that family is stamped", async () => {
    await fourFamilies();
    stub.dropApi = true;
    expect(await run()).toEqual({ ran: true, finished: true, ok: false });
    expect(stub.apiCalls().length).toBeLessThanOrEqual(2 * 2);
    expect(await moneyRow("10")).toMatchObject({ failedCode: "unreachable" });
    expect((await moneyRow("20"))!.failedAt).toBeNull();
    expect(await lastAudit()).toMatchObject({ stoppedBy: "unreachable", read: 0 });
    stub.dropApi = false;
    // It is read alone by the next run, and the others together; after that, all of them together.
    await run(); asked();
    expect(await lastAudit()).toMatchObject({ read: 4 });
    await run();
    expect(asked().all).toBe(7);
  });

  it("the form refused: smaller queries are tried, then one family at a time for the rest of that run, and the audit says so; the next run tries again", async () => {
    await fourFamilies();
    let most = 3; // QuickBooks takes a list of this many
    stub.onQuery = (q, rows) => ((/in \(([^)]*)\)/.exec(q)?.[1] ?? "").split(",").length > most ? { status: 400, body: {} } : rows);
    await run();
    expect(asked()).toEqual({ balances: 1, byId: 1 + 12, invoices: 3 + 4, all: 1 + 13 + 7 });
    expect(rest(await lastAudit())).toEqual({ families: 4, read: 4, couldNotRead: 0, readOneAtATimeAfter: "http_400" });
    most = 50;
    await run();
    expect(asked().all).toBe(7);
  });

  it.each([504, 200])("a query too long for QuickBooks to answer (status %i, with nothing to read) is cut down until one is answered, and none of it counts against the families", async (status) => {
    await fourFamilies();
    await addToCache(Array.from({ length: 60 }, (_, i) => fam(String(5000 + i), `Family ${5000 + i}`)));
    stub.customers.push(...Array.from({ length: 60 }, (_, i) => ({ Id: String(5000 + i) })));
    await run(); asked();
    stub.onQuery = (q, rows) => ((/in \(([^)]*)\)/.exec(q)?.[1] ?? "").split(",").length > 25 ? { status, body: {} } : rows);
    await run();
    // One family is read alone after the query of 50, and the other 63 together in queries of 25 at most.
    expect(await lastAudit()).toEqual({ families: 64, read: 64, couldNotRead: 0, readTogether: 63 });
    expect(asked()).toMatchObject({ balances: 3, byId: 1 + 3 });
  });

  it("a page load's one refusal of the list form ends once the run's query works", async () => {
    await fourFamilies();
    await setFreshSeconds(0);
    stub.refuseInQuery = true;
    await loadFamilyMoney(await family("30"));
    asked();
    await loadFamilyMoney(await family("30"));
    expect(asked().invoices).toBe(3); // one customer at a time, remembered
    stub.refuseInQuery = false;
    await run();
    expect(asked().all).toBe(7);
    await loadFamilyMoney(await family("30"));
    expect(asked().invoices).toBe(1);
  });

  it("a query that is too long for QuickBooks is cut down to one it takes, whole families still", async () => {
    await fourFamilies();
    await addToCache(Array.from({ length: 60 }, (_, i) => fam(String(5000 + i), `Family ${5000 + i}`)));
    stub.customers.push(...Array.from({ length: 60 }, (_, i) => ({ Id: String(5000 + i) })));
    await run(); asked();
    stub.onQuery = (q, rows) => ((/in \(([^)]*)\)/.exec(q)?.[1] ?? "").split(",").length > 30 ? { status: 414, body: {} } : rows);
    await run();
    expect(asked()).toEqual({ balances: 2, byId: 1, invoices: 1 + 3, all: 10 }); // one refused, then 72 customers in threes of 25 at most
    expect(rest(await lastAudit())).toEqual({ families: 64, read: 64, couldNotRead: 0 });
  });
});

describe("more than one page", () => {
  const manyInvoices = (n: number) => stub.invoices.push(...Array.from({ length: n }, (_, i) => inv(String(10_000 + i), i % 2 ? "201" : "301", { Balance: 0 })));

  it("reads every page before anything is kept, each starting at the last row of the one before", async () => {
    await fourFamilies();
    manyInvoices(2_300);
    await run(); // none of them is missing from anything stored, so the query for many families is enough
    expect(invoiceQueries(stub).filter((q) => isTogether(q!)).map((q) => /startposition (\d+)/.exec(q!)![1])).toEqual(["1", "1000", "1999"]);
    expect((await moneyRow("20"))!.invoices).toHaveLength(101);
    expect(asked().all).toBe(3 + 2 + 1 + 5); // the query, the balances, one customer, and the list to its end
  });

  it.each([1, 1000, 1999])("the page at %i failing: nothing of the others is kept, and every family is read alone", async (start) => {
    await fourFamilies();
    manyInvoices(2_300);
    const rowsBefore = await db.select().from(familyMoney);
    let seen: unknown = null;
    stub.onQuery = (q, rows) => {
      if (!isTogether(q) || !q.includes(`startposition ${start} `)) return rows;
      seen = true;
      return { status: 500, body: {} };
    };
    // Cut the run off at the first family read alone, to see what the pages that did arrive left behind.
    stub.onApiRequest = (c) => { stub.dropApi = seen === true && !isBalances(queryOf(c)) && !isTogether(queryOf(c)); };
    await run();
    expect(seen).toBe(true);
    for (const r of await db.select().from(familyMoney)) expect([r.readAt, r.invoices]).toEqual((({ readAt, invoices }) => [readAt, invoices])(rowsBefore.find((b) => b.familyId === r.familyId)!));
  });

  it.each<[string, () => void]>([
    ["a row taken out of a page already read (the next would be skipped)", () => { stub.invoices = stub.invoices.filter((i) => i.Id !== "10005"); }],
    ["a row put into a page already read (the last would come twice)", () => { stub.invoices.push(inv("9999", "20")); }],
    ["everything gone", () => { stub.invoices = []; }],
    ["the last row of a page changed", () => { Object.assign(stub.invoices.find((i) => i.Id === "10993")!, { DueDate: "2028-01-01" }); Object.assign(stub.invoices.find((i) => i.Id === "10994")!, { DueDate: "2028-01-01" }); Object.assign(stub.invoices.find((i) => i.Id === "10995")!, { DueDate: "2028-01-01" }); }],
  ])("%s between two pages is caught, and every family's own read decides", async (_what, change) => {
    await fourFamilies();
    manyInvoices(1_500);
    let done = false;
    stub.onApiRequest = (c) => { if (!done && isTogether(queryOf(c)) && queryOf(c).includes("startposition 1000 ")) { done = true; change(); } };
    await run();
    expect(done).toBe(true);
    // The query's second page isn't taken with its first: a family is read alone, and then the rest are asked about again.
    expect(invoiceQueries(stub).filter((q) => q!.includes("'402'") && q!.includes("startposition 1 ")).length).toBeGreaterThan(1);
    expect(await lastAudit()).toMatchObject({ read: 4, couldNotRead: 0 });
    const kept = (id: string) => stub.invoices.filter((i) => Number(i.Balance) > 0 && ["20", "201", "202"].includes((i.CustomerRef as { value: string }).value) && i.Id === id).length;
    expect((await invoicesOf("20")).includes("9999")).toBe(kept("9999") === 1);
    expect((await invoicesOf("20")).includes("2001")).toBe(kept("2001") === 1);
  });

  it.each<[string, (rows: Row[]) => unknown[]]>([
    ["a wanted customer twice", (rows) => [...rows, rows.find((r) => r.Id === "402")]],
    ["a customer with no id", (rows) => [...rows, { Balance: 5 }]],
    ["more rows than a page holds", (rows) => [...rows, ...Array.from({ length: 1_000 }, (_, i) => ({ Id: String(70_000 + i) }))]],
  ])("balances with %s are refused whole, and every family is read alone", async (_what, change) => {
    await fourFamilies();
    stub.onQuery = (q, rows) => (isBalances(q) ? change(rows) : rows);
    await run();
    expect(asked()).toMatchObject({ balances: 3, invoices: 4, byId: 12 }); // tried three times, a family read alone each time
    expect(rest(await lastAudit())).toEqual({ families: 4, read: 4, couldNotRead: 0, readOneAtATimeAfter: "bad_answer" });
  });

  it("reads the balances over every page the company needs", async () => {
    await fourFamilies();
    await addToCache(Array.from({ length: 40 }, (_, i) => fam(String(5000 + i), `Family ${5000 + i}`)));
    stub.customers.push(...Array.from({ length: 40 }, (_, i) => ({ Id: String(5000 + i) })));
    await run(); asked();
    stub.customers.unshift(...Array.from({ length: 1_500 }, (_, i) => ({ Id: String(100_000 + i) })));
    stub.customers.push({ Id: "1", Balance: 3 }, ...Array.from({ length: 1_000 }, (_, i) => ({ Id: String(1_000 + i) })));
    stub.customers = [...new Map(stub.customers.map((c) => [c.Id, c])).values()];
    await run();
    expect(asked()).toMatchObject({ balances: 2 * 3, byId: 1 });
    expect(rest(await lastAudit())).toEqual({ families: 44, read: 44, couldNotRead: 0 });
  });
});

describe("the run's place", () => {
  it("a crash between two families of a round: the kept ones stay, and the run carries on after them, counting each once", async () => {
    await fourFamilies();
    await run({ budgetMs: 0 }); // a run under way
    const [open] = await db.select().from(jobRun).where(isNull(jobRun.outcome));
    // As it was when families 10 and 20 had been kept and the worker died: nothing of the round is anywhere else.
    const [state] = await db.select().from(setting).where(eq(setting.key, RUN_KEY));
    await db.update(setting).set({ value: { ...(state!.value as Row), after: "20", read: 2 } }).where(eq(setting.key, RUN_KEY));
    const kept = [await moneyRow("10"), await moneyRow("20")];
    stub.calls.length = 0;
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    const sent = invoiceQueries(stub).join(" ");
    for (const id of ["'10'", "'20'"]) expect(sent).not.toContain(id);
    for (const id of ["'30'", "'40'"]) expect(sent).toContain(id);
    expect([await moneyRow("10"), await moneyRow("20")]).toEqual(kept);
    expect((await db.select().from(jobRun).where(eq(jobRun.id, open!.id)))[0]!.detail).toBe("Read 4 families.");
  });

  it("carries on from a round cut short after its families changed: none is skipped and an unlinked one isn't asked about", async () => {
    await fourFamilies();
    await run({ budgetMs: 0 });
    const [state] = await db.select().from(setting).where(eq(setting.key, RUN_KEY));
    await db.update(setting).set({ value: { ...(state!.value as Row), after: "10", read: 1 } }).where(eq(setting.key, RUN_KEY));
    await addToCache([fam("25", "Family 25"), fam("05", "Family 05")]); // one after its place, one before it
    stub.customers.push({ Id: "25" });
    await unlink("30");
    stub.calls.length = 0;
    await run();
    const sent = invoiceQueries(stub).join(" ");
    for (const id of ["'20'", "'25'", "'40'"]) expect(sent).toContain(id);
    for (const id of ["'10'", "'05'", "'30'"]) expect(sent).not.toContain(id);
  });

  it("a stop at a family read alone inside a round leaves the place before it, and loses none after it", async () => {
    await fourFamilies();
    stub.invoices = stub.invoices.filter((i) => i.Id !== "2001"); // 20 is to be read again alone, and can't be
    stub.onApiRequest = (c) => { stub.dropApi = queryOf(c).includes("in ('20','201','202')"); };
    expect(await run()).toEqual({ ran: true, finished: true, ok: false });
    expect((await db.select().from(setting).where(eq(setting.key, RUN_KEY)))[0]!.value).toMatchObject({ after: "10", stoppedAt: { qboId: "20", times: 1 } });
    expect(await moneyRow("20")).toMatchObject({ failedCode: "unreachable", totalCents: 8500 });
    stub.onApiRequest = null; stub.dropApi = false;
    stub.calls.length = 0;
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    for (const id of ["'20'", "'30'", "'40'"]) expect(invoiceQueries(stub).join(" ")).toContain(id);
    expect(invoiceQueries(stub).join(" ")).not.toContain("'10'");
    expect(await lastAudit()).toMatchObject({ read: 3, carriedOnFromAnEarlierRun: true });
  });

  it("after a round, with too little of the wake left for another, leaves the rest for the next wake rather than read it alone", async () => {
    await fourFamilies();
    // More than a round of a thousand customers: the first is read, and then five minutes less a moment have gone by.
    const more = Array.from({ length: 1_010 }, (_, i) => String(50_000 + i));
    for (let i = 0; i < more.length; i += 500) await db.insert(qboCustomer).values(more.slice(i, i + 500).map((qboId) => ({ qboId, displayName: "x", active: true, parentQboId: null, typeQboId: "F", syncToken: "0" })));
    await addToCache([]);
    stub.customers.push(...more.map((Id) => ({ Id })));
    stub.quirks.balances = false;
    for (const c of stub.customers) Object.assign(c, { Balance: 0, BalanceWithJobs: 0 });
    stub.invoices = [];
    const { familyOfCustomer } = await linksOfCustomers({ families: [...FAMILIES, ...more], students: [] });
    const readAt = new Date(Date.now() - HOUR);
    await db.delete(familyMoney);
    const rows = [...familyOfCustomer.values()].map((familyId) => ({ familyId, realmId: MONEY_REALM, readAt, invoices: [], totalCents: 0, currency: "USD", balanceWithJobsCents: 0, customerChecks: [], checkedAt: readAt }));
    for (let i = 0; i < rows.length; i += 500) await db.insert(familyMoney).values(rows.slice(i, i + 500));
    asked();
    const real = Date.now.bind(Date);
    let ahead = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
    try {
      stub.onQuery = (q, page) => { if (isBalances(q) && stub.apiCalls().some((c) => isTogether(queryOf(c)))) ahead = 3.5 * 60_000; return page; };
      expect(await run()).toEqual({ ran: true, finished: false, ok: true });
    } finally { clock.mockRestore(); }
    expect(asked().byId).toBe(1);
    stub.onQuery = null;
    expect(await run()).toEqual({ ran: true, finished: true, ok: true });
    expect(asked().byId).toBe(1);
    expect(await lastAudit()).toEqual({ families: 1_014, read: 1_014, couldNotRead: 0, readTogether: 1_014 });
  }, 120_000);

  it("near the end of a wake starts no round", async () => {
    await fourFamilies();
    await run({ budgetMs: 2 * WAKE_RESERVE_MS });
    expect(asked()).toMatchObject({ balances: 0, invoices: 4, byId: 12 });
  });

  it("once the wake's time is spent keeps what its round has read, asks nothing more, and leaves the first family to be read again for the next wake", async () => {
    await fourFamilies();
    stub.invoices.push(inv("2005", "20", { Balance: 5 }));
    stub.invoices = stub.invoices.filter((i) => i.Id !== "3001"); // 30 is to be read again alone
    const real = Date.now.bind(Date);
    let ahead = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
    try {
      stub.onQuery = (q, rows) => { if (isTogether(q)) ahead = 5 * 60_000; return rows; };
      expect(await run()).toEqual({ ran: true, finished: false, ok: true });
      expect(asked()).toEqual({ balances: 2, byId: 1, invoices: 1, all: 7 });
      expect(await invoicesOf("20")).toContain("2005");
      expect((await db.select().from(setting).where(eq(setting.key, RUN_KEY)))[0]!.value).toMatchObject({ after: "20", read: 2, batch: { most: 50, failed: 0 } });
      stub.onQuery = null;
      expect(await run()).toEqual({ ran: true, finished: true, ok: true });
      expect(invoiceQueries(stub).join(" ")).not.toContain("'20'");
      expect(await invoicesOf("30")).toEqual([]);
      expect(await lastAudit()).toMatchObject({ families: 4, read: 4, couldNotRead: 0 });
    } finally { clock.mockRestore(); }
  });

  it("the app and the worker at once: one run, each family read and counted once", async () => {
    await fourFamilies();
    stub.apiDelayMs = 100;
    const now = new Date(Date.now() + 100 * HOUR);
    const [a, b] = await Promise.all([runMoneyJob({ paceMs: 0, now }), new Promise((r) => setTimeout(r, 30)).then(() => runMoneyJob({ paceMs: 0, now }))]);
    expect([a, b]).toEqual([{ ran: true, finished: true, ok: true }, { ran: false }]);
    expect(asked().all).toBe(7);
    expect(rest(await lastAudit())).toEqual({ families: 4, read: 4, couldNotRead: 0 });
  });
});
