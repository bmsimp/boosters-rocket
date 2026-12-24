import { beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq, like } from "drizzle-orm";

// A payment service for tests (tests/helpers/dues.ts), handed to the core from outside, as tests/integration/dues.test.ts does.
const held = vi.hoisted(() => ({ dues: null as null | import("../helpers/dues").TestDues }));
vi.mock("@/plugins/index", async (original) => {
  const real = await original<typeof import("@/plugins/index")>();
  return { ...real, duesProvider: async () => (await import("../helpers/dues")).testDuesProvider(held.dues),
    installedPlugin: (key: string) => (held.dues && key === held.dues.plugin.key ? held.dues.plugin : real.installedPlugin(key)) };
});

import { asParent, asStaff, pageOutcome, renderPage, signedOut, type Page } from "../helpers/signed-in";
import { db, type Tx } from "@/lib/db/client";
import { auditLog, duesPayment, duesPaymentLine, family, fundraisingUse, messageMail, pushSend, requirement, requirementProgress, setting, student } from "@/lib/db/schema";
import { applyDues } from "@/lib/dues/apply";
import { duesOwed, duesStamp } from "@/lib/dues/my-dues";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import { myFundraisingCredit } from "@/lib/fundraising/my-credit";
import { NOT_BY_HAND } from "@/lib/fundraising/setting";
import { creditBalances } from "@/lib/fundraising/standings";
import { loadUsePlan, paymentsForCredit } from "@/lib/fundraising/using";
import { loadMySeason } from "@/lib/seasons/my-season";
import { currentRosterTag } from "@/lib/seasons/roster-lock";
import { deleteSeason, removeRequirement, removeStep, setRequirementOwed } from "@/lib/seasons/setup";
import { loadRequirementProgress } from "@/lib/seasons/staff-progress";
import { setPaymentsByHand } from "@/lib/settings/payments";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { startDuesAction } from "@/app/(parent)/season/pay/actions";
import Home from "@/app/(parent)/page";
import PayPage from "@/app/(parent)/season/pay/page";
import SeasonPage from "@/app/(parent)/season/page";
import { applyCreditAction, putBackAction } from "@/app/staff/(app)/fundraising/actions";
import UseCreditPage from "@/app/staff/(app)/fundraising/use/page";
import { markManyPaidAction, markPaidAction } from "@/app/staff/(app)/seasons/paid-actions";
import { setOwedAction } from "@/app/staff/(app)/seasons/payment-actions";
import ProgressPage from "@/app/staff/(app)/seasons/progress/[requirementId]/page";
import { accountingOff, resetDb, seedStaff, untilALockIsAwaited } from "../helpers/db";
import { duesOnTestService, makeTestDues, seedDuesPayment, TEST_DUES } from "../helpers/dues";
import { fundraisingCreditSet, seedCredit, seedFundraiser, seedUse } from "../helpers/fundraising";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedSeason, type SeededSeason } from "../helpers/season";

/**
 * Fundraising credit used on payments, slice F1 (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, sections
 * 2 to 4 and 7; docs/agents/fundraising.md): a balance comes off what is owed once, whoever presses; a dues payment never
 * pays what credit covered; what is left has one rule everywhere; and a parent reads their own family's alone.
 */
vi.setConfig({ testTimeout: 30_000 });

const CAMP = "Band camp fee", FAMILY_FEE = "Family membership", CHANGED = /Something changed since you opened this page/;
let a: SeededParent, b: SeededParent, admin: Awaited<ReturnType<typeof seedStaff>>, season: SeededSeason, sale: string;
let camp: string, fee: string, a1: AppStudentId, a2: AppStudentId, b1: AppStudentId;
const op = () => ({ actor: { door: "staff" as const, id: admin.id, label: admin.email }, ip: null, permission: "Season.Steps.ReadWrite" });
const errorsOf = (r: { ok: boolean; errors?: string[] }) => { if (r.ok) throw new Error("it went through"); return r.errors!.join(" "); };
const audits = (action: string) => db.select().from(auditLog).where(like(auditLog.action, action)).orderBy(asc(auditLog.id));
const uses = () => db.select().from(fundraisingUse).orderBy(asc(fundraisingUse.createdAt), asc(fundraisingUse.id));
const balance = async (p: SeededParent) => (await creditBalances([p.identity.familyId])).get(p.identity.familyId) ?? 0;
const give = (p: SeededParent, cents: number) => seedCredit({ fundraiserId: sale, familyId: p.identity.familyId, cents, by: admin.id });
const studentsOf = async (p: SeededParent) => (await db.select({ id: student.id }).from(student).where(eq(student.familyId, p.identity.familyId)).orderBy(asc(student.name))).map((s) => s.id as AppStudentId);
/** Uses credit for these (everyone it may be used for, when none is named), as the page's press does. */
async function use(requirementId: string, ...ids: (AppStudentId | AppFamilyId)[]) {
  const plan = (await loadUsePlan(requirementId))!;
  return applyCreditAction(requirementId, ids.length ? ids.map(String) : plan.lines.filter((l) => !l.busy).map((l) => l.id), plan.stamp);
}
/** What the family's season says of one payment, for the family and each student. */
const wordsFor = async (p: SeededParent, title: string) => (await loadMySeason(p.identity))!.steps.flatMap((s) => [s.family, ...s.students.map((x) => x.lines)].flat()).filter((l) => l.title === title).map((l) => [l.state, l.words, l.creditCents ?? 0]);
const rowOf = async (requirementId: string, id: AppStudentId | AppFamilyId) => (await loadRequirementProgress(requirementId, "all"))!.rows.find((r) => String(r.id) === String(id))!;
const move = (id: AppStudentId, to: SeededParent) => db.update(student).set({ familyId: to.identity.familyId }).where(eq(student.id, id));

beforeEach(async () => {
  await resetDb();
  signedOut();
  held.dues = null;
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  admin = await seedStaff({ email: "admin@club.example", admin: true });
  season = await seedSeason({ name: "Fall 2026", steps: [{ name: "Fees", requirements: [
    { title: CAMP, kind: "payment", appliesTo: "student", owedCents: 15_000 },
    { title: FAMILY_FEE, kind: "payment", appliesTo: "family", owedCents: 9000, required: false },
    { title: "Raffle money", kind: "payment", appliesTo: "family" },
    { title: "Handbook read", appliesTo: "family" },
  ] }] });
  camp = season.requirementIds[CAMP]!; fee = season.requirementIds[FAMILY_FEE]!;
  await accountingOff();
  await fundraisingCreditSet("equal");
  sale = await seedFundraiser({ name: "Car wash", raisedCents: 400_000, by: admin.id });
  [a1, a2] = await studentsOf(a) as [AppStudentId, AppStudentId]; [b1] = await studentsOf(b) as [AppStudentId];
  asStaff(admin);
});

describe("Use credit on a payment", () => {
  it("offers the current season's payments with an amount, optional ones too, and whoever owes and has a balance", async () => {
    await give(a, 10_000);
    expect((await paymentsForCredit()).map((p) => p.title)).toEqual([CAMP, FAMILY_FEE]);
    expect((await loadUsePlan(camp))!.lines).toMatchObject([{ id: String(a1), owesCents: 15_000, balanceCents: 10_000, busy: false }, { id: String(a2) }]); // two students by name; B has no balance
    // Marked paid, waived, or in an inactive family: left out.
    await db.insert(requirementProgress).values([{ requirementId: camp, studentId: a1, metAt: new Date() }, { requirementId: camp, studentId: a2, waivedAt: new Date(), waivedReason: "x" }]);
    expect((await loadUsePlan(camp))!.lines).toEqual([]);
    expect((await loadUsePlan(fee))!.lines).toHaveLength(1);
    await db.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId));
    expect((await loadUsePlan(fee))!.lines).toEqual([]);
    for (const title of ["Raffle money", "Handbook read"]) expect(await loadUsePlan(season.requirementIds[title]!), title).toBeNull();
  });

  it("takes the smaller of what is owed and what the family has left, one balance over its lines in order, audited for each family", async () => {
    await give(a, 20_000); await give(b, 1000);
    expect(await use(camp, a1, a2, b1)).toEqual({ ok: true, message: "$210.00 of credit used. You can put it back on this payment's page, under Progress." });
    expect((await uses()).map((u) => [String(u.forStudentId), u.cents, u.state]).sort()).toEqual([[String(a1), 15_000, "used"], [String(a2), 5000, "used"], [String(b1), 1000, "used"]].sort());
    expect([await balance(a), await balance(b)]).toEqual([0, 0]);
    const rows = await audits("fundraising.credit.used");
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.targetId === String(a.identity.familyId))).toMatchObject({ targetType: "family", permission: "Finance.Credit.ReadWrite", before: { balanceCents: 20_000 }, after: { balanceCents: 0, cents: 20_000, requirement: CAMP } });
    expect((await wordsFor(a, CAMP))).toEqual([["done", "Paid with fundraising credit", 0], ["todo", "$100.00 left of $150.00", 5000]]);
  });

  it("uses a balance once when two people press at once, on one payment or on two", async () => {
    await give(a, 10_000);
    const plan = (await loadUsePlan(camp))!;
    const same = await Promise.all([1, 2].map(() => applyCreditAction(camp, [String(a1)], plan.stamp)));
    expect(same.filter((r) => r.ok)).toHaveLength(1);
    expect(errorsOf(same.find((r) => !r.ok)!)).toMatch(CHANGED);
    expect(await balance(a)).toBe(0);
    await give(b, 12_000);
    const one = (await loadUsePlan(camp))!, two = (await loadUsePlan(fee))!;
    const both = await Promise.all([applyCreditAction(camp, [String(b1)], one.stamp), applyCreditAction(fee, [String(b.identity.familyId)], two.stamp)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    const spent = (await uses()).filter((u) => u.familyId === b.identity.familyId).reduce((n, u) => n + u.cents, 0);
    expect(spent).toBeLessThanOrEqual(12_000);
    expect(await balance(b)).toBe(12_000 - spent);
  });

  it("refuses a changed amount, a changed balance, nothing ticked, someone not on the page, and anything the page doesn't send", async () => {
    await give(a, 10_000);
    const { stamp } = (await loadUsePlan(camp))!, press = (ids: unknown, s: unknown = stamp, r: unknown = camp) => applyCreditAction(r, ids, s);
    expect(errorsOf(await press([]))).toContain("Tick who");
    expect(errorsOf(await press([String(a1), String(b1)]))).toMatch(CHANGED); // B has no balance, so it isn't on the page
    for (const args of [["x"], [[1]], [["nope"]], [[String(a1)], ""], [[String(a1)], stamp, "nope"]] as const) expect(await press(...(args as unknown as [unknown]))).toMatchObject({ ok: false });
    await db.update(requirement).set({ owedCents: 16_000 }).where(eq(requirement.id, camp));
    expect(errorsOf(await press([String(a1)]))).toMatch(CHANGED);
    await db.update(requirement).set({ owedCents: 15_000 }).where(eq(requirement.id, camp));
    await give(b, 100);
    expect(errorsOf(await press([String(a1)]))).toMatch(CHANGED);
    expect(await uses()).toEqual([]);
  });

  it("works with the setting Off, and is refused in one plain sentence outside payments by hand", async () => {
    await give(a, 10_000);
    await fundraisingCreditSet("off");
    expect(await use(fee)).toMatchObject({ ok: true });
    const { stamp } = (await loadUsePlan(camp))!;
    await setPaymentsByHand(false, op());
    expect(errorsOf(await applyCreditAction(camp, [String(a1)], stamp))).toBe(NOT_BY_HAND);
    expect(await renderPage(UseCreditPage as Page)).not.toContain(CAMP);
    await db.insert(setting).values({ key: PLUGINS_ON_KEY, value: ["quickbooks"] }).onConflictDoUpdate({ target: setting.key, set: { value: ["quickbooks"] } });
    expect(errorsOf(await applyCreditAction(camp, [String(a1)], stamp))).toBe(NOT_BY_HAND);
    expect(await uses()).toHaveLength(1);
  });

  it("the page says who owes, their balance and what comes off, for the payment in the address", async () => {
    await give(a, 10_000);
    const first = await renderPage(UseCreditPage as Page), second = await renderPage(UseCreditPage as Page, { searchParams: { payment: fee } });
    for (const words of [FAMILY_A.students[0]!.name, "$150.00", "$100.00", "Use $100.00 of credit"]) expect(first).toContain(words);
    expect(second).toContain("Use $90.00 of credit");
    expect(await renderPage(UseCreditPage as Page, { searchParams: { payment: "nope" } })).toContain("Use $100.00 of credit");
  });
});

describe("credit and dues paid online", () => {
  const line = (id: AppStudentId) => ({ requirementId: camp, studentId: id, title: CAMP, cents: 6000 });
  it("is refused on a line being paid online, which is listed without a tick, and used on it once that is over", async () => {
    await give(a, 10_000);
    for (const state of ["open", "clearing"] as const) {
      const id = await seedDuesPayment({ familyId: a.identity.familyId, startedBy: a.identity.parentId, state, lines: [line(a1)] });
      const plan = (await loadUsePlan(camp))!;
      expect(plan.lines.map((l) => l.busy)).toEqual([true, false]);
      expect(errorsOf(await applyCreditAction(camp, [String(a1)], plan.stamp))).toMatch(CHANGED);
      const html = await renderPage(UseCreditPage as Page);
      expect(html).toContain("Being paid online now");
      expect(html.split('type="checkbox"')).toHaveLength(3); // the one line it can be used on, and the header's
      await db.delete(duesPaymentLine).where(eq(duesPaymentLine.paymentId, id));
      await db.delete(duesPayment).where(eq(duesPayment.id, id));
    }
    expect(await use(camp, a1)).toMatchObject({ ok: true });
  });

  /** Holds one row's lock until `release()`, so the first of two presses can be made to wait while the second lines up behind it. */
  async function holding(lock: (tx: Tx) => Promise<unknown>): Promise<() => Promise<void>> {
    let go!: () => void, held!: () => void;
    const gone = new Promise<void>((r) => { go = r; }), has = new Promise<void>((r) => { held = r; });
    const done = db.transaction(async (tx) => { await lock(tx); held(); await gone; });
    await has;
    return async () => { go(); await done; };
  }

  it("a dues payment started at the same moment never pays what credit just covered, whichever is first", async () => {
    held.dues = makeTestDues();
    await duesOnTestService();
    await give(a, 15_000);
    const owed = (await duesOwed(a.identity.familyId))!, key = owed.find((l) => l.title === CAMP)!.key, stamp = duesStamp(TEST_DUES, owed);
    const { stamp: planned } = (await loadUsePlan(camp))!;
    expect(key).toBe(`${camp}|${a1}`);
    const dues = () => { asParent(a.identity); return startDuesAction([{ key, amount: "150" }], stamp); };
    const credit = () => { asStaff(admin); return applyCreditAction(camp, [String(a1)], planned); };
    // The credit first: it holds the records and waits for its family; the dues payment waits behind it.
    let release = await holding((tx) => tx.select().from(family).where(eq(family.id, a.identity.familyId)).for("update"));
    const c1 = credit();
    await untilALockIsAwaited();
    const d1 = dues();
    await untilALockIsAwaited(15_000, 2);
    await release();
    expect([(await c1).ok, (await d1).ok]).toEqual([true, false]);
    expect((await duesOwed(a.identity.familyId))!.filter((l) => l.key === key)).toEqual([]);
    expect(await db.select().from(duesPayment)).toEqual([]);
    // The dues payment first: it waits for the requirement, and the credit waits behind it.
    await db.delete(fundraisingUse);
    release = await holding((tx) => tx.select().from(requirement).where(eq(requirement.id, camp)).for("update"));
    const d2 = dues();
    await untilALockIsAwaited();
    const c2 = credit();
    await untilALockIsAwaited(15_000, 2);
    await release();
    expect([(await d2).ok, (await c2).ok]).toEqual([true, false]);
    expect(await uses()).toEqual([]);
    expect(await balance(a)).toBe(15_000);
  });

  it("an amount can't be lowered under a line with credit that is being paid online, and can once that is over", async () => {
    await give(a, 10_000);
    await use(camp, a1);
    const id = await seedDuesPayment({ familyId: a.identity.familyId, startedBy: a.identity.parentId, state: "open", lines: [{ ...line(a1), cents: 5000 }] });
    expect(errorsOf(await setOwedAction(camp, "100"))).toContain("is paying it online now");
    expect((await uses()).map((u) => [u.cents, u.state])).toEqual([[10_000, "used"]]);
    expect(await setOwedAction(camp, "160")).toMatchObject({ ok: true }); // both still fit
    expect(await applyDues(id, { state: "paid", takenCents: 5000, refundedCents: 0 }, new Date())).toBe(true);
    expect(await setOwedAction(camp, "100")).toMatchObject({ ok: true });
    expect(await balance(a)).toBe(5000);
    expect((await wordsFor(a, CAMP))[0]![1]).toBe("Paid");
  });

  it("what is left is one figure on Home, Season, Pay your dues and the progress page: the amount, less credit, less what was paid", async () => {
    held.dues = makeTestDues();
    await duesOnTestService();
    await seedDuesPayment({ familyId: a.identity.familyId, startedBy: a.identity.parentId, lines: [line(a1)] });
    await give(a, 5000);
    expect((await loadUsePlan(camp))!.lines[0]).toMatchObject({ owesCents: 9000 });
    expect(await use(camp, a1)).toMatchObject({ ok: true });
    expect((await duesOwed(a.identity.familyId))!.find((l) => l.key === `${camp}|${a1}`)).toMatchObject({ leftCents: 4000 });
    expect(await rowOf(camp, a1)).toMatchObject({ state: "todo", words: "$50.00 fundraising credit, $40.00 left", leftCents: 4000 });
    asParent(a.identity);
    for (const page of [Home, SeasonPage, PayPage]) expect(await renderPage(page as Page)).toContain("$40.00 left");
    for (const page of [Home, SeasonPage]) expect(await renderPage(page as Page)).toContain("Fundraising credit: $50.00 off.");
    // Credit then covers the rest beside the money: met, and simply Paid.
    asStaff(admin);
    await seedCredit({ fundraiserId: await seedFundraiser({ name: "Raffle", raisedCents: 9000, by: admin.id }), familyId: a.identity.familyId, cents: 4000, by: admin.id });
    expect(await use(camp, a1)).toMatchObject({ ok: true });
    expect((await wordsFor(a, CAMP))[0]).toEqual(["done", "Paid", 0]);
  });
});

describe("credit already on a payment", () => {
  it("goes back to the balance as its amount is lowered, the newest first, in the change's transaction", async () => {
    await give(a, 12_000);
    const first = await seedUse({ familyId: a.identity.familyId, requirementId: camp, studentId: a1, cents: 7000, by: admin.id });
    const second = await seedUse({ familyId: a.identity.familyId, requirementId: camp, studentId: a1, cents: 5000, by: admin.id });
    expect(await setOwedAction(camp, "130")).toMatchObject({ ok: true });
    expect(await balance(a)).toBe(0); // it still fits
    const r = await setOwedAction(camp, "90");
    expect(r).toMatchObject({ ok: true });
    expect((r as { message: string }).message).toContain("$30.00");
    expect(await balance(a)).toBe(3000);
    const now = await uses();
    expect(now.find((u) => u.id === first)).toMatchObject({ state: "used", cents: 7000 });
    expect(now.find((u) => u.id === second)).toMatchObject({ state: "put_back", cents: 5000, putBackBy: admin.id });
    expect(now.find((u) => u.id !== first && u.id !== second)).toMatchObject({ state: "used", cents: 2000 });
    expect((await wordsFor(a, CAMP))[0]).toEqual(["done", "Paid with fundraising credit", 0]);
    expect(await audits("fundraising.credit.%")).toMatchObject([{ action: "fundraising.credit.put_back", targetId: String(a.identity.familyId), after: { cents: 3000, why: "amount_lowered" } }, { action: "fundraising.credit.used", after: { cents: 2000 } }]);
    // No amount any more: all of it.
    expect(await setOwedAction(camp, "")).toMatchObject({ ok: true });
    expect(await balance(a)).toBe(12_000);
    expect((await uses()).filter((u) => u.state === "used")).toEqual([]);
  });

  it("keeps who used what still counts, when someone else lowers the amount", async () => {
    await give(a, 10_000);
    const other = await seedStaff({ email: "treasurer@club.example" });
    await seedUse({ familyId: a.identity.familyId, requirementId: camp, studentId: a1, cents: 10_000, by: other.id });
    expect(await setOwedAction(camp, "60")).toMatchObject({ ok: true });
    expect((await uses()).find((u) => u.state === "used")).toMatchObject({ cents: 6000, usedBy: other.id });
  });

  it("is never more than the amount when that is lowered at the moment credit is used", async () => {
    await give(a, 10_000);
    const plan = (await loadUsePlan(camp))!;
    const [, lowered] = await Promise.all([applyCreditAction(camp, [String(a1)], plan.stamp), setOwedAction(camp, "40")]);
    expect(lowered).toMatchObject({ ok: true });
    const used = (await uses()).filter((u) => u.state === "used").reduce((n, u) => n + u.cents, 0);
    expect(used).toBeLessThanOrEqual(4000);
    expect(await balance(a)).toBe(10_000 - used);
  });

  it("goes back before money does: what was paid online beside it isn't the balance's", async () => {
    await give(a, 5000);
    await seedDuesPayment({ familyId: a.identity.familyId, startedBy: a.identity.parentId, lines: [{ requirementId: camp, studentId: a1, title: CAMP, cents: 10_000 }] });
    await seedUse({ familyId: a.identity.familyId, requirementId: camp, studentId: a1, cents: 5000, by: admin.id });
    expect(await setRequirementOwed(camp, "80", op())).toEqual({ ok: true, returnedCents: 5000 });
    expect(await balance(a)).toBe(5000);
  });

  it("stays while the line is waived, and can be put back from the payment's page, once", async () => {
    await give(a, 10_000);
    await use(camp, a1);
    expect((await rowOf(camp, a1)).credit).toMatchObject([{ cents: 10_000, thenOwedCents: 15_000 }]);
    await db.insert(requirementProgress).values({ requirementId: camp, studentId: a1, waivedAt: new Date(), waivedReason: "Moved away" });
    expect(await balance(a)).toBe(0);
    const [shown] = (await rowOf(camp, a1)).credit;
    const page = await renderPage(ProgressPage as Page, { params: { requirementId: camp } });
    expect(page).toContain("Put it back");
    const both = await Promise.all([1, 2].map(() => putBackAction(shown!.id, shown!.stamp)));
    expect(both.filter((r) => r.ok)).toEqual([{ ok: true, message: "$100.00 is back in the family's balance." }]);
    expect(await balance(a)).toBe(10_000);
    expect(await audits("fundraising.credit.put_back")).toMatchObject([{ targetType: "family", targetId: String(a.identity.familyId), permission: "Finance.Credit.ReadWrite", after: { cents: 10_000 } }]);
    expect(await renderPage(ProgressPage as Page, { params: { requirementId: camp } })).not.toContain("Put it back");
  });

  it("is filled in as what is left by Mark paid for one, and left out of Mark paid for many", async () => {
    await give(a, 10_000);
    await use(camp, a1);
    const html = await renderPage(ProgressPage as Page, { params: { requirementId: camp } });
    expect(html).toContain("Any already marked paid, or with fundraising credit, are left out.");
    const tag = await currentRosterTag(), mark = { amount: "150", paidOn: "2026-09-12", note: "" };
    const many = await markManyPaidAction(camp, tag!, [String(a1), String(a2)], mark);
    expect(JSON.stringify(many)).toContain("has fundraising credit on this payment. Mark it paid on its own.");
    expect((await db.select().from(requirementProgress).where(eq(requirementProgress.requirementId, camp))).map((r) => String(r.studentId))).toEqual([String(a2)]);
    // One whose page was opened before the credit was used would record money nobody paid.
    expect(errorsOf(await markPaidAction(camp, tag!, String(a1), { creditCents: 0, paidCents: 0, closes: null }, mark))).toContain("changed since you opened this page");
    for (const bad of [-1, 0.5, "0", null]) expect(await markPaidAction(camp, tag!, String(a1), { creditCents: bad, paidCents: 0, closes: null } as never, mark)).toMatchObject({ ok: false });
    expect(await markPaidAction(camp, tag!, String(a1), { creditCents: 10_000, paidCents: 0, closes: null }, { ...mark, amount: "50" })).toMatchObject({ ok: true });
    expect(await rowOf(camp, a1)).toMatchObject({ state: "done", words: "Paid" });
  });

  it("holds its requirement, step and season, put back or not", async () => {
    await give(a, 9000);
    await use(fee);
    const [u] = (await rowOf(fee, a.identity.familyId)).credit;
    for (const back of [false, true]) {
      if (back) expect(await putBackAction(u!.id, u!.stamp)).toMatchObject({ ok: true });
      expect(errorsOf(await removeRequirement(fee, op()))).toContain("fundraising credit was used on it");
      expect(errorsOf(await removeStep(season.stepIds.Fees!, op()))).toContain("fundraising credit was used on its payments");
      expect(errorsOf(await deleteSeason(season.seasonId, op()))).toContain("fundraising credit");
    }
  });
});

describe("a student who moves", () => {
  it("takes the payment's credit along, unsaid to the new family, and Put it back returns it to the family that had it", async () => {
    await give(a, 10_000);
    await use(camp, a1);
    await move(a1, b);
    const theirs = (await wordsFor(b, CAMP)).filter(([, words]) => words !== "$150.00 owed");
    expect(theirs).toEqual([["todo", "$50.00 owed", 0]]);
    asParent(b.identity);
    for (const page of [Home, SeasonPage]) expect(await renderPage(page as Page)).not.toMatch(/undraising credit|\$100\.00/);
    asStaff(admin);
    const row = await rowOf(camp, a1);
    expect(row.credit).toMatchObject([{ cents: 10_000, familyName: FAMILY_A.family.name }]);
    expect(await putBackAction(row.credit[0]!.id, row.credit[0]!.stamp)).toMatchObject({ ok: true });
    expect([await balance(a), await balance(b)]).toEqual([10_000, 0]);
    expect((await wordsFor(b, CAMP)).every(([, words]) => words === "$150.00 owed")).toBe(true);
  });

  it("reads Paid, and no more, when credit had covered it all", async () => {
    await give(a, 15_000);
    await use(camp, a1);
    await move(a1, b);
    expect((await wordsFor(b, CAMP)).filter(([state]) => state === "done")).toEqual([["done", "Paid", 0]]);
  });
});

describe("what a parent reads", () => {
  it("is their own family's balance and credit, and never the other's, the fundraiser or the club's total", async () => {
    await give(a, 10_000); await give(b, 7777);
    await use(camp, a1);
    await seedUse({ familyId: b.identity.familyId, requirementId: camp, studentId: b1, cents: 1111, by: admin.id });
    asParent(a.identity);
    expect(await myFundraisingCredit(a.identity.familyId)).toBe(0);
    const forA = [await renderPage(Home as Page), await renderPage(SeasonPage as Page)].join(" ");
    expect(forA).toContain("Fundraising credit: $100.00 off.");
    expect(forA).not.toContain("of fundraising credit. The club puts it");
    for (const never of ["$66.66", "$77.77", "$11.11", "Car wash", "$4,000.00"]) expect(forA).not.toContain(never);
    asParent(b.identity);
    const forB = await renderPage(SeasonPage as Page);
    expect(forB).toContain("Your family has $66.66 of fundraising credit. The club puts it toward your dues.");
    for (const never of ["$100.00 off", "Car wash", "$4,000.00"]) expect(forB).not.toContain(never);
    expect(forA + forB).not.toMatch(/donat|\bgift|deductible|your money/i);
  });

  it("says nothing of a balance outside payments by hand, which is kept, and credit used counts as an online payment does", async () => {
    await give(a, 20_000);
    await use(camp, a1);
    await db.insert(setting).values({ key: PLUGINS_ON_KEY, value: ["quickbooks"] }).onConflictDoUpdate({ target: setting.key, set: { value: ["quickbooks"] } });
    asParent(a.identity);
    const books = await pageOutcome(SeasonPage as Page);
    expect("html" in books && books.html).not.toContain("of fundraising credit");
    expect((await wordsFor(a, CAMP)).map(([state]) => state)[0]).toBe("done");
    expect(await balance(a)).toBe(5000);
    await accountingOff();
    expect(await myFundraisingCredit(a.identity.familyId)).toBe(5000);
    await setPaymentsByHand(false, op());
    expect(await renderPage(SeasonPage as Page)).not.toContain("undraising credit");
  });

  it("mails nobody when credit is given, used or returned", async () => {
    await give(a, 10_000);
    await use(camp, a1);
    expect(await db.select().from(pushSend)).toEqual([]);
    expect(await db.select().from(messageMail)).toEqual([]);
    expect(await db.select().from(auditLog).where(like(auditLog.action, "%mail%"))).toEqual([]);
  });
});
