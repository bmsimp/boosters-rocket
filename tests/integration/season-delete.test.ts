import { describe, it, expect, beforeEach, vi } from "vitest";
import { asStaff, pageOutcome, renderPage, revalidatedPaths } from "../helpers/signed-in";
import { randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import {
  auditLog, buyout, clubGroup, clubGroupMember, formSignature, formVersion, requirement, requirementAnswer, requirementCover, requirementCoverGroup, requirementProgress, role, roleAssignment, roleRule, season, seasonStep, signatureConsent, signatureRequest, signedFormEvidence, signedFormFile,
  volunteerCredit, volunteerShift, volunteerShiftRequirement, volunteerSignup,
} from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { RECORDS_LOCK } from "@/lib/families/records-lock";
import { setRosterSource } from "@/plugins/quickbooks/books/source";
import SeasonsPage from "@/app/staff/(app)/seasons/page";
import SeasonSetupPage from "@/app/staff/(app)/seasons/[id]/page";
import { createSeasonAction, deleteSeasonAction, removeRequirementAction, removeStepAction } from "@/app/staff/(app)/seasons/actions";
import { resetDb, seedStaff } from "../helpers/db";
import { addToCache, fam, seedShape, stu } from "../helpers/roster-cache";
import { seedSeason, type SeededSeason } from "../helpers/season";
import { subjectColumns } from "../helpers/app-records";
import { seedCheckIn, seedEvent, seedOutsideCredit, seedSignup } from "../helpers/volunteer";
import { seedBuyout } from "../helpers/buyouts";
import { seedClubGroup } from "../helpers/calendar";
import { askGroups } from "../helpers/groups";
import { formSetting, saveWords, seedConsent, seedEvidence, seedPortalForm, seedPortalSigned, seedRequest } from "../helpers/forms";

/**
 * Delete this season (issue #335): only for a season nothing is recorded in. Each kind of record refuses it and leaves
 * everything as it was; what goes with it, and the audit row that keeps it; and writes at the same moment.
 */
type Staff = Awaited<ReturnType<typeof seedStaff>>;
const NO_SUCH = "5b0e7f0a-3c1d-4a52-9f0e-3a1b2c3d4e5f", PERSON = "00000000-0000-4000-8000-00000000c0de";
const textOf = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'");
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const withRole = async (email: string, patterns: string[]): Promise<Staff> => {
  const s = await seedStaff({ email, name: email });
  const [r] = await db.insert(role).values({ key: email, name: email }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
};
/** Everything a delete could touch, to prove a refusal changed nothing. */
const everything = async () => JSON.stringify([
  await db.select().from(season).orderBy(asc(season.id)), await db.select().from(seasonStep).orderBy(asc(seasonStep.id)), await db.select().from(requirement).orderBy(asc(requirement.id)),
  await db.select().from(requirementCover), await db.select().from(requirementCoverGroup), await db.select().from(requirementProgress), await db.select().from(requirementAnswer), await db.select().from(signatureRequest).orderBy(asc(signatureRequest.id)), await db.select().from(signatureConsent),
  await db.select().from(signedFormEvidence), await db.select().from(formVersion).orderBy(asc(formVersion.id)), await db.select().from(formSignature), await db.select({ id: signedFormFile.id }).from(signedFormFile), await db.select().from(volunteerShiftRequirement), await db.select().from(volunteerSignup),
  await db.select().from(volunteerCredit), await db.select().from(buyout), await db.select().from(auditLog)]);

vi.setConfig({ testTimeout: 30_000 });
let setter: Staff;
beforeEach(async () => {
  await resetDb(); await db.transaction((tx) => setRosterSource(tx, "1111")); await seedShape();
  await addToCache([fam("10", "Rivera Family"), stu("12", "Leo Rivera", "10"), stu("13", "Maya Rivera", "10")]);
  setter = await withRole("setter@club.org", ["Season.Steps.*"]);
  asStaff(setter);
});

/** A season with a requirement of every kind, a chosen list and a shift linked, and nothing recorded. */
async function seedSpring(o: { current?: boolean } = {}): Promise<SeededSeason & { form: string; hours: string; fitting: string; dues: string; shiftId: string }> {
  const s = await seedSeason({ name: "Spring 2027", current: o.current ?? false, steps: [
    { name: "Join", startsOn: "2027-01-05", requirements: [{ title: "Fitting", appliesTo: "student", chosen: ["12"] }, { title: "Dues", appliesTo: "family", kind: "payment", owedCents: 15000 }] },
    { name: "Help" },
  ] });
  const make = async (values: Partial<typeof requirement.$inferInsert> & { title: string; kind: "form" | "volunteer"; appliesTo: "family" | "student" }) =>
    (await db.insert(requirement).values({ stepId: s.stepIds.Help!, position: 0, ...values }).returning())[0]!.id;
  const form = await make({ title: "Medical release", kind: "form", appliesTo: "student", form: formSetting({ id: "envelope_t" }) });
  const hours = await make({ title: "Concessions", kind: "volunteer", appliesTo: "family", amount: 2, amountUnit: "shifts", position: 1 });
  const { shifts: [shift] } = await seedEvent({ shifts: [{ requirementIds: [hours] }] });
  return { ...s, form, hours, fitting: s.requirementIds.Fitting!, dues: s.requirementIds.Dues!, shiftId: shift!.id };
}
type Spring = Awaited<ReturnType<typeof seedSpring>>;
const place = (s: Spring, o: { cancelled?: boolean } = {}) => seedSignup({ shiftId: s.shiftId, familyQboId: "10", signedUpBy: PERSON, ...o });
const removeCredit = (id: string) => db.update(volunteerCredit).set({ removedAt: new Date(), removedReason: "Entered twice" }).where(eq(volunteerCredit.id, id));

describe("Delete this season", () => {
  it("deletes an empty season, and Seasons then says so", async () => {
    const s = await seedSeason({ name: "Mistake", current: false, steps: [] });
    expect(textOf(await renderPage(SeasonSetupPage, { params: { id: s.seasonId } }))).toContain("Nothing is recorded in this season yet, so it can be deleted. Delete this season");
    expect(await deleteSeasonAction(s.seasonId)).toEqual({ ok: true, message: "Mistake is deleted." });
    expect(await db.select().from(season)).toEqual([]);
    expect(revalidatedPaths()).toEqual([]); // the page it was pressed on is gone: the browser goes on to Seasons
    expect((await audits("season.delete"))[0]).toMatchObject({ targetType: "season", targetId: s.seasonId, actorId: setter.id, permission: "Season.Steps.ReadWrite", before: { name: "Mistake", steps: [] }, after: null });
    expect(textOf(await renderPage(SeasonsPage, { searchParams: { deleted: "1" } }))).toContain("The season is deleted.");
    expect(textOf(await renderPage(SeasonsPage))).not.toContain("is deleted");
  });

  it("takes a requirement asked of groups with it, keeps the groups, and the audit row names them and not who is in them", async () => {
    const s = await seedSpring(), brass = await seedClubGroup("Brass", ["12", "13"]);
    await askGroups(s.fitting, [brass]);
    expect(await deleteSeasonAction(s.seasonId)).toEqual({ ok: true, message: "Spring 2027 is deleted." });
    expect(await db.select().from(requirementCoverGroup)).toEqual([]);
    expect((await db.select().from(clubGroup)).map((g) => [g.id, g.active])).toEqual([[brass, true]]);
    expect(await db.select().from(clubGroupMember)).toHaveLength(2);
    const [row] = await audits("season.delete"), { steps } = row!.before as { steps: { requirements: { title: string; subjectIds: string[]; groupIds?: string[] }[] }[] };
    expect(steps.flatMap((x) => x.requirements).map((r) => [r.title, r.subjectIds, r.groupIds])).toContainEqual(["Fitting", [], [brass]]);
  });

  it("takes a form signed in the portal that nobody has signed, its words with it, and the audit row names the newest words", async () => {
    const s = await seedSpring(), rules = await seedPortalForm({ stepId: s.stepIds.Help!, title: "Band room rules", appliesTo: "student", words: ["Be kind."] });
    await saveWords(rules, ["Be kind.", "Put chairs away."]);
    await seedRequest({ requirementId: rules, familyQboId: "10", subjectQboId: "12" }); // on a parent's list, not opened
    const newest = (await db.select().from(formVersion).orderBy(asc(formVersion.n))).at(-1)!;
    expect(await deleteSeasonAction(s.seasonId)).toEqual({ ok: true, message: "Spring 2027 is deleted." });
    expect(await db.select().from(formVersion)).toEqual([]);
    const { steps } = (await audits("season.delete"))[0]!.before as { steps: { requirements: { title: string; formWords?: unknown }[] }[] };
    expect(steps.flatMap((x) => x.requirements).filter((r) => r.formWords !== undefined).map((r) => [r.title, r.formWords]))
      .toEqual([["Band room rules", { version: 2, versionId: newest.id, sha256: newest.sha256 }]]);
  });

  it("keeps a season with a form signed in the portal, started again since included", async () => {
    const s = await seedSpring(), rules = await seedPortalForm({ stepId: s.stepIds.Help!, title: "Band room rules", appliesTo: "student" });
    const { id } = await seedPortalSigned({ requirementId: rules, familyQboId: "10", subjectQboId: "12", subjectName: "Leo Rivera", guardian: { parentId: PERSON, name: "Ana Rivera", email: "ana@example.com" } });
    const refused = { ok: false, errors: ["Spring 2027 can't be deleted because it has forms made for families to sign on record. Keep it: parents don't see it."] };
    const before = await everything();
    expect(await deleteSeasonAction(s.seasonId)).toEqual(refused);
    expect(await everything()).toBe(before);
    // Started again: only the ended signature is left to hold it, with no consent or evidence beside it.
    await db.delete(signatureConsent); await db.delete(signedFormFile); await db.delete(signedFormEvidence);
    await db.update(formSignature).set({ endedAt: new Date() });
    await db.update(signatureRequest).set({ state: "not_opened", signedIn: null, signers: [], signersMode: null, allSignedAt: null, completedAt: null }).where(eq(signatureRequest.id, id));
    expect(await deleteSeasonAction(s.seasonId)).toEqual(refused);
    expect(await db.select().from(formSignature)).toHaveLength(1);
  });

  it("takes its steps, requirements, chosen lists, shift links and unopened forms with it, and the audit row keeps them", async () => {
    const s = await seedSpring();
    await seedRequest({ requirementId: s.form, familyQboId: "10", subjectQboId: "12" });
    const { studentId } = await subjectColumns("12", "student");
    // A place given up holds nothing, and stays on its shift.
    await place(s, { cancelled: true });
    expect(await deleteSeasonAction(s.seasonId)).toEqual({ ok: true, message: "Spring 2027 is deleted." });
    for (const t of [season, seasonStep, requirement, requirementCover, volunteerShiftRequirement, signatureRequest]) expect(await db.select().from(t)).toEqual([]);
    expect(await db.select().from(volunteerShift)).toHaveLength(1);
    expect(await db.select().from(volunteerSignup)).toHaveLength(1);
    const rows = await audits("season.delete");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.before).toMatchObject({ name: "Spring 2027", steps: [
      { name: "Join", startsOn: "2027-01-05", position: 0, requirements: [{ title: "Fitting", kind: "checklist", subjectIds: [String(studentId)], shiftIds: [] }, { title: "Dues", kind: "payment", owedCents: 15000 }] },
      { name: "Help", position: 1, requirements: [{ title: "Medical release", form: { templateId: "envelope_t" } }, { title: "Concessions", amount: 2, shiftIds: [s.shiftId] }] }] });
  });

  it("copies the season before it once a mistaken one is deleted", async () => {
    const at = (name: string, day: string) => db.update(season).set({ createdAt: new Date(day) }).where(eq(season.name, name));
    await seedSeason({ name: "Fall 2026", steps: [{ name: "Uniforms" }] }); await at("Fall 2026", "2026-08-01");
    const oops = await seedSeason({ name: "Oops", current: false, steps: [{ name: "Wrong" }] }); await at("Oops", "2026-09-01");
    expect(await deleteSeasonAction(oops.seasonId)).toMatchObject({ ok: true });
    const made = await createSeasonAction("Spring 2027", "last");
    expect((await db.select().from(seasonStep).where(eq(seasonStep.seasonId, made.seasonId!))).map((x) => x.name)).toEqual(["Uniforms"]);
  });

  /** A question added to a season, asked of each student; `answer` gives Leo's. */
  async function askSize(s: { stepIds: Record<string, string> }) {
    const question = { help: "They run small", choices: [{ id: randomUUID(), label: "Adult S" }, { id: randomUUID(), label: "Adult M" }] };
    const [r] = await db.insert(requirement).values({ stepId: s.stepIds.Join!, kind: "question", title: "Shirt size", appliesTo: "student", position: 9, question }).returning();
    return { id: r!.id, question, answer: async (tx: Pick<typeof db, "insert"> = db) => tx.insert(requirementAnswer).values({ requirementId: r!.id, ...(await subjectColumns("12", "student")), choiceId: question.choices[1]!.id, answeredByStaff: setter.id }) };
  }

  it("takes a question nobody answered with it, and the audit row keeps its choices", async () => {
    const s = await seedSpring(), size = await askSize(s);
    expect(await deleteSeasonAction(s.seasonId)).toEqual({ ok: true, message: "Spring 2027 is deleted." });
    const [row] = await audits("season.delete"), { steps } = row!.before as { steps: { requirements: { title: string; question?: unknown }[] }[] };
    expect(steps.flatMap((x) => x.requirements).filter((r) => r.question !== undefined)).toMatchObject([{ title: "Shirt size", question: size.question }]);
  });

  it("is refused for a question somebody answered, also once they are no longer asked, and waits for an answer on its way", async () => {
    const s = await seedSpring(), size = await askSize(s);
    const why = "Spring 2027 can't be deleted because it has answers to questions on record. Keep it: parents don't see it.";
    let press: ReturnType<typeof deleteSeasonAction> | undefined, answered = false;
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock_shared(${RECORDS_LOCK})`);
      await size.answer(tx);
      press = deleteSeasonAction(s.seasonId).finally(() => { answered = true; });
      await new Promise((r) => setTimeout(r, 400));
      expect(answered).toBe(false);
    });
    expect(await press).toEqual({ ok: false, errors: [why] });
    await db.update(requirement).set({ covers: "chosen" }).where(eq(requirement.id, size.id)); // the list names nobody now
    const before = await everything();
    expect(textOf(await renderPage(SeasonSetupPage, { params: { id: s.seasonId } }))).toContain(why);
    expect(await deleteSeasonAction(s.seasonId)).toEqual({ ok: false, errors: [why] });
    expect(await everything()).toBe(before);
  });

  const refusals: [string, string, (s: Spring) => Promise<unknown>][] = [
    ["a tick", "ticks", async (s) => db.insert(requirementProgress).values({ requirementId: s.fitting, ...(await subjectColumns("12", "student")), metAt: new Date() })],
    ["a waiver", "waivers", async (s) => db.insert(requirementProgress).values({ requirementId: s.fitting, ...(await subjectColumns("12", "student")), waivedAt: new Date(), waivedReason: "Has one" })],
    ["a payment mark", "payments marked paid", async (s) => db.insert(requirementProgress).values({ requirementId: s.dues, ...(await subjectColumns("10", "family")), metAt: new Date(), paidCents: 15000, paidOn: "2027-01-06" })],
    ["a form waiting to be signed", "forms made for families to sign", (s) => seedRequest({ requirementId: s.form, familyQboId: "10", subjectQboId: "12", state: "waiting" })],
    ["a form being made right now", "forms made for families to sign", async (s) => {
      const id = await seedRequest({ requirementId: s.form, familyQboId: "10", subjectQboId: "12" });
      await db.update(signatureRequest).set({ preparingAt: new Date() }).where(eq(signatureRequest.id, id));
    }],
    ["a form started again, which keeps who agreed to sign", "forms made for families to sign", async (s) =>
      seedConsent(await seedRequest({ requirementId: s.form, familyQboId: "10", subjectQboId: "12" }), { parentId: PERSON, name: "Ana Rivera", email: "ana@example.com" })],
    ["a signed form and its evidence", "forms made for families to sign", async (s) => {
      const id = await seedRequest({ requirementId: s.form, familyQboId: "10", subjectQboId: "12", state: "complete" });
      await seedConsent(id, { parentId: PERSON, name: "Ana Rivera", email: "ana@example.com" }); await seedEvidence(id);
    }],
    ["evidence whose request is gone", "forms made for families to sign", async (s) => {
      const id = await seedRequest({ requirementId: s.form, familyQboId: "10", subjectQboId: "12", state: "complete" });
      await seedEvidence(id); await db.delete(signatureRequest).where(eq(signatureRequest.id, id));
    }],
    ["a volunteer place", "volunteer places", (s) => place(s)],
    ["a check-in", "volunteer credit", async (s) => seedCheckIn({ signupId: (await place(s, { cancelled: true })).id, familyQboId: "10", by: PERSON })],
    ["a removed check-in", "removed volunteer credit", async (s) => removeCredit((await seedCheckIn({ signupId: (await place(s, { cancelled: true })).id, familyQboId: "10", by: PERSON })).id)],
    ["outside credit", "volunteer credit", (s) => seedOutsideCredit({ familyQboId: "10", requirementId: s.hours, shifts: 1 })],
    ["removed outside credit", "removed volunteer credit", async (s) => removeCredit((await seedOutsideCredit({ familyQboId: "10", requirementId: s.hours, shifts: 1 })).id)],
    ["a buy-out", "buy-outs", (s) => seedBuyout({ requirementId: s.hours, familyQboId: "10", chosenBy: PERSON })],
    ["a voided buy-out", "buy-outs", (s) => seedBuyout({ requirementId: s.hours, familyQboId: "10", chosenBy: PERSON, state: "voided" })],
  ];
  it.each(refusals)("is refused for %s, which the page says in place of the button, and nothing changes", async (_what, words, record) => {
    const s = await seedSpring();
    await record(s);
    const before = await everything(), why = `Spring 2027 can't be deleted because it has ${words} on record. Keep it: parents don't see it.`;
    const page = textOf(await renderPage(SeasonSetupPage, { params: { id: s.seasonId } }));
    expect(page).toContain(why);
    expect(page).not.toContain("Delete this season");
    expect(await deleteSeasonAction(s.seasonId)).toEqual({ ok: false, errors: [why] });
    expect(await everything()).toBe(before);
  });

  it("is refused for the current season, and names every kind of record it has", async () => {
    const s = await seedSpring({ current: true });
    const why = "Spring 2027 can't be deleted while it's the current season. Stop showing it to parents first.";
    expect(textOf(await renderPage(SeasonSetupPage, { params: { id: s.seasonId } }))).toContain(why);
    expect(await deleteSeasonAction(s.seasonId)).toEqual({ ok: false, errors: [why] });
    await db.insert(requirementProgress).values({ requirementId: s.fitting, ...(await subjectColumns("12", "student")), metAt: new Date(), waivedAt: new Date(), waivedReason: "Both" });
    await place(s);
    expect(await deleteSeasonAction(s.seasonId)).toEqual({ ok: false, errors: [
      "Spring 2027 can't be deleted because it has ticks, waivers and volunteer places on record. Keep it, and stop showing it to parents when it's over."] });
    expect(await db.select().from(season)).toHaveLength(1);
  });

  it("needs the set-up permission, and a season's id", async () => {
    const s = await seedSpring();
    for (const bad of ["x", null, 7, { id: s.seasonId }]) expect(await deleteSeasonAction(bad as never)).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect(await deleteSeasonAction(NO_SUCH)).toEqual({ ok: false, errors: ["That isn't there any more. Reload the page."] });
    asStaff(await withRole("reader@club.org", ["Season.*.Read", "Season.Progress.*"]));
    await expect(deleteSeasonAction(s.seasonId)).rejects.toBeInstanceOf(AccessDenied);
    expect(textOf(await renderPage(SeasonSetupPage, { params: { id: s.seasonId } }))).not.toContain("deleted");
    expect(await db.select().from(season)).toHaveLength(1);
    asStaff(setter); await deleteSeasonAction(s.seasonId);
    expect(await pageOutcome(SeasonSetupPage, { params: { id: s.seasonId } })).toEqual({ notFound: true });
  });
});

describe("a write at the same moment as the delete", () => {
  /** Holds `write` uncommitted while the delete is pressed, checks the delete waits, then commits and gives its answer. */
  async function pressedDuring(seasonId: string, write: (tx: Tx) => Promise<unknown>) {
    let release!: () => void, written!: () => void;
    const held = new Promise<void>((r) => { release = r; }), isWritten = new Promise<void>((r) => { written = r; });
    const other = db.transaction(async (tx) => { await write(tx); written(); await held; });
    await isWritten;
    let answered = false;
    const pressed = deleteSeasonAction(seasonId).finally(() => { answered = true; });
    await new Promise((r) => setTimeout(r, 400));
    const waited = !answered;
    release(); await other;
    return { waited, answer: await pressed };
  }
  const races: [string, string, (tx: Tx, s: Spring) => Promise<unknown>][] = [
    ["a tick saved", "ticks on record", async (tx, s) => {
      const who = await subjectColumns("12", "student");
      await tx.execute(sql`select pg_advisory_xact_lock(${RECORDS_LOCK})`);
      await tx.insert(requirementProgress).values({ requirementId: s.fitting, ...who, metAt: new Date() });
    }],
    ["a place taken", "volunteer places on record", async (tx, s) => {
      const { familyId } = await subjectColumns("10", "family");
      await tx.execute(sql`select pg_advisory_xact_lock_shared(${RECORDS_LOCK})`);
      await tx.insert(volunteerSignup).values({ shiftId: s.shiftId, familyId: familyId!, signedUpBy: PERSON, fillerKind: "guardian", fillerParentId: PERSON, fillerName: "Ana" });
    }],
    ["the season made current", "while it's the current season", (tx, s) => tx.update(season).set({ isCurrent: true }).where(eq(season.id, s.seasonId))],
    ["a form's document started", "forms made for families to sign on record", (tx) => tx.update(signatureRequest).set({ preparingAt: new Date() })],
  ];
  it.each(races)("%s is waited for, then refuses it", async (_what, words, write) => {
    const s = await seedSpring();
    await seedRequest({ requirementId: s.form, familyQboId: "10", subjectQboId: "12" });
    const { waited, answer } = await pressedDuring(s.seasonId, (tx) => write(tx, s));
    expect(waited).toBe(true);
    expect(answer).toEqual({ ok: false, errors: [expect.stringContaining(words)] });
    expect(await db.select().from(season)).toHaveLength(1);
    expect(await audits("season.delete")).toEqual([]);
  });
});

describe("removing a step or a requirement", () => {
  it("is refused for outside credit staff removed, whose record would go with it", async () => {
    const s = await seedSpring();
    await removeCredit((await seedOutsideCredit({ familyQboId: "10", requirementId: s.hours, shifts: 1 })).id);
    const kept = "can't be removed: it holds the record of volunteer credit that staff took away.";
    expect(await removeRequirementAction(s.hours)).toEqual({ ok: false, errors: [`Concessions ${kept} Make it optional so it no longer holds the step open, or keep it.`] });
    expect(await removeStepAction(s.stepIds.Help!)).toEqual({ ok: false, errors: [`Help ${kept} Keep the step; you can rename it.`] });
    expect(await db.select().from(volunteerCredit)).toHaveLength(1);
  });
});
