import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, like, sql } from "drizzle-orm";

// A payment service for tests (tests/helpers/dues.ts), handed to the core from outside, as tests/integration/dues.test.ts does.
const held = vi.hoisted(() => ({ dues: null as null | import("../helpers/dues").TestDues }));
vi.mock("@/plugins/index", async (original) => {
  const real = await original<typeof import("@/plugins/index")>();
  return { ...real, duesProvider: async () => (await import("../helpers/dues")).testDuesProvider(held.dues),
    installedPlugin: (key: string) => (held.dues && key === held.dues.plugin.key ? held.dues.plugin : real.installedPlugin(key)) };
});
// Runs once, right after what was paid is read, so a test can land a payment in that gap.
const between = vi.hoisted(() => ({ beforePaid: null as null | (() => Promise<unknown>) }));
vi.mock("@/lib/dues/standings", async (original) => {
  const real = await original<typeof import("@/lib/dues/standings")>();
  return { ...real, paidOnline: async (...args: Parameters<typeof real.paidOnline>) => {
    const go = between.beforePaid;
    between.beforePaid = null;
    await go?.();
    return real.paidOnline(...args);
  } };
});

import { asParent, asStaff, pageOutcome, renderPage, signedOut, type Page } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, clubGroup, clubGroupMember, duesPayment, duesPaymentLine, family, fundraisingUse, requirement, requirementCover, requirementProgress, role, roleAssignment, roleRule, student } from "@/lib/db/schema";
import { applyDues } from "@/lib/dues/apply";
import { duesToLookAt } from "@/lib/dues/looks";
import { duesOwed, duesStamp } from "@/lib/dues/my-dues";
import { runDuesJob } from "@/lib/dues/job";
import { duesPage, duesToLookAtCount } from "@/lib/dues/staff";
import type { AppStudentId } from "@/lib/families/ids";
import { AccessDenied } from "@/lib/guards";
import { loadMySeason } from "@/lib/seasons/my-season";
import { currentRosterTag } from "@/lib/seasons/roster-lock";
import { setRequirementOwed } from "@/lib/seasons/setup";
import { loadRequirementProgress } from "@/lib/seasons/staff-progress";
import { setPaymentsByHand } from "@/lib/settings/payments";
import { startDuesAction } from "@/app/(parent)/season/pay/actions";
import Home from "@/app/(parent)/page";
import PaymentPage from "@/app/(parent)/season/pay/[paymentId]/page";
import PayPage from "@/app/(parent)/season/pay/page";
import SeasonPage from "@/app/(parent)/season/page";
import StaffHome from "@/app/staff/(app)/page";
import DuesPaymentsPage from "@/app/staff/(app)/payments/page";
import { chooseRefundAction, keepTheExtraAction } from "@/app/staff/(app)/payments/actions";
import { GET as download } from "@/app/staff/(app)/payments/download/route";
import { markManyPaidAction, markPaidAction, unmarkPaidAction } from "@/app/staff/(app)/seasons/paid-actions";
import ProgressPage from "@/app/staff/(app)/seasons/progress/[requirementId]/page";
import { permissionsLeftOut } from "@/app/staff/(app)/settings/roles/left-out";
import { menuIn } from "../helpers/menu";
import { resetDb, seedStaff, untilALockIsAwaited } from "../helpers/db";
import { duesOnTestService, makeTestDues, seedDuesPayment, TEST_DUES } from "../helpers/dues";
import { seedCredit, seedFundraiser, seedUse } from "../helpers/fundraising";
import { askGroups } from "../helpers/groups";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedSeason, type SeededSeason } from "../helpers/season";

/**
 * Dues payments for staff, slice D4 (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 3;
 * docs/agents/dues.md): the list and its download, what needs a person and how it is settled, Mark paid beside a payment
 * open online, and the progress page. Parents read as before.
 */
vi.setConfig({ testTimeout: 30_000 });

const CAMP = "Band camp fee", FEE = "Family membership";
const PAYING_NOW = "This family is paying on Test Pay right now. Try again in a few minutes.";
let a: SeededParent, b: SeededParent, admin: Awaited<ReturnType<typeof seedStaff>>, season: SeededSeason, camp: string, fee: string, a1: AppStudentId, a2: AppStudentId, tag: string;
const op = () => ({ actor: { door: "staff" as const, id: admin.id, label: admin.email }, ip: null, permission: "Season.Steps.ReadWrite" });
const audits = (action: string) => db.select().from(auditLog).where(like(auditLog.action, action)).orderBy(asc(auditLog.id));
const payment = async (id: string) => (await db.select().from(duesPayment).where(eq(duesPayment.id, id)))[0]!;
const linesOf = (id: string) => db.select().from(duesPaymentLine).where(eq(duesPaymentLine.paymentId, id)).orderBy(asc(duesPaymentLine.position));
const errorsOf = (r: { ok: boolean; errors?: string[] }) => { if (r.ok) throw new Error("it went through"); return r.errors!.join(" "); };
const studentsOf = async (p: SeededParent) => (await db.select({ id: student.id }).from(student).where(eq(student.familyId, p.identity.familyId)).orderBy(asc(student.name))).map((s) => s.id as AppStudentId);
const rowOf = async (id: unknown, requirementId = camp) => (await loadRequirementProgress(requirementId, "all"))!.rows.find((r) => String(r.id) === String(id))!;
const wordsFor = async (p: SeededParent, title: string) => (await loadMySeason(p.identity))!.steps.flatMap((s) => [s.family, ...s.students.map((x) => x.lines)].flat()).filter((l) => l.title === title).map((l) => l.words);
const marks = () => db.select().from(requirementProgress).where(eq(requirementProgress.requirementId, camp));
const look = async () => (await duesPage(null))!.needsALook;
const said = (takenCents: number, refundedCents = 0) => ({ state: "paid" as const, takenCents, refundedCents });
type L = { requirementId: string; studentId?: AppStudentId; title: string; forName?: string; cents: number };
const campLine = (cents: number, studentId = a1, forName = "Aurelio"): L => ({ requirementId: camp, studentId, title: CAMP, forName, cents });
const feeLine = (cents: number): L => ({ requirementId: fee, title: FEE, cents });
const pay = (lines: L[], o: Partial<Parameters<typeof seedDuesPayment>[0]> = {}) => seedDuesPayment({ familyId: a.identity.familyId, startedBy: a.identity.parentId, providerRef: `ref-${lines[0]!.cents}-${lines.length}-${o.state ?? "paid"}`, payUrl: "https://pay.example/secret-page", lines, ...o });
const markInput = (amount: string) => ({ amount, paidOn: "2026-09-12", note: "" });
/** Mark paid for a student, with what the page shows now unless a test says it showed something else. */
async function mark(id: AppStudentId, amount = "150", shown: { creditCents?: number; paidCents?: number; closes?: string | null } = {}) {
  const row = await rowOf(id);
  return markPaidAction(camp, tag, String(id), { creditCents: row.credit.reduce((n, c) => n + c.cents, 0), paidCents: (row.online?.paid ?? []).reduce((n, p) => n + p.cents - p.refundedCents, 0), closes: row.online?.underWay?.id ?? null, ...shown }, markInput(amount));
}
const handMark = (paidCents: number | null, studentId = a1) => db.insert(requirementProgress).values({ requirementId: camp, studentId, metAt: new Date(), metBy: admin.id, paidCents, paidOn: paidCents === null ? null : "2026-09-10" });
async function asReader(...permissions: string[]) {
  const key = `reader-${crypto.randomUUID().slice(0, 8)}`, s = await seedStaff({ email: `${key}@club.example` });
  const [r] = await db.insert(role).values({ key, name: key }).returning();
  await db.insert(roleRule).values(permissions.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  asStaff(s);
}
const textOf = (html: string) => html.replaceAll("<!-- -->", "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'");
const get = (query = "") => download(new Request(`http://localhost/staff/payments/download${query}`));

beforeEach(async () => {
  await resetDb();
  signedOut();
  between.beforePaid = null;
  held.dues = makeTestDues();
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  admin = await seedStaff({ email: "treasurer@club.example", admin: true });
  season = await seedSeason({ name: "Fall 2026", steps: [{ name: "Fees", requirements: [
    { title: CAMP, kind: "payment", appliesTo: "student", owedCents: 15_000 },
    { title: FEE, kind: "payment", appliesTo: "family", owedCents: 9000 },
    { title: "Raffle money", kind: "payment", appliesTo: "family" },
  ] }] });
  camp = season.requirementIds[CAMP]!; fee = season.requirementIds[FEE]!;
  await duesOnTestService();
  [a1, a2] = await studentsOf(a) as [AppStudentId, AppStudentId];
  tag = (await currentRosterTag())!;
  asStaff(admin);
});

describe("Dues payments", () => {
  it("is there while a service is chosen or any payment exists, and Not found otherwise, with its permissions off the checklist", async () => {
    expect(await renderPage(DuesPaymentsPage as Page)).toContain("No payments yet.");
    await resetDb();
    asStaff(admin = await seedStaff({ email: "treasurer@club.example", admin: true }));
    expect(await pageOutcome(DuesPaymentsPage as Page)).toEqual({ notFound: true });
    expect([...(await permissionsLeftOut())]).toEqual(expect.arrayContaining(["Finance.Dues.Read", "Finance.Dues.ReadWrite"]));
    await duesOnTestService();
    expect([...(await permissionsLeftOut())]).not.toContain("Finance.Dues.Read");
  });

  it("lists one season's payments, the newest first, each audited read; no fee column without a fee, and never the service's page or reference", async () => {
    await pay([campLine(5000)], { createdAt: new Date("2026-09-01") });
    await pay([feeLine(9000)], { state: "closed" });
    await pay([campLine(6000, a2, "Azalea")], { state: "clearing" });
    const html = await renderPage(DuesPaymentsPage as Page);
    for (const words of ["Band camp fee, for Aurelio", "Family membership", "Paid on Test Pay", "Not finished", "Bank payment on its way", "Fall 2026", "Download payments"]) expect(html).toContain(words);
    for (const words of ["Needs a look", ">Fee<", "secret-page", "ref-"]) expect(html).not.toContain(words);
    expect(await audits("dues.payments.read")).toMatchObject([{ permission: "Finance.Dues.Read", actorId: admin.id, after: { season: "Fall 2026", payments: 3, needALook: 0 } }]);
    // An older season is behind its own address.
    const next = await seedSeason({ name: "Spring 2027", current: false, steps: [{ name: "Fees", requirements: [{ title: "Trip fee", kind: "payment", appliesTo: "family", owedCents: 5000 }] }] });
    const now = (await duesPage(null))!;
    expect([now.season!.name, now.payments.length, now.others, (await duesPage(next.seasonId))!.payments.length]).toEqual(["Fall 2026", 3, [], 0]);
    expect((await duesPage(next.seasonId))!.others.map((s) => s.name)).toEqual(["Fall 2026"]);
    for (const bad of ["x", "00000000-0000-4000-8000-000000000000"]) expect(await pageOutcome(DuesPaymentsPage as Page, { searchParams: { season: bad } })).toEqual({ notFound: true });
  });

  it("shows a fee once a payment has one, and links the family only for someone who may open its progress", async () => {
    const id = await pay([campLine(5000)]);
    await db.update(duesPayment).set({ feeCents: 400, totalCents: 5400, takenCents: 5400 }).where(eq(duesPayment.id, id));
    const html = await renderPage(DuesPaymentsPage as Page);
    expect(html).toContain("$4.00");
    expect(html).toContain(`/staff/seasons/progress/family/${String(a.identity.familyId)}`);
    await asReader("Finance.Dues.Read");
    expect(await renderPage(DuesPaymentsPage as Page)).not.toContain("/staff/seasons/progress/family/");
    asStaff(admin);
    await db.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId));
    expect(await renderPage(DuesPaymentsPage as Page)).not.toContain("/staff/seasons/progress/family/");
  });

  it("downloads what the page shows, once the session and the permission are checked, with a formula made text", async () => {
    await pay([{ ...campLine(5000), title: "=HYPERLINK(1)" }, feeLine(4000)]);
    signedOut();
    expect((await get()).headers.get("location")).toContain("/staff/sign-in");
    await asReader("Season.Progress.Read");
    expect((await get()).headers.get("location")).toContain("/refused");
    expect(await audits("dues.payments.read")).toEqual([]);
    asStaff(admin);
    const r = await get(), text = await r.text();
    expect([r.status, r.headers.get("cache-control"), r.headers.get("content-disposition")]).toEqual([200, "no-store", expect.stringMatching(/^attachment; filename="dues-payments-\d{4}-\d\d-\d\d\.csv"$/)]);
    const [header, line, end] = text.slice(text.charCodeAt(0) === 0xfeff ? 1 : 0).split("\r\n");
    expect(header).toBe('"Date","Family","For","Dues","Fee","Total","Refunded","Extra","Paid on","State"');
    expect(line).toContain(`"'=HYPERLINK(1), for Aurelio; Family membership","90.00","0.00","90.00","0.00","0.00","Test Pay","Paid on Test Pay"`);
    expect(end).toBe("");
    expect(text).not.toMatch(/secret-page|ref-/);
    expect(await audits("dues.payments.read")).toMatchObject([{ after: { payments: 1, downloaded: true } }]);
    for (const bad of ["?season=x", "?season=00000000-0000-4000-8000-000000000000"]) expect((await get(bad)).status).toBe(404);
  });
});

describe("Needs a look", () => {
  it("finds what was marked by hand and then paid online, less what the line owed, and nothing on a line with no amount", async () => {
    await handMark(10_000);
    const id = await pay([campLine(6000)]);
    await pay([{ requirementId: season.requirementIds["Raffle money"]!, title: "Raffle money", cents: 7000 }]);
    const [row, ...more] = await look();
    expect([row!.id, row!.needs, row!.extraCents, more.length]).toEqual([id, "extra", 1000, 0]);
    const html = await renderPage(DuesPaymentsPage as Page);
    for (const words of ["Needs a look", "Paid more than was owed", "Keep the extra", "was marked paid by hand", "for the $150.00 owed.", "$10.00 is extra: refund it on Test Pay, or keep it."]) expect(html.replaceAll("<!-- -->", "")).toContain(words);
    expect(html.indexOf("Needs a look")).toBeLessThan(html.indexOf("Dues payments, the newest first"));
  });

  it("a mark with no amount covers the line, so all that was paid online is extra", async () => {
    await handMark(null);
    await pay([campLine(6000)]);
    expect((await look())[0]).toMatchObject({ extraCents: 6000 });
  });

  it("an amount lowered after a payment: credit goes back first, and only what is still over is extra", async () => {
    await pay([campLine(10_000)]);
    const sale = await seedFundraiser({ name: "Car wash", raisedCents: 400_000, by: admin.id });
    await seedCredit({ fundraiserId: sale, familyId: a.identity.familyId, cents: 5000, by: admin.id });
    await seedUse({ familyId: a.identity.familyId, requirementId: camp, studentId: a1, cents: 5000, by: admin.id });
    expect(await look()).toEqual([]);
    expect(await setRequirementOwed(camp, "80", op())).toMatchObject({ ok: true });
    expect((await db.select().from(fundraisingUse)).filter((u) => u.state === "used")).toEqual([]);
    expect((await look())[0]).toMatchObject({ extraCents: 2000 });
  });

  it("money that came in after a waiver is extra; a line paid in part and then waived isn't", async () => {
    await db.insert(requirementProgress).values([{ requirementId: camp, studentId: a1, waivedAt: new Date(Date.now() - 60_000), waivedReason: "Scholarship secret" }, { requirementId: camp, studentId: a2, waivedAt: new Date(Date.now() + 60_000), waivedReason: "x" }]);
    const after = await pay([campLine(6000)]);
    await pay([campLine(5000, a2, "Azalea")]);
    expect((await look()).map((r) => [r.id, r.extraCents])).toEqual([[after, 6000]]);
    expect(await renderPage(DuesPaymentsPage as Page)).not.toContain("Scholarship secret");
    // One the worker began to read before the waiver, and wrote after it, came in after it.
    const [b1] = await studentsOf(b), slow = await pay([campLine(3000, b1!, "B")], { state: "open", familyId: b.identity.familyId, startedBy: b.identity.parentId }), began = new Date(Date.now() - 60_000);
    await db.insert(requirementProgress).values({ requirementId: camp, studentId: b1!, waivedAt: new Date(Date.now() - 30_000), waivedReason: "x" });
    await applyDues(slow, said(3000), began);
    expect((await look()).map((r) => r.id).sort()).toEqual([after, slow].sort());
  });

  it("is on the newest of several payments of a line, and on an older one only for what is more than the newest took", async () => {
    await handMark(15_000);
    const old = await pay([campLine(4000)]), recent = await pay([campLine(5000)], { providerRef: "ref-new" });
    await db.update(duesPayment).set({ paidAt: new Date(Date.now() - 86_400_000) }).where(eq(duesPayment.id, old));
    await db.update(requirementProgress).set({ paidCents: 11_000 }).where(eq(requirementProgress.requirementId, camp));
    expect((await look()).map((r) => [r.id, r.extraCents])).toEqual([[recent, 5000]]);
    await db.update(requirementProgress).set({ paidCents: 15_000 }).where(eq(requirementProgress.requirementId, camp));
    expect((await look()).map((r) => [r.id, r.extraCents])).toEqual([[recent, 5000], [old, 4000]]);
    expect(await renderPage(DuesPaymentsPage as Page)).toContain("$90.00 was paid online in all");
  });

  it("Keep the extra settles it once, changes nothing a family reads, and it comes back only when the extra grows", async () => {
    await handMark(10_000);
    const id = await pay([campLine(6000)]), before = await wordsFor(a, CAMP), stamp = (await look())[0]!.stamp;
    const both = await Promise.all([keepTheExtraAction(id, stamp), keepTheExtraAction(id, stamp)]);
    expect(both.filter((r) => r.ok)).toEqual([{ ok: true, message: "Kept: $10.00 extra." }]);
    expect(errorsOf(both.find((r) => !r.ok)!)).toContain("Something changed since you opened this page");
    expect([await look(), await duesToLookAtCount(), await wordsFor(a, CAMP)]).toEqual([[], 0, before]);
    expect(await payment(id)).toMatchObject({ settledBy: admin.id });
    expect(await audits("dues.payment.settled")).toMatchObject([{ actorId: admin.id, permission: "Finance.Dues.ReadWrite", targetId: id, after: { what: "extra_kept", cents: 1000 } }]);
    await db.update(requirementProgress).set({ paidCents: 12_000 }).where(eq(requirementProgress.requirementId, camp));
    expect((await look())[0]).toMatchObject({ extraCents: 2000 });
    const grown = await renderPage(DuesPaymentsPage as Page);
    for (const words of ["$10.00 extra was kept before, and $20.00 more is extra: refund it"]) expect(grown).toContain(words);
    expect(await keepTheExtraAction(id, (await look())[0]!.stamp)).toMatchObject({ ok: true });
    expect((await linesOf(id))[0]!.keptCents).toBe(3000);
    // Refunded after it was kept: nothing is extra, and nothing is kept that isn't there.
    await applyDues(id, said(6000, 5000), new Date());
    expect(await look()).toEqual([]);
  });

  it("a row leaves by itself once the refund is read, and the stamp of what stood before is refused", async () => {
    await handMark(10_000);
    const id = await pay([campLine(6000)]), stamp = (await look())[0]!.stamp;
    await applyDues(id, said(6000, 1000), new Date());
    expect(await look()).toEqual([]);
    expect(errorsOf(await keepTheExtraAction(id, stamp))).toContain("Something changed");
    expect((await linesOf(id))[0]).toMatchObject({ refundedCents: 1000, keptCents: 0 });
  });

  it("a part refund of several lines asks what it was for: the amounts add up, none over its line, and the line is owed again", async () => {
    const id = await pay([campLine(15_000), feeLine(9000)]), [c, f] = await linesOf(id);
    await applyDues(id, said(24_000, 10_000), new Date());
    expect(await rowOf(a1)).toMatchObject({ state: "done" });
    const [row] = await look();
    expect(row).toMatchObject({ needs: "refund", offCents: 10_000 });
    expect((await renderPage(DuesPaymentsPage as Page)).replaceAll("<!-- -->", "")).toContain("Test Pay says $100.00 of $240.00 was refunded.");
    const choose = (camps: string, fees: string, stamp = row!.stamp) => chooseRefundAction(id, stamp, [{ line: c!.id, amount: camps }, { line: f!.id, amount: fees }]);
    expect(errorsOf(await choose("50", "40"))).toBe("These come to $90.00. They need to add up to $100.00.");
    expect(errorsOf(await choose("5", "95"))).toBe("Family membership: $90.00 was paid on it. Enter that or less.");
    expect(errorsOf(await choose("ten", "90"))).toContain("Enter an amount in dollars and cents");
    for (const bad of [null, [], [{ line: c!.id, amount: "100" }, { line: c!.id, amount: "0" }], [{ line: "x", amount: "1" }]]) expect(await chooseRefundAction(id, row!.stamp, bad)).toMatchObject({ ok: false });
    expect(errorsOf(await chooseRefundAction(id, row!.stamp, [{ line: c!.id, amount: "100" }]))).toContain("Something changed");
    expect((await linesOf(id)).map((l) => l.refundedCents)).toEqual([0, 0]);
    expect(await choose("$100.00", "")).toEqual({ ok: true, message: "Saved what the refund was for." });
    expect([await look(), (await rowOf(a1)).words, (await wordsFor(a, CAMP))[0]]).toEqual([[], "$50.00 of $150.00 paid", "$100.00 left of $150.00"]);
    expect(await audits("dues.payment.settled")).toMatchObject([{ after: { what: "refund_split", lines: [{ refundedCents: 10_000 }, { refundedCents: 0 }] } }]);
    // A wrong choice is made again from the payment's row, and more refunded later asks again.
    const again = (await duesPage(null))!.payments[0]!;
    expect(again).toMatchObject({ splits: true, needs: null });
    expect(await renderPage(DuesPaymentsPage as Page)).toContain("Change what it was for");
    expect(await choose("20", "80", again.stamp)).toMatchObject({ ok: true });
    await applyDues(id, said(24_000, 12_000), new Date());
    expect((await look())[0]).toMatchObject({ needs: "refund", offCents: 12_000 });
  });

  it("what was paid over the dues goes back first, off no line, and one row says the refund first beside an extra", async () => {
    await handMark(15_000);
    const id = await pay([campLine(5000), feeLine(9000)]);
    await db.update(duesPayment).set({ feeCents: 400, totalCents: 14_400, takenCents: 14_400 }).where(eq(duesPayment.id, id));
    await applyDues(id, said(14_400, 400), new Date());
    expect((await look())[0]).toMatchObject({ needs: "extra", offCents: 0, extraCents: 5000 });
    await applyDues(id, said(14_400, 5400), new Date());
    const rows = await look();
    expect(rows).toMatchObject([{ needs: "refund", offCents: 5000 }]);
    const html = await renderPage(DuesPaymentsPage as Page, { searchParams: { refund: id } });
    expect(html).toMatch(/value="50\.00"/);
    const [c, f] = await linesOf(id);
    expect(await chooseRefundAction(id, rows[0]!.stamp, [{ line: c!.id, amount: "50" }, { line: f!.id, amount: "" }])).toMatchObject({ ok: true });
    expect(await look()).toEqual([]);
  });

  it("a short payment is listed with what came in, has no button, and closes once its refund is read", async () => {
    const id = await pay([campLine(15_000)], { state: "open" });
    await applyDues(id, said(5000), new Date());
    expect((await look())[0]).toMatchObject({ needs: "short", takenCents: 5000 });
    const html = (await renderPage(DuesPaymentsPage as Page)).replaceAll("<!-- -->", "");
    expect(html).toContain("Only $50.00 of $150.00 came in on Test Pay, so nothing is marked paid.");
    expect(html).not.toContain("Keep the extra");
    expect(errorsOf(await mark(a1))).toBe("Only $50.00 of $150.00 came in on Test Pay. Refund it there first, then mark this paid.");
    expect(await marks()).toEqual([]);
    await applyDues(id, said(5000, 5000), new Date());
    expect([await look(), (await payment(id)).state]).toEqual([[], "refunded"]);
    expect(await mark(a1)).toMatchObject({ ok: true });
  });

  it("works out no extra with payments not tracked, while a part refund can still be placed", async () => {
    await handMark(15_000);
    await pay([campLine(6000)]);
    const id = await pay([campLine(5000, a2, "Azalea"), feeLine(9000)]);
    await applyDues(id, said(14_000, 1000), new Date());
    await setPaymentsByHand(false, op());
    expect((await look()).map((r) => [r.id, r.needs])).toEqual([[id, "refund"]]);
  });

  it("someone who may only read sees it without the buttons, is refused by the presses, and the staff home counts for them alone", async () => {
    await handMark(10_000);
    const id = await pay([campLine(6000)]), stamp = (await look())[0]!.stamp;
    await asReader("Finance.Dues.Read");
    const html = await renderPage(DuesPaymentsPage as Page);
    expect(html).toContain("Only staff who may settle dues payments");
    expect(html).not.toContain("Keep the extra");
    await expect(keepTheExtraAction(id, stamp)).rejects.toBeInstanceOf(AccessDenied);
    await expect(chooseRefundAction(id, stamp, [])).rejects.toBeInstanceOf(AccessDenied);
    const home = await renderPage(StaffHome as Page);
    expect(home).toContain("1 dues payment needs a look");
    expect(home).not.toContain(CAMP);
    await asReader("Season.Progress.Read");
    expect(await renderPage(StaffHome as Page)).not.toContain("needs a look");
    expect(await pageOutcome(DuesPaymentsPage as Page)).toEqual({ redirect: "/refused" });
    expect(await linesOf(id)).toMatchObject([{ keptCents: 0 }]);
  });

  it("an unknown payment, or arguments no page sends, change nothing", async () => {
    await handMark(10_000);
    await pay([campLine(6000)]);
    const stamp = (await look())[0]!.stamp, unknown = "00000000-0000-4000-8000-000000000000";
    expect(errorsOf(await keepTheExtraAction(unknown, stamp))).toContain("Something changed");
    expect(await chooseRefundAction(unknown, stamp, [{ line: unknown, amount: "1" }])).toMatchObject({ ok: false });
    for (const [id, s] of [["x", stamp], [unknown, ""], [unknown, 7], [null, stamp]]) expect(await keepTheExtraAction(id, s)).toMatchObject({ ok: false });
    expect([await audits("dues.payment.settled"), (await duesToLookAt()).length]).toEqual([[], 1]);
  });

  it("the worker goes on reading a payment over 60 days old while it needs a look, so a late refund clears it", async () => {
    await handMark(10_000);
    const id = await pay([campLine(6000)]), quiet = await pay([feeLine(9000)]);
    await db.update(duesPayment).set({ paidAt: new Date(Date.now() - 70 * 86_400_000) });
    held.dues!.states.set((await payment(id)).providerRef!, said(6000, 1000));
    await runDuesJob(new Date());
    expect(held.dues!.asked).toEqual([(await payment(id)).providerRef]);
    expect([await look(), (await payment(quiet)).refundedCents]).toEqual([[], 0]);
  });
});

describe("Mark paid and a payment open online", () => {
  it("asks no service anything for a line with no payment on it", async () => {
    expect(await mark(a1)).toMatchObject({ ok: true });
    expect([held.dues!.cancelled, held.dues!.asked]).toEqual([[], []]);
  });

  it("closes the open payment at the service first, then marks the line, audited as the staff member's for Mark paid", async () => {
    const id = await pay([campLine(6000)], { state: "open" }), { providerRef } = await payment(id);
    held.dues!.cancels.set(providerRef!, true);
    expect((await renderPage(ProgressPage as Page, { params: { requirementId: camp } })).replaceAll("<!-- -->", "")).toContain("The family sees it as paid at once, and their open payment on Test Pay closes.");
    expect(await mark(a1)).toMatchObject({ ok: true });
    expect([held.dues!.cancelled, (await payment(id)).state, (await marks()).length]).toEqual([[providerRef], "closed", 1]);
    const rows = await audits("dues.payment.closed");
    expect(rows).toMatchObject([{ door: "staff", actorId: admin.id, permission: "Season.Progress.ReadWrite", after: { why: "marked_paid" } }]);
    expect(rows[0]!.id).toBeLessThan((await audits("season.payment.marked"))[0]!.id);
  });

  it("closes nothing for a press that would be refused anyway", async () => {
    const id = await pay([campLine(6000)], { state: "open" });
    held.dues!.cancels.set((await payment(id)).providerRef!, true);
    expect(await mark(a1, "abc")).toMatchObject({ ok: false });
    expect(await mark(a1, "150", { creditCents: 100 })).toMatchObject({ ok: false });
    expect([held.dues!.cancelled, (await payment(id)).state]).toEqual([[], "open"]);
  });

  it("is refused when the service can't close it, and when it turns out to be paid the line changed", async () => {
    const id = await pay([campLine(6000)], { state: "open" }), ref = (await payment(id)).providerRef!;
    expect(errorsOf(await mark(a1))).toBe(PAYING_NOW);
    expect(held.dues!.asked).toEqual([ref]);
    held.dues!.states.set(ref, said(6000));
    expect(errorsOf(await mark(a1))).toContain("What was paid online for");
    expect([(await payment(id)).state, await marks()]).toEqual(["paid", []]);
    expect((await rowOf(a1)).leftCents).toBe(9000);
    expect(await mark(a1, "90")).toMatchObject({ ok: true });
    expect(await look()).toEqual([]);
  });

  it("closes a payment for other lines too only when the page said so", async () => {
    const id = await pay([campLine(6000), feeLine(9000)], { state: "open" });
    held.dues!.cancels.set((await payment(id)).providerRef!, true);
    expect(errorsOf(await mark(a1, "150", { closes: null }))).toContain("Reload the page to see what would close.");
    expect((await payment(id)).state).toBe("open");
    expect((await renderPage(ProgressPage as Page, { params: { requirementId: camp } })).replaceAll("<!-- -->", "")).toContain("It was also for Family membership, which they can pay again.");
    expect(await mark(a1)).toMatchObject({ ok: true });
    expect((await linesOf(id)).map((l) => l.underway)).toEqual([false, false]);
  });

  it("waits for a bank payment on its way, and isn't offered beside it", async () => {
    const id = await pay([campLine(6000)], { state: "clearing" });
    expect(errorsOf(await mark(a1))).toBe("A bank payment for this is on its way. Wait until it is in.");
    expect([held.dues!.cancelled, (await payment(id)).state]).toEqual([[], "clearing"]);
    const html = await renderPage(ProgressPage as Page, { params: { requirementId: camp } });
    expect(html).toContain("Bank payment on its way");
    expect(html).not.toContain(`mark=${String(a1)}`);
    expect(html).toContain(`mark=${String(a2)}`);
  });

  it("starts at what is left, and is neither offered nor taken with nothing left", async () => {
    await pay([campLine(6000)]);
    await pay([campLine(15_000, a2, "Azalea")], { providerRef: "ref-full" });
    const html = await renderPage(ProgressPage as Page, { params: { requirementId: camp }, searchParams: { mark: String(a1) } });
    expect(html).toContain('value="90.00"');
    expect(html).not.toContain(`mark=${String(a2)}`);
    expect(errorsOf(await mark(a2))).toContain("Nothing is left to pay for");
  });

  it("says it is another family's payment when the student has moved since", async () => {
    await pay([campLine(6000)], { state: "open" });
    await db.update(student).set({ familyId: b.identity.familyId }).where(eq(student.id, a1));
    expect(await renderPage(ProgressPage as Page, { params: { requirementId: camp } })).toContain("The family sees it as paid at once, and another family&#x27;s open payment on Test Pay closes.");
  });

  it("for many leaves out lines paid or being paid online, and the page says so", async () => {
    await pay([campLine(6000)], { state: "open" });
    await pay([campLine(5000, a2, "Azalea")]);
    const [b1] = await studentsOf(b);
    expect(await renderPage(ProgressPage as Page, { params: { requirementId: camp } })).toContain("Any already marked paid, or with an online payment, are left out.");
    const r = await markManyPaidAction(camp, tag, [String(a1), String(a2), String(b1)], markInput("150"));
    expect(JSON.stringify(r)).toContain("has an online payment on this. Mark it paid on its own.");
    expect((await marks()).map((m) => String(m.studentId))).toEqual([String(b1)]);
    expect(held.dues!.cancelled).toEqual([]);
  });

  it("a payment that starts between the close and the mark is seen, and the line isn't marked", async () => {
    const id = await pay([campLine(6000)], { state: "open" }), ref = (await payment(id)).providerRef!;
    const provider = held.dues!.plugin.slots["dues.payments"]!, cancel = provider.cancel;
    provider.cancel = async (r) => {
      provider.cancel = cancel;
      // The family cancels and starts again while the service is asked.
      await applyDues(id, { state: "expired" }, new Date());
      await pay([campLine(7000)], { state: "open", providerRef: "ref-second" });
      return r === ref;
    };
    expect(errorsOf(await mark(a1))).toBe(PAYING_NOW);
    expect(await marks()).toEqual([]);
  });

  it("beside a payment coming in, both ways around: it lands first and the mark is refused; or in the gap between the reads, it is still seen", async () => {
    const id = await pay([campLine(6000)], { state: "open" });
    held.dues!.cancels.set((await payment(id)).providerRef!, true);
    // It lands after the mark read that it is under way, and before what is paid is read.
    between.beforePaid = () => applyDues(id, said(6000), new Date());
    const shown = { creditCents: 0, paidCents: 0, closes: id };
    expect(errorsOf(await markPaidAction(camp, tag, String(a1), shown, markInput("150")))).toContain("changed since you opened this page");
    expect(held.dues!.cancelled).toEqual([]);
    expect([(await payment(id)).state, await marks()]).toEqual(["paid", []]);
    // The service's word holds the payment while the mark closes it: the close waits, and then finds it paid.
    const other = await pay([campLine(6000, a2, "Azalea")], { state: "open", providerRef: "ref-other" });
    held.dues!.cancels.set("ref-other", true);
    let marking: ReturnType<typeof mark> | undefined;
    await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from dues_payment where id = ${other} for update`);
      marking = mark(a2);
      await untilALockIsAwaited();
      await tx.update(duesPayment).set({ state: "paid", takenCents: 6000, paidAt: new Date() }).where(eq(duesPayment.id, other));
      await tx.update(duesPaymentLine).set({ underway: false }).where(eq(duesPaymentLine.paymentId, other));
    });
    expect(errorsOf(await marking!)).toContain("What was paid online for");
    expect(await marks()).toEqual([]);
  });

  it("a family that starts to pay while the line is being marked waits for the mark, and is refused", async () => {
    const owed = (await duesOwed(a.identity.familyId))!, line = owed.find((l) => l.title === CAMP && l.studentId === a1)!, stamp = duesStamp(TEST_DUES, owed);
    let starting: ReturnType<typeof startDuesAction> | undefined;
    between.beforePaid = async () => {
      asParent(a.identity);
      starting = startDuesAction([{ key: line.key, amount: "150" }], stamp);
      await untilALockIsAwaited();
    };
    expect(await markPaidAction(camp, tag, String(a1), { creditCents: 0, paidCents: 0, closes: null }, markInput("150"))).toMatchObject({ ok: true });
    expect(await starting!).toMatchObject({ ok: false });
    expect(await db.select().from(duesPayment)).toEqual([]);
  });
});

describe("the progress page and what parents read", () => {
  it("says what was paid on which service, a line for each payment, with no Undo for them; a hand mark keeps its own", async () => {
    await pay([campLine(6000)]);
    const words = async () => (await renderPage(ProgressPage as Page, { params: { requirementId: camp } })).replaceAll("<!-- -->", "");
    expect(await words()).toContain("$60.00 of $150.00 paid");
    await pay([campLine(9000)], { providerRef: "ref-rest" });
    await asReader("Season.Progress.Read", "Season.Progress.ReadWrite");
    const html = await words();
    for (const w of ["Paid $60.00 on Test Pay, ", "Paid $90.00 on Test Pay, "]) expect(html).toContain(w);
    expect(menuIn(html)).not.toContain("Undo this payment");
    asStaff(admin);
    await handMark(15_000);
    expect(menuIn(await words())).toContain("Undo this payment");
    expect(await unmarkPaidAction(camp, tag, String(a1))).toMatchObject({ ok: true });
    expect((await rowOf(a1)).words).toBe("Paid");
  });

  it("keeps credit's words first, with the online payment under them", async () => {
    const sale = await seedFundraiser({ name: "Car wash", raisedCents: 400_000, by: admin.id });
    await seedCredit({ fundraiserId: sale, familyId: a.identity.familyId, cents: 5000, by: admin.id });
    await seedUse({ familyId: a.identity.familyId, requirementId: camp, studentId: a1, cents: 5000, by: admin.id });
    await pay([campLine(6000)]);
    const row = await rowOf(a1);
    expect([row.words, row.online!.paid.map((p) => p.cents)]).toEqual(["$50.00 fundraising credit, $40.00 left", [6000]]);
  });

  /** The page's No longer asked section as text; empty when it isn't there. */
  const noLongerAsked = async () => textOf((await renderPage(ProgressPage as Page, { params: { requirementId: camp } })).split('id="left-h"')[1] ?? "");
  const goneFrom = {
    "made inactive": () => db.update(student).set({ active: false }).where(eq(student.id, a1)),
    "taken off the chosen list": async () => {
      await db.update(requirement).set({ covers: "chosen" }).where(eq(requirement.id, camp));
      await db.insert(requirementCover).values({ requirementId: camp, studentId: a2 });
    },
    "out of the group it is asked of": async () => {
      const [g] = await db.insert(clubGroup).values({ name: "Drumline" }).returning({ id: clubGroup.id });
      await db.insert(clubGroupMember).values({ groupId: g!.id, studentId: a2 });
      await askGroups(camp, [g!.id]);
    },
  };
  it.each(Object.entries(goneFrom))("No longer asked says what was paid online for a student %s", async (_how, leave) => {
    await pay([campLine(6000)]);
    await pay([campLine(2500)], { providerRef: "ref-second" });
    expect(await noLongerAsked()).toBe("");
    await leave();
    const text = await noLongerAsked();
    expect(text).toContain("Marks, waivers and online payments recorded for");
    expect(text).toContain("families don't see them on their Season page.");
    expect(text).toContain("recorded for someone this payment is no longer asked of.");
    for (const paid of ["Paid $60.00 on Test Pay, ", "Paid $25.00 on Test Pay, "]) expect(text.split("Aurelio")[1]).toContain(paid);
    expect(text).not.toContain("What you can do");
  });

  it("No longer asked shows credit and an online payment on one row, with what was given back", async () => {
    const sale = await seedFundraiser({ name: "Car wash", raisedCents: 400_000, by: admin.id });
    await seedCredit({ fundraiserId: sale, familyId: a.identity.familyId, cents: 5000, by: admin.id });
    await seedUse({ familyId: a.identity.familyId, requirementId: camp, studentId: a1, cents: 5000, by: admin.id });
    await goneFrom["made inactive"]();
    expect(await noLongerAsked()).toContain("Marks, waivers and fundraising credit recorded for");
    const id = await pay([campLine(6000), feeLine(9000)]);
    await db.update(duesPaymentLine).set({ refundedCents: 1000 }).where(and(eq(duesPaymentLine.paymentId, id), eq(duesPaymentLine.requirementId, camp)));
    const text = await noLongerAsked();
    expect(text).toContain("Marks, waivers, fundraising credit and online payments recorded for");
    expect(text).toMatch(/\$50\.00 fundraising credit Paid \$60\.00 on Test Pay, .*, \$10\.00 refunded/);
    expect((await loadRequirementProgress(camp, "all"))!.left).toHaveLength(1);
  });

  it("No longer asked is as it was with no money kept online: a payment under way, closed or given back lists nobody", async () => {
    await goneFrom["made inactive"]();
    for (const state of ["open", "closed", "refunded"] as const) await pay([campLine(6000)], { state, providerRef: `ref-${state}` });
    const id = await pay([campLine(3000), feeLine(9000)]);
    await db.update(duesPaymentLine).set({ refundedCents: 3000 }).where(and(eq(duesPaymentLine.paymentId, id), eq(duesPaymentLine.requirementId, camp)));
    expect(await noLongerAsked()).toBe("");
    await handMark(15_000);
    const text = await noLongerAsked();
    expect(text).toContain("Marks and waivers recorded for someone who has left the roster, or whom the chosen list no longer names. They are kept, and families don't see them.");
    expect(text).toContain("Undo this payment");
  });

  it("Home, Season and Pay your dues read as before, and say nothing of what staff kept or looked at", async () => {
    const id = await pay([campLine(6000)]);
    await pay([campLine(15_000, a2, "Azalea")], { providerRef: "ref-full" });
    await handMark(15_000, a2);
    expect(await wordsFor(a, CAMP)).toEqual(["$90.00 left of $150.00", "Paid"]);
    asParent(a.identity);
    const read = async () => Promise.all([renderPage(Home), renderPage(SeasonPage), renderPage(PayPage), renderPage(PaymentPage as Page, { params: { paymentId: id } })]);
    const before = await read();
    expect(before[1]).toContain("$90.00 left of $150.00");
    expect(before[2]).toContain("$90.00 left");
    asStaff(admin);
    for (const row of await look()) expect(await keepTheExtraAction(row.id, row.stamp)).toMatchObject({ ok: true });
    asParent(a.identity);
    expect(await read()).toEqual(before);
    expect(before.join()).not.toMatch(/extra|a look|of \$150\.00 paid/);
  });
});
