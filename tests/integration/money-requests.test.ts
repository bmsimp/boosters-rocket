import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { familyMoney, jobRun, qboCallCount } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { saveCallCounts } from "@/plugins/quickbooks/connection/call-counts";
import { linksOfCustomers } from "@/plugins/quickbooks/links/links";
import { loadFamilyMoney } from "@/plugins/quickbooks/money/family-money";
import { runMoneyAndItems } from "@/plugins/quickbooks/money-job";
import { askForMoneyRun, runMoneyJob } from "@/plugins/quickbooks/money/sweep";
import { resetDb, seedStaff } from "../helpers/db";
import { familyRecordOf, setFreshSeconds } from "../helpers/money";
import { seedClub } from "../helpers/money-club";
import { referenceRun } from "../helpers/money-reference";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";

/**
 * How many requests the worker's read of every family makes, counted by the stub, beside the run as it was
 * (tests/helpers/money-reference.ts); and the portal's own count of them (docs/agents/quickbooks-writes.md) held to the
 * stub's answers, each counted once, by kind, reason and outcome. The reason is what the test did, the kind is the path
 * and the outcome the status the stub sent. They are the stub's counts: what QuickBooks takes is the check's to say.
 */
vi.setConfig({ testTimeout: 240_000 });

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());
beforeEach(async () => { await resetDb(); stub.reset(); day = 0; });

const HOUR = 3_600_000;
let day = 0;
const run = () => runMoneyJob({ paceMs: 0, now: new Date(Date.now() + ++day * 25 * HOUR) });
const queryOf = (c: { query: URLSearchParams }) => c.query.get("query") ?? "";
const isBalances = (q: string) => q.startsWith("select Id, Balance, ");
const waiting = () => (globalThis as unknown as Record<symbol, { counts: Map<string, unknown> }>)[Symbol.for("boosters-rocket.qbo-call-counts")]!;

/**
 * The requests the stub answered since the last time, all of them made for `reason`, by what they asked for; and the
 * portal's saved counts are exactly them.
 */
async function made(reason = "money_run") {
  const calls = stub.apiCalls();
  const sent: Record<string, number> = {};
  for (const c of calls) {
    const kind = c.path.endsWith("/query") ? "query" : "record";
    const outcome = c.status === undefined ? "no_answer" : c.status < 300 ? "2xx" : "other";
    sent[`sandbox ${kind} ${reason} ${outcome}`] = (sent[`sandbox ${kind} ${reason} ${outcome}`] ?? 0) + 1;
  }
  while (waiting().counts.size > 0) expect(await saveCallCounts()).toBe(true);
  const saved: Record<string, number> = {};
  for (const r of await db.select().from(qboCallCount)) { const key = `${r.environment} ${r.kind} ${r.reason} ${r.outcome}`; saved[key] = (saved[key] ?? 0) + r.count; } // a run may cross midnight UTC
  expect(saved).toEqual(sent);
  await db.delete(qboCallCount);
  const n = { invoices: calls.filter((c) => queryOf(c).startsWith("select * from Invoice")).length, balances: calls.filter((c) => isBalances(queryOf(c))).length,
    byId: calls.filter((c) => /\/customer\/\d+$/.test(c.path)).length, all: calls.length };
  stub.calls.length = 0;
  return n;
}
const USUAL = { invoices: 159, balances: 159, byId: 0, all: 318 };
/** As if these families had never been read. */
async function unread(ids: string[]) {
  const { familyOfCustomer } = await linksOfCustomers({ families: ids, students: [] });
  await db.delete(familyMoney).where(inArray(familyMoney.familyId, ids.map((id) => familyOfCustomer.get(id)!)));
}

describe("the requests a run makes, each counted once", () => {
  it.each([
    { families: 10, customers: 36, before: 46, now: 20 },
    { families: 159, customers: 570, before: 729, now: 318 },
    { families: 1_000, customers: 3_600, before: 4_600, now: 2_000 },
  ])("$families families, $customers customers: $before by id, and now $now", async ({ families, customers, before, now }) => {
    await seedClub(stub, families, customers);
    expect(await run()).toMatchObject({ finished: true, ok: true });
    expect(await made()).toEqual({ invoices: families, balances: families, byId: 0, all: now });
    if (families > 159) return;
    await referenceRun();
    expect((await made()).all).toBe(before);
  });

  it("asked for by staff it is the same run and the same reason, and the products it ends with are one more", async () => {
    await seedClub(stub, 159, 570);
    const staff = await seedStaff({ email: "treasurer@club.org" });
    expect(await askForMoneyRun({ actor: { door: "staff", id: staff.id, label: staff.email }, ip: null, permission: "Finance.Balance.Read" })).toEqual({ ok: true });
    expect((await made("staff")).all).toBe(0); // the press asks QuickBooks nothing
    expect(await runMoneyAndItems({ paceMs: 0 })).toMatchObject({ finished: true, ok: true, items: true });
    expect(await made()).toEqual({ ...USUAL, all: 319 });
    expect((await db.select().from(jobRun)).some((r) => r.startedBy === staff.id)).toBe(true);
  });

  it("the first run, one family and then 16 (about 10%) newly linked, and five with a difference", async () => {
    const ids = await seedClub(stub, 159, 570, { unread: true });
    await run();
    expect(await made()).toEqual({ invoices: 159, balances: 0, byId: 570, all: 729 }); // each family's first check is by id
    await run();
    expect(await made()).toEqual(USUAL);
    await unread([ids[40]!]); // of 4 customers
    await run();
    expect(await made()).toEqual({ invoices: 159, balances: 158, byId: 4, all: 321 });
    await unread(ids.filter((_, i) => i % 10 === 0));
    await run();
    expect(await made()).toEqual({ invoices: 159, balances: 143, byId: 58, all: 360 });
    const five = ids.filter((_, i) => i % 10 === 0).slice(0, 5); // of 4 customers each
    for (const id of five) Object.assign(stub.customers.find((c) => c.Id === id)!, { Balance: -20, BalanceWithJobs: -20 });
    await run();
    expect(await made()).toEqual({ invoices: 159, balances: 159, byId: 20, all: 338 }); // new: the query, and then by id
    await run();
    expect(await made()).toEqual({ invoices: 159, balances: 154, byId: 20, all: 333 }); // on record: by id alone
  });

  it("every balances query refused: 159 more than reading each by id", async () => {
    await seedClub(stub, 159, 570);
    stub.onQuery = (q, rows) => (isBalances(q) ? { status: 400, body: {} } : rows);
    await run();
    expect(await made()).toEqual({ invoices: 159, balances: 159, byId: 570, all: 888 });
  });

  it("every balances query failing: with reads by id working, and with every balance read failing (a day later too), beside the run as it was", async () => {
    await seedClub(stub, 159, 570);
    const stored = await db.select().from(familyMoney);
    const again = async () => { await db.delete(familyMoney); await db.insert(familyMoney).values(stored); await made(); };
    stub.onQuery = (q, rows) => (isBalances(q) ? { status: 503, body: {} } : rows);
    for (let i = 0; i < 3; i++) {
      await run();
      expect(await made()).toEqual({ invoices: 159, balances: 318, byId: 570, all: 1_047 }); // each query and its retry
    }
    expect((await db.select().from(familyMoney)).every((r) => r.customerChecks !== null && r.checkedAt !== null)).toBe(true); // and no check missed
    await again();
    stub.onQuery = null;
    stub.onApiRequest = (c) => { stub.dropApi = isBalances(queryOf(c)); };
    await run();
    expect(await made()).toEqual({ invoices: 159, balances: 159, byId: 570, all: 888 }); // no answer is never sent again
    // Every balance read, the query and those by id, answered with a server error, while invoices are answered.
    await again();
    stub.dropApi = false;
    stub.onApiRequest = (c) => { if (isBalances(queryOf(c)) || /\/customer\/\d+$/.test(c.path)) stub.failNext = 1; };
    await run();
    expect(await made()).toEqual({ invoices: 159, balances: 318, byId: 318, all: 795 }); // one failed read by id, and its retry, for each family
    await run();
    expect(await made()).toEqual({ invoices: 159, balances: 0, byId: 318, all: 477 }); // with no check on record, by id alone
    await again();
    await referenceRun();
    expect(await made()).toEqual({ invoices: 159, balances: 0, byId: 318, all: 477 });
    // And with no connection at all the run stops at its first family's invoices, as ever.
    await again();
    stub.onApiRequest = null;
    stub.dropApi = true;
    expect(await run()).toMatchObject({ ok: false });
    expect(await made()).toEqual({ invoices: 1, balances: 0, byId: 0, all: 1 });
  });

  it.each<[string, () => void]>([
    ["a server error and its second try", () => { let n = 2; stub.onQuery = (q, rows) => (isBalances(q) && n-- > 0 ? { status: 500, body: {} } : rows); }],
    ["too many requests, once", () => { let n = 1; stub.onQuery = (q, rows) => (isBalances(q) && n-- > 0 ? { status: 429, body: {} } : rows); }],
    ["no answer", () => { let n = 1; stub.onApiRequest = (c) => { stub.dropApi = isBalances(queryOf(c)) && n-- > 0; }; }],
    ["a token refused, refreshed, and the query sent again", () => { let n = 1; stub.onApiRequest = (c) => { if (isBalances(queryOf(c)) && n-- > 0) stub.accessTokens.clear(); }; }],
    ["an answer that can't be used, which is the 2xx it is", () => { let n = 1; stub.onQuery = (q, rows) => (isBalances(q) && n-- > 0 ? [] : rows); }],
  ])("a query with %s", async (_what, change) => {
    await seedClub(stub, 10, 36);
    change();
    expect(await run()).toMatchObject({ finished: true, ok: true });
    expect((await made()).all).toBeGreaterThanOrEqual(20);
  });

  it("a parent's page is a parent's, and asks no balances query", async () => {
    const ids = await seedClub(stub, 10, 36);
    await setFreshSeconds(0);
    await loadFamilyMoney((await familyRecordOf(ids[0]!)) as AppFamilyId);
    expect(await made("parent")).toEqual({ invoices: 1, balances: 0, byId: 1, all: 2 });
  });
});
