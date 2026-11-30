import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, familyMoney, jobRun, qboCustomer } from "@/lib/db/schema";
import { askForMoneyRun, runMoneyJob } from "@/plugins/quickbooks/money/sweep";
import { linksOfCustomers } from "@/plugins/quickbooks/links/links";
import { syncAppRecords } from "../helpers/app-records";
import { resetDb, seedStaff } from "../helpers/db";
import { connectCompany, invoiceQueries, stubInvoice as inv } from "../helpers/money";
import { referenceRun } from "../helpers/money-reference";
import { MONEY_REALM } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { addToCache, fam, seedShape, stu } from "../helpers/roster-cache";

/**
 * How many requests the worker's read of every family makes, counted by the stub, before families were read together
 * (tests/helpers/money-reference.ts) and since. They are the stub's counts: what QuickBooks itself takes (its pages, the
 * length of a list, the fields named) is the sandbox check's to say.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());
beforeEach(async () => { await resetDb(); stub.reset(); });

const HOUR = 3_600_000;
let day = 0;
const run = () => runMoneyJob({ paceMs: 0, now: new Date(Date.now() + ++day * 25 * HOUR) });
const lastAudit = async () => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action.startsWith("money.read_all")).at(-1)!.after;
const isBalances = (q: string) => q.startsWith("select Id, Balance, BalanceWithJobs, CurrencyRef from Customer");
/** The requests since the last time, by kind. */
const asked = () => {
  const calls = stub.apiCalls();
  const said = { balances: calls.filter((c) => isBalances(c.query.get("query") ?? "")).length, byId: calls.filter((c) => /\/customer\/\d+$/.test(c.path)).length, invoices: invoiceQueries(stub).length, all: calls.length };
  stub.calls.length = 0;
  return said;
};

describe("the requests a run makes", () => {
  /** `families` families with `customers` customers among them, each with one open invoice, whose first reads are done. */
  async function club(families: number, customers: number) {
    day = 0;
    await seedShape();
    const others = customers - families;
    const cache = Array.from({ length: families }, (_, i) => fam(String(100_000 + i), `Family ${i}`));
    const under = Array.from({ length: others }, (_, i) => stu(String(200_000 + i), `Student ${i}`, String(100_000 + (i % families))));
    const rows = [...cache, ...under];
    await addToCache([]);
    for (let i = 0; i < rows.length; i += 500) {
      await db.insert(qboCustomer).values(rows.slice(i, i + 500).map((c) => ({ qboId: c.qboId, displayName: c.displayName, active: true, parentQboId: c.parentQboId ?? null, typeQboId: c.typeQboId, syncToken: "0" })));
    }
    await connectCompany(stub);
    await syncAppRecords();
    stub.customers = rows.map((c) => ({ Id: c.qboId, DisplayName: "x", Balance: 0, BalanceWithJobs: 0, ...(c.parentQboId ? { ParentRef: { value: c.parentQboId } } : {}) }));
    stub.invoices = cache.map((c, i) => inv(String(i + 1), c.qboId, { Balance: 0 }));
    const readAt = new Date(Date.now() - 24 * HOUR);
    const { familyOfCustomer } = await linksOfCustomers({ families: cache.map((c) => c.qboId), students: [] });
    const stored = cache.map((c) => ({ familyId: familyOfCustomer.get(c.qboId)!, realmId: MONEY_REALM, readAt, invoices: [], totalCents: 0, currency: "USD", balanceWithJobsCents: 0, customerChecks: [], checkedAt: readAt }));
    for (let i = 0; i < stored.length; i += 500) await db.insert(familyMoney).values(stored.slice(i, i + 500));
  }

  it.each([
    { families: 10, customers: 36, before: 46, together: { balances: 2, byId: 1, invoices: 1, all: 4 } },
    { families: 159, customers: 570, before: 729, together: { balances: 2, byId: 1, invoices: 12, all: 15 } },
  ])("$families families, $customers customers: $before before, and now $together.all", async ({ families, customers, before, together }) => {
    await club(families, customers);
    expect(await run()).toMatchObject({ finished: true, ok: true });
    expect(asked()).toEqual(together);
    // Asked for by staff, it is the same run.
    const staff = await seedStaff({ email: "treasurer@club.org" });
    await db.update(jobRun).set({ startedAt: new Date(Date.now() - HOUR) });
    expect(await askForMoneyRun({ actor: { door: "staff", id: staff.id, label: staff.email }, ip: null, permission: "Finance.Balance.Read" })).toEqual({ ok: true });
    expect(await runMoneyJob({ paceMs: 0 })).toMatchObject({ finished: true, ok: true });
    expect(asked()).toEqual(together);
    await referenceRun();
    expect(asked().all).toBe(before);
  }, 120_000);

  it("159 families, the ways it costs more: five of them with a new difference to settle", async () => {
    await club(159, 570);
    // Five families have something new to settle (here a credit): each is read again alone, one query and its customers.
    for (const id of ["100000", "100010", "100020", "100030", "100040"]) Object.assign(stub.customers.find((c) => c.Id === id)!, { Balance: -20, BalanceWithJobs: -20 });
    await run();
    expect(asked()).toEqual({ balances: 2, byId: 1 + 5 * 4, invoices: 12 + 5, all: 15 + 25 });
  }, 120_000);

  it("159 families: the query of balances refused, then one server error, then every row new", async () => {
    await club(159, 570);
    stub.onQuery = (q, rows) => (isBalances(q) ? { status: 400, body: {} } : rows);
    await run();
    expect(asked()).toEqual({ balances: 1, byId: 570, invoices: 159, all: 730 });
    let failures = 2; // the request and its second try
    stub.onQuery = (q, rows) => (isBalances(q) && failures-- > 0 ? { status: 500, body: {} } : rows);
    await run();
    expect(asked()).toEqual({ balances: 2 + 2, byId: 4 + 1, invoices: 1 + 12, all: 22 }); // one family alone, then the rest together
    await db.delete(familyMoney);
    stub.onQuery = null;
    await run();
    expect(asked()).toEqual({ balances: 0, byId: 570, invoices: 159, all: 729 });
  }, 180_000);

  it("1,000 families, 3,600 customers: 4,600 before (one query a family and one read a customer), and now 109", async () => {
    await club(1_000, 3_600);
    await run();
    const now = asked();
    expect(now.balances).toBe(4 * 2 * 4); // four pages of 1,000, twice a round
    expect(now.byId).toBe(1);
    expect(now.invoices).toBe(76);
    expect(await lastAudit()).toEqual({ families: 1_000, read: 1_000, couldNotRead: 0, readTogether: 1_000 });
    expect(now.all).toBe(109);
  }, 180_000);

  // The last test of the file: qboInvoices() remembers the refused form for a day in this process.
  it("159 families, the form refused whatever its length: 50, 25 and 12 customers are tried, then every family alone, whose own query falls back to one customer at a time", async () => {
    await club(159, 570);
    stub.refuseInQuery = true;
    await run();
    expect(asked()).toEqual({ balances: 1, byId: 1 + 570, invoices: 3 + 1 + 570, all: 1 + 571 + 574 });
    expect(await lastAudit()).toEqual({ families: 159, read: 159, couldNotRead: 0, readOneAtATimeAfter: "http_400" });
  }, 120_000);
});
