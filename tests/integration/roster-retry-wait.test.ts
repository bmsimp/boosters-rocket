import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

// The one wait between the worker's own tries of a roster read that failed (src/plugins/quickbooks/books/refresh-ask.ts):
// shared by the daily read, an ask, the take-in of contact details and a queued write that needs a read. Every request
// goes to the QuickBooks stub, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
// Two ways a read whose two queries both worked can still come to nothing: the save of it fails (a savepoint, so the
// failed run is recorded), and the transaction around it fails (nothing at all is recorded).
const breaks = vi.hoisted(() => ({ save: false, everything: false }));
vi.mock("@/plugins/quickbooks/books/source", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/books/source")>();
  return { ...m, setRosterSource: (...args: Parameters<typeof m.setRosterSource>) => { if (breaks.save) throw new Error("the save failed"); return m.setRosterSource(...args); } };
});
vi.mock("@/lib/audit/log", async (original) => {
  const m = await original<typeof import("@/lib/audit/log")>();
  return { ...m, writeAudit: (...args: Parameters<typeof m.writeAudit>) => {
    if (breaks.everything && args[0].action === "roster.refresh") throw new Error("the database went away");
    return m.writeAudit(...args);
  } };
});

import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { jobRun, setting } from "@/lib/db/schema";
import { runWriteQueue } from "@/plugins/quickbooks/writes/queue";
import { whileItemHeld } from "@/plugins/quickbooks/writes/writes";
import { askForRosterRefresh, noteRosterTry, rosterReadMayGo } from "@/plugins/quickbooks/books/refresh-ask";
import { refreshRoster, ROSTER_JOB } from "@/plugins/quickbooks/books/refresh";
import { clearRosterOfOtherCompany, ROSTER_TRY_KEY } from "@/plugins/quickbooks/books/source";
import { TAKE_IN_KEY } from "@/lib/parents/take-in-setting";
import { runDueJobs } from "@/lib/jobs/runner";
import { resetDb } from "../helpers/db";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { connectRoster, queueItem, seedQueued, WORKER } from "../helpers/roster-writes";

// Many wakes a test, each with the money run at its real pace: longer than the 5 seconds a run with one worker gives.
vi.setConfig({ testTimeout: 30_000 });

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);
const inMinutes = (n: number) => new Date(Date.now() + n * MIN);
const RENAME = { op: "rename" as const, role: "student" as const, qboId: "12", syncToken: "0", name: "Leon Rivera", was: "Leo Rivera" };
const PARENT_RENAME = { op: "rename" as const, role: "parent" as const, qboId: "21", syncToken: "0", name: "Mei L. Chen", was: "Mei Chen" };
const posts = () => stub.apiCalls().filter((c) => c.method === "POST");
const queries = (entity: string) => stub.apiCalls().filter((c) => new RegExp(`from ${entity}( |$)`).test(c.query.get("query") ?? "")).length;
const ask = (at = new Date()) => db.transaction((tx) => askForRosterRefresh(tx, at));
const runsOf = () => db.select().from(jobRun).where(eq(jobRun.job, ROSTER_JOB)).orderBy(jobRun.id);
const noted = async () => (await db.select().from(setting).where(eq(setting.key, ROSTER_TRY_KEY))).length;
/** Every Customer query fails with a 500 while the CustomerType query before it works. */
const secondQueryFails = () => { stub.onApiRequest = (c) => { if (/from Customer /.test(c.query.get("query") ?? "")) stub.failNext = 1; }; };
const working = () => { stub.onApiRequest = null; breaks.save = false; breaks.everything = false; };
/** A read that fails now, with QuickBooks working again after it and its requests forgotten. */
async function failNow() {
  secondQueryFails();
  expect(await refreshRoster(WORKER)).toMatchObject({ ok: false, reason: "failed" });
  working();
  stub.calls.length = 0;
}
/** Time passes since the last failed try: its run, or the note it left, is that old. (A run records the real time, whatever the wake's is.) */
async function ageTheTry(ms: number) {
  await db.update(jobRun).set({ startedAt: ago(ms), finishedAt: ago(ms) }).where(eq(jobRun.outcome, "failed"));
  await db.update(setting).set({ value: { at: ago(ms).toISOString() } }).where(eq(setting.key, ROSTER_TRY_KEY));
}
/** A rename QuickBooks may already have, due a while ago: it needs a roster read before it can be tried. */
const blocked = (o: Parameters<typeof seedQueued>[1] = {}) => seedQueued(RENAME, { sent: true, code: "timeout", lastTriedAt: ago(5 * MIN), nextTryAt: ago(2 * MIN), ...o });
/** The worker's wakes at these minutes from now, one a minute as the worker makes them. */
async function wakes(from: number, to: number, wake: (now: Date) => Promise<unknown> = runDueJobs) {
  for (let m = from; m <= to; m++) await wake(inMinutes(m));
}

beforeEach(async () => {
  await resetDb(); stub.reset(); working();
  await connectRoster(stub);
  // The good read behind every test happened an hour ago, so what each test seeds comes after it.
  await db.update(jobRun).set({ startedAt: ago(60 * MIN), finishedAt: ago(60 * MIN) }).where(eq(jobRun.job, ROSTER_JOB));
  stub.calls.length = 0;
});

describe("a roster read that keeps failing is tried once in 15 minutes, not at every wake", () => {
  const CAUSES: [string, () => void][] = [
    ["the first query works and the second fails", secondQueryFails],
    ["both queries work and the save fails", () => { breaks.save = true; }],
    ["both queries work and nothing can be recorded of the run", () => { breaks.everything = true; }],
  ];
  const asked = () => ({ types: queries("CustomerType"), customers: queries("Customer") });
  it.each(CAUSES)("for a read that was asked for: %s", async (_cause, start) => {
    await ask(ago(MIN));
    start();
    await wakes(0, 14);
    expect(asked()).toEqual({ types: 1, customers: 1 });
    await ageTheTry(16 * MIN);
    await wakes(0, 14);
    expect(asked()).toEqual({ types: 2, customers: 2 });
  });

  it.each(CAUSES)("for a read a queued write needs: %s", async (_cause, start) => {
    const item = await blocked();
    start();
    await wakes(0, 14, runWriteQueue);
    expect(asked()).toEqual({ types: 1, customers: 1 });
    expect(await queueItem(item.id)).toEqual(item);
    expect(posts()).toEqual([]);
  });
});

describe("every read the worker starts keeps the one wait", () => {
  it("a new ask, the daily read, the take-in and a write all wait after a read that failed for something else, and the take-in's hour isn't spent", async () => {
    await failNow();
    await db.update(jobRun).set({ startedAt: ago(30 * 60 * MIN), finishedAt: ago(30 * 60 * MIN) }).where(eq(jobRun.outcome, "ok")); // the daily read is due
    const takeIn = { after: ago(MIN).toISOString() };
    await db.insert(setting).values({ key: TAKE_IN_KEY, value: takeIn }).onConflictDoUpdate({ target: setting.key, set: { value: takeIn } });
    await ask(new Date()); // asked after the read that failed
    await blocked();
    await wakes(0, 14);
    expect({ types: queries("CustomerType"), customers: queries("Customer") }).toEqual({ types: 0, customers: 0 });
    expect((await runsOf()).map((r) => r.outcome)).toEqual(["ok", "failed"]);
    expect((await db.select().from(setting).where(eq(setting.key, TAKE_IN_KEY)))[0]!.value).toEqual(takeIn);
    await ageTheTry(16 * MIN);
    await runDueJobs();
    expect(queries("Customer")).toBe(1); // one read for all four
  });

  it("the first try after a good read is prompt, however recent that read was", async () => {
    await db.update(jobRun).set({ startedAt: ago(2_000), finishedAt: ago(2_000) }).where(eq(jobRun.job, ROSTER_JOB));
    await ask(ago(1_000));
    await runDueJobs();
    expect(queries("Customer")).toBe(1);
  });

  it("holds between processes: one that decided to read before another's read failed asks nothing", async () => {
    expect(await rosterReadMayGo()).toBe(true); // what the second process saw as it decided
    await failNow();
    expect(await refreshRoster({ ...WORKER, automatic: new Date() })).toEqual({ ok: false, reason: "waiting" });
    expect(stub.apiCalls()).toEqual([]);
    expect(await runsOf()).toHaveLength(2);
  });

  it("processes waking at once ask QuickBooks once", async () => {
    await ask(ago(MIN));
    await blocked();
    secondQueryFails();
    await Promise.all([runDueJobs(), runWriteQueue(), runDueJobs()]);
    expect(queries("CustomerType")).toBe(1);
    expect((await runsOf()).map((r) => r.outcome)).toEqual(["ok", "failed"]);
  });

  it("a read cut off before it could record anything still starts the wait, and only a good one takes the note away", async () => {
    await ask(ago(MIN));
    await noteRosterTry(ago(MIN)); // what a process that stopped midway leaves
    await wakes(0, 13);
    expect({ types: queries("CustomerType"), customers: queries("Customer") }).toEqual({ types: 0, customers: 0 });
    await ageTheTry(16 * MIN);
    await runDueJobs();
    expect(queries("Customer")).toBe(1);
    expect(await noted()).toBe(0);
    await failNow();
    expect(await noted()).toBe(1);
  });

  it("a note that can't be kept is a failed run that asks QuickBooks nothing, and the next waits its turn", async () => {
    const broken = vi.spyOn(db, "insert").mockImplementationOnce(() => { throw new Error("no connection"); });
    expect(await refreshRoster(WORKER)).toMatchObject({ ok: false, reason: "failed", error: "The roster couldn't be read. (unexpected)" });
    expect(broken).toHaveBeenCalledTimes(1);
    broken.mockRestore();
    expect(stub.apiCalls()).toEqual([]);
    expect((await runsOf()).map((r) => r.outcome)).toEqual(["ok", "failed"]);
    expect(await refreshRoster({ ...WORKER, automatic: new Date() })).toEqual({ ok: false, reason: "waiting" });
  });

  it("a wait always ends: one dated far ahead by a clock since put right holds reads for one more wait at most", async () => {
    await noteRosterTry(inMinutes(365 * 24 * 60));
    expect(await rosterReadMayGo()).toBe(false); // brought back to now
    expect(await rosterReadMayGo(inMinutes(14))).toBe(false);
    expect(await rosterReadMayGo(inMinutes(16))).toBe(true);
    // A failed run dated ahead by the database's clock isn't believed; what its own note says is.
    await failNow();
    await db.update(jobRun).set({ startedAt: inMinutes(365 * 24 * 60) }).where(eq(jobRun.outcome, "failed"));
    expect(await rosterReadMayGo(inMinutes(14))).toBe(false);
    expect(await rosterReadMayGo(inMinutes(16))).toBe(true);
  });

  it("the wait is measured by one clock: a database clock hours behind doesn't end it", async () => {
    await failNow();
    await db.update(jobRun).set({ startedAt: ago(5 * 60 * MIN) }).where(eq(jobRun.outcome, "failed"));
    await ask();
    await blocked();
    await wakes(0, 14, runWriteQueue);
    expect(stub.apiCalls()).toEqual([]);
  });

  it("the note is there, committed, before the first request", async () => {
    const seen: number[] = [];
    stub.onApiRequest = async () => { seen.push(await noted()); };
    expect(await refreshRoster(WORKER)).toMatchObject({ ok: true });
    expect(seen).toEqual([1, 1]);
    expect(await noted()).toBe(0);
  });

  it("a staff member's Refresh keeps its own 5 minutes, and a connect reads at once", async () => {
    await failNow();
    expect(await refreshRoster({ ...WORKER, manual: true })).toEqual({ ok: false, reason: "too_soon" });
    await ageTheTry(6 * MIN);
    expect(await rosterReadMayGo()).toBe(false);
    expect(await refreshRoster({ ...WORKER, manual: true })).toMatchObject({ ok: true });
    await failNow();
    expect(await refreshRoster(WORKER)).toMatchObject({ ok: true });
    expect(await rosterReadMayGo()).toBe(true);
  });

  it("a change of company leaves the old company's failed try behind", async () => {
    await failNow();
    await noteRosterTry(new Date());
    expect(await rosterReadMayGo()).toBe(false);
    expect(await clearRosterOfOtherCompany("2222", { actor: WORKER.actor, ip: null })).toBe(true);
    expect(await rosterReadMayGo()).toBe(true);
  });
});

describe("the queued writes while the read waits", () => {
  it("one that needs no read is sent, though more than a wake's share of older ones need one, and those are left exactly as they were", async () => {
    const held = [];
    for (let i = 0; i < 12; i++) held.push(await seedQueued(PARENT_RENAME, { sent: true, code: "timeout", lastTriedAt: ago(30 * MIN), nextTryAt: ago((20 - i) * MIN) }));
    const free = await seedQueued(RENAME, { sent: false, nextTryAt: ago(MIN) });
    await failNow();
    expect(await runWriteQueue()).toEqual({ ran: true, ok: true });
    expect(queries("Customer")).toBe(0);
    expect(await queueItem(free.id)).toMatchObject({ state: "done" });
    for (const h of held) expect(await queueItem(h.id)).toEqual(h);
  });

  it("and is sent in the same wake as a read that throws", async () => {
    const held = await seedQueued(PARENT_RENAME, { sent: true, code: "timeout", lastTriedAt: ago(5 * MIN), nextTryAt: ago(2 * MIN) });
    const free = await seedQueued(RENAME, { sent: false });
    breaks.everything = true;
    expect(await runWriteQueue()).toEqual({ ran: true, ok: false });
    expect(await queueItem(free.id)).toMatchObject({ state: "done" });
    expect(await queueItem(held.id)).toEqual(held);
  });

  it("those that need one run in their order at the first wake after a good read, a staff member's included, and none is sent twice", async () => {
    // QuickBooks may have either already: it has the first, whose answer was lost, and not the second.
    const first = await seedQueued(PARENT_RENAME, { sent: true, code: "timeout", lastTriedAt: ago(5 * MIN), nextTryAt: ago(4 * MIN) });
    const second = await blocked();
    Object.assign(stub.customers.find((c) => c.Id === "21")!, { DisplayName: "Mei L. Chen", SyncToken: "1" });
    await failNow();
    await wakes(0, 10, runWriteQueue);
    expect(stub.apiCalls()).toEqual([]);
    expect([await queueItem(first.id), await queueItem(second.id)]).toEqual([first, second]);
    await ageTheTry(6 * MIN);
    expect(await refreshRoster({ ...WORKER, manual: true })).toMatchObject({ ok: true });
    await runWriteQueue();
    const [one, two] = [(await queueItem(first.id))!, (await queueItem(second.id))!];
    expect(one).toMatchObject({ state: "done", tries: 1 });
    expect(two).toMatchObject({ state: "done" });
    expect(one.finishedAt!.getTime()).toBeLessThanOrEqual(two.finishedAt!.getTime());
    expect(posts().map((c) => JSON.parse(c.body).Id)).toEqual(["12"]);
    expect(queries("Customer")).toBe(1);
  });

  describe("the time it waited for reads counts toward neither its tries nor its age", () => {
    // Made 25 hours ago, tried 5 minutes later, due 5 minutes after that; every roster read since failed, until now.
    const old = { sent: true, code: "timeout", tries: 1, createdAt: ago(25 * 60 * MIN), lastTriedAt: ago((24 * 60 + 55) * MIN), nextTryAt: ago((24 * 60 + 50) * MIN) };
    const throttled = () => { stub.onApiRequest = (c) => { if (c.method === "POST") stub.rateLimitNext = 1; }; };
    beforeEach(async () => { await db.update(jobRun).set({ startedAt: ago(26 * 60 * MIN), finishedAt: ago(60 * MIN) }).where(eq(jobRun.job, ROSTER_JOB)); });

    it("through one failed try after another, for a change saved first and any other", async () => {
      const items = [await seedQueued(RENAME, old), await seedQueued(PARENT_RENAME, old)];
      throttled();
      await runWriteQueue();
      for (const i of items) expect(await queueItem(i.id)).toMatchObject({ state: "waiting", tries: 2, lastCode: "http_429", sent: true });
      await runWriteQueue(inMinutes(6));
      for (const i of items) {
        const after = (await queueItem(i.id))!;
        expect(after).toMatchObject({ state: "waiting", tries: 3, lastCode: "http_429", sent: true });
        expect(after.readWaitSeconds).toBeGreaterThanOrEqual((24 * 60 + 50) * 60);
        expect(after.readWaitSeconds).toBeLessThan((24 * 60 + 55) * 60);
      }
    });

    it("through a wake that skipped it", async () => {
      const item = await seedQueued(RENAME, old);
      throttled();
      // Someone holds its lock for the whole first wake: it is skipped, with no try counted.
      await whileItemHeld(item, async () => { await runWriteQueue(); });
      expect(await queueItem(item.id)).toMatchObject({ state: "waiting", tries: 1 });
      await runWriteQueue(inMinutes(1));
      expect(await queueItem(item.id)).toMatchObject({ state: "waiting", tries: 2, lastCode: "http_429" });
    });

    it("but any other time does: an item that waited for no read is stuck at a day old, as before", async () => {
      const item = await seedQueued(RENAME, { ...old, sent: false });
      throttled();
      await runWriteQueue();
      expect(await queueItem(item.id)).toMatchObject({ state: "stuck", readWaitSeconds: 0 });
    });
  });
});
