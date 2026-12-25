import { describe, it, expect, beforeEach, vi } from "vitest";
import { asParent, asStaff, pageOutcome, renderPage, revalidatedPaths } from "../helpers/signed-in";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, requirement, requirementProgress, seasonStep } from "@/lib/db/schema";
import { loadMySeason } from "@/lib/seasons/my-season";
import { loadFamilyProgress, loadProgressOverview, loadRequirementProgress, markPaid, unmarkPaid } from "@/lib/seasons/staff-progress";
import { addRequirement, setRequirementOwed } from "@/lib/seasons/setup";
import { currentRosterTag } from "@/lib/seasons/roster-lock";
import { clubToday } from "@/lib/settings/club";
import { NOT_TRACKED_WORDS, paymentTracking, paymentsByHand, setPaymentsByHand } from "@/lib/settings/payments";
import { markManyPaidAction, markPaidAction, unmarkPaidAction } from "@/app/staff/(app)/seasons/paid-actions";
import { saveHowFamiliesPayAction, turnOnAccountingAction } from "@/app/staff/(app)/settings/integrations/actions";
import IntegrationsPage from "@/app/staff/(app)/settings/integrations/page";
import { accountingOn as accountingOnNow } from "@/plugins";
import { myOffers } from "@/plugins/quickbooks/buyouts/my-buyouts";
import Home from "@/app/(parent)/page";
import VolunteerPage from "@/app/(parent)/volunteer/page";
import PayInsteadPage from "@/app/(parent)/volunteer/pay-instead/[requirementId]/[choice]/page";
import { accountingOff, resetDb, seedStaff } from "../helpers/db";
import { seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { BAND_CAMP } from "../helpers/season";
import { familyRecord } from "../helpers/volunteer";
import { staffWith } from "../helpers/roster-writes";

/**
 * Payments by hand (stage 5's slice P5b, docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 2a),
 * and the seasons and volunteering slots of slice P5. With no accounting system on, the Admin chooses "Track payments by
 * hand" (the default) or "Don't track payments". By hand, staff mark a family or student paid in a Drawer, one at a time
 * or many through the table's selection, each audited in its own transaction, and undo it; parents read "Paid" or what
 * is owed, never the note. Not tracked, a payment requirement counts toward nothing and parents don't see it. With
 * QuickBooks on, its books meet payments, marks made by hand still count, and no mark can be made. A paid buy-out still
 * counts toward volunteering while QuickBooks is off, and none is offered.
 */
vi.setConfig({ testTimeout: 60_000 });

let a: SeededParent, b: SeededParent;
let campId: string, tag: string;
const op = (staff: { id: string; email: string }) => ({ actor: { door: "staff" as const, id: staff.id, label: staff.email }, ip: "203.0.113.9", permission: "Season.Progress.ReadWrite" });
let marker: Awaited<ReturnType<typeof staffWith>>;
const audits = async (action: string) => (await db.select().from(auditLog).orderBy(auditLog.id)).filter((x) => x.action === action);
const linesOf = async (who: SeededParent) => (await loadMySeason(who.identity))!.steps.flatMap((s) => s.family);
const lineOf = async (who: SeededParent, title: string) => (await linesOf(who)).find((l) => l.title === title);
const mark = (amount = "40", paidOn = "2026-09-01", note = "") => ({ amount, paidOn, note });

beforeEach(async () => {
  await resetDb();
  ({ a, b } = await seedTwoFamilies());
  marker = await staffWith("treasurer@club.org", ["Season.Progress.ReadWrite", "Season.Steps.ReadWrite"]);
  [{ id: campId }] = (await db.select({ id: requirement.id }).from(requirement).where(eq(requirement.title, BAND_CAMP))) as [{ id: string }];
  // The seeded marks are taken off, so each test marks for itself.
  await db.delete(requirementProgress).where(eq(requirementProgress.requirementId, campId));
  await db.update(requirement).set({ required: true }).where(eq(requirement.id, campId));
  tag = await currentRosterTag();
});

describe("the payments choice", () => {
  it("is by hand until an Admin chooses, and each change is audited once, with before and after", async () => {
    await accountingOff();
    expect(await paymentsByHand()).toBe(true);
    expect((await paymentTracking()).kind).toBe("byHand");
    await setPaymentsByHand(false, op(marker));
    expect((await paymentTracking()).kind).toBe("none");
    expect((await setPaymentsByHand(false, op(marker))).changed).toBe(false);
    const rows = await audits("settings.payments.save");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ before: null, after: { byHand: false } });
  });

  it("reads as the books while an accounting system is on, whatever is stored", async () => {
    await setPaymentsByHand(false, op(marker));
    expect((await paymentTracking()).kind).toBe("books");
  });

  const how = (tracking: string) => ({ tracking, service: "none", fee: "", ticked: false });
  it("is saved by an Admin's press only while no accounting system is on, and only as one of the two words", async () => {
    const admin = await seedStaff({ email: "admin@club.org", admin: true });
    asStaff(admin);
    expect(await saveHowFamiliesPayAction(how("none"))).toMatchObject({ ok: false });
    await accountingOff();
    expect(await saveHowFamiliesPayAction(how("maybe"))).toMatchObject({ ok: false });
    expect(await saveHowFamiliesPayAction(how("none"))).toMatchObject({ ok: true });
    expect(await paymentsByHand()).toBe(false);
    expect((await audits("settings.payments.save")).at(-1)).toMatchObject({ actorId: admin.id, permission: "Settings.Integrations.ReadWrite" });
    expect(revalidatedPaths()).toContain("/");
  });
});

describe("turning an accounting system on", () => {
  it("draws QuickBooks Online on Integrations with no accounting system on, and an Admin's press turns it on, audited, and sends them to connect", async () => {
    const admin = await seedStaff({ email: "admin@club.org", admin: true });
    asStaff(admin);
    expect(await renderPage(IntegrationsPage)).not.toContain('data-turn-on="quickbooks"');
    await accountingOff();
    await setPaymentsByHand(false, op(marker));
    const page = await renderPage(IntegrationsPage);
    expect(page).toContain('data-turn-on="quickbooks"');
    expect(page).toContain("Shows each family its invoices with a Pay button. You connect it next.");
    expect(page).toContain("Turn on QuickBooks Online");
    expect(page.indexOf("Turn on QuickBooks Online")).toBeLessThan(page.indexOf("Track payments by hand"));
    expect(await turnOnAccountingAction("xero")).toMatchObject({ ok: false });
    expect(await turnOnAccountingAction("quickbooks")).toEqual({ ok: true, message: "QuickBooks Online is on. Connect it next.", next: "/staff/settings/quickbooks/setup" });
    expect((await accountingOnNow())?.key).toBe("quickbooks");
    // Under the Integrations page's own permission (slice P8), not QuickBooks'.
    expect(await audits("plugins.accounting.on")).toEqual([expect.objectContaining({ actorId: admin.id, permission: "Settings.Integrations.ReadWrite", before: { on: [] }, after: { on: ["quickbooks"] } })]);
    // The payments choice is kept for when it is off again, and a second press changes nothing.
    expect(await paymentsByHand()).toBe(false);
    expect(await turnOnAccountingAction("quickbooks")).toMatchObject({ ok: false, errors: ["QuickBooks Online is on already."] });
    expect(await audits("plugins.accounting.on")).toHaveLength(1);
  });

  it("is refused to staff who aren't Admins", async () => {
    await accountingOff();
    asStaff(marker);
    await expect(turnOnAccountingAction("quickbooks")).rejects.toThrow();
    expect(await accountingOnNow()).toBeNull();
  });
});

describe("tracking payments by hand", () => {
  beforeEach(async () => { await accountingOff(); });

  it("reads what is owed until marked, then Paid, and a mark counts toward its step; the note reaches no parent", async () => {
    await setRequirementOwed(campId, "150", op(marker));
    expect(await lineOf(a, BAND_CAMP)).toMatchObject({ state: "todo", words: "$150.00 owed", required: true });
    await setRequirementOwed(campId, "", op(marker));
    expect((await lineOf(a, BAND_CAMP))?.words).toBe("Not paid yet");

    const family = String(await familyRecord(a.spec.family.qboId));
    expect(await markPaid(campId, tag, family, mark("120.50", "2026-09-01", "Check 101 at practice"), op(marker))).toEqual({ ok: true });
    expect(await lineOf(a, BAND_CAMP)).toMatchObject({ state: "done", words: "Paid" });
    // B's own still owes, and A's mark is nowhere in B's season, nor its note in A's own.
    expect((await lineOf(b, BAND_CAMP))?.state).toBe("todo");
    expect(JSON.stringify(await loadMySeason(a.identity))).not.toContain("Check 101");
    expect(JSON.stringify(await loadMySeason(b.identity))).not.toContain("Check 101");

    const [row] = await db.select().from(requirementProgress).where(eq(requirementProgress.requirementId, campId));
    expect(row).toMatchObject({ paidCents: 12050, paidOn: "2026-09-01", paidNote: "Check 101 at practice", metBy: marker.id });
    const [audit] = await audits("season.payment.marked");
    expect(audit).toMatchObject({ permission: "Season.Progress.ReadWrite", targetType: "requirement_progress", targetId: `${campId}:${family}`,
      after: { paid: true, amountCents: 12050, paidOn: "2026-09-01", note: "Check 101 at practice" } });

    // Staff read the mark with its note.
    const progress = await loadRequirementProgress(campId, "none");
    expect(progress!.payments).toBe("byHand");
    expect(progress!.rows.find((r) => String(r.id) === family)!.paid).toMatchObject({ cents: 12050, on: "2026-09-01", note: "Check 101 at practice", by: marker.name });
  });

  it("closes its step once marked, and Home lists it as owed until then", async () => {
    await setRequirementOwed(campId, "150", op(marker));
    // In the step A is on (Sign-up), so Home's To do lists it.
    const [signUp] = await db.select({ id: seasonStep.id }).from(seasonStep).where(eq(seasonStep.name, "Sign-up"));
    await db.update(requirement).set({ stepId: signUp!.id }).where(eq(requirement.id, campId));
    const wrapUp = async () => (await loadMySeason(a.identity))!.steps.find((s) => s.family.some((l) => l.title === BAND_CAMP))!;
    expect((await wrapUp()).done).toBe(false);
    asParent(a.identity);
    expect(await renderPage(Home)).toContain("$150.00 owed");
    await markPaid(campId, tag, String(await familyRecord(a.spec.family.qboId)), mark(), op(marker));
    expect((await wrapUp()).family.find((l) => l.title === BAND_CAMP)!.state).toBe("done");
  });

  it("refuses an id the requirement isn't asked of, one already marked, a date to come, an amount that isn't one, and another kind", async () => {
    const family = String(await familyRecord(a.spec.family.qboId));
    expect(await markPaid(campId, tag, "00000000-0000-4000-8000-000000000000", mark(), op(marker))).toMatchObject({ ok: false });
    expect(await markPaid(campId, tag, family, mark("0"), op(marker))).toMatchObject({ ok: false });
    expect(await markPaid(campId, tag, family, mark("twelve"), op(marker))).toMatchObject({ ok: false });
    expect(await markPaid(campId, tag, family, mark("40", "2999-01-01"), op(marker))).toMatchObject({ ok: false });
    expect(await markPaid(campId, tag, family, mark("40", "2026-02-30"), op(marker))).toMatchObject({ ok: false });
    expect(await markPaid(campId, tag, family, mark("40", await clubToday(), "x".repeat(501)), op(marker))).toMatchObject({ ok: false });
    const [handbook] = await db.select({ id: requirement.id }).from(requirement).where(eq(requirement.title, "Handbook read"));
    expect(await markPaid(handbook!.id, tag, family, mark(), op(marker))).toMatchObject({ ok: false });
    expect(await markPaid(campId, tag, family, mark(), op(marker))).toEqual({ ok: true });
    expect(await markPaid(campId, tag, family, mark(), op(marker))).toMatchObject({ ok: false, errors: [expect.stringContaining("already marked paid")] });
    expect(await audits("season.payment.marked")).toHaveLength(1);
  });

  it("undoes a mark behind its press, audited with what it held, and the family owes again", async () => {
    const family = String(await familyRecord(a.spec.family.qboId));
    await markPaid(campId, tag, family, mark("40", "2026-09-01", "Cash"), op(marker));
    expect(await unmarkPaid(campId, tag, family, op(marker))).toEqual({ ok: true, changed: true });
    expect((await lineOf(a, BAND_CAMP))?.state).toBe("todo");
    expect(await db.select().from(requirementProgress).where(eq(requirementProgress.requirementId, campId))).toEqual([]);
    const [audit] = await audits("season.payment.unmarked");
    expect(audit).toMatchObject({ before: { paid: true, amountCents: 4000, paidOn: "2026-09-01", note: "Cash" }, after: { paid: false } });
    expect(await unmarkPaid(campId, tag, family, op(marker))).toEqual({ ok: true, changed: false });
  });

  it("marks many at once through the selection, each row on its own, skipping one already marked and an id from elsewhere", async () => {
    asStaff(marker);
    const famA = String(await familyRecord(a.spec.family.qboId)), famB = String(await familyRecord(b.spec.family.qboId));
    await markPaid(campId, tag, famA, mark(), op(marker));
    const stranger = "00000000-0000-4000-8000-000000000001";
    const r = await markManyPaidAction(campId, tag, [famA, famB, stranger], mark("40", "2026-09-03", "Car wash"));
    if (!r.ok) expect.fail(JSON.stringify(r));
    expect(r.rows.map((x) => [x.id, x.outcome])).toEqual([[famA, "skipped"], [famB, "done"], [stranger, "skipped"]]);
    expect((await lineOf(b, BAND_CAMP))?.words).toBe("Paid");
    expect(await audits("season.payment.marked")).toHaveLength(2);
    // What isn't from the page changes nothing.
    expect(await markManyPaidAction(campId, tag, ["not an id"], mark())).toMatchObject({ ok: false });
    expect(await markPaidAction(campId, tag, famB, { creditCents: 0, paidCents: 0, closes: null }, { amount: "1", paidOn: "2026-09-01", note: "", extra: "x" } as never)).toMatchObject({ ok: false });
    expect(await unmarkPaidAction(campId, tag, famB)).toMatchObject({ ok: true });
  });
});

describe("not tracking payments", () => {
  beforeEach(async () => { await accountingOff(); await setPaymentsByHand(false, op(marker)); });

  it("hides payment requirements from parents, counts them toward no step, and lets none be added", async () => {
    expect(await lineOf(a, BAND_CAMP)).toBeUndefined();
    expect((await linesOf(a)).some((l) => l.kind === "payment")).toBe(false);
    const family = await familyRecord(a.spec.family.qboId);
    const staff = await loadFamilyProgress(family, await seasonOf(), "none");
    const line = staff!.steps.flatMap((s) => s.family).find((l) => l.title === BAND_CAMP);
    expect(line).toMatchObject({ required: false, words: NOT_TRACKED_WORDS });
    const progress = await loadRequirementProgress(campId, "none");
    expect(progress!.payments).toBe("none");
    const overview = await loadProgressOverview(await seasonOf());
    expect(overview!.steps.flatMap((s) => s.requirements).find((r) => r.id === campId)!.notTracked).toBe(true);
    expect(await markPaid(campId, tag, String(family), mark(), op(marker))).toMatchObject({ ok: false });
    const [step] = await db.select({ stepId: requirement.stepId }).from(requirement).where(eq(requirement.id, campId));
    expect(await addRequirement(step!.stepId, { kind: "payment", appliesTo: "family", title: "Dues", required: true, amount: null, amountUnit: null, dueOn: null }, op(marker)))
      .toMatchObject({ ok: false });
  });
});

describe("with QuickBooks on", () => {
  it("meets payments by the books, keeps marks made by hand counting, and makes no new mark", async () => {
    const family = String(await familyRecord(a.spec.family.qboId));
    // No product chosen: the books hold nothing for it.
    expect((await lineOf(a, BAND_CAMP))?.words).toBe("No invoice yet");
    expect(await markPaid(campId, tag, family, mark(), op(marker))).toMatchObject({ ok: false });
    await db.insert(requirementProgress).values({ requirementId: campId, familyId: family as never, metAt: new Date(), metBy: marker.id, paidCents: 4000, paidOn: "2026-09-01" });
    expect(await lineOf(a, BAND_CAMP)).toMatchObject({ state: "done", words: "Paid" });
    // A mark made while it was off is the club's to take back.
    expect(await unmarkPaid(campId, tag, family, op(marker))).toEqual({ ok: true, changed: true });
  });
});

describe("buy-outs while QuickBooks is off", () => {
  it("offers none, shows no unpaid buy-out, and still counts a paid one", async () => {
    expect((await myOffers(a.identity)).length).toBeGreaterThan(0);
    await accountingOff();
    expect(await myOffers(a.identity)).toEqual([]);
    expect(await myOffers(b.identity)).toEqual([]);
    const volunteerLines = async (who: SeededParent) => (await loadMySeason(who.identity))!.steps.flatMap((s) => s.family).filter((l) => l.kind === "volunteer");
    // A's invoiced buy-out, not paid, reads by credit again; B's paid one still meets its requirement.
    expect((await volunteerLines(a)).find((l) => l.requirementId === a.buyout!.requirementId)).toMatchObject({ state: "todo" });
    expect((await volunteerLines(a)).map((l) => l.words)).not.toContain("Buy-out invoiced");
    expect((await volunteerLines(b)).find((l) => l.requirementId === b.buyout!.requirementId)).toMatchObject({ state: "done", words: "Paid instead" });
    // No page sends a parent to Payments, which isn't there: the Volunteer page offers nothing, and a buy-out's own page answers 404.
    for (const who of [a, b]) {
      asParent(who.identity);
      const volunteer = await pageOutcome(VolunteerPage, {});
      if (!("html" in volunteer)) expect.fail("/volunteer must render with QuickBooks off");
      expect(volunteer.html).not.toContain('href="/payments"');
      expect(volunteer.html).not.toContain("Pay instead of volunteering");
      expect(await pageOutcome(PayInsteadPage, { params: { requirementId: who.buyout!.requirementId, choice: who.buyout!.key } })).toEqual({ notFound: true });
    }
  });
});

async function seasonOf(): Promise<string> {
  const [r] = await db.select({ stepId: requirement.stepId }).from(requirement).where(eq(requirement.id, campId));
  const [s] = await db.select({ seasonId: seasonStep.seasonId }).from(seasonStep).where(eq(seasonStep.id, r!.stepId));
  return s!.seasonId;
}
