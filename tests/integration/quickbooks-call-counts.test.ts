import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

// The count of calls to the QuickBooks data API (src/plugins/quickbooks/connection/call-counts.ts) and the Health
// page's estimate from it. Every request goes to the QuickBooks stub, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, jobRun, qboCallCount, qboConnection, QBO_CALL_KINDS, QBO_CALL_OUTCOMES, QBO_CALL_REASONS, setting } from "@/lib/db/schema";
import { counted, MAX_WAITING, readKind, saveCallCounts, SAVE_AGAIN_MS, SAVE_EVERY_MS, type QboCall } from "@/plugins/quickbooks/connection/call-counts";
import { qboCreateCustomer, qboCustomerById, qboCustomerTypes, qboGet, qboInvoices, qboQueryAll, qboRenameCustomer, QBO_PAGE } from "@/plugins/quickbooks/connection/client";
import { aboutWords, callEstimate, callsLine, estimateWords, REASON_WORDS } from "@/plugins/quickbooks/calls-line";
import { refreshRoster } from "@/plugins/quickbooks/books/refresh";
import { clearRosterOfOtherCompany } from "@/plugins/quickbooks/books/source";
import { healthReport } from "@/lib/health/report";
import { accountingOff, resetDb, untilALockIsAwaited } from "../helpers/db";
import { fznCompany, seedConnected, startQboStub, type QboStub } from "../helpers/qbo-stub";
import { connectRoster, REALM, seedQueued, WORKER } from "../helpers/roster-writes";
import { runWriteQueue } from "@/plugins/quickbooks/writes/queue";

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());
beforeEach(async () => { await resetDb(); stub.reset(); Object.assign(stub, fznCompany()); await seedConnected(stub); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const STAFF = { reason: "staff" } as const;
/** A write's request ID (src/plugins/quickbooks/connection/request-id.ts): a write carries one, a read none. */
const REQUEST_ID = "8f0c1d2e-3a4b-8c5d-9e6f-0a1b2c3d4e5f";
const CALL: QboCall = { environment: "production", kind: "query", reason: "parent" };
const answered = async () => new Response("{}");
const codeOf = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code ?? "other error");
const waitingCounts = () => (globalThis as unknown as Record<symbol, { counts: Map<string, { count: number; outcome: string }> }>)[Symbol.for("boosters-rocket.qbo-call-counts")]!.counts;
const saveAll = async () => { while (waitingCounts().size > 0) expect(await saveCallCounts()).toBe(true); };
/** What the table holds after everything waiting is saved: "environment kind reason outcome" and the count. */
async function saved(): Promise<Record<string, number>> {
  await saveAll();
  const rows = await db.select().from(qboCallCount);
  return Object.fromEntries(rows.map((r) => [`${r.environment} ${r.kind} ${r.reason} ${r.outcome}`, r.count]));
}

describe("each answer from the QuickBooks data API is counted once, as its headers arrive", () => {
  it("every page of a read, and each kind of read, with nothing counted for Intuit's sign-in", async () => {
    stub.customers = Array.from({ length: QBO_PAGE + 5 }, (_, i) => ({ Id: String(i + 1), DisplayName: `C${i + 1}`, Active: true, SyncToken: "0" }));
    await qboQueryAll("Customer", "Active in (true, false)", { reason: "roster" });
    await qboCustomerTypes({ reason: "roster" });
    await qboCustomerById("1", STAFF);
    await qboGet(`companyinfo/${REALM}`, {}, STAFF);
    await db.update(qboConnection).set({ accessExpiresAt: new Date(Date.now() - 1000) });
    await qboCustomerTypes({ reason: "money_run" });
    expect(stub.tokenCalls()).toHaveLength(1);
    expect(await saved()).toEqual({ "sandbox query roster 2xx": 3, "sandbox record staff 2xx": 1, "sandbox company_info staff 2xx": 1, "sandbox query money_run 2xx": 1 });
  });

  it("the try a 401 refused and the one after the token's refresh, for a read and a write", async () => {
    stub.accessTokens.clear();
    await qboCustomerTypes(STAFF);
    stub.accessTokens.clear();
    await qboCreateCustomer({ name: "New Family", typeQboId: "1", parentQboId: null, billWithParent: false, email: null }, { ...STAFF, realmId: REALM, requestId: REQUEST_ID });
    expect(await saved()).toEqual({ "sandbox query staff other": 1, "sandbox query staff 2xx": 1, "sandbox write staff other": 1, "sandbox write staff 2xx": 1 });
  });

  it.each([["429", "rateLimitNext"], ["500", "failNext"]] as const)("a %s, and the try after it", async (_status, sw) => {
    stub[sw] = 1;
    await qboInvoices(["10"], { reason: "parent", retry: true });
    expect(await saved()).toEqual({ "sandbox query parent other": 1, "sandbox query parent 2xx": 1 });
  });

  it("a 200 that holds a Fault, and one that can't be read, are the 2xx they were, though the read fails", async () => {
    stub.oddInvoiceAnswer = { body: { Fault: { Error: [{ code: "4000" }] } } };
    expect(await codeOf(qboInvoices(["10"], { reason: "parent" }))).toBe("fault");
    expect(await saved()).toEqual({ "sandbox query parent 2xx": 1 });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("<html>not json"));
    expect(await codeOf(qboCustomerTypes(STAFF))).toBe("bad_answer");
    expect(await saved()).toEqual({ "sandbox query parent 2xx": 1, "sandbox query staff 2xx": 1 });
  });

  it("is counted before the body is there: one that never finishes is still a 2xx", async () => {
    const unfinished = new Response(new ReadableStream({ start() {} }));
    expect(await counted(CALL, async () => unfinished)).toBe(unfinished);
    expect(unfinished.bodyUsed).toBe(false);
    expect(await saved()).toEqual({ "production query parent 2xx": 1 });
  });

  it("a timeout, a lost connection and a write whose answer is lost are no answer, never a success", async () => {
    stub.apiDelayMs = 300;
    expect(await codeOf(qboCustomerTypes({ ...STAFF, timeoutMs: 30 }))).toBe("timeout");
    await stub.idle();
    stub.apiDelayMs = 0;
    stub.dropApi = true;
    expect(await codeOf(qboCustomerTypes(STAFF))).toBe("unreachable");
    stub.dropApi = false;
    stub.loseUpdateAnswer = true;
    expect(await codeOf(qboRenameCustomer("12", "0", "Leon Rivera", { ...STAFF, realmId: REALM, requestId: REQUEST_ID }))).toBe("unreachable");
    expect(await saved()).toEqual({ "sandbox query staff no_answer": 2, "sandbox write staff no_answer": 1 });
  });

  it("nothing is counted where nothing was asked", async () => {
    expect(await codeOf(qboCustomerTypes({ ...STAFF, realmId: "other" }))).toBe("other_company");
    expect(await codeOf(qboCustomerById("not an id", STAFF))).toBe("bad_id");
    await db.update(qboConnection).set({ refreshTokenCiphertext: null });
    expect(await codeOf(qboCustomerTypes(STAFF))).toBe("not_connected");
    expect(await saved()).toEqual({});
  });

  it("the environment is the one the tokens held are for, through Boosters Rocket too", async () => {
    await db.update(qboConnection).set({ environment: "production" });
    await qboCustomerTypes(STAFF);
    // The club's own keys say sandbox; the tokens came through Boosters Rocket, for production.
    await db.update(qboConnection).set({ environment: "sandbox", relayEnvironment: "production", tokenMode: "relay" });
    await qboCustomerTypes({ reason: "roster" });
    await db.update(qboConnection).set({ environment: "production", relayEnvironment: "sandbox", tokenMode: "relay" });
    await qboCustomerTypes({ reason: "check" });
    expect(await saved()).toEqual({ "production query staff 2xx": 1, "production query roster 2xx": 1, "sandbox query check 2xx": 1 });
  });

  it("the worker's queue and a roster read say what they were for", async () => {
    await db.delete(qboConnection);
    await connectRoster(stub);
    await saveAll();
    await db.delete(qboCallCount);
    await seedQueued({ op: "rename", role: "student", qboId: "12", syncToken: "0", name: "Leon Rivera", was: "Leo Rivera" }, { sent: false });
    await runWriteQueue();
    expect(await refreshRoster(WORKER)).toMatchObject({ ok: true });
    expect(await saved()).toEqual({ "sandbox write write_queue 2xx": 1, "sandbox query roster 2xx": 2 });
  });

  it("knows each read by its path, and counts one it doesn't know", () => {
    expect(["query", "preferences", "cdc", `companyinfo/${REALM}`, "customer/12", "item/3", "reports/ProfitAndLoss/x", "customer"].map(readKind))
      .toEqual(["query", "preferences", "cdc", "company_info", "record", "record", "other_read", "other_read"]);
  });
});

describe("counting never gets in the way of a call", () => {
  it("a call hands back its own answer and its own error, whatever the counting does", async () => {
    const error = new Error("theirs");
    vi.spyOn(Date.prototype, "toISOString").mockImplementationOnce(() => { throw new Error("ours"); });
    const res = new Response("{}");
    expect(await counted(CALL, async () => res)).toBe(res);
    await expect(counted(CALL, () => Promise.reject(error))).rejects.toBe(error);
    expect([...waitingCounts().values()].map((r) => r.outcome)).toEqual(["no_answer"]);
  });

  it("doesn't wait for the database: with the counts' table locked, a parent's read is answered, and the counts are kept for later", async () => {
    let release = () => {}, locked = () => {};
    const isLocked = new Promise<void>((r) => { locked = r; });
    const holding = db.transaction(async (tx) => {
      await tx.execute(sql`lock table qbo_call_count in access exclusive mode`);
      locked();
      await new Promise<void>((r) => { release = r; });
    });
    await isLocked;
    await counted(CALL, answered);
    const save = saveCallCounts();
    await untilALockIsAwaited();
    await qboInvoices(["10"], { reason: "parent", failFast: true }); // answered with the save still waiting
    expect(waitingCounts().size).toBe(1);
    expect(await save).toBe(false); // the save gave up on the lock by itself, and put its counts back
    expect(waitingCounts().size).toBe(2);
    release();
    await holding;
    expect(await saved()).toEqual({ "production query parent 2xx": 1, "sandbox query parent 2xx": 1 });
  });

  it("a database that can't be reached loses nothing and grows nothing: the counts merge, and one save is tried at a time", async () => {
    const down = vi.spyOn(db, "transaction").mockRejectedValue(new Error("connection refused"));
    for (let i = 0; i < 200; i++) await counted(CALL, answered);
    expect(await Promise.all([saveCallCounts(), saveCallCounts(), saveCallCounts()])).toEqual([false, false, false]);
    expect(down).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 50; i++) await counted(CALL, answered);
    expect(await saveCallCounts()).toBe(false);
    expect([...waitingCounts().values()].map((r) => r.count)).toEqual([250]);
    down.mockRestore();
    expect(await saved()).toEqual({ "production query parent 2xx": 250 });
  });

  it("holds so many different counts and no more, and those still grow", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    for (let i = 0; i < MAX_WAITING + 10; i++) {
      vi.setSystemTime(Date.UTC(2020, 0, 1 + i));
      await counted(CALL, answered);
    }
    vi.setSystemTime(Date.UTC(2020, 0, 1));
    await counted(CALL, answered);
    const counts = [...waitingCounts().values()].map((r) => r.count);
    expect(counts).toHaveLength(MAX_WAITING);
    expect(counts[0]).toBe(2);
    waitingCounts().clear();
  });

  it("a read made inside a transaction that rolls back is still counted, and its save uses none of that transaction", async () => {
    await expect(db.transaction(async () => {
      await qboCustomerTypes({ reason: "parent" });
      expect(await saved()).toEqual({ "sandbox query parent 2xx": 1 }); // saved by another connection while this one is open
      throw new Error("rolled back");
    })).rejects.toThrow("rolled back");
    expect(await saved()).toEqual({ "sandbox query parent 2xx": 1 });
  });

  it("with every connection of the pool held by a caller waiting on QuickBooks, every call is answered, and the save follows", async () => {
    // As many callers as the pool has connections, each inside its own transaction: what counting waited on would hang here.
    let saving: Promise<boolean> | undefined;
    let arrived = 0, go = () => {};
    const all = new Promise<void>((r) => { go = r; });
    await Promise.all(Array.from({ length: 10 }, () => db.transaction(async (tx) => {
      await tx.execute(sql`select 1`);
      if (++arrived === 10) go();
      await all;
      await counted(CALL, answered);
      saving ??= saveCallCounts();
    })));
    expect(await saving).toBe(true);
    expect(await saved()).toEqual({ "production query parent 2xx": 10 });
  });
});

describe("the saves", () => {
  it("go by themselves a few seconds after a count, and again later after one that failed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const save = vi.spyOn(db, "transaction").mockRejectedValueOnce(new Error("down")).mockResolvedValue(undefined);
    await counted(CALL, answered);
    await counted(CALL, answered);
    await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS - 1);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    await counted(CALL, answered); // a new count doesn't bring the next try forward
    await vi.advanceTimersByTimeAsync(SAVE_AGAIN_MS - 1);
    expect(save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(2);
    expect(waitingCounts().size).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * SAVE_AGAIN_MS);
    expect(save).toHaveBeenCalledTimes(2); // nothing to save, so nothing is asked of the database
  });

  it("two processes' counts add up, with none lost", { timeout: 60_000 }, async () => {
    const rounds = 25;
    const one = () => promisify(execFile)(process.execPath, ["--import", "tsx", "tests/helpers/count-calls-process.ts", String(rounds)], { env: process.env });
    await Promise.all([one(), one(), (async () => {
      for (let i = 0; i < rounds; i++) {
        for (const kind of ["record", "query"] as const) await counted({ environment: "production", kind, reason: "money_run" }, answered);
        await saveAll();
      }
    })()]);
    expect(await saved()).toEqual({ "production query money_run 2xx": 3 * rounds, "production record money_run 2xx": 3 * rounds });
  });

  it("takes its rows in one order whatever order they were counted in, so two processes wait for each other and never deadlock", async () => {
    const other = (kind: "query" | "record", tx: { execute: typeof db.execute }) => tx.execute(sql`update qbo_call_count set count = count + 1 where kind = ${kind}`);
    for (const kind of ["query", "record"] as const) await counted({ ...CALL, kind }, answered);
    await saveAll();
    // Counted the other way round. Another process has the row a save takes first; were this save's the other one, the
    // other process's second update would wait for it and the two would deadlock.
    for (const kind of ["record", "query"] as const) await counted({ ...CALL, kind }, answered);
    let save: Promise<boolean> | undefined;
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('lock_timeout', '300ms', true)`);
      await other("query", tx);
      save = saveCallCounts();
      await untilALockIsAwaited();
      await other("record", tx);
    });
    expect(await save).toBe(true);
    expect(await saved()).toEqual({ "production query parent 2xx": 3, "production record parent 2xx": 3 });
  });

  it("a call is counted on the UTC day its answer came, either side of midnight, whatever the server's zone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-11-30T23:59:59.999Z");
    await counted(CALL, async () => { vi.setSystemTime("2026-12-01T00:00:00.000Z"); return answered(); });
    vi.setSystemTime("2026-11-30T23:59:59.999Z");
    await counted(CALL, answered);
    vi.useRealTimers();
    await saveAll();
    expect((await db.select({ day: qboCallCount.day, count: qboCallCount.count }).from(qboCallCount).orderBy(qboCallCount.day)))
      .toEqual([{ day: "2026-11-30", count: 1 }, { day: "2026-12-01", count: 1 }]);
  });
});

describe("nothing but the six values is kept of a call", () => {
  it("the table has these columns, and refuses any value outside the lists", async () => {
    const columns = await db.execute<{ column_name: string; data_type: string }>(sql`select column_name, data_type from information_schema.columns where table_name = 'qbo_call_count' order by ordinal_position`);
    expect(columns.map((c) => [c.column_name, c.data_type])).toEqual([["day", "date"], ["environment", "text"], ["kind", "text"], ["reason", "text"], ["outcome", "text"], ["count", "integer"]]);
    const insert = (o: Record<string, unknown>) => {
      const v = { environment: "sandbox", kind: "query", reason: "staff", outcome: "2xx", count: 1, ...o };
      return db.execute(sql`insert into qbo_call_count (day, environment, kind, reason, outcome, count) values ('2026-11-29', ${v.environment}, ${v.kind}, ${v.reason}, ${v.outcome}, ${v.count})`);
    };
    for (const odd of [{ environment: REALM }, { kind: "customer/12" }, { reason: "Rivera Family" }, { outcome: "http_500" }, { count: 0 }, { kind: "write", reason: "parent" }]) await expect(insert(odd)).rejects.toThrow();
    // And takes every value in them: a value added to a list without its migration would stop the saves.
    for (const environment of ["sandbox", "production"] as const) for (const kind of QBO_CALL_KINDS) for (const reason of QBO_CALL_REASONS) for (const outcome of QBO_CALL_OUTCOMES) {
      if (kind === "write" && reason === "parent") continue; // the one pair that could name a family's buy-out
      waitingCounts().set(`${environment} ${kind} ${reason} ${outcome}`, { day: "2026-11-29", environment, kind, reason, outcome, count: 1 } as never);
    }
    const all = waitingCounts().size;
    expect(await saveCallCounts()).toBe(true);
    expect(await db.select().from(qboCallCount)).toHaveLength(all);
  });

  it("a value that got past the types is never kept, and never stops the others", async () => {
    await counted({ ...CALL, reason: "Rivera Family" as never }, answered);
    await counted({ ...CALL, kind: `customer/12` as never }, answered);
    await counted({ ...CALL, kind: "write" }, answered); // a parent's write could only be one family's buy-out
    await counted(CALL, answered);
    expect(await saved()).toEqual({ "production query parent 2xx": 1 });
  });

  it("after real reads, writes and failures, no id, name or word of theirs is in the table, and nothing is logged or audited", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
    const audited = (await db.select().from(auditLog)).length;
    await qboCustomerById("12", STAFF);
    await qboRenameCustomer("12", "0", "Leon Rivera", { ...STAFF, realmId: REALM, requestId: REQUEST_ID });
    stub.updateFault = "6000";
    await codeOf(qboRenameCustomer("12", "1", "Leo R. Rivera", { ...STAFF, realmId: REALM, requestId: REQUEST_ID }));
    await saveAll();
    const kept = JSON.stringify(await db.select().from(qboCallCount));
    for (const secret of [REALM, "Rivera", "Leon", "at-seed", "customer/", "http", "6000", "\"12\""]) expect(kept).not.toContain(secret);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
    expect(await db.select().from(auditLog)).toHaveLength(audited);
  });
});

describe("the counts' place in the plugin", () => {
  it("a change of company keeps them: they name no company, and were this portal's calls whichever it read", async () => {
    await db.delete(qboConnection);
    await connectRoster(stub);
    const before = await saved();
    expect(before).toEqual({ "sandbox query roster 2xx": 2 });
    expect(await clearRosterOfOtherCompany("2222", { actor: WORKER.actor, ip: null })).toBe(true);
    expect(await saved()).toEqual(before);
  });

  it("with the plugin off its Health line is gone, and the counts, one still waiting included, are kept for when it is on again", async () => {
    await counted(CALL, answered);
    await saveAll();
    await counted(CALL, answered);
    expect((await healthReport()).map((l) => l.key)).toContain("quickbooks_calls");
    await accountingOff();
    expect((await healthReport()).map((l) => l.key)).not.toContain("quickbooks_calls");
    expect(stub.calls).toEqual([]);
    expect(await saved()).toEqual({ "production query parent 2xx": 2 });
    await db.update(setting).set({ value: ["quickbooks"] }).where(sql`${setting.key} = 'plugins.on'`);
    expect((await healthReport()).map((l) => l.key)).toContain("quickbooks_calls");
    expect(await db.select().from(jobRun)).toEqual([]);
  });
});

describe("the Health page's estimate", () => {
  const NOW = new Date("2026-11-29T12:00:00Z");
  const day = (back: number) => new Date(Date.parse("2026-11-29") - back * 86_400_000).toISOString().slice(0, 10);
  const row = (back: number, count: number, o: Partial<typeof qboCallCount.$inferInsert> = {}) =>
    db.insert(qboCallCount).values({ day: day(back), environment: "production", kind: "query", reason: "money_run", outcome: "2xx", count, ...o });

  it("says nothing is counted yet", async () => {
    expect(await callEstimate(NOW)).toEqual({ counted: false, days: 0, inDays: 0, thisMonth: 0, reasons: [] });
    expect((await callsLine(NOW)).says).toBe("No calls to QuickBooks have been counted yet. The portal's count is only about right, and Intuit's own count decides.");
  });

  it("counts only successful production reads: no write, refusal, unanswered call or sandbox call", async () => {
    await row(40, 1);
    await row(3, 100);
    await row(3, 20, { kind: "record", reason: "parent" });
    await row(3, 3, { kind: "other_read", reason: "staff" });
    await row(3, 1000, { kind: "write" });
    await row(3, 2000, { outcome: "other" });
    await row(3, 4000, { outcome: "no_answer" });
    await row(3, 8000, { environment: "sandbox" });
    expect(await callEstimate(NOW)).toEqual({ counted: true, days: 30, inDays: 123, thisMonth: 123, reasons: ["money_run", "parent", "staff"] });
  });

  it("the 30 full days leave out today and the 31st day back, and the month is this UTC month with today in it", async () => {
    await row(31, 1); // October 29
    await row(30, 10); // October 30, the first of the 30
    await row(28, 100); // November 1
    await row(1, 1000); // yesterday
    await row(0, 10_000, { reason: "parent" }); // today
    await row(-1, 100_000); // a day ahead: another server's clock
    expect(await callEstimate(NOW)).toEqual({ counted: true, days: 30, inDays: 1110, thisMonth: 11_100, reasons: ["money_run"] });
    expect(await callEstimate(new Date("2026-12-01T00:00:00Z"))).toMatchObject({ thisMonth: 0, inDays: 111_100 });
  });

  it("until 30 full days are counted, says how many are: the first day counted and today are parts of days, and a quiet day is a full one", async () => {
    await row(6, 5000);
    await row(5, 300);
    await row(1, 200, { reason: "roster" }); // nothing on the three days between
    await row(0, 40);
    expect(await callEstimate(NOW)).toEqual({ counted: true, days: 5, inDays: 500, thisMonth: 5540, reasons: ["money_run", "roster"] });
    expect((await callsLine(NOW)).says).toBe("Calls to read the club's real books: about 500 in the 5 full days counted so far (mostly for family invoice reads and roster reads) "
      + "and about 5,500 counted this month. The portal's count is only about right, and Intuit's own count decides.");
    expect(await callEstimate(new Date("2026-11-23T23:00:00Z"))).toMatchObject({ days: 0, thisMonth: 5000, reasons: ["money_run"] });
    expect(await callEstimate(new Date("2026-11-24T23:00:00Z"))).toMatchObject({ days: 0 });
    expect(await callEstimate(new Date("2026-11-25T00:00:00Z"))).toMatchObject({ days: 1, inDays: 300 });
  });

  it("is always at most two sentences, with about and Intuit's own count, and never a warning, a price or the shared allowance", async () => {
    await row(40, 1);
    await row(2, 600_000);
    const line = await callsLine(NOW);
    expect(line).toMatchObject({ key: "quickbooks_calls", state: "ok", word: "", times: [], notes: [], fix: null });
    expect(line.says).toContain("about 600,000 in the last 30 full days (mostly for family invoice reads) and about 600,000 counted this month");
    const reasons = [...QBO_CALL_REASONS];
    for (const e of [{ counted: false, days: 0 }, { counted: true, days: 0 }, { counted: true, days: 1 }, { counted: true, days: 29 }, { counted: true, days: 30 }]) {
      for (const some of [[], reasons.slice(0, 1), reasons.slice(0, 3)]) for (const n of [0, 7, 1_234_567]) {
        const says = estimateWords({ ...e, inDays: n, thisMonth: n, reasons: some });
        expect(says.match(/[.!?](\s|$)/g)!.length, says).toBeLessThanOrEqual(2);
        expect(says).toContain("Intuit's own count decides");
        expect(says).not.toMatch(/\$|500,000|limit|allowance|bill\b|cost|price|warn/i);
        expect(says).toMatch(/\babout\b/);
        expect(says).not.toMatch(/undefined|NaN/);
      }
    }
    expect(Object.values(REASON_WORDS).every((w) => !/[.!?]/.test(w))).toBe(true);
  });

  it("an amount is rounded to two figures", () => {
    expect([0, 1, 9, 10, 99, 104, 105, 1249, 12_345, 99_900].map(aboutWords))
      .toEqual(["none", "about 1", "about 9", "about 10", "about 99", "about 100", "about 110", "about 1,200", "about 12,000", "about 100,000"]);
  });
});
