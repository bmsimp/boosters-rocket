import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, familyMoney, jobRun } from "@/lib/db/schema";
import { askForMoneyRun, runMoneyJob } from "@/plugins/quickbooks/money/sweep";
import { linksOfCustomers } from "@/plugins/quickbooks/links/links";
import { resetDb, seedStaff } from "../helpers/db";
import { requestsMade, seedClub } from "../helpers/money-club";
import { referenceRun } from "../helpers/money-reference";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";

/**
 * How many requests the worker's read of every family makes, counted by the stub, before families were read together
 * (tests/helpers/money-reference.ts) and since. They are the stub's counts: what QuickBooks itself takes (its pages, the
 * length of a list, the fields named) is the sandbox check's to say.
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());
beforeEach(async () => { await resetDb(); stub.reset(); day = 0; });

const HOUR = 3_600_000;
let day = 0;
const run = () => runMoneyJob({ paceMs: 0, now: new Date(Date.now() + ++day * 25 * HOUR) });
const lastAudit = async () => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action.startsWith("money.read_all")).at(-1)!.after;
const isBalances = (q: string) => q.startsWith("select Id, Balance, BalanceWithJobs, CurrencyRef from Customer");
const asked = () => requestsMade(stub);
/** A run that reads everyone together, for the 159 families of 570 customers. */
const USUAL = { balances: 2, owners: 3, byId: 1, invoices: 12, all: 18 };

describe("the requests a run makes", () => {
  it.each([
    { families: 10, customers: 36, before: 46, together: { balances: 2, owners: 3, byId: 1, invoices: 1, all: 7 } },
    { families: 159, customers: 570, before: 729, together: USUAL },
  ])("$families families, $customers customers: $before before, and now $together.all", async ({ families, customers, before, together }) => {
    await seedClub(stub, families, customers);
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

  it("159 families, with one newly linked, and with 16 (about 10%): only theirs are read alone", async () => {
    const ids = await seedClub(stub, 159, 570);
    const { familyOfCustomer } = await linksOfCustomers({ families: ids, students: [] });
    const unread = (some: string[]) => db.delete(familyMoney).where(inArray(familyMoney.familyId, some.map((id) => familyOfCustomer.get(id)!)));
    await unread([ids[40]!]); // of 4 customers: one query and four customers by id
    await run();
    expect(asked()).toEqual({ ...USUAL, byId: 1 + 4, invoices: 12 + 1, all: 18 + 5 });
    expect(await lastAudit()).toEqual({ families: 159, read: 159, couldNotRead: 0, readTogether: 158 });
    const some = ids.filter((_, i) => i % 10 === 0);
    expect(some).toHaveLength(16);
    await unread(some);
    await run();
    expect(asked()).toEqual({ balances: 2, owners: 3, byId: 1 + 58, invoices: 11 + 16, all: 91 });
    expect(await lastAudit()).toEqual({ families: 159, read: 159, couldNotRead: 0, readTogether: 143 });
    // And the day after, as usual.
    await run();
    expect(asked()).toEqual(USUAL);
  }, 120_000);

  it("159 families, the ways it costs more: five of them with a new difference to settle", async () => {
    await seedClub(stub, 159, 570);
    // Five families have something new to settle (here a credit): each is read again alone, one query and its customers.
    for (const id of ["100000", "100010", "100020", "100030", "100040"]) Object.assign(stub.customers.find((c) => c.Id === id)!, { Balance: -20, BalanceWithJobs: -20 });
    await run();
    expect(asked()).toEqual({ ...USUAL, byId: 1 + 5 * 4, invoices: 12 + 5, all: 18 + 25 });
  }, 120_000);

  it("159 families: the balances refused each time, refused once, one server error, then every row new", async () => {
    await seedClub(stub, 159, 570);
    stub.onQuery = (q, rows) => (isBalances(q) ? { status: 400, body: {} } : rows);
    await run();
    expect(asked()).toEqual({ balances: 2, owners: 0, byId: 570, invoices: 159, all: 731 });
    let failures = 1;
    stub.onQuery = (q, rows) => (isBalances(q) && failures-- > 0 ? { status: 400, body: {} } : rows);
    await run();
    expect(asked()).toEqual({ ...USUAL, balances: 1 + 2, byId: 4 + 1, invoices: 1 + 12, all: 18 + 1 + 5 }); // one family alone, then the rest together
    failures = 2; // the request and its second try
    stub.onQuery = (q, rows) => (isBalances(q) && failures-- > 0 ? { status: 500, body: {} } : rows);
    await run();
    expect(asked()).toEqual({ ...USUAL, balances: 2 + 2, byId: 4 + 1, invoices: 1 + 12, all: 18 + 2 + 5 });
    await db.delete(familyMoney);
    stub.onQuery = null;
    await run();
    expect(asked()).toEqual({ balances: 0, owners: 0, byId: 570, invoices: 159, all: 729 });
  }, 180_000);

  it("1,000 families, 3,600 customers: 4,600 before (one query a family and one read a customer), and now 121", async () => {
    await seedClub(stub, 1_000, 3_600);
    await run();
    // Four rounds: four pages of balances twice in each, and the list of 1,000 invoices, whose second and third requests prove its end.
    expect(asked()).toEqual({ balances: 4 * 2 * 4, owners: 4 * 3, byId: 1, invoices: 76, all: 121 });
    expect(await lastAudit()).toEqual({ families: 1_000, read: 1_000, couldNotRead: 0, readTogether: 1_000 });
  }, 180_000);
});
