import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, isNotNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accountingLink, auditLog } from "@/lib/db/schema";
import { runMoneyAndItems } from "@/plugins/quickbooks/money-job";
import { resetDb } from "../helpers/db";
import { stubInvoice as inv } from "../helpers/money";
import { requestsMade, seedClub } from "../helpers/money-club";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());
beforeEach(async () => { await resetDb(); stub.reset(); });

/** What the stub counts in the two months below. */
const QUIET = 9_671, FIRST = 5_498;
const HOUR = 3_600_000;
const lastAudit = async () => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action.startsWith("money.read_all")).at(-1)!.after;
const asked = () => requestsMade(stub);
/**
 * Thirty daily runs of the 159-family club, each with the products and services it ends with, over books that change
 * between them as a club's do. What is assumed, each day: three new invoices, and five paid in full. In the month: four
 * credits that aren't yet applied to an invoice, each applied a week later (a family with one is read by id until the run
 * after it is gone), two payments made while the run reads, and one answer of "too many requests", tried again. No
 * family with more invoices than one page; nobody presses Read every family now; no outage. Parents' page loads are
 * counted apart (`parent`): each asks QuickBooks at most twice.
 */
describe("a month of daily runs, for the 159 families of 570 customers", () => {
  const CREDITS = [2, 6, 10, 14], MID_RUN = [8, 22], THROTTLED = 15;

  async function month(linkedBy: (d: number) => Promise<string[]>): Promise<number[]> {
    const perDay: number[] = [];
    stub.items = [{ Id: "7", Name: "Band fee", Type: "Service", Active: true }];
    let next = 1_000;
    const balance = (id: string) => stub.customers.find((c) => c.Id === id)!;
    const change = (id: string, dollars: number) => { balance(id).Balance = Number(balance(id).Balance) + dollars; balance(id).BalanceWithJobs = Number(balance(id).BalanceWithJobs) + dollars; };
    const pay = (i: Record<string, unknown>) => { change(String((i.CustomerRef as { value: string }).value), -Number(i.Balance)); i.Balance = 0; };
    const open = () => stub.invoices.filter((i) => Number(i.Balance) > 0);
    for (let d = 1; d <= 30; d++) {
      const now = await linkedBy(d);
      for (let k = 0; k < 3; k++) { const id = now[(d * 7 + k * 31) % now.length]!; stub.invoices.push(inv(String(next++), id, { Balance: 85 })); change(id, 85); }
      for (const i of open().slice(0, Math.max(0, Math.min(5, open().length - 4)))) pay(i);
      CREDITS.forEach((at, k) => {
        const id = now[k % now.length]!;
        if (d === at) change(id, -20);
        if (d === at + 7) change(id, 20);
      });
      let throttled = d === THROTTLED, midRun = MID_RUN.includes(d);
      stub.onApiRequest = (c) => {
        if (throttled) { throttled = false; stub.rateLimitNext = 1; }
        if (midRun && /^select \* from Invoice/.test(c.query.get("query") ?? "")) { midRun = false; const paid = open().at(-1); if (paid) pay(paid); }
      };
      expect(await runMoneyAndItems({ paceMs: 0, now: new Date(Date.now() + d * 25 * HOUR) })).toEqual({ ran: true, finished: true, ok: true, items: true });
      perDay.push(asked().all);
      const said = (await lastAudit()) as { read: number };
      expect(said.read, `day ${d}`).toBe(now.length);
    }
    return perDay;
  }

  it("a quiet month, with every family linked and read before", async () => {
    const ids = await seedClub(stub, 159, 570);
    const perDay = await month(async () => ids);
    expect(Math.min(...perDay)).toBe(319); // the 318 and the products
    expect(perDay.reduce((sum, n) => sum + n, 0)).toBe(QUIET);
  }, 400_000);

  it("the first month, with families linked as they come, about five a day", async () => {
    const ids = await seedClub(stub, 159, 570, { unread: true });
    const links = await db.select().from(accountingLink).where(isNotNull(accountingLink.familyId));
    const linkOf = new Map(links.map((l) => [l.customerId, l]));
    await db.delete(accountingLink).where(isNotNull(accountingLink.familyId));
    let done = 0;
    // Each day's new links are made before its changes and its run.
    const perDay = await month(async (d) => {
      const linked = ids.slice(0, Math.ceil((159 * d) / 30));
      await db.insert(accountingLink).values(linked.slice(done).map((id) => linkOf.get(id)!));
      done = linked.length;
      return linked;
    });
    expect(done).toBe(159);
    expect(perDay.reduce((sum, n) => sum + n, 0)).toBe(FIRST);
  }, 400_000);
});
