import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, buyout, familyMoney, jobRun, requirement, setting } from "@/lib/db/schema";
import { toRequirement } from "@/lib/seasons/recorded";
import { qboInvoiceOwners } from "@/plugins/quickbooks/connection/client";
import { checkBuyoutInvoices } from "@/plugins/quickbooks/buyouts/daily-check";
import { invoiceDueDates } from "@/plugins/quickbooks/money/calendar-items";
import { loadFamilyMoney, RETRY_AFTER_FAILURE_MS } from "@/plugins/quickbooks/money/family-money";
import { paymentStandings } from "@/plugins/quickbooks/money/payment-standings";
import { ALONE_AFTER_BAD_MS, MOST_APART, MONEY_JOB, RUN_KEY, runMoneyJob } from "@/plugins/quickbooks/money/sweep";
import { paidAsLastRead } from "@/plugins/quickbooks/turn-off";
import { seedBuyout, seedBuyoutRequirement } from "../helpers/buyouts";
import { resetDb } from "../helpers/db";
import { ageMoney, CHENOWETH, connectCompany, invoiceQueries, moneyRow, ownerQueries, RIVERA, setFreshSeconds, stubInvoice as inv } from "../helpers/money";
import { referenceRun } from "../helpers/money-reference";
import { seedSignedInParent, type SeededParent } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { seedSeason } from "../helpers/season";

/**
 * What sends a family back to being read alone (src/plugins/quickbooks/money/sweep.ts), and what doesn't: an invoice
 * the portal never stored that a query for many families leaves out, whatever reads the figures; the 30 days after a
 * refused answer; and an outage, a payment at the wrong moment or a one-time refusal, none of which is about a family.
 */
vi.setConfig({ testTimeout: 60_000 });

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());
beforeEach(async () => { await resetDb(); stub.reset(); });

type Row = Record<string, unknown>;
const HOUR = 3_600_000;
const FAMILY = RIVERA.family.qboId, OTHER = CHENOWETH.family.qboId, STUDENT = RIVERA.students[0]!.qboId;
const BAND_FEE = "41";
let day = 0;
const run = () => runMoneyJob({ paceMs: 0, now: new Date(Date.now() + ++day * 25 * HOUR) });
const lastAudit = async () => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action.startsWith("money.read_all")).at(-1)!.after as Row;
const isTogether = (q: string | null) => q !== null && q.startsWith("select * from Invoice") && q.includes(`'${FAMILY}'`) && q.includes(`'${OTHER}'`);
const isBalances = (q: string) => q.startsWith("select Id, Balance, ");
const isList = (q: string) => q.startsWith("select Id, CustomerRef from Invoice");
const queryOf = (c: { query: URLSearchParams }) => c.query.get("query") ?? "";
const daysAgo = (n: number) => new Date(Date.now() - n * 24 * HOUR).toISOString().slice(0, 10);
const bandFee = (id: string, customer: string, extra: Row = {}) =>
  inv(id, customer, { TxnDate: daysAgo(2), DueDate: daysAgo(-10), Line: [{ SalesItemLineDetail: { ItemRef: { value: BAND_FEE, name: "Band fee" } } }], ...extra });

let rivera: SeededParent;
/** Two families of four customers each, read once already, so that the next run reads them together. */
async function twoFamilies() {
  day = 0;
  rivera = await seedSignedInParent(RIVERA);
  await seedSignedInParent(CHENOWETH);
  await connectCompany(stub);
  stub.quirks.balances = true;
  stub.customers = [RIVERA, CHENOWETH].flatMap((f) => [{ Id: f.family.qboId }, ...[f.parent, ...f.students].map((c) => ({ Id: c.qboId, ParentRef: { value: f.family.qboId } }))]);
  stub.invoices = [inv("1", FAMILY), inv("2", OTHER)];
  await run();
  stub.calls.length = 0;
}

describe("an invoice never stored, left out of the answer about many families", () => {
  /** Everything that reads the family's stored figures, as it would say them. */
  async function whatEverythingSays(requirementId: string) {
    await setFreshSeconds(366 * 86_400);
    const [r] = await db.select().from(requirement).where(eq(requirement.id, requirementId));
    const familyId = rivera.identity.familyId;
    const figures = (await loadFamilyMoney(familyId)).figures!;
    const standing = (await paymentStandings([toRequirement(r!, []) as never], { families: [familyId], students: [] }, "all"))[0];
    await checkBuyoutInvoices();
    const said = {
      paid: figures.paid.map((i) => [i.qboId, i.title]), open: figures.open.map((i) => i.qboId), total: figures.totalCents, credit: figures.credit,
      requirement: standing?.standing, calendar: (await invoiceDueDates({ familyId, from: daysAgo(60), to: daysAgo(-60) })).map((i) => [i.key, i.state, i.title]),
      buyouts: (await db.select().from(buyout)).map((b) => [b.state, b.flag]), turnOff: (await paidAsLastRead([toRequirement(r!, []) as never])).map((p) => [p.requirementId, p.cents]),
    };
    return said;
  }
  async function withRequirementAndBuyout() {
    await twoFamilies();
    const { requirementIds } = await seedSeason({ name: "Fall", steps: [{ name: "Fees", requirements: [{ title: "Band fee", appliesTo: "family", kind: "payment", item: BAND_FEE }] }] });
    await seedBuyout({ requirementId: await seedBuyoutRequirement(), familyQboId: FAMILY, chosenBy: rivera.identity.parentId, invoiceQboId: "51" });
    return requirementIds["Band fee"]!;
  }

  it("paid already, so that no balance shows it, it is found and the family read alone: every page, requirement, buy-out, calendar day, title and carry-over is what the old run says", async () => {
    const requirementId = await withRequirementAndBuyout();
    // Since the last read: the band fee on the family and a buy-out's invoice, each made and paid. No balance moves.
    stub.invoices.push(bandFee("50", FAMILY, { Balance: 0 }), inv("51", FAMILY, { Balance: 0, TotalAmt: 100, TxnDate: daysAgo(1) }));
    const stored = await db.select().from(familyMoney), [state] = await db.select().from(setting).where(eq(setting.key, RUN_KEY));
    stub.onQuery = (q, rows) => (isTogether(q) ? rows.filter((r) => !["50", "51"].includes(String((r as Row).Id))) : rows);
    expect(await run()).toMatchObject({ finished: true, ok: true });
    expect(await lastAudit()).toMatchObject({ read: 2, readAgainAlone: 1, readTogether: 1 });
    expect(ownerQueries(stub)).toHaveLength(3); // the list, and its end proven
    const now = await whatEverythingSays(requirementId);
    expect(now).toMatchObject({ requirement: { met: true, words: "Paid" }, buyouts: [["paid", null]], total: 8500 });
    expect(now.paid.map(([id]) => id)).toEqual(expect.arrayContaining(["50", "51"]));
    expect(now.calendar.map(([key]) => key)).toContain("invoice-50");
    expect(now.turnOff).toEqual([[requirementId, 8500]]);

    // The old run over the same books, from the same rows, says the same.
    await db.delete(familyMoney); await db.insert(familyMoney).values(stored);
    await db.delete(jobRun).where(eq(jobRun.job, MONEY_JOB));
    await db.delete(setting).where(eq(setting.key, RUN_KEY));
    if (state) await db.insert(setting).values(state);
    await db.update(buyout).set({ state: "invoiced", flag: null });
    await referenceRun();
    expect(await whatEverythingSays(requirementId)).toEqual(now);
  });

  it.each<[string, () => Row[]]>([
    ["on a student with no invoice before, as when QuickBooks answers only the start of the list", () => [bandFee("60", STUDENT, { Balance: 0 })]],
    ["an old one with an open balance, hidden by a credit of the same amount", () => [bandFee("61", FAMILY, { TxnDate: "2019-05-01", Balance: 85 })]],
    ["one dated on the first day a paid one is listed", () => [bandFee("62", FAMILY, { Balance: 0, TxnDate: new Date(Date.UTC(new Date().getUTCFullYear() - 1, new Date().getUTCMonth(), new Date().getUTCDate())).toISOString().slice(0, 10) })]],
  ])("%s", async (_what, made) => {
    await twoFamilies();
    const invoices = made();
    const ids = invoices.map((i) => String(i.Id));
    // Balances as they were, whatever the new invoice: a credit covers what it adds.
    stub.quirks.balances = false;
    for (const c of stub.customers) Object.assign(c, { Balance: ["7010", "8010"].includes(String(c.Id)) ? 85 : 0, BalanceWithJobs: ["7010", "8010"].includes(String(c.Id)) ? 85 : 0 });
    stub.invoices.push(...invoices as never[]);
    stub.onQuery = (q, rows) => (isTogether(q) ? rows.filter((r) => !ids.includes(String((r as Row).Id))) : rows);
    await run();
    expect((await moneyRow(FAMILY))!.invoices!.map((i) => i.qboId)).toEqual(expect.arrayContaining(ids));
    expect(await lastAudit()).toMatchObject({ readAgainAlone: 1 });
  });

  it("made and paid between the query and the list: the family is read again, and has it", async () => {
    await twoFamilies();
    let done = false;
    stub.onApiRequest = (c) => { if (!done && isList(queryOf(c))) { done = true; stub.invoices.push(bandFee("70", STUDENT, { Balance: 0 })); } };
    await run();
    expect((await moneyRow(FAMILY))!.invoices!.map((i) => i.qboId)).toContain("70");
  });

  /** A paid invoice never stored, left out of the query for many: kept from that query, its family would not have it. */
  const leaveOut = (...ids: string[]) => (q: string, rows: unknown[]) => (isTogether(q) ? rows.filter((r) => !ids.includes(String((r as Row).Id))) : rows);

  it.each<[string, (rows: Row[]) => unknown[] | { status: number; body: unknown }]>([
    ["refused", () => ({ status: 400, body: {} })],
    ["a server error", () => ({ status: 500, body: {} })],
    ["nothing to read", () => ({ status: 200, body: {} })],
    ["no invoices at all, twice", () => []],
    ["an invoice of the answer left out of it, on every page", (rows) => { stub.notListed = ["2", "80"]; return rows; }],
    ["an invoice with no customer", (rows) => [...rows, { Id: "999" }]],
    ["an invoice with no id", (rows) => [...rows, { CustomerRef: { value: FAMILY } }]],
    ["an invoice twice", (rows) => [...rows, rows[0]]],
  ])("the list answered with %s: nothing read together is kept, and every family is read alone", async (_what, answer) => {
    await twoFamilies();
    stub.invoices.push(bandFee("80", STUDENT, { Balance: 0 }));
    const without = leaveOut("80");
    answer([]); // what it changes before any answer
    stub.onQuery = (q, rows) => (isList(q) ? answer(rows as Row[]) : without(q, rows));
    expect(await run()).toMatchObject({ finished: true, ok: true });
    expect((await moneyRow(FAMILY))!.invoices!.map((i) => i.qboId)).toContain("80");
    expect((await moneyRow(FAMILY))!.failedAt).toBeNull();
    expect(await lastAudit()).toMatchObject({ read: 2, couldNotRead: 0 });
    expect((await lastAudit()).readTogether).toBeUndefined();
  });

  it.each<[string, (rows: Row[]) => unknown[]]>([
    ["an invoice with no customer", (rows) => [{ Id: "999" }, ...rows]],
    ["an invoice with no id", (rows) => [{ CustomerRef: { value: FAMILY } }, ...rows]],
    ["an invoice twice", (rows) => [rows[0], ...rows]],
  ])("the list is refused for %s, on pages that line up", async (_what, odd) => {
    await twoFamilies();
    const all = stub.invoices.map(({ Id, CustomerRef }) => ({ Id, CustomerRef }));
    const list = () => qboInvoiceOwners(new Set([FAMILY]), { reason: "money_run" });
    const serve = (rows: unknown[]) => { stub.onQuery = (q) => rows.slice(Number(/startposition (\d+)/.exec(q)![1]) - 1); };
    serve(all);
    expect((await list()).listed.size).toBe(2);
    serve(odd(all));
    await expect(list()).rejects.toMatchObject({ code: "bad_answer" });
  });

  it("a limit on rows that cuts the query for many and the list short at the same place hides nothing: the list is read to its end", async () => {
    await twoFamilies();
    // Older ones first, so that the newest, paid and never stored, is past the limit in both.
    stub.invoices.push(...Array.from({ length: 40 }, (_, i) => inv(String(100 + i), i % 2 ? FAMILY : OTHER, { Balance: 0, TxnDate: "2019-01-01" })));
    await run();
    stub.invoices.push(bandFee("300", STUDENT, { Balance: 0 }));
    stub.calls.length = 0;
    // The families' own reads are whole: the limit is on a long answer.
    stub.rowLimit = 30;
    await run();
    expect((await moneyRow(FAMILY))!.invoices!.map((i) => i.qboId)).toContain("300");
    expect(ownerQueries(stub).length).toBeGreaterThan(2);
    expect((await lastAudit()).readTogether).toBeUndefined();
  });

  describe("answers that don't agree are never trusted again in the run, whichever showed it", () => {
    /** Four families of four customers (two queries when `size` is 60) read once already; the fourth is FOURTH. */
    async function four(size = 0) {
      await twoFamilies();
      const { addToCache, fam, stu } = await import("../helpers/roster-cache");
      const more = ["9010", "9020"];
      await addToCache(more.flatMap((f) => [fam(f, `Family ${f}`), ...[1, 2, 3].map((k) => stu(String(Number(f) + k), `Student ${f}-${k}`, f))]));
      const others = Array.from({ length: size }, (_, i) => String(7_500 + i)); // between the two in the run's order
      if (size > 0) await addToCache(others.map((id) => fam(id, `Family ${id}`)));
      stub.customers.push(...more.flatMap((f) => [{ Id: f }, ...[1, 2, 3].map((k) => ({ Id: String(Number(f) + k), ParentRef: { value: f } }))]), ...others.map((Id) => ({ Id })));
      await run();
      stub.calls.length = 0;
    }
    const isInvoices = (q: string) => q.startsWith("select * from Invoice");
    const customersIn = (q: string) => [...q.matchAll(/'(\d+)'/g)].length;
    const isMany = (q: string) => isInvoices(q) && customersIn(q) > 4;

    it("a list that left out the first family's invoice, when a later round wouldn't hold it", async () => {
      await four();
      stub.invoices.push(bandFee("90", "8011", { Balance: 0 })); // the second family's, paid and never stored
      stub.notListed = ["1", "90"]; // and the first family's, which the query has
      stub.onQuery = (q, rows) => (isMany(q) ? rows.filter((r) => (r as Row).Id !== "90") : rows);
      await run();
      expect(await lastAudit()).toEqual({ families: 4, read: 4, couldNotRead: 0, readOneAtATimeAfter: "list_short" });
      expect((await moneyRow(OTHER))!.invoices!.map((i) => i.qboId)).toContain("90");
    });

    it("nor in a later wake of the same run, which holds nothing of what came before", async () => {
      await four();
      stub.invoices.push(bandFee("90", "8011", { Balance: 0 }));
      stub.notListed = ["1", "90"];
      const real = Date.now.bind(Date);
      let ahead = 0;
      const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
      const without = (q: string, rows: unknown[]) => (isMany(q) ? rows.filter((r) => (r as Row).Id !== "90") : rows);
      try {
        // The wake's time runs out once the first family, whose invoice showed it, has been read alone.
        stub.onQuery = (q, rows) => { if (isInvoices(q) && !isMany(q) && q.includes(`'${FAMILY}'`)) ahead = 5 * 60_000; return without(q, rows); };
        expect(await run()).toEqual({ ran: true, finished: false, ok: true });
      } finally { clock.mockRestore(); }
      stub.onQuery = without;
      stub.calls.length = 0;
      expect(await run()).toEqual({ ran: true, finished: true, ok: true });
      expect(invoiceQueries(stub).some((q) => isMany(q!))).toBe(false);
      expect(await lastAudit()).toEqual({ families: 4, read: 4, couldNotRead: 0, readOneAtATimeAfter: "list_short" });
      expect((await moneyRow(OTHER))!.invoices!.map((i) => i.qboId)).toContain("90");
    });

    it.each<[string, (rows: unknown[]) => unknown[] | { status: number; body: unknown }]>([
      ["refused for another row too", (rows) => [...rows, bandFee("90", "7011", { Balance: 0 })]],
      ["which failed at a later page", (rows) => [...rows, bandFee("90", "7011", { Balance: 0 })]],
    ])("another family's query, %s, that had the first family's invoice its own lacks and the list leaves out", async (what, change) => {
      await four(60);
      stub.invoices.push(bandFee("90", "7011", { Balance: 0 }));
      stub.notListed = ["90"];
      stub.onQuery = (q, rows) => {
        if (!isMany(q)) return rows;
        if (q.includes(`'${FAMILY}'`)) return rows.filter((r) => (r as Row).Id !== "90");
        // The second query: first with a full page that holds it, and then a failure; or with it among rows of its own.
        if (what.startsWith("which")) return q.includes("startposition 1 ") ? [...Array.from({ length: 999 }, (_, i) => inv(String(50_000 + i), "9010", { Balance: 0 })), bandFee("90", "7011", { Balance: 0 })] : { status: 500, body: {} };
        return change(rows);
      };
      await run();
      expect((await lastAudit()).readTogether).toBeUndefined();
      expect((await moneyRow(FAMILY))!.invoices!.map((i) => i.qboId)).toContain("90");
    });

    it("two queries that give one invoice to two families, with the list on the wrong one's side", async () => {
      await four(60);
      stub.invoices.push(bandFee("95", "9010", { Balance: 0, CustomerMemo: { value: "Not the Riverquills'" } }));
      const wrong = (rows: unknown[]) => [...rows, { ...stub.invoices.find((i) => i.Id === "95")!, CustomerRef: { value: FAMILY } }];
      const listed = () => { for (const i of stub.invoices) if (i.Id === "95") return { Id: "95", CustomerRef: { value: FAMILY } }; return null; };
      stub.onQuery = (q, rows) => {
        if (isMany(q) && q.includes(`'${FAMILY}'`)) return wrong(rows);
        return isList(q) ? rows.map((r) => ((r as Row).Id === "95" ? listed() : r)) : rows;
      };
      await run();
      expect(await lastAudit()).toMatchObject({ couldNotRead: 0, readOneAtATimeAfter: "answers_differ" });
      expect((await lastAudit()).readTogether).toBeUndefined();
      expect(JSON.stringify(await moneyRow(FAMILY))).not.toContain("Not the Riverquills'");
      expect((await moneyRow("9010"))!.invoices!.map((i) => i.qboId)).toEqual(["95"]);
    });

    const theirs = bandFee("95", "9010", { Balance: 0, CustomerMemo: { value: "Not the Riverquills'" } });
    const full = Array.from({ length: 999 }, (_, i) => inv(String(50_000 + i), "9010", { Balance: 0 }));
    it.each<[string, unknown[] | { status: number; body: unknown }, unknown[] | null]>([
      ["and then its next page is refused", [...full, theirs], null],
      ["on a next page that doesn't begin where the last ended", [...full, inv("60000", "9010", { Balance: 0 })], [theirs]],
      ["sent with a Fault", { status: 200, body: { Fault: {}, QueryResponse: { Invoice: [theirs] } } }, null],
    ])("another family's query that says the first family's invoice is its own, %s, with the list on the wrong one's side", async (_what, page, next) => {
      await four(60);
      stub.invoices.push(theirs);
      const asked: string[] = [];
      stub.onQuery = (q, rows) => {
        if (isList(q)) return rows.map((r) => ((r as Row).Id === "95" ? { Id: "95", CustomerRef: { value: FAMILY } } : r));
        if (!isMany(q)) return rows;
        if (q.includes(`'${FAMILY}'`)) return [...rows.filter((r) => (r as Row).Id !== "95"), { ...theirs, CustomerRef: { value: FAMILY } }];
        asked.push(q);
        // Asked again, at any size, it is refused, so that only the first query's answer is left.
        return asked.length === 1 ? page : asked.length === 2 && next ? next : { status: 400, body: {} };
      };
      await run();
      expect(await lastAudit()).toEqual({ families: 64, read: 64, couldNotRead: 0, readOneAtATimeAfter: "answers_differ" });
      expect(JSON.stringify(await moneyRow(FAMILY))).not.toContain("Not the Riverquills'");
      expect((await moneyRow("9010"))!.invoices!.map((i) => i.qboId)).toEqual(["95"]);
      expect(asked).toHaveLength(Array.isArray(page) ? 2 : 1); // nothing more is asked about many
      expect(ownerQueries(stub)).toEqual([]);
    });

    it("what a list showed in a round that was dropped: the next round's query and list, which both lack it, aren't believed", async () => {
      await four();
      stub.invoices.push(bandFee("90", "8011", { Balance: 0 }));
      let dropped = false;
      stub.onQuery = (q, rows) => {
        if (isMany(q)) return rows.filter((r) => (r as Row).Id !== "90");
        // The first round's second balances fail, at both tries, after its list gave 90 to the second family.
        if (isBalances(q) && stub.apiCalls().some((c) => isList(queryOf(c))) && !dropped) { if (stub.apiCalls().filter((c) => isBalances(queryOf(c))).length >= 3) { dropped = true; stub.notListed = ["90"]; } return { status: 500, body: {} }; }
        return rows;
      };
      await run();
      expect(dropped).toBe(true);
      expect(await lastAudit()).toEqual({ families: 4, read: 4, couldNotRead: 0, readOneAtATimeAfter: "list_short" });
      expect((await moneyRow(OTHER))!.invoices!.map((i) => i.qboId)).toContain("90");
    });

    it("one invoice an answer gave one customer, before it failed, and the list gives a customer of no family", async () => {
      await four();
      // A full page with the two families' own, so that everything but 90 is in the query asked again and in the list.
      stub.invoices.push(...Array.from({ length: 998 }, (_, i) => inv(String(50_000 + i), "8011", { Balance: 0, TxnDate: "2019-01-01" })));
      await run();
      const theirs = bandFee("90", "8011", { Balance: 0 });
      stub.invoices.push({ ...theirs, CustomerRef: { value: "424242" } });
      let many = 0;
      stub.onQuery = (q, rows) => {
        if (isInvoices(q) && !isMany(q) && q.includes("'8011'") && q.includes("startposition 1 ")) return [theirs, ...rows.slice(0, 999)];
        if (!isMany(q) || ++many > 2) return rows;
        return many === 1 ? [theirs, ...rows.slice(0, 999)] : { status: 400, body: {} };
      };
      await run();
      expect(many).toBeGreaterThan(2); // asked again, and answered without it
      expect(await lastAudit()).toEqual({ families: 4, read: 4, couldNotRead: 0, readOneAtATimeAfter: "answers_differ" });
      expect((await moneyRow(OTHER))!.invoices!.map((i) => i.qboId)).toContain("90");
    });

    it.each<[string, () => void]>([
      ["list_short", () => { stub.notListed = ["1", "90"]; }],
      ["answers_differ", () => { const before = stub.onQuery!; stub.onQuery = (q, rows) => (isList(q) ? rows.map((r) => ((r as Row).Id === "1" ? { ...(r as Row), CustomerRef: { value: "424242" } } : r)) : before(q, rows)); }],
      ["balances_differ", () => { const before = stub.onQuery!; stub.onQuery = (q, rows) => (isBalances(q) ? rows.map((r) => ({ ...(r as Row), Balance: 1 })) : before(q, rows)); }],
    ])("%s is saved before anything else is asked, so a crash right after can't turn reading together back on", async (code, change) => {
      await four();
      stub.invoices.push(bandFee("90", "8011", { Balance: 0 }));
      stub.onQuery = (q, rows) => (isMany(q) ? rows.filter((r) => (r as Row).Id !== "90") : rows);
      change();
      let disagreed = false, next: string | undefined, held: Row | undefined;
      stub.onApiRequest = async (c) => {
        // The first request after what showed it: the list's end, or the second read of the customer by id.
        const q = queryOf(c), calls = stub.apiCalls();
        if (!disagreed) disagreed = code === "balances_differ" ? calls.filter((x) => x.path.includes("/customer/")).length === 2 : calls.filter((x) => isList(queryOf(x))).length === 3;
        if (held !== undefined || !disagreed || isList(q) || (code === "balances_differ" && c.path.includes("/customer/"))) return;
        next = q;
        held = (await db.select().from(setting).where(eq(setting.key, RUN_KEY)))[0]!.value as Row;
      };
      await run();
      expect(held).toMatchObject({ after: null, batch: { off: code } });
      expect([isInvoices(next!), isMany(next!)]).toEqual([true, false]); // the first family's own read
      expect((await moneyRow(OTHER))!.invoices!.map((i) => i.qboId)).toContain("90");
    });

    it("a refused answer ends reading together, saved, before the first of its families is stamped", async () => {
      await four();
      stub.onQuery = (q, rows) => (isMany(q) ? [...rows, inv("9001", "999")] : rows);
      await db.execute(sql`create table stamp_probe (id serial, value jsonb)`);
      await db.execute(sql`create function stamp_probe() returns trigger language plpgsql as $$ begin
        insert into stamp_probe (value) select value from setting where key = 'money.run'; return new; end $$`);
      await db.execute(sql`create trigger stamp_probe before update on family_money for each row execute function stamp_probe()`);
      try {
        await run();
        const [first] = (await db.execute(sql`select value from stamp_probe order by id limit 1`)) as unknown as { value: unknown }[];
        expect(first!.value).toMatchObject({ after: null, batch: { off: "bad_answer", refused: [] } });
      } finally {
        await db.execute(sql`drop trigger stamp_probe on family_money`);
        await db.execute(sql`drop function stamp_probe()`);
        await db.execute(sql`drop table stamp_probe`);
      }
      expect(await lastAudit()).toEqual({ families: 4, read: 0, couldNotRead: 4, readOneAtATimeAfter: "bad_answer" });
    });

    it("an invoice made, paid or changed while the run reads isn't that: only its family is read again", async () => {
      await four(60);
      let done = false;
      stub.onApiRequest = (c) => {
        if (done || !isList(queryOf(c))) return;
        done = true;
        stub.invoices.push(bandFee("96", "9021"));
        stub.invoices.find((i) => i.Id === "1")!.Balance = 0;
      };
      await run();
      expect(await lastAudit()).toEqual({ families: 64, read: 64, couldNotRead: 0, readTogether: 62, readAgainAlone: 2 });
    });
  });

  it.each<[string, () => void]>([
    ["an amount of its own that can't be read", () => { stub.invoices.find((i) => i.Id === "2")!.TotalAmt = "a lot"; }],
    ["no currency where others have one", () => { for (const c of stub.customers) if (c.Id !== OTHER) c.CurrencyRef = { value: "USD" }; }],
    ["a balance that can't be read", () => { stub.quirks.balances = false; for (const c of stub.customers) Object.assign(c, { Balance: c.Id === FAMILY ? 85 : 0, BalanceWithJobs: c.Id === FAMILY ? 85 : 0 }); Object.assign(stub.customers.find((c) => c.Id === OTHER)!, { Balance: "a lot" }); }],
    ["a customer inactive in QuickBooks", () => { stub.customers.find((c) => c.Id === "8012")!.Active = false; }],
  ])("a list that leaves out another family's invoice proves nothing, even when that family is read alone for %s", async (_what, change) => {
    await twoFamilies();
    stub.invoices.push(bandFee("80", STUDENT, { Balance: 0 }));
    change();
    stub.notListed = ["2", "80"];
    stub.onQuery = leaveOut("80");
    await run();
    expect((await moneyRow(FAMILY))!.invoices!.map((i) => i.qboId)).toContain("80");
    expect((await lastAudit()).readTogether).toBeUndefined();
  });

  it("a limit of one row, on every query, and a later page of the list cut to one, hide nothing", async () => {
    // Members of one customer each, whose balances can be read by such a query only for the first.
    const { addToCache, seedShape } = await import("../helpers/roster-cache");
    day = 0;
    await seedShape({ kind: "flat", memberTypeIds: ["M"] });
    const ids = ["10", "20", "30", "40", "50", "60"];
    await addToCache(ids.map((qboId) => ({ qboId, displayName: `Member ${qboId}`, typeQboId: "M" })));
    await connectCompany(stub);
    stub.quirks.balances = true;
    stub.customers = ids.map((Id) => ({ Id }));
    stub.invoices = [inv("1", "60", { Balance: 0 })];
    await run();
    stub.invoices.push(bandFee("700", "10", { Balance: 0 }));
    stub.rowLimit = 1;
    await run();
    expect((await moneyRow("10"))!.invoices!.map((i) => i.qboId)).toEqual(["700"]);
    stub.rowLimit = null;
    // And a list whose second page is cut to its first row, once the query for many has left a paid one out.
    // Rows 3 to 1000 are another customer's, of no family, so 9001 is the only invoice of the run's past the cut.
    stub.invoices.push(...Array.from({ length: 998 }, (_, i) => inv(String(1_000 + i), "424242", { Balance: 0, TxnDate: "2019-01-01" })));
    await run();
    stub.invoices.push(bandFee("9001", "30", { Balance: 0 }));
    stub.onQuery = (q, rows) => (isList(q) && q.includes("startposition 1000 ") ? rows.slice(0, 1) : q.startsWith("select * from Invoice") && q.includes("'10'") && q.includes("'30'") ? rows.filter((r) => (r as Row).Id !== "9001") : rows);
    await run();
    expect(ownerQueries(stub).some((q) => q.includes("startposition 1001 "))).toBe(true);
    expect((await moneyRow("30"))!.invoices!.map((i) => i.qboId)).toContain("9001");
  });

  it("the list answered with no rows and then with some is refused", async () => {
    await twoFamilies();
    stub.invoices.push(bandFee("80", STUDENT, { Balance: 0 }));
    let empties = 1;
    const without = leaveOut("1", "2", "80");
    stub.onQuery = (q, rows) => (isList(q) && empties-- > 0 ? [] : without(q, rows));
    await run();
    expect((await moneyRow(FAMILY))!.invoices!.map((i) => i.qboId)).toContain("80");
    expect(ownerQueries(stub)[1]).toContain("startposition 1 "); // asked again, rather than taken for an empty company
  });

  it("the list's first page cut short, once, is read on from", async () => {
    await twoFamilies();
    stub.invoices.push(bandFee("80", STUDENT, { Balance: 0 }));
    const without = leaveOut("80");
    stub.onQuery = (q, rows) => (isList(q) && q.includes("startposition 1 ") ? rows.slice(0, 2) : without(q, rows));
    await run();
    expect((await moneyRow(FAMILY))!.invoices!.map((i) => i.qboId)).toContain("80");
    expect(await lastAudit()).toMatchObject({ readAgainAlone: 1, readTogether: 1 });
  });

  it.each<[string, () => void]>([
    ["the query gives it to the wrong family", () => { stub.onQuery = (q, rows) => (isTogether(q) ? rows.map((r) => ((r as Row).Id === "85" ? { ...(r as Row), CustomerRef: { value: FAMILY } } : r)) : rows); }],
    ["it moves from one to the other after the query", () => {
      let moved = false;
      stub.invoices.find((i) => i.Id === "85")!.CustomerRef = { value: FAMILY };
      stub.onApiRequest = (c) => { if (!moved && isList(queryOf(c))) { moved = true; stub.invoices.find((i) => i.Id === "85")!.CustomerRef = { value: OTHER }; } };
    }],
  ])("one family's invoice, paid and never stored, isn't kept for the other when %s: they disagree, so neither is believed and both are read alone", async (_what, change) => {
    await twoFamilies();
    stub.invoices.push(bandFee("85", OTHER, { Balance: 0, CustomerMemo: { value: "Chenoweth's own" } }));
    change();
    await run();
    expect((await moneyRow(FAMILY))!.invoices!.map((i) => i.qboId)).toEqual(["1"]);
    expect(JSON.stringify(await moneyRow(FAMILY))).not.toContain("Chenoweth's own");
    expect((await moneyRow(OTHER))!.invoices!.map((i) => i.qboId)).toContain("85");
    expect(await lastAudit()).toEqual({ families: 2, read: 2, couldNotRead: 0, readOneAtATimeAfter: "answers_differ" });
  });

  it("an old paid invoice nobody is shown, left out, can't change what another is called", async () => {
    await twoFamilies();
    const memo = { CustomerMemo: { value: "Go Tigers" } };
    stub.invoices.push(bandFee("90", FAMILY, memo), bandFee("91", FAMILY, { ...memo, Balance: 0, TxnDate: "2019-01-01" }), bandFee("92", FAMILY, { ...memo, Balance: 0, TxnDate: "2019-02-01" }));
    const title = async () => (await moneyRow(FAMILY))!.invoices!.find((i) => i.qboId === "90")!.title;
    await run();
    expect(await title()).toBe("Band fee"); // a message on all three is the club's, not what any one is for
    stub.onQuery = leaveOut("91", "92");
    await run();
    expect(await title()).toBe("Band fee");
  });

  it("one family left for a query is read by its own read, where a repeated invoice is one invoice, as ever", async () => {
    await twoFamilies();
    const { addToCache, fam } = await import("../helpers/roster-cache");
    const ids = Array.from({ length: 43 }, (_, i) => String(5000 + i)); // with the two families of four, 50 and one more
    await addToCache(ids.map((id) => fam(id, `Family ${id}`)));
    stub.customers.push(...ids.map((Id) => ({ Id })));
    stub.invoices.push(inv("400", "8013"));
    await run();
    stub.calls.length = 0;
    // The last query would be about the Chenoweths alone (8010): every answer about them alone repeats an invoice.
    const alone = (q: string) => q.startsWith("select * from Invoice") && q.includes(`'${OTHER}'`) && !q.includes("'5000'");
    stub.onQuery = (q, rows) => (alone(q) ? [...rows, ...rows] : rows);
    await run();
    expect((await lastAudit()).couldNotRead).toBe(0);
    for (const r of await db.select().from(familyMoney)) expect([r.failedAt, r.readAloneUntil]).toEqual([null, null]);
  });

  it("keeps nothing of the list but what it needs: another customer's invoice is in no row, audit or setting, and gives nobody a reason to be read again", async () => {
    await twoFamilies();
    stub.invoices.push(inv("987654", "424242", { Balance: 12 }));
    await run();
    expect(await lastAudit()).toEqual({ families: 2, read: 2, couldNotRead: 0, readTogether: 2 });
    const said = JSON.stringify([await db.select().from(familyMoney), await db.select().from(auditLog), await db.select().from(setting)]);
    for (const s of ["987654", "424242"]) expect(said).not.toContain(s);
  });
});

describe("the 30 days a family is read alone after a refused answer", () => {
  const refuse = () => { stub.onQuery = (q, rows) => (isTogether(q) ? [...rows, inv("9001", "999")] : rows); };

  it("aren't ended by another failure, a good read or both, only by their own end", async () => {
    await twoFamilies();
    refuse();
    await run();
    expect(await lastAudit()).toMatchObject({ read: 0, couldNotRead: 2 });
    const until = (await moneyRow(FAMILY))!.readAloneUntil!;
    expect(until.getTime()).toBeGreaterThan(Date.now() + ALONE_AFTER_BAD_MS - 60_000);
    await run();
    expect(await lastAudit()).toMatchObject({ read: 2 });
    // A page load that fails in another way, and a later one that works.
    await setFreshSeconds(0);
    stub.dropApi = true;
    await loadFamilyMoney(rivera.identity.familyId);
    expect(await moneyRow(FAMILY)).toMatchObject({ failedCode: "unreachable", readAloneUntil: until });
    stub.dropApi = false;
    await ageMoney(FAMILY, RETRY_AFTER_FAILURE_MS + 1_000);
    await loadFamilyMoney(rivera.identity.familyId);
    expect((await moneyRow(FAMILY))!.readAloneUntil).toEqual(until);
    stub.calls.length = 0;
    await run();
    expect(invoiceQueries(stub).some(isTogether)).toBe(false);
  });

  it("are no failure of the family's own: its page asks QuickBooks at once, as ever", async () => {
    await twoFamilies();
    await setFreshSeconds(0);
    refuse();
    await run();
    expect(await moneyRow(FAMILY)).toMatchObject({ failedCode: "bad_together" });
    stub.invoices.find((i) => i.Id === "1")!.Balance = 40;
    stub.calls.length = 0;
    expect((await loadFamilyMoney(rivera.identity.familyId)).figures).toMatchObject({ current: true, totalCents: 4000 });
    expect(stub.apiCalls().length).toBeGreaterThan(0);
  });

  it("aren't begun by a page load's bad answer, or by a family's own amount that can't be read", async () => {
    await twoFamilies();
    await setFreshSeconds(0);
    stub.oddInvoiceAnswer = { body: {} };
    await loadFamilyMoney(rivera.identity.familyId);
    stub.oddInvoiceAnswer = null;
    expect(await moneyRow(FAMILY)).toMatchObject({ failedCode: "bad_answer", readAloneUntil: null });
    stub.invoices.find((i) => i.Id === "2")!.TotalAmt = "a lot";
    await run(); await run();
    expect((await moneyRow(OTHER))!.readAloneUntil).toBeNull();
  });

  it("end with the same answer still wrong: the query is refused again, every figure is as last read, and nobody has another's", async () => {
    await twoFamilies();
    refuse();
    await run();
    stub.onQuery = null;
    await run();
    const before = new Map([FAMILY, OTHER].map((f) => [f, null as Row | null]));
    for (const f of before.keys()) { const { readAt, invoices, totalCents, customerChecks } = (await moneyRow(f))!; before.set(f, { readAt, invoices, totalCents, customerChecks }); }
    // However the 30 days end (here their own end; a family's deleted row, as at an unlink, is the only other way).
    await db.update(familyMoney).set({ readAloneUntil: new Date(Date.now() - 1) });
    stub.invoices.push(bandFee("90", FAMILY));
    refuse();
    await run();
    expect(await lastAudit()).toMatchObject({ read: 0, couldNotRead: 2 });
    for (const [f, was] of before) expect(await moneyRow(f)).toMatchObject(was!);
    // A day late, and no worse: the next run reads each alone.
    stub.calls.length = 0;
    await run();
    expect(invoiceQueries(stub).some(isTogether)).toBe(false);
    expect((await moneyRow(FAMILY))!.invoices!.map((i) => i.qboId).sort()).toEqual(["1", "90"]);
    expect((await moneyRow(OTHER))!.invoices!.map((i) => i.qboId)).toEqual(["2"]);
  });
});

describe("what isn't about any one family doesn't send them all to be read alone", () => {
  /** `n` more families of one customer each, read already. */
  async function withMore(n: number) {
    await twoFamilies();
    const { addToCache, fam } = await import("../helpers/roster-cache");
    const ids = Array.from({ length: n }, (_, i) => String(5000 + i));
    await addToCache(ids.map((id) => fam(id, `Family ${id}`)));
    stub.customers.push(...ids.map((Id) => ({ Id })));
    await run();
    stub.calls.length = 0;
    return ids;
  }

  it("an outage that families' page loads met: more than a few are read together as ever, and a few are read alone", async () => {
    const ids = await withMore(20);
    const fail = async (some: string[]) => { for (const id of some) await db.update(familyMoney).set({ failedAt: new Date(), failedCode: "timeout" }).where(eq(familyMoney.familyId, (await moneyRow(id))!.familyId)); };
    await fail(ids.slice(0, MOST_APART + 1));
    await run();
    expect(await lastAudit()).toMatchObject({ read: 22, readTogether: 22 });
    await fail(ids.slice(0, MOST_APART));
    await run();
    expect(await lastAudit()).toMatchObject({ read: 22, readTogether: 22 - MOST_APART });
  });

  it("a payment between the balances and the one customer read by id: both are read once more", async () => {
    await withMore(20);
    let paid = false;
    stub.onApiRequest = (c) => { if (!paid && /\/customer\/\d+$/.test(c.path)) { paid = true; stub.invoices[0]!.Balance = 40; stub.invoices[1]!.Balance = 50; } };
    await run();
    expect(paid).toBe(true);
    expect(await lastAudit()).toEqual({ families: 22, read: 22, couldNotRead: 0, readTogether: 22 });
    expect(stub.apiCalls().filter((c) => isBalances(queryOf(c)))).toHaveLength(3);
    expect((await moneyRow(FAMILY))!.totalCents).toBe(4000);
  });

  it("a one-time refusal of the balances, or of the list: one family is read alone, and the rest together", async () => {
    for (const which of [isBalances, isList]) {
      await resetDb(); stub.reset();
      await withMore(20);
      let refusals = 1;
      stub.onQuery = (q, rows) => (which(q) && refusals-- > 0 ? { status: 400, body: {} } : rows);
      await run();
      expect(await lastAudit()).toEqual({ families: 22, read: 22, couldNotRead: 0, readTogether: 21 });
      refusals = 99;
      await run();
      expect(await lastAudit()).toMatchObject({ read: 22, readOneAtATimeAfter: "http_400" });
    }
  });

  it("a new family, one made inactive, a lost place in the run and a new process: every other family is still read together", async () => {
    const ids = await withMore(20);
    const { addToCache, fam } = await import("../helpers/roster-cache");
    await addToCache([fam("6000", "New Family")]);
    stub.customers.push({ Id: "6000" });
    await run();
    expect(await lastAudit()).toMatchObject({ families: 23, read: 23, readTogether: 22 });
    await run();
    expect(await lastAudit()).toMatchObject({ read: 23, readTogether: 23 });
    const { qboCustomer } = await import("@/lib/db/schema");
    await db.update(qboCustomer).set({ active: false }).where(eq(qboCustomer.qboId, ids[3]!));
    await db.delete(setting).where(eq(setting.key, RUN_KEY));
    await run();
    expect(await lastAudit()).toMatchObject({ families: 22, read: 22, readTogether: 22 });
  });
});
