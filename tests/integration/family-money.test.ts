import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

// The family's link, passed through as it is, with a hook a test may set to run once, just after a lookup of a family's
// customer has answered (stage 4's slice M3b: a link that changes between a read's first look and its lock).
const linkHook = vi.hoisted(() => ({ after: null as null | (() => Promise<void>) }));
vi.mock("@/plugins/quickbooks/links/links", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/links/links")>();
  return { ...m, customerOfFamily: async (...args: Parameters<typeof m.customerOfFamily>) => {
    const r = await m.customerOfFamily(...args);
    const hook = linkHook.after;
    if (hook) { linkHook.after = null; await hook(); }
    return r;
  } };
});

import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accountingLink, auditLog, family, familyMoney, qboConnection, qboCustomer, qboCustomerType, setting, type StoredInvoice } from "@/lib/db/schema";
import { asAppFamilyId, type AppFamilyId } from "@/lib/families/ids";
import { loadFamilyMoney, MAX_LIVE_READS, readFamilyForRun, RELINKED, RETRY_AFTER_FAILURE_MS } from "@/plugins/quickbooks/money/family-money";
import { ROSTER_LOCK, saveShape } from "@/plugins/quickbooks/books/shape";
import { linkFamilyToCustomer, unlinkFamily } from "@/plugins/quickbooks/links/link-writes";
import { loadAccountingLinks } from "@/plugins/quickbooks/links/mapping";
import { currentRosterTag } from "@/lib/seasons/roster-lock";
import { clearRosterOfOtherCompany, getRosterSource, setRosterSource } from "@/plugins/quickbooks/books/source";
import { mayShow } from "@/plugins/quickbooks/money/stored";
import { calendarDayIn } from "@/lib/settings/club";
import { resetDb, untilALockIsAwaited } from "../helpers/db";
import { staffWith } from "../helpers/roster-writes";
import { syncAppRecords } from "../helpers/app-records";
import { ageMoney, connectCompany, familyRecordOf, invoiceQueries, moneyRow, setFreshSeconds, stubInvoice as inv } from "../helpers/money";
import { FAMILY_A, MONEY_REALM, seedFamilyMoney } from "../helpers/parent";
import { seedConnected, startQboStub, type QboStub } from "../helpers/qbo-stub";
import { addToCache, fam, moveInCache, P_TYPES, par, seedShape, storeShape, stu } from "../helpers/roster-cache";

let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());
beforeEach(async () => { await resetDb(); stub.reset(); });

const SYSTEM = { actor: { door: "system", id: null, label: "test" }, ip: null } as const;
const MINUTE = 60_000;
/** A family (10) with a parent (11) and a student (12), and a second family (20) with a student (22). */
async function twoFamilies() {
  await seedShape();
  await addToCache([
    fam("10", "Rivera Family"), par("11", "Ana Rivera", "10", "ana@example.com"), stu("12", "Leo Rivera", "10"),
    fam("20", "Chen Family"), stu("22", "Mei Chen", "20"),
  ]);
  stub.customers = [{ Id: "10", DisplayName: "Rivera Family", BalanceWithJobs: 0 }, { Id: "20", DisplayName: "Chen Family", BalanceWithJobs: 0 }];
}
const balanceWithJobs = (amount: number) => { stub.customers.find((c) => c.Id === "10")!.BalanceWithJobs = amount; };
const audits = async (action = "money.balance_mismatch") => (await db.select().from(auditLog)).filter((r) => r.action === action);
const numbers = (invoices: { number: string | null }[]) => invoices.map((i) => i.number);
/**
 * What a family's own parents are shown for the family customer `customerId`: loadFamilyMoney() for the app family
 * linked to it, as the session gives it (ctx.familyId). A customer with no family record is asked about as a family
 * the portal has no record of (a uuid of no family row), which is what a session could name for it: nothing.
 */
const moneyOf = async (customerId: string, o?: { timeoutMs?: number }) =>
  loadFamilyMoney((await familyRecordOf(customerId)) ?? asAppFamilyId(randomUUID()), o);

describe("the day the due dates are said against", () => {
  it("is the club's own date, whatever is stored and whatever zone the server is in", async () => {
    await twoFamilies();
    // UTC+14 and UTC-11 never share a calendar day: in one the club is a day ahead of the other.
    const now = new Date();
    const eastern = calendarDayIn("Pacific/Kiritimati", now), western = calendarDayIn("Pacific/Pago_Pago", now);
    expect(eastern > western).toBe(true);
    expect((await moneyOf("10")).today).toBe(calendarDayIn("UTC", now)); // no zone chosen yet
    await db.insert(setting).values({ key: "club", value: { timeZone: "Pacific/Pago_Pago" } });
    expect(await moneyOf("10")).toMatchObject({ figures: null, today: western });
    await db.update(setting).set({ value: { timeZone: "Pacific/Kiritimati" } }).where(eq(setting.key, "club"));
    expect((await moneyOf("10")).today).toBe(eastern);
  });
});

describe("whose invoices are a family's (v1 spec §8.2)", () => {
  it("layered: the family customer and its active students and parents, and nobody else", async () => {
    await twoFamilies();
    await addToCache([
      stu("13", "Old Student", "10", { active: false }),
      fam("14", "A Family Under A Family", { parentQboId: "10" }), // a sub-customer of the family type is another family
      { qboId: "15", displayName: "A Sponsor", typeQboId: "M", parentQboId: "10" },
      stu("16", "Grandchild", "12"),                                              // not directly under the family
    ]);
    await connectCompany(stub);
    stub.invoices = [
      inv("1", "10"), inv("2", "11", { Balance: 20 }), inv("3", "12", { Balance: 30.5 }),
      inv("4", "13"), inv("5", "14"), inv("6", "15"), inv("7", "16"), inv("8", "20"), inv("9", "22"),
    ];
    balanceWithJobs(135.5);
    const money = await moneyOf("10");
    expect(invoiceQueries(stub)).toEqual(["select * from Invoice where CustomerRef in ('10','11','12') orderby Id startposition 1 maxresults 1000"]);
    expect(money.familyName).toBe("Rivera Family");
    expect(money.figures).toMatchObject({ current: true, totalCents: 13550, currency: "USD", credit: false, paid: [] });
    expect(money.figures!.open.map((i) => [i.number, i.forName, i.balanceCents])).toEqual([["INV-1", null, 8500], ["INV-2", "Ana Rivera", 2000], ["INV-3", "Leo Rivera", 3050]]);
    expect(await audits()).toHaveLength(0);
  });

  it("layered with no student or parent type: the family customer alone", async () => {
    await seedShape({ kind: "layered", familyTypeId: "F", studentTypeId: null, parentTypeId: null });
    await addToCache([fam("10", "Rivera Family"), stu("12", "Leo Rivera", "10")]);
    await connectCompany(stub);
    stub.invoices = [inv("1", "10"), inv("3", "12")];
    expect(numbers((await moneyOf("10")).figures!.open)).toEqual(["INV-1"]);
    expect(invoiceQueries(stub)).toEqual(["select * from Invoice where CustomerRef = '10' orderby Id startposition 1 maxresults 1000"]);
  });

  it("flat: the member's own customer only, whatever sits under it", async () => {
    await seedShape({ kind: "flat", memberTypeIds: ["M"] });
    await addToCache([{ qboId: "30", displayName: "Okafor Household", typeQboId: "M" }, { qboId: "31", displayName: "A Job", typeQboId: "M", parentQboId: "30" },
      { qboId: "40", displayName: "Lee Household", typeQboId: "M" }]);
    await connectCompany(stub);
    stub.customers = [{ Id: "30", BalanceWithJobs: 170 }];
    stub.invoices = [inv("1", "30"), inv("2", "31"), inv("3", "40")];
    const money = await moneyOf("30");
    expect(money.familyName).toBe("Okafor Household");
    expect(numbers(money.figures!.open)).toEqual(["INV-1"]);
    expect(money.figures!.totalCents).toBe(8500);
    expect(invoiceQueries(stub)).toEqual(["select * from Invoice where CustomerRef = '30' orderby Id startposition 1 maxresults 1000"]);
    // QuickBooks' balance for the member counts the job under it, so it is not compared with the member's own invoices.
    expect(await moneyRow("30")).toMatchObject({ balanceWithJobsCents: null, mismatchAuditedAt: null });
    expect(await audits()).toHaveLength(0);
  });

  it.each([
    ["a customer the shape doesn't call a family", "12"],
    ["a customer of a type outside the shape", "15"],
    ["an id that isn't in the cache", "999"],
  ])("shows nothing, asks QuickBooks nothing and writes nothing, for %s", async (_what, id) => {
    await twoFamilies();
    await addToCache([{ qboId: "15", displayName: "A Sponsor", typeQboId: "M" }]);
    await connectCompany(stub);
    stub.invoices = [inv("1", "12"), inv("2", "15"), inv("3", "999")];
    expect((await moneyOf(id)).figures).toBeNull();
    expect(stub.calls).toHaveLength(0);
    // It has no family record of the app's own (the student has a student record only), so there is no row to stamp.
    expect(await familyRecordOf(id)).toBeNull();
    expect(await db.select().from(familyMoney)).toHaveLength(0);
  });

  it("shows nothing, asks QuickBooks nothing and writes nothing, for a family with no link to a customer", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    const familyId = (await familyRecordOf("10"))!;
    // The family is the app's own, active; only its link to QuickBooks is gone (from stage 3 a family may have none).
    await db.delete(accountingLink).where(eq(accountingLink.familyId, familyId));
    // The portal can tell it has none (the roster names a company, and QuickBooks is connected to that one): it is told so.
    expect(await loadFamilyMoney(familyId)).toMatchObject({ familyName: null, figures: null, notConnected: true });
    expect(stub.calls).toHaveLength(0);
    expect(await db.select().from(familyMoney)).toHaveLength(0);
  });

  it("never sends an id that isn't digits to QuickBooks: such a family only ever shows what is stored", async () => {
    await seedShape();
    await addToCache([fam(FAMILY_A.family.qboId, FAMILY_A.family.name), fam("50", "Digits Family"), stu("5O", "Letter O Student", "50")]);
    await connectCompany(stub);
    expect((await moneyOf(FAMILY_A.family.qboId)).figures).toBeNull();
    expect((await moneyOf("50")).figures).toBeNull(); // one bad id among the family's customers refuses the whole read
    expect(stub.calls).toHaveLength(0);
    expect((await moneyRow("50"))?.failedCode).toBe("bad_id");
  });
});

describe("a family with no link to the club's books (stage 3: the words an unlinked family reads)", () => {
  /** The Rivera family's app record, active, with its family link deleted by hand: nothing brings it into step after. */
  async function unlinked() {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    const familyId = (await familyRecordOf("10"))!;
    await db.delete(accountingLink).where(eq(accountingLink.familyId, familyId));
    return familyId;
  }

  it("is told so while QuickBooks is disconnected too: the roster still names the company, and the family has no link there", async () => {
    const familyId = await unlinked();
    await db.update(qboConnection).set({ realmId: null, refreshTokenCiphertext: null, refreshTokenKeyId: null, accessTokenCiphertext: null, accessTokenKeyId: null });
    expect(await loadFamilyMoney(familyId)).toEqual({ familyName: null, figures: null, notConnected: true, today: calendarDayIn("UTC") });
    expect(stub.calls).toHaveLength(0);
    expect(await db.select().from(familyMoney)).toHaveLength(0);
  });

  it("is told so whatever the shape says: with no link there are no invoices of its own to sort", async () => {
    const familyId = await unlinked();
    await db.delete(setting).where(eq(setting.key, "membership.shape"));
    expect((await loadFamilyMoney(familyId)).notConnected).toBe(true);
    expect(stub.calls).toHaveLength(0);
    expect(await db.select().from(familyMoney)).toHaveLength(0);
  });

  it("is not told so while QuickBooks is connected to another company than the roster's: the portal can't tell", async () => {
    const familyId = await unlinked();
    await db.update(qboConnection).set({ realmId: "2222" });
    expect(await loadFamilyMoney(familyId)).toEqual({ familyName: null, figures: null, notConnected: false, today: calendarDayIn("UTC") });
    expect(stub.calls).toHaveLength(0);
    expect(await db.select().from(familyMoney)).toHaveLength(0);
  });

  it("is not told so for a family whose record is inactive: it is shown no money at all", async () => {
    const familyId = await unlinked();
    await db.update(family).set({ active: false }).where(eq(family.id, familyId));
    expect(await loadFamilyMoney(familyId)).toMatchObject({ figures: null, notConnected: false });
    expect(stub.calls).toHaveLength(0);
  });

  it("a club whose roster names no company at all: a family with no link anywhere is told so, and nothing is asked or written", async () => {
    // A club that has never read a roster from QuickBooks: no company named, no connection, and a family the app holds
    // with no link (from stage 3's later slices a family staff add may be one).
    const [made] = await db.insert(family).values({ name: "Okafor Family", active: true }).returning({ id: family.id });
    expect(await db.select().from(setting).where(eq(setting.key, "roster.source"))).toEqual([]);
    expect(await loadFamilyMoney(made!.id)).toEqual({ familyName: null, figures: null, notConnected: true, today: calendarDayIn("UTC") });
    // And the same while QuickBooks is connected but no roster has been read from it yet.
    await seedConnected(stub, { realmId: MONEY_REALM });
    expect((await loadFamilyMoney(made!.id)).notConnected).toBe(true);
    expect(stub.calls).toHaveLength(0);
    expect(await db.select().from(familyMoney)).toHaveLength(0);
  });

  // A linked family never reads the words: they would hide what it owes. Each state with no figures keeps today's answer
  // (the failed read with nothing stored, the cache that no longer holds it and the missing shape are asserted whole below).
  it.each([
    ["QuickBooks is connected to another company than the roster's", () => db.update(qboConnection).set({ realmId: "2222" })],
    // The nearest state to an unlinked family's: the roster names a company and nothing is connected. The link in the
    // roster's company is what says the family is linked, never the connection.
    ["QuickBooks is disconnected, with nothing stored", () => db.update(qboConnection).set({ realmId: null, refreshTokenCiphertext: null, refreshTokenKeyId: null, accessTokenCiphertext: null, accessTokenKeyId: null })],
    ["the shape names a customer type QuickBooks no longer has", () => seedShape({ kind: "layered", familyTypeId: "F", studentTypeId: "GONE", parentTypeId: "P" })],
    ["the cache no longer holds it as an active family", () => db.update(qboCustomer).set({ active: false }).where(eq(qboCustomer.qboId, "10"))],
    ["QuickBooks fails with nothing stored", async () => { stub.failNext = 2; }],
  ])("a linked family is not told so when %s", async (_what, breakIt) => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    const familyId = (await familyRecordOf("10"))!;
    await breakIt();
    expect(await loadFamilyMoney(familyId)).toMatchObject({ figures: null, notConnected: false });
  });

  it("a roster that names no company beside a family that still holds a link: not told so, since the portal can't tell", async () => {
    await twoFamilies();
    await connectCompany(stub);
    const familyId = (await familyRecordOf("10"))!;
    await db.delete(setting).where(eq(setting.key, "roster.source"));
    expect(await loadFamilyMoney(familyId)).toMatchObject({ figures: null, notConnected: false });
    expect(stub.calls).toHaveLength(0);
  });
});

describe("reading and keeping (v1 spec §8.2: live, with a short cache)", () => {
  it("keeps one row per family: the invoices as shown, the total, QuickBooks' own balance, the currency, the company and the time", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [
      inv("1", "10", { InvoiceLink: "https://connect.intuit.com/t/one" }), inv("2", "12", { InvoiceLink: "javascript:alert(1)" }),
      inv("3", "10", { Balance: 0, TxnDate: new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10) }),
    ];
    balanceWithJobs(170);
    const before = Date.now();
    await moneyOf("10");
    const row = (await moneyRow("10"))!;
    expect(row).toMatchObject({ realmId: MONEY_REALM, totalCents: 17000, balanceWithJobsCents: 17000, currency: "USD", failedAt: null, failedCode: null, mismatchAuditedAt: null });
    expect(row.readAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row.invoices!.map((i) => [i.number, i.balanceCents, i.payLink])).toEqual([["INV-1", 8500, "https://connect.intuit.com/t/one"], ["INV-2", 8500, null], ["INV-3", 0, null]]);
    expect(await db.select().from(familyMoney)).toHaveLength(1);
    // The requests: the invoices with their pay links, then the family customer for the cross-check.
    expect(stub.apiCalls().map((c) => [c.method, c.path, c.query.get("include")])).toEqual([
      ["GET", `/v3/company/${MONEY_REALM}/query`, "invoiceLink"], ["GET", `/v3/company/${MONEY_REALM}/customer/10`, null]]);
  });

  it("shows a fresh row at once, without asking QuickBooks", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    const first = await moneyOf("10");
    const asked = stub.calls.length;
    stub.invoices = [inv("1", "10"), inv("2", "10")];
    await ageMoney("10", 4 * MINUTE); // inside the default five minutes
    const second = await moneyOf("10");
    expect(stub.calls).toHaveLength(asked);
    expect(second.figures).toMatchObject({ current: true, totalCents: 8500 });
    expect(Date.parse(second.figures!.asOf)).toBe(Date.parse(first.figures!.asOf) - 4 * MINUTE);
  });

  it("asks again once the row is older than the freshness window, and replaces it", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    await moneyOf("10");
    stub.invoices = [inv("1", "10", { Balance: 0 }), inv("2", "10", { Balance: 12.34 })];
    await ageMoney("10", 6 * MINUTE);
    const money = await moneyOf("10");
    expect(money.figures).toMatchObject({ current: true, totalCents: 1234 });
    expect(numbers(money.figures!.open)).toEqual(["INV-2"]);
    expect(Date.now() - Date.parse(money.figures!.asOf)).toBeLessThan(10_000);
    expect(await db.select().from(familyMoney)).toHaveLength(1);
  });

  it("figures read while a buy-out invoice was being made stay behind, so the next look asks QuickBooks again", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    await moneyOf("10");
    await ageMoney("10", 6 * MINUTE);
    // As the invoices are asked for, a buy-out's invoice is made and the family's figures are marked behind
    // (src/plugins/quickbooks/buyouts/writes.ts); the answer already on its way doesn't hold the new invoice.
    stub.onApiRequest = async (call) => {
      if (!call.path.endsWith("/query")) return;
      stub.onApiRequest = null;
      await db.update(familyMoney).set({ staleAt: new Date() }).where(eq(familyMoney.familyId, (await familyRecordOf("10"))!));
    };
    expect(numbers((await moneyOf("10")).figures!.open)).toEqual(["INV-1"]);
    const row = (await moneyRow("10"))!;
    // The figures are as of when QuickBooks was asked, which is before the mark: they are not taken as current.
    expect(row.staleAt!.getTime()).toBeGreaterThanOrEqual(row.readAt!.getTime());
    stub.invoices = [inv("1", "10"), inv("2", "10")];
    const asked = invoiceQueries(stub).length;
    expect(numbers((await moneyOf("10")).figures!.open)).toEqual(["INV-1", "INV-2"]);
    expect(invoiceQueries(stub)).toHaveLength(asked + 1);
  });

  it("goes by the stored freshness window: a long one keeps a row fresh, none at all asks every time", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    await setFreshSeconds(7 * 86_400);
    await moneyOf("10");
    await ageMoney("10", 6 * 86_400_000);
    const asked = stub.calls.length;
    expect((await moneyOf("10")).figures!.current).toBe(true);
    expect(stub.calls).toHaveLength(asked);
    await setFreshSeconds(0);
    expect((await moneyOf("10")).figures!.current).toBe(true);
    expect((await moneyOf("10")).figures!.current).toBe(true);
    expect(invoiceQueries(stub)).toHaveLength(3);
  });

  it("when QuickBooks can't be reached, keeps the old row, records the failed try, and says the figures are not current", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    const first = await moneyOf("10");
    await ageMoney("10", 6 * MINUTE);
    stub.invoices = [inv("1", "10", { Balance: 1 })];
    stub.failNext = 2; // the try and its one retry
    const money = await moneyOf("10");
    expect(money.figures).toMatchObject({ current: false, totalCents: 8500 });
    expect(Date.parse(money.figures!.asOf)).toBe(Date.parse(first.figures!.asOf) - 6 * MINUTE);
    const row = (await moneyRow("10"))!;
    expect(row).toMatchObject({ totalCents: 8500, failedCode: "http_500" });
    expect(Date.now() - row.failedAt!.getTime()).toBeLessThan(10_000);
    expect(JSON.stringify(row)).not.toContain("a message the portal must never store");
    expect(stub.apiCalls()).toHaveLength(4); // read, cross-check, failed try, failed retry
  });

  it("after a failed try, shows what is stored without asking again for a while, then asks", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    await moneyOf("10");
    await ageMoney("10", 6 * MINUTE);
    stub.failNext = 2;
    await moneyOf("10");
    const asked = stub.calls.length;
    expect((await moneyOf("10")).figures).toMatchObject({ current: false, totalCents: 8500 }); // QuickBooks is back, but it is too soon
    expect(stub.calls).toHaveLength(asked);
    await ageMoney("10", RETRY_AFTER_FAILURE_MS + 1000);
    stub.invoices = [inv("1", "10", { Balance: 60 })];
    expect((await moneyOf("10")).figures).toMatchObject({ current: true, totalCents: 6000 });
    // The failed try stays on the row as the last one that failed; it is older than the read, so nothing waits on it.
    expect((await moneyRow("10"))!.failedCode).toBe("http_500");
    stub.invoices = [];
    await ageMoney("10", 6 * MINUTE);
    expect((await moneyOf("10")).figures).toMatchObject({ current: true, totalCents: 0 });
  });

  it("with nothing stored and QuickBooks down, shows nothing and records the failed try", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.failNext = 2;
    expect(await moneyOf("10")).toEqual({ familyName: "Rivera Family", figures: null, notConnected: false, today: calendarDayIn("UTC") });
    expect(await moneyRow("10")).toMatchObject({ readAt: null, invoices: null, totalCents: null, realmId: null, failedCode: "http_500" });
    stub.reset();
    expect((await moneyOf("10")).figures).toBeNull(); // too soon to ask again
    expect(stub.calls).toHaveLength(0);
  });

  it("gives up on a slow QuickBooks after a short time and keeps what it had", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    await moneyOf("10");
    await ageMoney("10", 6 * MINUTE);
    stub.apiDelayMs = 4000;
    const started = Date.now();
    const money = await moneyOf("10", { timeoutMs: 200 });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(money.figures).toMatchObject({ current: false, totalCents: 8500 });
    expect((await moneyRow("10"))!.failedCode).toBe("timeout");
  });

  it("refuses an answer it can't trust, and shows nothing of it", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10"), inv("2", "12", { Balance: "lots" })];
    expect((await moneyOf("10")).figures).toBeNull();
    expect(await moneyRow("10")).toMatchObject({ readAt: null, failedCode: "bad_answer" });
    stub.nullQueryBody = true;
    await ageMoney("10", RETRY_AFTER_FAILURE_MS + 1000);
    expect((await moneyOf("10")).figures).toBeNull();
    expect((await moneyRow("10"))!.failedCode).toBe("bad_answer");
  });

  // QuickBooks answers "no invoices" with 200 and an empty QueryResponse. Any other 200 without invoices in it is not
  // that answer, and must never be shown as $0.00 owed.
  const FAULT = { Fault: { Error: [{ Message: "a message the portal must never store", code: "4000" }], type: "ValidationFault" } };
  it.each([
    ["a Fault", FAULT, "fault"],
    ["a Fault beside an empty QueryResponse", { QueryResponse: {}, ...FAULT }, "fault"],
    ["an empty object", {}, "bad_answer"],
    ["a list", [], "bad_answer"],
    ["a QueryResponse that is a list", { QueryResponse: [] }, "bad_answer"],
    ["invoices that aren't a list", { QueryResponse: { Invoice: { Id: "1" } } }, "bad_answer"],
    ["rows of something else", { QueryResponse: { Customer: [{ Id: "10" }], startPosition: 1, maxResults: 1 } }, "bad_answer"],
  ])("never takes a 200 that is %s for a family that owes nothing", async (_what, body, code) => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "12")]; // the family owes $85.00
    balanceWithJobs(85);
    stub.oddInvoiceAnswer = { body };
    // Nothing stored: nothing is shown, and the try is recorded as failed.
    expect((await moneyOf("10")).figures).toBeNull();
    const failed = (await moneyRow("10"))!;
    expect(failed).toMatchObject({ readAt: null, invoices: null, totalCents: null, failedCode: code });
    expect(JSON.stringify(failed)).not.toContain("a message the portal must never store");
    // Figures stored: they stay, marked as not current, and are not replaced by a zero.
    stub.oddInvoiceAnswer = null;
    await ageMoney("10", RETRY_AFTER_FAILURE_MS + 1000);
    expect((await moneyOf("10")).figures).toMatchObject({ current: true, totalCents: 8500 });
    await ageMoney("10", 6 * MINUTE);
    stub.oddInvoiceAnswer = { body };
    const money = await moneyOf("10");
    expect(money.figures).toMatchObject({ current: false, totalCents: 8500 });
    expect(numbers(money.figures!.open)).toEqual(["INV-1"]);
    expect(await moneyRow("10")).toMatchObject({ totalCents: 8500, failedCode: code });
  });

  it("an empty QueryResponse is the one answer that means no invoices", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.oddInvoiceAnswer = { body: { QueryResponse: {}, time: "2026-11-15T10:00:00.000-08:00" } };
    expect((await moneyOf("10")).figures).toMatchObject({ current: true, totalCents: 0, open: [], paid: [] });
    stub.oddInvoiceAnswer = { body: { QueryResponse: { Invoice: [], startPosition: 1, maxResults: 0 } } };
    await ageMoney("10", 6 * MINUTE);
    expect((await moneyOf("10")).figures).toMatchObject({ current: true, totalCents: 0 });
    expect((await moneyRow("10"))!.failedAt).toBeNull();
  });

  it("still shows the invoices when the cross-check can't be read", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.customers = []; // the customer read answers 400
    stub.invoices = [inv("1", "10")];
    expect((await moneyOf("10")).figures).toMatchObject({ current: true, totalCents: 8500, credit: false });
    expect(await moneyRow("10")).toMatchObject({ balanceWithJobsCents: null, failedAt: null });
    expect(await audits()).toHaveLength(0);
  });
});

describe("two requests for the same family never both go to QuickBooks", () => {
  it("in one process, the second waits for the first and shows what it brought", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    stub.apiDelayMs = 150;
    const [one, two, three] = await Promise.all([moneyOf("10"), moneyOf("10"), moneyOf("10")]);
    expect(invoiceQueries(stub)).toHaveLength(1);
    for (const money of [one, two, three]) expect(money.figures).toMatchObject({ current: true, totalCents: 8500 });
  });

  it("when another process holds the family's lock, shows what is there and asks nothing", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    await moneyOf("10");
    await ageMoney("10", 6 * MINUTE);
    stub.invoices = [inv("1", "10", { Balance: 1 })];
    const asked = stub.calls.length;
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    // Another session takes the family's lock and keeps it, as a second copy of the portal would while it reads (or the
    // worker's run, which keys it the same: by the app family's own id).
    let locked!: () => void;
    const taken = new Promise<void>((r) => { locked = r; });
    const familyId = String(await familyRecordOf("10"));
    const holder = db.transaction(async (tx) => { await tx.execute(sql`select pg_advisory_xact_lock(7461002, hashtext(${familyId}::text))`); locked(); await held; });
    await taken;
    try {
      expect((await moneyOf("10")).figures).toMatchObject({ current: false, totalCents: 8500 }); // the old row, marked as not current
      expect((await moneyOf("20")).figures).toMatchObject({ current: true, totalCents: 0 });      // another family is not held up
      expect(stub.calls.length).toBe(asked + 2); // family 20's read and cross-check only
    } finally { release(); await holder; }
    expect((await moneyOf("10")).figures).toMatchObject({ current: true, totalCents: 100 });
  });

  it("many families at once take turns: no more than a few reads run together, and every one is answered", async () => {
    await seedShape();
    const ids = Array.from({ length: MAX_LIVE_READS + 2 }, (_, i) => String(100 + i));
    await addToCache(ids.map((id) => fam(id, `Family ${id}`)));
    await connectCompany(stub);
    stub.customers = ids.map((Id) => ({ Id, BalanceWithJobs: 85 }));
    stub.invoices = ids.map((id, i) => inv(String(i + 1), id));
    stub.apiDelayMs = 80;
    const all = await Promise.all(ids.map((id) => moneyOf(id)));
    expect(all.map((m) => m.figures?.totalCents)).toEqual(ids.map(() => 8500));
    expect(all.every((m) => m.figures!.current)).toBe(true);
    expect(stub.peakApi).toBeGreaterThan(1);
    expect(stub.peakApi).toBeLessThanOrEqual(MAX_LIVE_READS);
  });
});

describe("a page load never waits in line for the QuickBooks connection, and leaves nothing running that could pile up", () => {
  /** The database's other connections that are in use right now: in a transaction, running a query, or waiting for a lock. */
  const inUse = async () => (await db.execute(sql`select state, wait_event_type as waiting from pg_stat_activity
    where datname = current_database() and pid <> pg_backend_pid() and state <> 'idle'`)) as unknown as { state: string; waiting: string | null }[];
  /** Another copy of the portal (or a job) holding the connection row, as a token refresh does across its request to Intuit. */
  async function holdConnectionRow(): Promise<() => Promise<void>> {
    let release!: () => void, locked!: () => void;
    const held = new Promise<void>((r) => { release = r; }), taken = new Promise<void>((r) => { locked = r; });
    const holder = db.transaction(async (tx) => { await tx.select().from(qboConnection).for("update"); locked(); await held; });
    await taken;
    return async () => { release(); await holder; };
  }
  const expireToken = () => db.update(qboConnection).set({ accessExpiresAt: new Date(Date.now() - 1000) });

  it("an expired token and a token endpoint that hangs: every page answers, and one connection at most is still in use", { timeout: 30_000 }, async () => {
    await seedShape();
    const ids = Array.from({ length: MAX_LIVE_READS + 1 }, (_, i) => String(100 + i));
    await addToCache(ids.map((id) => fam(id, `Family ${id}`)));
    await connectCompany(stub);
    await expireToken();
    stub.customers = ids.map((Id) => ({ Id, BalanceWithJobs: 85 }));
    stub.invoices = ids.map((id, i) => inv(String(i + 1), id));
    stub.tokenDelayMs = 3000;
    const started = Date.now();
    const all = await Promise.all(ids.map((id) => moneyOf(id, { timeoutMs: 200 })));
    expect(Date.now() - started).toBeLessThan(2500);
    expect(all.map((m) => m.figures)).toEqual(ids.map(() => null));
    expect((await Promise.all(ids.map(moneyRow))).map((r) => r!.failedCode)).toEqual(ids.map(() => "timeout"));
    // The pages have answered. The one refresh is still waiting for Intuit, with the connection row; nobody is in line behind it.
    const busy = await inUse();
    expect(busy.filter((c) => c.waiting === "Lock")).toEqual([]);
    expect(busy.length).toBeLessThanOrEqual(1);
    // That refresh finishes and is saved: the refresh token was spent once, by one request for all the families.
    await expect.poll(async () => (await db.select().from(qboConnection))[0]!.lastTokenRefreshAt!.getTime() > started, { timeout: 15_000 }).toBe(true);
    expect(stub.tokenCalls()).toHaveLength(1);
    expect(await inUse()).toEqual([]);
    for (const id of ids) await ageMoney(id, RETRY_AFTER_FAILURE_MS + 1000);
    stub.tokenDelayMs = 0;
    expect((await Promise.all(ids.map((id) => moneyOf(id)))).map((m) => m.figures?.totalCents)).toEqual(ids.map(() => 8500));
    expect(stub.tokenCalls()).toHaveLength(1);
  });

  it("an expired token refreshed while several families load: one refresh, and every family gets its figures", async () => {
    await seedShape();
    const ids = Array.from({ length: MAX_LIVE_READS }, (_, i) => String(100 + i));
    await addToCache(ids.map((id) => fam(id, `Family ${id}`)));
    await connectCompany(stub);
    await expireToken();
    stub.customers = ids.map((Id) => ({ Id, BalanceWithJobs: 85 }));
    stub.invoices = ids.map((id, i) => inv(String(i + 1), id));
    stub.tokenDelayMs = 150;
    const all = await Promise.all(ids.map((id) => moneyOf(id)));
    expect(all.map((m) => [m.figures?.current, m.figures?.totalCents])).toEqual(ids.map(() => [true, 8500]));
    expect(stub.tokenCalls()).toHaveLength(1);
  });

  it("when the token needs refreshing and the connection row is held elsewhere, shows what is stored at once and waits for nothing", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    await moneyOf("10");
    await ageMoney("10", 6 * MINUTE);
    await expireToken();
    const asked = stub.calls.length;
    const release = await holdConnectionRow();
    try {
      const started = Date.now();
      expect((await moneyOf("10", { timeoutMs: 2000 })).figures).toMatchObject({ current: false, totalCents: 8500 });
      expect(Date.now() - started).toBeLessThan(1500); // not the 3 seconds the page would have waited
      expect((await moneyRow("10"))!.failedCode).toBe("busy");
      expect(stub.calls).toHaveLength(asked);
      expect((await inUse()).filter((c) => c.waiting === "Lock")).toEqual([]);
    } finally { await release(); }
    await ageMoney("10", RETRY_AFTER_FAILURE_MS + 1000);
    expect((await moneyOf("10")).figures).toMatchObject({ current: true, totalCents: 8500 });
  });

  it("with a token that is still good, takes no lock on the connection: a held row holds nobody up", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    balanceWithJobs(85);
    const release = await holdConnectionRow();
    try {
      const started = Date.now();
      expect((await moneyOf("10", { timeoutMs: 2000 })).figures).toMatchObject({ current: true, totalCents: 8500 });
      expect(Date.now() - started).toBeLessThan(1500);
      expect((await moneyRow("10"))!.balanceWithJobsCents).toBe(8500); // the cross-check was read too
      expect(stub.tokenCalls()).toHaveLength(0);
    } finally { await release(); }
  });
});

describe("stored figures are shown only while they are still this family's", () => {
  it("keeps, with each invoice, the customer it was raised on", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10"), inv("2", "12", { Balance: 40 }), inv("3", "11", { Balance: 0, TxnDate: new Date().toISOString().slice(0, 10) })];
    await moneyOf("10");
    expect((await moneyRow("10"))!.invoices!.map((i) => [i.number, i.customerQboId])).toEqual([["INV-1", "10"], ["INV-2", "12"], ["INV-3", "11"]]);
  });

  it("a student moved to another family: the first family's row is not shown again, however fresh, and each family then gets its own", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10"), inv("2", "12", { Balance: 40 })];
    expect((await moneyOf("10")).figures).toMatchObject({ current: true, totalCents: 12500 });
    // The roster refresh finds Leo (12) under the Chen family now, and then QuickBooks stops answering.
    await moveInCache(["12"], "20");
    stub.failNext = 2;
    expect((await moneyOf("10")).figures).toBeNull(); // not the row that holds Leo's invoice, read seconds ago
    expect((await moneyRow("10"))!.failedCode).toBe("http_500");
    expect((await moneyOf("10")).figures).toBeNull(); // nor while the portal waits to ask again
    await ageMoney("10", RETRY_AFTER_FAILURE_MS + 1000);
    const mine = await moneyOf("10");
    expect(mine.figures).toMatchObject({ current: true, totalCents: 8500 });
    expect(numbers(mine.figures!.open)).toEqual(["INV-1"]);
    expect((await moneyOf("20")).figures!.open.map((i) => [i.number, i.forName])).toEqual([["INV-2", "Leo Rivera"]]);
  });

  it("a student made inactive: the row that holds their invoice is read again before anything is shown", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10"), inv("2", "12", { Balance: 40 })];
    await moneyOf("10");
    await db.update(qboCustomer).set({ active: false }).where(eq(qboCustomer.qboId, "12"));
    const money = await moneyOf("10"); // still inside the freshness window
    expect(money.figures).toMatchObject({ current: true, totalCents: 8500 });
    expect(numbers(money.figures!.open)).toEqual(["INV-1"]);
  });

  it("a row that doesn't say whose its invoices are is treated as absent", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    await moneyOf("10");
    const [row] = await db.select().from(familyMoney);
    const unnamed = row!.invoices!.map((i) => ({ ...i, customerQboId: undefined })) as unknown as NonNullable<typeof row>["invoices"];
    await db.update(familyMoney).set({ invoices: unnamed });
    stub.failNext = 2;
    expect((await moneyOf("10")).figures).toBeNull();
  });

  it("a family the cache no longer holds as an active family is shown nothing, whatever is stored", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    await moneyOf("10");
    await db.update(qboCustomer).set({ active: false, displayName: "Rivera Family (deleted)" }).where(eq(qboCustomer.qboId, "10"));
    const asked = stub.calls.length;
    expect(await moneyOf("10")).toEqual({ familyName: null, figures: null, notConnected: false, today: calendarDayIn("UTC") });
    expect(stub.calls).toHaveLength(asked);
    // QuickBooks made it inactive, which changes no record (stage 3's slice 9c): the family record is still active, so
    // the failed try is stamped on its row.
    expect((await moneyRow("10"))!.failedCode).toBe("not_a_family");
  });

  it("a parent of a family whose record is inactive is shown no money, and nothing is read or written for it", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    expect((await moneyOf("10")).figures).toMatchObject({ current: true, totalCents: 8500 });
    const [before] = await db.select().from(familyMoney);
    // The family's record inactive, as a staff member's make-inactive leaves it (here by the import of a cache that holds it so).
    await db.update(qboCustomer).set({ active: false }).where(eq(qboCustomer.qboId, "10"));
    await syncAppRecords();
    expect((await db.select({ active: family.active }).from(family).where(eq(family.id, (await familyRecordOf("10"))!)))[0]!.active).toBe(false);
    await ageMoney("10", 6 * MINUTE);
    const [aged] = await db.select().from(familyMoney);
    const asked = stub.calls.length;
    expect(await moneyOf("10")).toEqual({ familyName: null, figures: null, notConnected: false, today: calendarDayIn("UTC") });
    expect(stub.calls).toHaveLength(asked);
    expect(await db.select().from(familyMoney)).toEqual([aged]); // not even a failed try is stamped
    expect(aged!.totalCents).toBe(before!.totalCents);
  });

  it("with no membership shape at all, shows nothing, asks QuickBooks nothing and stamps no failed try", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    // A database without the setting (restored without it, say), while the family's record and link stand.
    await db.delete(setting).where(eq(setting.key, "membership.shape"));
    expect(await familyRecordOf("10")).not.toBeNull();
    const asked = stub.calls.length;
    expect(await moneyOf("10")).toEqual({ familyName: null, figures: null, notConnected: false, today: calendarDayIn("UTC") });
    expect(stub.calls).toHaveLength(asked);
    expect(await db.select().from(familyMoney)).toEqual([]);
  });

  it("a change of membership shape forgets what every family was last seen to owe", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10"), inv("2", "12"), inv("3", "20")];
    await moneyOf("10");
    await moneyOf("20");
    expect(await db.select().from(familyMoney)).toHaveLength(2);
    // Students are no longer identified: Leo's invoice is not the Rivera family's to see any more.
    await saveShape({ kind: "layered", familyTypeId: "F", studentTypeId: null, parentTypeId: "P" }, { actor: SYSTEM.actor, ip: null });
    expect(await db.select().from(familyMoney)).toHaveLength(0);
    expect(numbers((await moneyOf("10")).figures!.open)).toEqual(["INV-1"]);
  });
});

describe("never the wrong company", () => {
  it("asks QuickBooks nothing while it is disconnected, and shows the last figures as not current", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    await moneyOf("10");
    await ageMoney("10", 6 * MINUTE);
    await db.update(qboConnection).set({ realmId: null, refreshTokenCiphertext: null, refreshTokenKeyId: null, accessTokenCiphertext: null, accessTokenKeyId: null });
    const asked = stub.calls.length;
    expect((await moneyOf("10")).figures).toMatchObject({ current: false, totalCents: 8500 });
    expect((await moneyOf("20")).figures).toBeNull();
    expect(stub.calls).toHaveLength(asked);
    expect((await moneyRow("10"))!.failedCode).toBe("not_connected");
  });

  it("asks nothing when there is no connection at all", async () => {
    await twoFamilies();
    expect((await moneyOf("10")).figures).toBeNull();
    expect(stub.calls).toHaveLength(0);
    // The roster names no company, so the family has no record yet, and nothing is written.
    expect(await db.select().from(familyMoney)).toHaveLength(0);
  });

  it("asks nothing when the roster's company is connected no more, and stamps the failed try on the family's row", async () => {
    await twoFamilies();
    await connectCompany(stub);
    await db.update(qboConnection).set({ realmId: null, refreshTokenCiphertext: null, refreshTokenKeyId: null, accessTokenCiphertext: null, accessTokenKeyId: null });
    expect((await moneyOf("10")).figures).toBeNull();
    expect(stub.calls).toHaveLength(0);
    expect((await moneyRow("10"))!.failedCode).toBe("not_connected");
  });

  it.each([
    ["the roster cache was read from another company than the connected one", "1111"],
    ["the roster cache doesn't say which company it was read from", null],
  ])("refuses a live read, and writes nothing, when %s", async (_what, source) => {
    await twoFamilies();
    await connectCompany(stub);
    if (source) await db.transaction((tx) => setRosterSource(tx, source));
    else await db.delete(setting).where(eq(setting.key, "roster.source"));
    stub.invoices = [inv("1", "10")];
    expect((await moneyOf("10")).figures).toBeNull();
    expect(stub.calls).toHaveLength(0);
    // No link answers in either case (links.ts goes by the records' company), so the session's customer has no family
    // record here and there is no row to stamp.
    expect(await db.select().from(familyMoney)).toHaveLength(0);
  });

  it("treats a stored row from another company as absent, however fresh it is", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    await moneyOf("10");
    // The same family id in another company: the cache now says it came from 2222, and QuickBooks is connected to 2222.
    await db.transaction((tx) => setRosterSource(tx, "2222"));
    await db.update(qboConnection).set({ realmId: "2222" });
    // The records imported from that company (as a stage 4 import would): the family has a record linked there.
    await syncAppRecords();
    stub.invoices = [inv("7", "10", { Balance: 5 })];
    const money = await moneyOf("10");
    expect(money.figures).toMatchObject({ current: true, totalCents: 500 });
    expect(numbers(money.figures!.open)).toEqual(["INV-7"]);
    expect((await moneyRow("10"))!.realmId).toBe("2222");
    expect(stub.apiCalls().at(-1)!.path).toBe("/v3/company/2222/customer/10");
    // And when the new company can't be asked, the old company's figures are not shown in its place.
    await db.update(familyMoney).set({ realmId: MONEY_REALM });
    await db.update(qboConnection).set({ realmId: null });
    expect((await moneyOf("10")).figures).toBeNull();
  });

  it("does not keep figures when the company changes while QuickBooks is answering", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    stub.apiDelayMs = 1000; // well inside the read's limit, and long enough for the change below on a loaded machine
    const asked = stub.apiCalls().length;
    const loading = moneyOf("10");
    for (let i = 0; i < 500 && stub.apiCalls().length === asked; i++) await new Promise((r) => setTimeout(r, 10)); // QuickBooks has the question
    expect(stub.apiCalls().length).toBeGreaterThan(asked);
    await db.transaction((tx) => setRosterSource(tx, "2222"));
    expect((await loading).figures).toBeNull();
    // Stamped on the row of the family the read began with (the roster now names another company, so read it whole).
    expect(await db.select().from(familyMoney)).toEqual([expect.objectContaining({ readAt: null, invoices: null, failedCode: "other_company" })]);
  });

  it("deletes every money row when a different company is connected", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10"), inv("2", "20")];
    await moneyOf("10");
    await moneyOf("20");
    await seedFamilyMoney(FAMILY_A);
    expect(await db.select().from(familyMoney)).toHaveLength(3);
    expect(await clearRosterOfOtherCompany(MONEY_REALM, SYSTEM)).toBe(false); // the same company keeps them
    expect(await db.select().from(familyMoney)).toHaveLength(3);
    expect(await clearRosterOfOtherCompany("2222", SYSTEM)).toBe(true);
    expect(await db.select().from(familyMoney)).toHaveLength(0);
    expect(await db.select().from(qboCustomer)).toHaveLength(0);
  });

  // Stage 4's slice M7a: the families outlive a change of company, so a read of the old company that finishes just
  // after the clear (readAndKeep() holds only the family's own lock) no longer trips a foreign key: its row is stored,
  // with the old company's `realm_id`. It is never shown (mayShow()), and the next read in the new company replaces it.
  it("never shows a row the old company's read kept after the clear, and replaces it at the next read", async () => {
    await twoFamilies();
    await connectCompany(stub);
    const rivera = (await familyRecordOf("10"))!;
    expect(await clearRosterOfOtherCompany("2222", SYSTEM)).toBe(true);
    expect(await db.select().from(familyMoney)).toEqual([]);
    // The old company's read upserts as it finishes, fresh and complete.
    const late: StoredInvoice = { qboId: "1", number: "INV-1", customerQboId: "10", forName: null, date: "2026-11-01", dueDate: "2026-12-01", totalCents: 8500, balanceCents: 8500,
      currency: "USD", payLink: null, itemQboIds: [] };
    await db.insert(familyMoney).values({ familyId: rivera, realmId: MONEY_REALM, readAt: new Date(), invoices: [late], totalCents: 8500, currency: "USD", balanceWithJobsCents: 8500 });
    const [row] = await db.select().from(familyMoney).where(eq(familyMoney.familyId, rivera));
    const customers = { familyName: "Rivera Family", customers: new Map<string, string | null>([["10", null]]), othersUnder: false };
    expect(mayShow(row, await getRosterSource(), customers)).toBe(false);
    expect(mayShow(row, MONEY_REALM, customers)).toBe(true); // only the company decides it
    // The new company: connected, its types and its customer 10 read, the shape saved, and the family linked to that
    // customer on the accounting links screen (each written here, so no import runs).
    await db.update(qboConnection).set({ realmId: "2222" });
    await db.insert(qboCustomerType).values(P_TYPES.map((t) => ({ ...t, active: true })));
    await db.insert(qboCustomer).values({ qboId: "10", displayName: "Rivera Family", active: true, parentQboId: null, typeQboId: "F", syncToken: "0" });
    await storeShape();
    await db.insert(accountingLink).values({ system: "quickbooks", realmId: "2222", customerId: "10", familyId: rivera, origin: "confirmed", linkedBy: randomUUID() });
    stub.invoices = [inv("7", "10", { TotalAmt: 42, Balance: 42 })];
    const shown = await moneyOf("10");
    expect(shown.figures).toMatchObject({ current: true, totalCents: 4200 });
    expect(JSON.stringify(shown)).not.toContain("INV-1\"");
    expect((await db.select().from(familyMoney).where(eq(familyMoney.familyId, rivera)))[0]).toMatchObject({ realmId: "2222", totalCents: 4200 });
  });

  it("refuses at once when only an Admin can fix the connection, and shows the last figures", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    await moneyOf("10");
    await ageMoney("10", 6 * MINUTE);
    await db.update(qboConnection).set({ lastError: "Intuit no longer accepts this connection. Connect QuickBooks again. (invalid_grant)", lastErrorAt: new Date(), accessExpiresAt: new Date(Date.now() - 1000) });
    const asked = stub.calls.length;
    expect((await moneyOf("10")).figures).toMatchObject({ current: false, totalCents: 8500 });
    expect(stub.calls).toHaveLength(asked); // no token refresh was tried
    expect((await moneyRow("10"))!.failedCode).toBe("needs_admin");
  });
});

describe("the cross-check against QuickBooks' own balance (v1 spec §8.3)", () => {
  it("shows the sum of the invoices whatever QuickBooks' balance says, and audits a difference once per family per day", async () => {
    await twoFamilies();
    await connectCompany(stub);
    await setFreshSeconds(0);
    stub.invoices = [inv("1", "10"), inv("2", "12", { Balance: 100 }), inv("9", "20")];
    balanceWithJobs(250);
    expect((await moneyOf("10")).figures).toMatchObject({ totalCents: 18500, credit: false }); // higher: nothing is said to the parent
    expect(await moneyRow("10")).toMatchObject({ totalCents: 18500, balanceWithJobsCents: 25000 });
    // The row names the app's own family (a uuid), never the family's customer.
    const rivera = String(await familyRecordOf("10")), chen = String(await familyRecordOf("20"));
    const [first] = await audits();
    expect(first).toMatchObject({ door: "system", actorId: null, targetType: "family", targetId: rivera, after: { invoicesCents: 18500, balanceWithJobsCents: 25000, currency: "USD" } });
    await moneyOf("10");
    await moneyOf("10");
    expect(await audits()).toHaveLength(1);
    await moneyOf("20"); // another family's difference ($85.00 of invoices, a balance of zero) is its own row
    expect((await audits()).map((a) => a.targetId).sort()).toEqual([rivera, chen].sort());
    await ageMoney("10", 25 * 60 * MINUTE); // the next day
    await moneyOf("10");
    expect((await audits()).filter((a) => a.targetId === rivera)).toHaveLength(2);
    expect((await audits()).filter((a) => a.targetId === chen)).toHaveLength(1);
  });

  it("says the club may be holding a credit when QuickBooks' balance is lower than the invoices add up to", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10"), inv("2", "12", { Balance: 100 })];
    balanceWithJobs(135);
    const money = await moneyOf("10");
    expect(money.figures).toMatchObject({ totalCents: 18500, credit: true }); // the figure stays the sum
    expect(await audits()).toHaveLength(1);
  });

  // QuickBooks' BalanceWithJobs adds up the family customer and every customer under it. The family's total leaves
  // some of those out on purpose, so the two are compared only when nothing else is under the family.
  it.each([
    ["another family nested under it", fam("14", "A Family Under A Family", { parentQboId: "10" })],
    ["an inactive student", stu("13", "Old Student", "10", { active: false })],
    ["a sub-customer that is neither a student nor a parent", { qboId: "15", displayName: "A Sponsor", typeQboId: "M", parentQboId: "10" }],
    ["a student's own sub-customer", stu("16", "Grandchild", "12")],
  ])("makes no cross-check, says nothing of a credit and audits nothing when QuickBooks' balance also counts %s", async (_what, other) => {
    await twoFamilies();
    await addToCache([other]);
    await connectCompany(stub);
    await setFreshSeconds(0);
    stub.invoices = [inv("1", "12"), inv("2", other.qboId, { Balance: 0, TotalAmt: 50 })];
    balanceWithJobs(35); // the family's own $85.00, less $50.00 held as a credit for the customer it is not shown
    const money = await moneyOf("10");
    expect(money.figures).toMatchObject({ current: true, totalCents: 8500, credit: false });
    expect(numbers(money.figures!.open)).toEqual(["INV-1"]);
    expect(await moneyRow("10")).toMatchObject({ totalCents: 8500, balanceWithJobsCents: null, mismatchAuditedAt: null });
    balanceWithJobs(500); // nor is what that customer owes audited as this family's difference
    await moneyOf("10");
    expect(await audits()).toHaveLength(0);
    expect(stub.apiCalls().filter((c) => c.path.includes("/customer/"))).toEqual([]); // the balance is not asked for at all
  });

  it("audits nothing when the two agree", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10"), inv("2", "12", { Balance: 100 })];
    balanceWithJobs(185);
    expect((await moneyOf("10")).figures).toMatchObject({ totalCents: 18500, credit: false });
    expect(await audits()).toHaveLength(0);
    expect(await db.select().from(auditLog)).toHaveLength(0); // a parent's own read is not audited either
  });
});

describe("a read never keeps another link's invoices (stage 4's slice M3b)", () => {
  beforeEach(() => { linkHook.after = null; });

  it("a page load whose family is unlinked between its first look and its lock reads and keeps nothing", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10")];
    const familyId = (await familyRecordOf("10"))!;
    // The link goes (as an unlink commits) just after the read's first look found it.
    linkHook.after = async () => { await db.delete(accountingLink).where(eq(accountingLink.familyId, familyId)); };
    const money = await loadFamilyMoney(familyId);
    expect(linkHook.after).toBeNull(); // the hook ran: the read's first look found the customer
    expect(money).toMatchObject({ figures: null, notConnected: true });
    expect(invoiceQueries(stub)).toEqual([]);
    expect(await db.select().from(familyMoney).where(eq(familyMoney.familyId, familyId))).toEqual([]);
  });

  it("the run's read of a family handed a customer the family is no longer linked to passes it over, reading and stamping nothing", async () => {
    await twoFamilies();
    await connectCompany(stub);
    stub.invoices = [inv("1", "10"), inv("2", "20")];
    const familyId = (await familyRecordOf("10"))!;
    const pace = async () => {};
    // "20" is the other family's customer: as a run that listed family A under it before a relink would hand it over.
    expect(await readFamilyForRun(familyId, "20", { pace })).toEqual({ ok: false, code: RELINKED });
    await db.delete(accountingLink).where(eq(accountingLink.familyId, familyId));
    expect(await readFamilyForRun(familyId, "10", { pace })).toEqual({ ok: false, code: RELINKED });
    expect(stub.apiCalls()).toEqual([]);
    expect(await db.select().from(familyMoney)).toEqual([]);
  });
});

describe("an unlink and a relink never show a family another link's figures (stage 4's slice M3b)", () => {
  beforeEach(() => { linkHook.after = null; });
  let staff: Awaited<ReturnType<typeof staffWith>>;
  const op = () => ({ actor: { door: "staff" as const, id: staff.id, label: staff.email }, ip: null, permission: "Accounting.Link.ReadWrite", staffUserId: staff.id });
  /** Unlink from the books, as the family's row on Accounting links offers it now. */
  const unlinkOf = async (familyId: AppFamilyId) => {
    const row = (await loadAccountingLinks()).rows.find((r) => String(r.familyId) === String(familyId))!;
    return unlinkFamily({ familyId: String(familyId), linkId: row.unlink!.linkId, stamp: row.unlink!.stamp }, await currentRosterTag(), op());
  };
  /** Pick a different customer, then Confirm, as the confirm step offers it now. */
  const pick = async (familyId: AppFamilyId, customerId: string) => {
    const step = (await loadAccountingLinks()).step(String(familyId), customerId);
    if (!step.ok) throw new Error(`no confirm step for ${customerId}: ${step.why}`);
    return linkFamilyToCustomer({ familyId: String(familyId), customerId, chosen: step.offer.chosen, stamp: step.offer.stamp }, await currentRosterTag(), op());
  };
  /** A family customer the books have that no family record is linked to: written to the cache with no import after it. */
  const customerWithNoFamily = async (qboId: string, name: string) => {
    await db.insert(qboCustomer).values({ qboId, displayName: name, active: true, parentQboId: null, typeQboId: "F", syncToken: "0" });
    stub.customers.push({ Id: qboId, DisplayName: name, BalanceWithJobs: 0 });
  };

  it("an unlink forgets the figures at once, and the family reads as not connected, with nothing asked of QuickBooks", async () => {
    await twoFamilies();
    await connectCompany(stub);
    staff = await staffWith("linker@club.org", ["Roster.Read", "Accounting.Link.ReadWrite"]);
    stub.invoices = [inv("1", "10")];
    const a = (await familyRecordOf("10"))!;
    expect((await loadFamilyMoney(a)).figures).toMatchObject({ totalCents: 8500 });
    expect(await db.select().from(familyMoney).where(eq(familyMoney.familyId, a))).toHaveLength(1);
    expect(await unlinkOf(a)).toMatchObject({ ok: true });
    expect(await db.select().from(familyMoney).where(eq(familyMoney.familyId, a))).toEqual([]);
    const asked = invoiceQueries(stub).length;
    expect(await loadFamilyMoney(a)).toMatchObject({ figures: null, notConnected: true });
    expect(invoiceQueries(stub)).toHaveLength(asked);
    expect(await db.select().from(familyMoney).where(eq(familyMoney.familyId, a))).toEqual([]);
  });

  it("relinked from one customer to another, a family reads the new one's invoices fresh, never the old one's; and the old customer, linked to another family, is read fresh for it", async () => {
    await twoFamilies();
    await connectCompany(stub);
    staff = await staffWith("linker@club.org", ["Roster.Read", "Accounting.Link.ReadWrite"]);
    await customerWithNoFamily("30", "Okafor Family");
    stub.invoices = [inv("1", "10"), inv("9", "30", { Balance: 40 })];
    const a = (await familyRecordOf("10"))!;
    expect(numbers((await loadFamilyMoney(a)).figures!.open)).toEqual(["INV-1"]);
    expect(await unlinkOf(a)).toMatchObject({ ok: true });
    expect(await pick(a, "30")).toMatchObject({ ok: true });
    const relinked = await loadFamilyMoney(a);
    expect(relinked.figures).toMatchObject({ current: true, totalCents: 4000 });
    expect(numbers(relinked.figures!.open)).toEqual(["INV-9"]);
    // Birch, a family with no link, linked to the old customer 10: read fresh for it, never from A's row.
    const [birch] = await db.insert(family).values({ name: "Birch Family", active: true }).returning();
    const b: AppFamilyId = birch!.id;
    expect(await pick(b, "10")).toMatchObject({ ok: true });
    const asked = invoiceQueries(stub).length;
    const theirs = await loadFamilyMoney(b);
    expect(invoiceQueries(stub).length).toBe(asked + 1);
    expect(numbers(theirs.figures!.open)).toEqual(["INV-1"]);
    expect(numbers((await loadFamilyMoney(a)).figures!.open)).toEqual(["INV-9"]);
  });

  it("an unlink during a live read waits for the read, then forgets what it kept", async () => {
    await twoFamilies();
    await connectCompany(stub);
    staff = await staffWith("linker@club.org", ["Roster.Read", "Accounting.Link.ReadWrite"]);
    stub.invoices = [inv("1", "10")];
    const a = (await familyRecordOf("10"))!;
    const row = (await loadAccountingLinks()).rows.find((r) => String(r.familyId) === String(a))!;
    const tag = await currentRosterTag();
    let unlinking: Promise<unknown> | null = null;
    // As QuickBooks is asked, the unlink starts; it waits for the family's money lock, which the read holds.
    stub.onApiRequest = async () => {
      if (unlinking) return;
      unlinking = unlinkFamily({ familyId: String(a), linkId: row.unlink!.linkId, stamp: row.unlink!.stamp }, tag, op());
      await untilALockIsAwaited();
    };
    await loadFamilyMoney(a);
    expect(await unlinking).toMatchObject({ ok: true });
    expect(await db.select().from(familyMoney).where(eq(familyMoney.familyId, a))).toEqual([]);
    expect(await db.select().from(accountingLink).where(eq(accountingLink.familyId, a))).toEqual([]);
  });

  it("an unlink waiting for the run's read of its family doesn't hold the roster lock: the money lock comes first", async () => {
    await twoFamilies();
    await connectCompany(stub);
    staff = await staffWith("linker@club.org", ["Roster.Read", "Accounting.Link.ReadWrite"]);
    stub.invoices = [inv("1", "10")];
    const a = (await familyRecordOf("10"))!;
    const row = (await loadAccountingLinks()).rows.find((r) => String(r.familyId) === String(a))!;
    const tag = await currentRosterTag();
    let unlinking: Promise<unknown> | null = null;
    let rosterLockFree: boolean | null = null;
    // As the run asks QuickBooks, holding the family's money lock, the unlink starts and waits for that lock. Another
    // session then tries the roster lock, as another press would take it: it must be free.
    stub.onApiRequest = async () => {
      if (unlinking) return;
      unlinking = unlinkFamily({ familyId: String(a), linkId: row.unlink!.linkId, stamp: row.unlink!.stamp }, tag, op());
      await untilALockIsAwaited();
      rosterLockFree = await db.transaction(async (tx) => {
        const [lock] = await tx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(${ROSTER_LOCK}) as locked`);
        return lock!.locked;
      });
    };
    expect(await readFamilyForRun(a, "10", { pace: async () => {} })).toEqual({ ok: true });
    expect(await unlinking).toMatchObject({ ok: true });
    expect(rosterLockFree).toBe(true);
    expect(await db.select().from(familyMoney).where(eq(familyMoney.familyId, a))).toEqual([]);
    expect(await db.select().from(accountingLink).where(eq(accountingLink.familyId, a))).toEqual([]);
  });
});
