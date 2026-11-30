import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, desc, eq, gt, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, familyMoney, jobRun, qboCustomer, setting } from "@/lib/db/schema";
import { linksOfCustomers } from "@/plugins/quickbooks/links/links";
import { MONEY_JOB, RUN_KEY, runMoneyJob } from "@/plugins/quickbooks/money/sweep";
import { resetDb } from "../helpers/db";
import { connectCompany, invoiceQueries, moneyRow, stubInvoice as inv } from "../helpers/money";
import { referenceRun } from "../helpers/money-reference";
import { MONEY_REALM } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { addToCache, fam, par, seedShape, stu, type CacheCustomer } from "../helpers/roster-cache";

/**
 * The run that reads families together says exactly what the run that read each family alone did
 * (tests/helpers/money-reference.ts): the two are run over the same stubbed books from the same stored rows, and every
 * figure, invoice, customer check, failure, mark, audit row, job line and place is compared. The differences allowed:
 * the requests made; the times themselves, not whether there is one and whether this run set it; and
 * the run's audit row's `readTogether`, `readOneAtATimeAfter` and `readAgainAlone`, which say how it was read; and its
 * place's `batch`, which lasts only as long as a run, and `listPages`, a number of requests. An answer that can't be told apart is the one case where the results differ (tests/integration/money-together.test.ts).
 */
vi.setConfig({ testTimeout: 120_000 });

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());
beforeEach(async () => { await resetDb(); stub.reset(); });

type Row = Record<string, unknown>;
type Held = (typeof familyMoney.$inferSelect)[];
const held = (): Promise<Held> => db.select().from(familyMoney).orderBy(asc(familyMoney.familyId));

type From = { sameDay?: boolean; place?: Row };
/** The stored rows put back, and no run on record: where a run starts from, with a place to carry on from if told. Unless `sameDay`, an earlier day's audits don't hold today's back. */
async function putBack(rows: Held, { sameDay, place }: From = {}) {
  await db.delete(familyMoney);
  const days = sameDay ? 0 : 2 * 86_400_000;
  for (let i = 0; i < rows.length; i += 500) await db.insert(familyMoney).values(rows.slice(i, i + 500).map((r) => ({ ...r, mismatchAuditedAt: r.mismatchAuditedAt && new Date(r.mismatchAuditedAt.getTime() - days) })));
  await db.delete(jobRun).where(eq(jobRun.job, MONEY_JOB));
  await db.delete(setting).where(eq(setting.key, RUN_KEY));
  if (place) await db.insert(setting).values({ key: RUN_KEY, value: { runId: null, startedAfter: null, read: 0, failed: 0, requested: null, stoppedAt: null, ...place } });
}
/** The queries sent about more than one family, each as the customers it asked about. */
const queriesTogether = () => invoiceQueries(stub).map((q) => [...q!.matchAll(/'(\d+)'/g)].map((m) => m[1]!)).filter((ids) => ids.length > 8);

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
    if (a.targetType === "job_run") { delete after.readTogether; delete after.readOneAtATimeAfter; delete after.readAgainAlone; }
    return { action: a.action, who: a.actorLabel, target: a.targetType === "job_run" ? "run" : a.targetId, before: a.before, after };
  });
  const runs = (await db.select().from(jobRun).where(eq(jobRun.job, MONEY_JOB))).map((r) => [r.startedBy, r.outcome, r.detail, r.finishedAt !== null]);
  const [state] = await db.select().from(setting).where(eq(setting.key, RUN_KEY));
  const place = { ...(state?.value as Row | undefined) };
  delete place.listPages;
  return { said: { answer, rows, audits, runs, place }, calls };
}

/** Both runs over the books as they are now, from the rows stored now. Returns the requests each made. */
async function bothSayTheSame(from: From = {}): Promise<{ alone: number; together: number }> {
  const rows = await held();
  await putBack(rows, from);
  const reference = await whatItSays(referenceRun);
  await putBack(rows, from);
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
    expect(await bothSayTheSame()).toEqual({ alone: 16, together: 7 }); // the balances, one customer, one query, the list with its end proven (three), the balances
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
      await bothSayTheSame({ sameDay: true }); // and is audited once a day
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
    expect(await bothSayTheSame()).toEqual({ alone: 8, together: 7 });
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
    expect((await bothSayTheSame()).together).toBe(7);
    delete books("202").CurrencyRef;
    await bothSayTheSame();
  });
});

describe("more than one query's worth of families", () => {
  /** `n` families of `size` customers each, all read before but those `never` picks, which are the ones read alone. */
  async function many(n: number, size: number, never: (i: number) => boolean) {
    await seedShape();
    const ids = Array.from({ length: n }, (_, i) => String(10_000 + i * 10));
    const cache = ids.flatMap((f) => [fam(f, `Family ${f}`), ...Array.from({ length: size - 1 }, (_, k) => stu(String(Number(f) + k + 1), `Student ${f}-${k}`, f))]);
    await connectCompany(stub);
    for (let i = 0; i < cache.length; i += 500) {
      await db.insert(qboCustomer).values(cache.slice(i, i + 500).map((c) => ({ qboId: c.qboId, displayName: c.displayName, active: true, parentQboId: c.parentQboId ?? null, typeQboId: c.typeQboId, syncToken: "0" })));
    }
    await addToCache([]);
    stub.customers = cache.map((c, i) => ({ Id: c.qboId, Active: true, Balance: i % 7 ? 0 : 20, BalanceWithJobs: 0, ...(c.parentQboId ? under(c.parentQboId) : {}) }));
    for (const f of ids) {
      const all = stub.customers.filter((c) => c.Id === f || (c.ParentRef as { value?: string } | undefined)?.value === f);
      books(f).BalanceWithJobs = all.reduce((sum, c) => sum + Number(c.Balance), 0);
    }
    stub.invoices = stub.customers.filter((c) => Number(c.Balance) > 0).map((c, i) => inv(String(1 + i), String(c.Id), { TotalAmt: 20, Balance: 20 }));
    const { familyOfCustomer } = await linksOfCustomers({ families: ids, students: [] });
    const readAt = new Date(Date.now() - 86_400_000);
    const stored = ids.filter((_, i) => !never(i)).map((f) => ({ familyId: familyOfCustomer.get(f)!, realmId: MONEY_REALM, readAt, invoices: [], totalCents: 0, currency: "USD", balanceWithJobsCents: 0, customerChecks: [], checkedAt: readAt }));
    for (let i = 0; i < stored.length; i += 500) await db.insert(familyMoney).values(stored.slice(i, i + 500));
    return ids;
  }

  it("over several queries, with families read alone at the start, the end and where one query ends and the next begins", async () => {
    const ids = await many(40, 4, (i) => [0, 12, 13, 14, 25, 26, 39].includes(i));
    await bothSayTheSame();
    expect(queriesTogether().length).toBeGreaterThanOrEqual(2);
    await bothSayTheSame();
    expect(queriesTogether()).toHaveLength(4);
    // Carried on from the middle of a query's families, and from a place whose family is gone.
    await bothSayTheSame({ place: { after: ids[17]! } });
    await bothSayTheSame({ place: { after: "10175" } });
    // And with a family that QuickBooks never answers about: the same stop, at the same family, three runs in a row.
    stub.onApiRequest = (c) => { stub.dropApi = (c.query.get("query") ?? "").includes(`'${ids[20]}'`) || c.path.endsWith(`/customer/${ids[20]}`); };
    for (const times of [0, 1, 2]) await bothSayTheSame({ place: { after: times ? ids[19]! : null, ...(times ? { stoppedAt: { qboId: ids[20]!, times } } : {}) } });
  });

  it("over two rounds", async () => {
    await many(260, 4, (i) => i === 249 || i === 250);
    const made = await bothSayTheSame();
    expect(queriesTogether().length).toBeGreaterThan(20);
    expect(stub.apiCalls().filter((c) => (c.query.get("query") ?? "").includes("from Customer")).length).toBe(2 * 2 * 2); // two pages, twice a round
    expect(made.alone).toBe(260 * 5);
    expect(made.together).toBeLessThan(made.alone / 5);
  }, 300_000);
});

/** Numbers that are the same for the same seed (mulberry32). */
function numbers(seed: number) {
  let a = seed;
  const next = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const upTo = (n: number) => Math.floor(next() * n);
  return { upTo, one: <T>(of: readonly T[]): T => of[upTo(of.length)]!, in: (n: number) => upTo(n) === 0 };
}

describe("random books say the same too", () => {
  let read = 0, together = 0, severalQueries = 0;
  afterAll(() => {
    expect(together, `${together} of ${read} kept from a read together`).toBeGreaterThan(read / 2); // of the steady books: in the others, most are read alone
    expect(severalQueries).toBeGreaterThan(5); // in more than one query
  });
  const SEEDS = Array.from({ length: 12 }, (_, i) => 20261129 + i);
  it.each(SEEDS)("seed %i", async (seed) => {
    const r = numbers(seed);
    const flat = r.in(4), currencies = r.in(3);
    await seedShape(flat ? { kind: "flat", memberTypeIds: ["F", "M"] } : undefined);
    const cache: CacheCustomer[] = [];
    const families = r.in(2) ? 4 + r.upTo(10) : 30 + r.upTo(12); // half of them are more than one query's worth
    for (let f = 1; f <= families; f++) {
      const id = String(f * 100);
      cache.push(fam(r.in(25) ? `X${id}` : id, `Family ${id}`, { active: !r.in(12) }));
      const people = r.upTo(5);
      for (let k = 1; k <= people; k++) {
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
    const invoices = families + r.upTo(40);
    for (let i = 0; i < invoices; i++) addInvoice();
    const owed = (id: unknown) => stub.invoices.filter((i) => (i.CustomerRef as { value: string }).value === id).reduce((n, i) => n + (typeof i.Balance === "number" ? i.Balance : 0), 0);
    /** QuickBooks' customers as the cache has them, owing what their invoices say, but for a few credits and gaps. */
    const roll = () => ({ gone: r.in(40), credit: r.in(8), inactive: r.in(40), noBalance: r.in(40), noAll: r.in(40), noCurrency: r.in(40), currency: r.one(["USD", "USD", "USD", "CAD"]) });
    // In half the books each customer keeps its credits and gaps from day to day, and its balance follows its invoices;
    // in the others they are drawn again, so that most families have something to settle and are read alone.
    const steady = seed % 2 === 0, kept = new Map<string, ReturnType<typeof roll>>();
    const balance = () => {
      const of = new Map(cache.map((c) => [c.qboId, (steady ? kept.get(c.qboId) : undefined) ?? roll()]));
      for (const [id, o] of of) kept.set(id, o);
      stub.customers = cache.filter((c) => /^\d+$/.test(c.qboId) && !of.get(c.qboId)!.gone).map((c) => {
        const o = of.get(c.qboId)!;
        const own = Math.round(owed(c.qboId) * 100) / 100 - (o.credit ? 10 : 0);
        const all = own + cache.filter((x) => x.parentQboId === c.qboId).reduce((n, x) => n + owed(x.qboId), 0);
        return customer(c.qboId, { Active: !o.inactive, ...(o.noBalance ? {} : { Balance: own }), ...(o.noAll ? {} : { BalanceWithJobs: Math.round(all * 100) / 100 }),
          ...(currencies && !o.noCurrency ? { CurrencyRef: { value: o.currency } } : {}) });
      });
    };
    balance();
    await referenceRun();
    for (let day = 0; day < 3; day++) {
      const changes = r.upTo(6);
      for (let i = 0; i < changes; i++) {
        const some = stub.invoices.length ? r.one(stub.invoices) : null;
        if (some === null || r.in(4)) addInvoice();
        else if (r.in(4)) stub.invoices = stub.invoices.filter((x) => x !== some);
        else if (r.in(3)) Object.assign(some, { TotalAmt: 0, Balance: 0 });
        else if (r.in(6)) some.TotalAmt = "not an amount";
        else some.Balance = r.one([0, some.TotalAmt]);
      }
      if (steady || r.in(2)) balance();
      if (r.in(4)) await db.update(qboCustomer).set({ active: false }).where(eq(qboCustomer.qboId, r.one(cache).qboId));
      // Some have never been read, and some runs carry on from where one stopped.
      if (r.in(2)) for (const row of await held()) if (r.in(10)) await db.delete(familyMoney).where(eq(familyMoney.familyId, row.familyId));
      await bothSayTheSame({ sameDay: r.in(2), ...(r.in(3) ? { place: { after: String((1 + r.upTo(families)) * 100) } } : {}) });
      const [last] = await db.select().from(auditLog).where(eq(auditLog.action, "money.read_all")).orderBy(desc(auditLog.id)).limit(1);
      const said = last!.after as { read: number; readTogether?: number };
      if (steady) { read += said.read; together += said.readTogether ?? 0; }
      if (queriesTogether().length > 1) severalQueries++;
    }
  });
});
