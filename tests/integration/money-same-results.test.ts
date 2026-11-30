import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, eq, gt, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, familyMoney, jobRun, qboCustomer, setting } from "@/lib/db/schema";
import { MONEY_JOB, RUN_KEY, runMoneyJob } from "@/plugins/quickbooks/money/sweep";
import { resetDb } from "../helpers/db";
import { connectCompany, invoiceQueries, moneyRow, stubInvoice as inv } from "../helpers/money";
import { referenceRun } from "../helpers/money-reference";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { addToCache, fam, par, seedShape, stu, type CacheCustomer } from "../helpers/roster-cache";

/**
 * The run that reads families together says exactly what the run that read each family alone did
 * (tests/helpers/money-reference.ts): the two are run over the same stubbed books from the same stored rows, and every
 * figure, invoice, customer check, failure, mark, audit row, job line and place is compared. The differences allowed:
 * the requests made; the times themselves, not whether there is one and whether this run set it; and
 * the run's audit row's `readOneAtATimeAfter` and `readAgainAlone`, which say why it made more requests. An answer
 * that can't be told apart is the one case where the results differ (tests/integration/money-together.test.ts).
 */
vi.setConfig({ testTimeout: 120_000 });

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());
beforeEach(async () => { await resetDb(); stub.reset(); });

type Row = Record<string, unknown>;
type Held = (typeof familyMoney.$inferSelect)[];
const held = (): Promise<Held> => db.select().from(familyMoney).orderBy(asc(familyMoney.familyId));

/** The stored rows put back, and no run on record: where a run starts from. The audits of an earlier day don't hold today's back. */
async function putBack(rows: Held) {
  await db.delete(familyMoney);
  if (rows.length) await db.insert(familyMoney).values(rows.map((r) => ({ ...r, mismatchAuditedAt: r.mismatchAuditedAt && new Date(r.mismatchAuditedAt.getTime() - 2 * 86_400_000) })));
  await db.delete(jobRun).where(eq(jobRun.job, MONEY_JOB));
  await db.delete(setting).where(eq(setting.key, RUN_KEY));
}

const TIMES = ["readAt", "checkedAt", "failedAt", "mismatchAuditedAt", "staleAt", "updatedAt"] as const;
async function whatItSays(run: () => Promise<unknown>) {
  const before = new Map((await held()).map((r) => [String(r.familyId), r]));
  const [{ last }] = (await db.select({ last: sql<number>`coalesce(max(${auditLog.id}), 0)::int` }).from(auditLog)) as [{ last: number }];
  stub.calls.length = 0;
  const answer = await run();
  const calls = stub.apiCalls().length;
  const rows = (await held()).map((r) => {
    const was = before.get(String(r.familyId));
    const times = Object.fromEntries(TIMES.map((t) => [t, r[t] === null ? "none" : was?.[t]?.getTime() === r[t]!.getTime() ? "as it was" : "set"]));
    return { ...r, ...times };
  });
  const audits = (await db.select().from(auditLog).where(gt(auditLog.id, last)).orderBy(asc(auditLog.id))).map((a) => {
    const after = { ...(a.after as Row | null) };
    if (a.targetType === "job_run") { delete after.readOneAtATimeAfter; delete after.readAgainAlone; }
    return { action: a.action, who: a.actorLabel, target: a.targetType === "job_run" ? "run" : a.targetId, before: a.before, after };
  });
  const runs = (await db.select().from(jobRun).where(eq(jobRun.job, MONEY_JOB))).map((r) => [r.startedBy, r.outcome, r.detail, r.finishedAt !== null]);
  const [state] = await db.select().from(setting).where(eq(setting.key, RUN_KEY));
  return { said: { answer, rows, audits, runs, place: state?.value }, calls };
}

/** Both runs over the books as they are now, from the rows stored now. Returns the requests each made. */
async function bothSayTheSame(): Promise<{ alone: number; together: number }> {
  const rows = await held();
  await putBack(rows);
  const reference = await whatItSays(referenceRun);
  await putBack(rows);
  const run = await whatItSays(() => runMoneyJob({ paceMs: 0 }));
  expect(run.said).toEqual(reference.said);
  return { alone: reference.calls, together: run.calls };
}

const customer = (Id: string, extra: Row = {}): Row => ({ Id, DisplayName: `Customer ${Id}`, Active: true, ...extra });
const under = (id: string) => ({ ParentRef: { value: id } });

/** Four layered families, each with a parent and a student, in books that agree with their invoices. */
async function fourFamilies() {
  await seedShape();
  const ids = ["10", "20", "30", "40"];
  await addToCache(ids.flatMap((f) => [fam(f, `Family ${f}`), par(`${f}1`, `Parent ${f}`, f, null), stu(`${f}2`, `Student ${f}`, f)]));
  await connectCompany(stub);
  stub.quirks.balances = true;
  stub.customers = ids.flatMap((f) => [customer(f), customer(`${f}1`, under(f)), customer(`${f}2`, under(f))]);
  stub.invoices = [inv("1", "10"), inv("2", "102", { Balance: 30 }), inv("3", "202", { Balance: 0 }), inv("4", "30", { Balance: 85 })];
  await referenceRun();
}
const books = (id: string) => stub.customers.find((c) => c.Id === id)!;

describe("the same books say the same, read together or alone", () => {
  it("with nothing changed, and far fewer requests", async () => {
    await fourFamilies();
    expect(await bothSayTheSame()).toEqual({ alone: 16, together: 4 }); // the balances, one customer, one query, the balances
  });

  it.each<[string, () => void | Promise<void>]>([
    ["an invoice paid", () => { stub.invoices[0]!.Balance = 0; }],
    ["an invoice part paid", () => { stub.invoices[0]!.Balance = 12.34; }],
    ["an invoice voided", () => { Object.assign(stub.invoices[0]!, { TotalAmt: 0, Balance: 0 }); }],
    ["an invoice deleted", () => { stub.invoices.shift(); }],
    ["an invoice moved to another family's customer", () => { stub.invoices[0]!.CustomerRef = { value: "20" }; }],
    ["a paid invoice too old to list", () => { stub.invoices[2]!.TxnDate = "2020-01-01"; }],
    ["a new invoice in another currency", () => { stub.invoices.push(inv("9", "402", { CurrencyRef: { value: "CAD" } })); }],
    ["an invoice with no amount", () => { delete stub.invoices[0]!.TotalAmt; }],
    ["an invoice whose lines aren't a list", () => { stub.invoices[0]!.Line = { Amount: 1 }; }],
    ["a message on three invoices of three families, which is each family's own title", () => { for (const i of stub.invoices.slice(0, 3)) i.CustomerMemo = { value: "Spring trip deposit" }; }],
    ["a message on three invoices of one family, which is nobody's title", () => { stub.invoices.push(...["11", "12", "13"].map((id) => inv(id, "10", { CustomerMemo: { value: "Go Tigers" } }))); }],
    ["a customer inactive in QuickBooks alone", () => { books("102").Active = false; }],
    ["a family inactive in QuickBooks alone", () => { books("10").Active = false; }],
    ["a customer gone from QuickBooks", () => { stub.customers = stub.customers.filter((c) => c.Id !== "202"); }],
    ["a family customer gone from QuickBooks", () => { stub.customers = stub.customers.filter((c) => c.Id !== "20"); }],
    ["a customer inactive in the roster", () => db.update(qboCustomer).set({ active: false }).where(eq(qboCustomer.qboId, "102")).then(() => {})],
    ["a family inactive in the roster", () => db.update(qboCustomer).set({ active: false }).where(eq(qboCustomer.qboId, "20")).then(() => {})],
    ["a student moved in the roster", () => db.update(qboCustomer).set({ parentQboId: "30" }).where(eq(qboCustomer.qboId, "102")).then(() => {})],
    ["a student's name changed in the roster", () => db.update(qboCustomer).set({ displayName: "A New Name" }).where(eq(qboCustomer.qboId, "102")).then(() => {})],
    ["a customer under a student, whose balance counts in the family's", async () => {
      await db.insert(qboCustomer).values({ qboId: "1021", displayName: "Under A Student", active: true, parentQboId: "102", typeQboId: "M", syncToken: "0" });
      stub.customers.push(customer("1021", under("102"))); stub.invoices.push(inv("77", "1021"));
    }],
    ["a family nested under another", async () => {
      await addToCache([fam("50", "Nested Family", { parentQboId: "40" })]);
      stub.customers.push(customer("50", under("40"))); stub.invoices.push(inv("78", "50"));
    }],
    ["a family with no record of its own", () => db.insert(qboCustomer).values({ qboId: "25", displayName: "No Record", active: true, parentQboId: null, typeQboId: "F", syncToken: "0" }).then(() => {})],
    ["a family whose id is never sent", () => addToCache([fam("NOT-DIGITS", "Typed By Hand")])],
  ])("with %s", async (_what, change) => {
    await fourFamilies();
    await change();
    const first = await bothSayTheSame();
    expect(first.together).toBeLessThanOrEqual(first.alone + 4);
    await bothSayTheSame(); // and again from what that run stored
  });

  it.each<[string, (c: Row) => void]>([
    ["no balance", (c) => { delete c.Balance; }],
    ["a balance that isn't an amount", (c) => { c.Balance = "a lot"; }],
    ["no balance with jobs", (c) => { delete c.BalanceWithJobs; }],
    ["a credit", (c) => { c.Balance = Number(c.Balance) - 20; }],
    ["a balance as text", (c) => { c.Balance = String(c.Balance); }],
    ["a currency of its own", (c) => { c.CurrencyRef = { value: "CAD" }; }],
  ])("with %s, on the family customer and on a student", async (_what, change) => {
    for (const id of ["10", "102", "402"]) {
      await resetDb(); stub.reset();
      await fourFamilies();
      stub.quirks.balances = false;
      const owed = (c: string) => stub.invoices.filter((i) => (i.CustomerRef as { value: string }).value === c).reduce((n, i) => n + Number(i.Balance), 0);
      for (const c of stub.customers) Object.assign(c, { Balance: owed(String(c.Id)), BalanceWithJobs: stub.customers.filter((x) => String(x.Id).startsWith(String(c.Id))).reduce((n, x) => n + owed(String(x.Id)), 0) });
      change(books(id));
      await bothSayTheSame();
      await bothSayTheSame(); // a difference already on record is the same difference
    }
  });

  it("in a flat company, each member alone", async () => {
    await seedShape({ kind: "flat", memberTypeIds: ["M"] });
    await addToCache(["10", "20", "30", "40"].map((id) => ({ qboId: id, displayName: `Member ${id}`, typeQboId: "M" })).concat([{ qboId: "201", displayName: "Under A Member", typeQboId: "S", parentQboId: "20" } as CacheCustomer as never]));
    await connectCompany(stub);
    stub.quirks.balances = true;
    stub.customers = [customer("10"), customer("20"), customer("30"), customer("40"), customer("201", under("20"))];
    stub.invoices = [inv("1", "10"), inv("2", "201"), inv("3", "20")];
    await referenceRun();
    expect(await bothSayTheSame()).toEqual({ alone: 8, together: 4 });
    stub.invoices.push(inv("4", "30"));
    await bothSayTheSame();
  });

  it.each([999, 1000, 1001, 2100])("with %i invoices of one family, over as many pages as they need", async (n) => {
    await fourFamilies();
    stub.invoices.push(...Array.from({ length: n - 2 }, (_, i) => inv(String(1000 + i), "101", { Balance: i % 3, TxnDate: "2026-10-01" })));
    const first = await bothSayTheSame();
    expect(first.together).toBeLessThan(first.alone + 6);
    stub.calls.length = 0;
    await bothSayTheSame();
    expect((await moneyRow("10"))!.invoices!.length).toBeGreaterThan(500);
    expect(invoiceQueries(stub).some((q) => q!.includes("'10'") && q!.includes("'402'"))).toBe(true);
  });

  it("when every customer has a currency, and when only some do", async () => {
    await fourFamilies();
    for (const c of stub.customers) c.CurrencyRef = { value: "CAD" };
    for (const i of stub.invoices) i.CurrencyRef = { value: "CAD" };
    await bothSayTheSame();
    expect((await bothSayTheSame()).together).toBe(4);
    delete books("202").CurrencyRef;
    await bothSayTheSame();
  });
});

/** Numbers that are the same for the same seed (mulberry32). */
function numbers(seed: number) {
  let a = seed;
  const next = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const upTo = (n: number) => Math.floor(next() * n);
  return { upTo, one: <T>(of: readonly T[]): T => of[upTo(of.length)]!, in: (n: number) => upTo(n) === 0 };
}

describe("random books say the same too", () => {
  let alone = 0, together = 0;
  afterAll(() => { expect(together).toBeLessThan(alone * 0.7); }); // most of them did read families together
  const SEEDS = Array.from({ length: 12 }, (_, i) => 20261129 + i);
  it.each(SEEDS)("seed %i", async (seed) => {
    const r = numbers(seed);
    const flat = r.in(4), currencies = r.in(3);
    await seedShape(flat ? { kind: "flat", memberTypeIds: ["F", "M"] } : undefined);
    const cache: CacheCustomer[] = [];
    for (let f = 1; f <= 4 + r.upTo(10); f++) {
      const id = String(f * 100);
      cache.push(fam(r.in(25) ? `X${id}` : id, `Family ${id}`, { active: !r.in(12) }));
      for (let k = 1; k <= r.upTo(5); k++) {
        cache.push({ qboId: `${f * 100 + k}`, displayName: `Person ${f}-${k}`, parentQboId: cache.find((c) => c.displayName === `Family ${id}`)!.qboId, typeQboId: r.one(["S", "S", "P", "M", "F"]), active: !r.in(8) });
      }
    }
    await addToCache(cache);
    await connectCompany(stub);
    let nextInvoice = 1;
    const addInvoice = () => {
      const total = r.upTo(20_000) / 100;
      stub.invoices.push(inv(String(nextInvoice++), r.one(cache).qboId, {
        TotalAmt: total, Balance: r.one([0, total, total / 2]), TxnDate: r.one(["2026-11-01", "2026-06-15", "2019-02-03"]), DueDate: r.one(["2026-12-01", "2027-01-15", undefined]),
        ...(currencies ? { CurrencyRef: { value: r.one(["USD", "USD", "CAD"]) } } : {}), ...(r.in(3) ? { CustomerMemo: { value: r.one(["Spring trip", "Band fee", "Thank you for your business"]) } } : {}),
        ...(r.in(4) ? { Line: [{ SalesItemLineDetail: { ItemRef: { value: String(1 + r.upTo(5)), name: "Fees:Trip" } } }] } : {}),
      }));
    };
    for (let i = 0; i < 10 + r.upTo(40); i++) addInvoice();
    const owed = (id: unknown) => stub.invoices.filter((i) => (i.CustomerRef as { value: string }).value === id).reduce((n, i) => n + (typeof i.Balance === "number" ? i.Balance : 0), 0);
    /** QuickBooks' customers as the cache has them, owing what their invoices say, but for a few credits and gaps. */
    const balance = () => {
      stub.customers = cache.filter((c) => /^\d+$/.test(c.qboId) && !r.in(40)).map((c) => {
        const own = Math.round(owed(c.qboId) * 100) / 100 - (r.in(8) ? 10 : 0);
        const all = own + cache.filter((x) => x.parentQboId === c.qboId).reduce((n, x) => n + owed(x.qboId), 0);
        return customer(c.qboId, { Active: !r.in(40), ...(r.in(40) ? {} : { Balance: own }), ...(r.in(40) ? {} : { BalanceWithJobs: Math.round(all * 100) / 100 }),
          ...(currencies && !r.in(40) ? { CurrencyRef: { value: r.one(["USD", "USD", "USD", "CAD"]) } } : {}) });
      });
    };
    balance();
    await referenceRun();
    for (let day = 0; day < 3; day++) {
      for (let i = 0; i < r.upTo(6); i++) {
        const some = stub.invoices.length ? r.one(stub.invoices) : null;
        if (some === null || r.in(4)) addInvoice();
        else if (r.in(4)) stub.invoices = stub.invoices.filter((x) => x !== some);
        else if (r.in(3)) Object.assign(some, { TotalAmt: 0, Balance: 0 });
        else if (r.in(6)) some.TotalAmt = "not an amount";
        else some.Balance = r.one([0, some.TotalAmt]);
      }
      if (r.in(2)) balance();
      if (r.in(4)) await db.update(qboCustomer).set({ active: false }).where(eq(qboCustomer.qboId, r.one(cache).qboId));
      const made = await bothSayTheSame();
      alone += made.alone; together += made.together;
    }
  });
});
