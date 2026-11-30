import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, familyMoney, jobRun, qboCallCount, qboCustomerType, setting } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { saveCallCounts } from "@/plugins/quickbooks/connection/call-counts";
import { linksOfCustomers } from "@/plugins/quickbooks/links/links";
import { loadFamilyMoney } from "@/plugins/quickbooks/money/family-money";
import { runMoneyAndItems } from "@/plugins/quickbooks/money-job";
import { askForMoneyRun, MONEY_JOB, RUN_KEY, runMoneyJob } from "@/plugins/quickbooks/money/sweep";
import { runSandboxCheck } from "@/plugins/quickbooks/sandbox-check/run";
import { resetDb, seedStaff } from "../helpers/db";
import { familyRecordOf, ownerQueries, setFreshSeconds, stubInvoice as inv } from "../helpers/money";
import { seedClub } from "../helpers/money-club";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";

/**
 * The count of calls (docs/agents/quickbooks-writes.md) against the daily run: what the portal saved, by kind, reason
 * and outcome, beside every answer the stub sent, each counted once. The reason is what the test did, the kind is the
 * path and the outcome the status the stub sent, never the portal's own account of any of them. A request closed
 * unanswered is `no_answer`. And counting changes nothing a run does.
 */
vi.setConfig({ testTimeout: 120_000 });

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());
beforeEach(async () => { await resetDb(); stub.reset(); day = 0; });
afterEach(() => { vi.restoreAllMocks(); });

type Row = Record<string, unknown>;
/** Counts in memory whose every look-up and change throws, as count() meets them; a save finds nothing to save. */
const countsThatThrow = () => new Proxy(new Map(), { get: (map, p) => {
  if (p === "get" || p === "set") throw new Error("counting");
  const v: unknown = Reflect.get(map, p, map);
  return typeof v === "function" ? v.bind(map) : v;
} }) as Map<string, { count: number }>;
type Waiting = { counts: Map<string, { count: number }>; timer: ReturnType<typeof setTimeout> | null };
const waiting = () => (globalThis as unknown as Record<symbol, Waiting>)[Symbol.for("boosters-rocket.qbo-call-counts")]!;
const HOUR = 3_600_000;
let day = 0;
const run = (o: Parameters<typeof runMoneyJob>[0] = {}) => runMoneyJob({ paceMs: 0, now: new Date(Date.now() + ++day * 25 * HOUR), ...o });
const queryOf = (c: { query: URLSearchParams }) => c.query.get("query") ?? "";
const lastAudit = async () => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action.startsWith("money.read_all")).at(-1)!.after as Row;

/** What the stub answered since the last time, as the table should hold it, all of it for `reason`. */
function answered(reason: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of stub.apiCalls()) {
    expect(c.method).toBe("GET");
    const kind = c.path.endsWith("/query") ? "query" : /\/customer\/\d+$/.test(c.path) ? "record" : "another kind";
    const outcome = c.status === undefined ? "no_answer" : c.status >= 200 && c.status < 300 ? "2xx" : "other";
    const key = `sandbox ${kind} ${reason} ${outcome}`;
    out[key] = (out[key] ?? 0) + 1;
  }
  stub.calls.length = 0;
  return out;
}
/** What the portal saved since the last time, with nothing of a family, a query or an id in any of it. */
async function saved(): Promise<Record<string, number>> {
  while (waiting().counts.size > 0) expect(await saveCallCounts()).toBe(true);
  const rows = await db.select().from(qboCallCount);
  for (const r of rows) expect(Object.keys(r).sort()).toEqual(["count", "day", "environment", "kind", "outcome", "reason"]);
  await db.delete(qboCallCount);
  const out: Record<string, number> = {};
  for (const r of rows) { const key = `${r.environment} ${r.kind} ${r.reason} ${r.outcome}`; out[key] = (out[key] ?? 0) + r.count; } // a run may cross midnight UTC
  return out;
}
const total = (counts: Record<string, number>) => Object.values(counts).reduce((sum, n) => sum + n, 0);
async function matches(reason: string): Promise<Record<string, number>> {
  const sent = answered(reason);
  expect(await saved()).toEqual(sent);
  return sent;
}

describe("the saved counts are the stub's answers, each once", () => {
  it("the usual run of 159 families, the same asked for by staff, and with the products it ends with", async () => {
    await seedClub(stub, 159, 570);
    await run();
    expect(await matches("money_run")).toEqual({ "sandbox query money_run 2xx": 16, "sandbox record money_run 2xx": 1 });
    const staff = await seedStaff({ email: "treasurer@club.org" });
    await db.update(jobRun).set({ startedAt: new Date(Date.now() - HOUR) });
    expect(await askForMoneyRun({ actor: { door: "staff", id: staff.id, label: staff.email }, ip: null, permission: "Finance.Balance.Read" })).toEqual({ ok: true });
    expect(await matches("staff")).toEqual({}); // the press asks QuickBooks nothing: the worker's run does, and it is the run's
    expect(await runMoneyAndItems({ paceMs: 0 })).toMatchObject({ finished: true, ok: true, items: true });
    expect(await matches("money_run")).toEqual({ "sandbox query money_run 2xx": 17, "sandbox record money_run 2xx": 1 });
  });

  it("a first run, five families read again, and one newly linked", async () => {
    const ids = await seedClub(stub, 159, 570, { unread: true });
    await run();
    expect(await matches("money_run")).toEqual({ "sandbox query money_run 2xx": 159, "sandbox record money_run 2xx": 570 });
    for (const id of ids.filter((_, i) => i % 10 === 0).slice(0, 5)) Object.assign(stub.customers.find((c) => c.Id === id)!, { Balance: -20, BalanceWithJobs: -20 });
    await run();
    expect(await lastAudit()).toMatchObject({ readAgainAlone: 5 });
    expect(total(await matches("money_run"))).toBe(17 + 25);
    const { familyOfCustomer } = await linksOfCustomers({ families: [ids[40]!], students: [] });
    await db.delete(familyMoney).where(inArray(familyMoney.familyId, [...familyOfCustomer.values()]));
    await run();
    expect(total(await matches("money_run"))).toBe(17 + 5);
  });

  it.each<[string, () => void, object]>([
    ["a page partway through answered 500, and again at its second try", () => { let n = 2; stub.onQuery = (q, rows) => (q.startsWith("select * from Invoice") && q.includes("startposition 1000 ") && n-- > 0 ? { status: 500, body: {} } : rows); }, { "sandbox query money_run other": 2 }],
    ["a page partway through answered 500, and then well", () => { let n = 1; stub.onQuery = (q, rows) => (q.startsWith("select * from Invoice") && q.includes("startposition 1000 ") && n-- > 0 ? { status: 500, body: {} } : rows); }, { "sandbox query money_run other": 1 }],
    ["too many requests, once", () => { stub.rateLimitNext = 1; }, { "sandbox query money_run other": 1 }],
    ["a page partway through never answered", () => {
      let n = 1;
      stub.onApiRequest = (c) => { stub.dropApi = queryOf(c).startsWith("select * from Invoice") && queryOf(c).includes("startposition 1000 ") && n-- > 0; };
    }, { "sandbox query money_run no_answer": 1 }],
    ["the token refused partway through (a 401), refreshed, and the request sent again", () => {
      let n = 1;
      stub.onApiRequest = (c) => { if (queryOf(c).startsWith("select Id, CustomerRef from Invoice") && n-- > 0) stub.accessTokens.clear(); };
    }, { "sandbox query money_run other": 1 }],
    ["an answer that can't be read, which is the 2xx it is", () => { let n = 1; stub.onQuery = (q, rows) => (q.startsWith("select * from Invoice") && n-- > 0 ? { status: 200, body: { Fault: {} } } : rows); }, {}],
    ["every page of the balances, the list and the invoices", () => { stub.customers.push(...Array.from({ length: 1_500 }, (_, i) => ({ Id: String(900_000 + i) }))); }, {}],
  ])("%s", async (_what, change, odd) => {
    const ids = await seedClub(stub, 30, 100);
    stub.invoices.push(...Array.from({ length: 1_200 }, (_, i) => inv(String(50_000 + i), ids[i % 5]!, { Balance: 0 })));
    change();
    expect(await run()).toMatchObject({ finished: true, ok: true });
    const sent = await matches("money_run");
    expect(sent).toMatchObject(odd);
    if (Object.keys(odd).length === 0) expect(Object.keys(sent).every((k) => k.endsWith("2xx"))).toBe(true);
  });

  it("QuickBooks out of reach: the run that stops, with every try that had no answer", async () => {
    await seedClub(stub, 30, 100);
    stub.dropApi = true;
    expect(await run()).toMatchObject({ ok: false });
    const sent = await matches("money_run");
    expect(Object.keys(sent)).toEqual(["sandbox query money_run no_answer"]);
  });

  it("a parent's page is a parent's, on its own and after the run", async () => {
    const ids = await seedClub(stub, 30, 100);
    await setFreshSeconds(0);
    const id = (await familyRecordOf(ids[0]!)) as AppFamilyId;
    expect((await loadFamilyMoney(id)).figures!.current).toBe(true);
    expect(await matches("parent")).toEqual({ "sandbox query parent 2xx": 1, "sandbox record parent 2xx": 1 });
    await run();
    await matches("money_run");
    await loadFamilyMoney(id);
    expect(await matches("parent")).toEqual({ "sandbox query parent 2xx": 1, "sandbox record parent 2xx": 1 });
  });

  it("a parent's page while the run reads: each is its own, and together they are every answer", async () => {
    const ids = await seedClub(stub, 30, 100);
    await setFreshSeconds(0);
    const id = (await familyRecordOf(ids[20]!)) as AppFamilyId;
    let page: Promise<unknown> | null = null;
    stub.onApiRequest = (c) => { if (page === null && queryOf(c).startsWith("select * from Invoice")) page = loadFamilyMoney(id); };
    await run();
    await page;
    const sent = stub.apiCalls().length;
    stub.calls.length = 0;
    const counted = await saved();
    expect(total(counted)).toBe(sent);
    expect(counted["sandbox query parent 2xx"]).toBe(1);
    expect(counted["sandbox record parent 2xx"]).toBe(1);
  });

  it("the check's own two queries, and every other request it makes, are the check's", async () => {
    await seedClub(stub, 30, 100);
    Object.assign(stub.customers.at(-1)!, { Active: true, Balance: 85 });
    for (const c of stub.customers) Object.assign(c, { DisplayName: String(c.Id), Active: true });
    stub.invoices.push(inv("60000", String(stub.customers.at(-1)!.Id)));
    await db.delete(qboCustomerType); // the fixture's types are named by letters, which the check takes for a made-up company
    const staff = await seedStaff({ email: "admin@club.org", admin: true });
    expect(await runSandboxCheck({ staffUserId: staff.id, label: staff.email, ip: null, writes: false })).toMatchObject({ ok: true });
    expect(stub.apiCalls().some((c) => queryOf(c).split("','").length === 50)).toBe(true);
    expect(ownerQueries(stub).length).toBeGreaterThanOrEqual(2);
    await matches("check");
  });

  // Last but one, and the last: qboInvoices() remembers the refused form for a day in this process.
  it("every size of the list refused: each refused try, and each customer's own read after it", async () => {
    await seedClub(stub, 159, 570);
    stub.refuseInQuery = true;
    await run();
    expect(await lastAudit()).toMatchObject({ read: 159, readOneAtATimeAfter: "http_400" });
    expect(await matches("money_run")).toEqual({ "sandbox query money_run other": 4, "sandbox query money_run 2xx": 1 + 570, "sandbox record money_run 2xx": 571 });
  });

  it("a parent's page that takes the refused form's way is still a parent's, and so is one once the run's query works again", async () => {
    const ids = await seedClub(stub, 30, 100);
    await setFreshSeconds(0);
    const id = (await familyRecordOf(ids[0]!)) as AppFamilyId; // of four customers
    await loadFamilyMoney(id);
    expect(await matches("parent")).toEqual({ "sandbox query parent 2xx": 4, "sandbox record parent 2xx": 1 });
    await run();
    await matches("money_run");
    await loadFamilyMoney(id);
    expect(await matches("parent")).toEqual({ "sandbox query parent 2xx": 1, "sandbox record parent 2xx": 1 });
  });
});

describe("counting changes nothing a run does", () => {
  /** Everything a run leaves but its times, with the time between its requests. */
  async function runOf(counting: "as ever" | "can't save" | "throws") {
    await resetDb(); stub.reset(); day = 0;
    const ids = await seedClub(stub, 30, 100);
    stub.invoices.push(inv("70001", ids[3]!, { Balance: 12 }), inv("70002", ids[9]!));
    Object.assign(stub.customers.find((c) => c.Id === ids[12]!)!, { Balance: -5, BalanceWithJobs: -5 }); // read again alone
    const real = waiting().counts;
    if (counting === "throws") waiting().counts = countsThatThrow();
    const at: number[] = [];
    stub.onApiRequest = () => { at.push(Date.now()); };
    let release = () => {}, locked: Promise<unknown> = Promise.resolve();
    if (counting === "can't save") {
      await new Promise<void>((taken) => {
        locked = db.transaction(async (tx) => {
          await tx.execute(sql`lock table qbo_call_count in access exclusive mode`);
          taken();
          await new Promise<void>((r) => { release = r; });
        });
      });
    }
    let saving: Promise<boolean> | null = null;
    try {
      // A first wake that starts the run and ends with its time, and the next, which carries on and ends it.
      const first = await run({ budgetMs: 0 });
      const place = (await db.select().from(setting).where(sql`${setting.key} = ${RUN_KEY}`))[0]!.value as Row;
      const second = run({ paceMs: 60 });
      if (counting === "can't save") { while (at.length < 3) await new Promise((r) => setTimeout(r, 10)); saving = saveCallCounts(); }
      const answers = [first, await second];
      const rows = (await db.select().from(familyMoney)).map(({ readAt, checkedAt, updatedAt, mismatchAuditedAt, familyId, ...r }) => ({ ...r, set: [readAt, checkedAt, updatedAt, mismatchAuditedAt].map((t) => t !== null), family: String(familyId).length }));
      const audits = (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((a) => a.action.startsWith("money.")).map((a) => [a.action, { ...(a.after as Row) }]);
      const jobs = (await db.select().from(jobRun)).filter((j) => j.job === MONEY_JOB).map((j) => [j.outcome, j.detail]);
      const after = (await db.select().from(setting).where(sql`${setting.key} = ${RUN_KEY}`))[0]!.value;
      return { said: { answers, rows: rows.sort((a, b) => JSON.stringify(a.invoices).localeCompare(JSON.stringify(b.invoices))), audits, jobs, after, place, sent: stub.apiCalls().map((c) => queryOf(c) || c.path) }, gaps: at.slice(1).map((t, i) => t - at[i]!) };
    } finally {
      if (counting === "throws") waiting().counts = real;
      release();
      await locked;
      if (saving) expect(await saving).toBe(false); // it gave up on the lock, and the run never waited for it
    }
  }

  it("its figures, audits, place, requests and their order are the same when the counts can't be saved and when counting throws, and it keeps its pace", async () => {
    const usual = await runOf("as ever");
    expect(usual.said.answers).toEqual([{ ran: true, finished: false, ok: true }, { ran: true, finished: true, ok: true }]);
    expect(usual.said.audits.at(-1)).toEqual(["money.read_all", { families: 30, read: 30, couldNotRead: 0, readTogether: 26, readAgainAlone: 3 }]); // two new invoices no balance shows, and a credit; and one family left for a last query
    for (const counting of ["can't save", "throws"] as const) {
      const other = await runOf(counting);
      expect(other.said, counting).toEqual(usual.said);
      expect(Math.min(...other.gaps), counting).toBeGreaterThanOrEqual(40); // 60 ms apart as sent
    }
  });

  it("a run stopped partway starts again at the same family when counting throws", async () => {
    const stopOf = async (throws: boolean) => {
      await resetDb(); stub.reset(); day = 0;
      const ids = await seedClub(stub, 30, 100, { unread: true });
      const real = waiting().counts;
      if (throws) waiting().counts = countsThatThrow();
      try {
        stub.onApiRequest = (c) => { stub.dropApi = queryOf(c).includes(`'${ids[7]}'`); };
        const stopped = await run();
        const place = (await db.select().from(setting).where(sql`${setting.key} = ${RUN_KEY}`))[0]!.value;
        stub.onApiRequest = null; stub.dropApi = false; stub.calls.length = 0;
        const carriedOn = await run();
        return { stopped, place, carriedOn, sent: stub.apiCalls().map((c) => queryOf(c) || c.path), audit: await lastAudit() };
      } finally { if (throws) waiting().counts = real; }
    };
    const usual = await stopOf(false);
    expect(usual.place).toMatchObject({ after: "100006", stoppedAt: { qboId: "100007", times: 1 } });
    expect(await stopOf(true)).toEqual(usual);
  });
});
