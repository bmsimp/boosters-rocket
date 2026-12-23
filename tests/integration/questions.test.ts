import { describe, it, expect, beforeEach } from "vitest";
import { asc, eq } from "drizzle-orm";
import { asParent, asStaff, renderPage, revalidatedPaths, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, requirement, requirementAnswer, requirementCover, requirementProgress, season, setting as settingRow, student } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { calendarDayIn } from "@/lib/settings/club";
import { currentRosterTag } from "@/lib/seasons/roster-lock";
import type { AnswerInput } from "@/lib/seasons/my-questions";
import { saveAnswersAction } from "@/app/(parent)/season/questions/actions";
import QuestionsPage from "@/app/(parent)/season/questions/page";
import HomePage from "@/app/(parent)/page";
import SeasonPage from "@/app/(parent)/season/page";
import RequirementPage from "@/app/staff/(app)/seasons/[id]/requirements/[requirementId]/page";
import RequirementProgressPage from "@/app/staff/(app)/seasons/progress/[requirementId]/page";
import { GET as downloadRoute } from "@/app/staff/(app)/seasons/progress/[requirementId]/download/route";
import FamilyProgressPage from "@/app/staff/(app)/seasons/progress/family/[familyId]/page";
import { addRequirementAction, answerForAction, createSeasonAction, removeRequirementAction, removeStepAction, updateRequirementAction } from "@/app/staff/(app)/seasons/actions";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedTwoFamilies } from "../helpers/parent";
import { staffWith } from "../helpers/roster-writes";
import { recordOfCustomer } from "../helpers/app-records";
import { seedClubGroup } from "../helpers/calendar";
import { askGroups, join, leave } from "../helpers/groups";
import { TWO_FAMILY_SEASON, seedSeason, type SeededSeason } from "../helpers/season";

/**
 * Questions for families (docs/superpowers/specs/2026-12-22-questions-for-families-design.md): a parent answers for the
 * session's family alone, until the due date; staff write questions, read every answer and answer for a family. Every
 * id a save sends is looked up again, and each write has its audit row.
 */
const BROWSER = { ok: false, errors: ["That didn't go through. Reload the page and try again."], saved: [] };
const STAFF_BROWSER = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const NO_SUCH = "5b0e7f0a-3c1d-4a52-9f0e-3a1b2c3d4e5f";
const AHEAD = "2099-08-06", PAST = "2020-08-06";
const SIZE = "Shirt size", RIDE = "Ride to the game", OLD = "Hat size";
const [AURELIO, AZALEA] = FAMILY_A.students, [BARNABY] = FAMILY_B.students;
const text = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<span class="t-label"[^>]*>[\s\S]*?<\/span>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'").replaceAll("&quot;", '"');
const answers = () => db.select().from(requirementAnswer).orderBy(asc(requirementAnswer.createdAt), asc(requirementAnswer.id));
const audits = async (action: string) => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action === action);
const S = async (qboId: string) => String(await recordOfCustomer(qboId, "student"));
const due = (id: string, dueOn: string | null) => db.update(requirement).set({ dueOn }).where(eq(requirement.id, id));
/** The answers this file's own season holds: seedTwoFamilies() leaves one of each family's in the other season. */
const ours = async (s: SeededSeason) => (await answers()).filter((a) => Object.values(s.requirementIds).includes(a.requirementId));

/** Two families, and a current season asking each student a shirt size and each family how they get to the game. */
async function asking(o: { sizeDue?: string | null } = {}) {
  const { a, b } = await seedTwoFamilies();
  await db.update(season).set({ isCurrent: false });
  const now = await seedSeason({ name: "Fall Questions", steps: [{ name: "Band camp", requirements: [
    { title: SIZE, kind: "question", appliesTo: "student", choices: ["Youth M", "Adult S", "Adult M"], help: "They run small", dueOn: o.sizeDue === undefined ? AHEAD : o.sizeDue ?? undefined },
    { title: RIDE, kind: "question", appliesTo: "family", required: false, choices: ["The bus", "We will drive"] },
  ] }] });
  const size = (label: string) => now.choiceIds[SIZE]![label]!, ride = (label: string) => now.choiceIds[RIDE]![label]!;
  const pick = (requirementId: string, studentId: string | null, choiceId: string, seen: string | null = null): AnswerInput => ({ requirementId, studentId, choiceId, seen });
  return { a, b, now, sizeId: now.requirementIds[SIZE]!, rideId: now.requirementIds[RIDE]!, size, ride, pick };
}
const home = () => renderPage(HomePage);
const progress = (requirementId: string, sp: Record<string, string> = {}) => renderPage(RequirementProgressPage, { params: { requirementId }, searchParams: sp });

beforeEach(async () => { await resetDb(); });

describe("a parent answers", () => {
  it("some now and the rest later: the answer stands, each save is audited, and Home, Season and Questions say so", async () => {
    const { a, now, sizeId, rideId, size, ride, pick } = await asking();
    const [aurelio, azalea] = [await S(AURELIO!.qboId), await S(AZALEA!.qboId)];
    asParent(a.identity);
    const before = await renderPage(QuestionsPage);
    expect(text(before)).toContain("You can change an answer until its due date.");
    expect(text(before)).toContain("They run small. Due 2099-08-06");
    expect(before).toMatch(/href="\/"[^>]*>.*?Back to Home/);
    const h = await home();
    expect(h).toContain('href="/season/questions"');
    expect(text(h)).toContain(`Answer : ${SIZE}, ${AURELIO!.name}`);
    expect(text(h)).toContain("Not answered yet");
    expect(text(await renderPage(SeasonPage))).toContain("Answer the club's questions");

    expect(await saveAnswersAction([pick(sizeId, aurelio, size("Adult M"))])).toEqual({ ok: true, message: "Saved. You have 2 questions left.", saved: [`${sizeId}|${aurelio}`] });
    expect(revalidatedPaths()).toEqual(["/season/questions", "/season", "/calendar", "/"]);
    expect(await saveAnswersAction([pick(sizeId, aurelio, size("Adult M"), size("Adult M")), pick(sizeId, azalea, size("Youth M")), pick(rideId, null, ride("The bus"))]))
      .toEqual({ ok: true, message: "Saved.", saved: [`${sizeId}|${azalea}`, `${rideId}|family`] });
    // Still open, each control says what stands.
    expect(text(await renderPage(QuestionsPage))).toContain("Due 2099-08-06 . You chose Adult M.");
    const stored = await ours(now);
    expect(stored).toHaveLength(3);
    for (const row of stored) expect(row).toMatchObject({ answeredByParent: a.identity.parentId, answeredByStaff: null });
    expect(stored.find((r) => r.requirementId === rideId)).toMatchObject({ familyId: a.identity.familyId, studentId: null, choiceId: ride("The bus") });
    const log = await audits("season.answer.save");
    expect(log).toHaveLength(3);
    expect(log[0]).toMatchObject({ door: "parent", actorId: a.identity.parentId, targetType: "requirement_answer", targetId: `${sizeId}:${aurelio}`, before: { choiceId: null }, after: { choiceId: size("Adult M"), familyId: String(a.identity.familyId), studentId: aurelio } });

    expect(text(await renderPage(SeasonPage))).toContain(`${SIZE} Done`);
    expect(text(await renderPage(SeasonPage))).toContain("See your answers to the club's questions"); // nothing left to answer
    // Changed again, by either guardian, while it is open.
    expect(await saveAnswersAction([pick(sizeId, aurelio, size("Adult S"), size("Adult M"))])).toMatchObject({ ok: true });
    expect((await ours(now)).find((r) => String(r.studentId) === aurelio)!.choiceId).toBe(size("Adult S"));
  });

  it("nothing chosen is said so, and what isn't from the page is refused", async () => {
    const { a, now, sizeId, size, pick } = await asking();
    const aurelio = await S(AURELIO!.qboId), good = pick(sizeId, aurelio, size("Adult M"));
    asParent(a.identity);
    expect(await saveAnswersAction([])).toEqual({ ok: false, errors: ["Choose an answer first."], saved: [] });
    const bad: unknown[] = [null, "x", {}, [null], [{ ...good, choiceId: "x" }], [{ ...good, seen: 1 }], [{ ...good, studentId: undefined }], [good, good], Array(501).fill(good)];
    for (const v of bad) expect(await saveAnswersAction(v as AnswerInput[]), JSON.stringify(v)?.slice(0, 80)).toEqual(BROWSER);
    signedOut();
    await expect(saveAnswersAction([good])).rejects.toThrow(AccessDenied);
    expect(await ours(now)).toEqual([]);
    expect(await audits("season.answer.save")).toEqual([]);
  });

  it("family A with family B's ids in every field changes nothing, and learns nothing", async () => {
    const { a, b, now, sizeId, rideId, size, ride, pick } = await asking();
    const aurelio = await S(AURELIO!.qboId), barnaby = await S(BARNABY!.qboId);
    // Asked of B's student alone.
    const [bOnly] = await db.insert(requirement).values({ stepId: now.stepIds["Band camp"]!, kind: "question", title: "Only B QB91", appliesTo: "student", covers: "chosen", position: 9, question: { help: null, choices: [{ id: NO_SUCH, label: "B one" }, { id: crypto.randomUUID(), label: "B two" }] } }).returning();
    await db.insert(requirementCover).values({ requirementId: bOnly!.id, studentId: await recordOfCustomer(BARNABY!.qboId, "student") as never });
    asParent(b.identity);
    expect(await saveAnswersAction([pick(sizeId, barnaby, size("Adult M")), pick(rideId, null, ride("The bus"))])).toMatchObject({ ok: true });
    const before = await answers();
    asParent(a.identity);
    for (const [why, item] of [
      ["B's student", pick(sizeId, barnaby, size("Youth M"), size("Adult M"))],
      ["B's family as a student", pick(sizeId, String(b.identity.familyId), size("Youth M"))],
      ["B's question, B's student", pick(bOnly!.id, barnaby, NO_SUCH)],
      ["B's question, A's student", pick(bOnly!.id, aurelio, NO_SUCH)],
      ["B's choice on A's question", pick(sizeId, aurelio, NO_SUCH)],
      ["another question's choice", pick(sizeId, aurelio, ride("The bus"))],
      ["a per-student question with no student", pick(sizeId, null, size("Youth M"))],
      ["a per-family question with a student", pick(rideId, aurelio, ride("The bus"))],
      ["no such question", pick(NO_SUCH, aurelio, size("Youth M"))],
    ] as const) {
      expect(await saveAnswersAction([item]), why).toEqual(BROWSER);
      // One bad id in a save refuses the lot.
      expect(await saveAnswersAction([pick(rideId, null, ride("We will drive")), item]), why).toEqual(BROWSER);
    }
    expect(await answers()).toEqual(before);
    const page = await renderPage(QuestionsPage);
    for (const hidden of ["Only B QB91", BARNABY!.name, "You chose"]) expect(page).not.toContain(hidden);
  });

  it("asked of a chosen group: a student in it can answer; one who isn't, in the family or another, neither sees it nor can", async () => {
    const { a, b, now, sizeId, rideId, size, ride, pick } = await asking();
    const [aurelio, azalea, barnaby] = [await S(AURELIO!.qboId), await S(AZALEA!.qboId), await S(BARNABY!.qboId)];
    const group = await seedClubGroup("Color guard", [AURELIO!.qboId]);
    await askGroups(sizeId, [group]);
    await askGroups(rideId, [group]); // a family's own question, asked for its student in the group

    asParent(b.identity);
    const theirs = await renderPage(QuestionsPage);
    for (const hidden of [SIZE, RIDE, "Color guard"]) expect(theirs).not.toContain(hidden);
    expect(text(await home())).not.toContain(SIZE);
    for (const item of [pick(sizeId, barnaby, size("Adult M")), pick(sizeId, aurelio, size("Adult M")), pick(rideId, null, ride("The bus"))]) expect(await saveAnswersAction([item])).toEqual(BROWSER);

    asParent(a.identity);
    const page = await renderPage(QuestionsPage);
    expect(page).toContain(SIZE);
    expect(page).toContain(AURELIO!.name);
    expect(page).not.toContain(AZALEA!.name);
    expect(await saveAnswersAction([pick(sizeId, azalea, size("Adult M"))])).toEqual(BROWSER);
    expect(await ours(now)).toEqual([]);
    expect(await saveAnswersAction([pick(sizeId, aurelio, size("Adult M")), pick(rideId, null, ride("The bus"))])).toEqual({ ok: true, message: "Saved.", saved: [`${sizeId}|${aurelio}`, `${rideId}|family`] });

    // Whoever is in the group today: one who joins is asked, and one who leaves no longer is.
    await join(group, BARNABY!.qboId);
    await leave(group, AURELIO!.qboId);
    expect(await saveAnswersAction([pick(sizeId, aurelio, size("Adult S"), size("Adult M"))])).toEqual(BROWSER);
    asParent(b.identity);
    expect(await renderPage(QuestionsPage)).toContain(SIZE);
    expect(await saveAnswersAction([pick(sizeId, barnaby, size("Youth M"))])).toMatchObject({ ok: true });
    expect((await ours(now)).map((r) => r.choiceId).sort()).toEqual([size("Adult M"), ride("The bus"), size("Youth M")].sort());
  });

  it("a question of a season that isn't current, and one that isn't a question, are refused", async () => {
    const { a, now, sizeId, size, pick } = await asking();
    const aurelio = await S(AURELIO!.qboId);
    await db.update(season).set({ isCurrent: false });
    await db.update(season).set({ isCurrent: true }).where(eq(season.name, TWO_FAMILY_SEASON));
    const [handbook] = await db.select().from(requirement).where(eq(requirement.title, "Handbook read"));
    asParent(a.identity);
    expect(await saveAnswersAction([pick(sizeId, aurelio, size("Adult M"))])).toEqual(BROWSER);
    expect(await saveAnswersAction([pick(handbook!.id, null, size("Adult M"))])).toEqual(BROWSER);
    expect(await ours(now)).toEqual([]);
  });

  it("the due date closes it, answered or not: what else was sent still saves, and says so", async () => {
    const { a, now, sizeId, rideId, size, ride, pick } = await asking();
    const [aurelio, azalea] = [await S(AURELIO!.qboId), await S(AZALEA!.qboId)];
    asParent(a.identity);
    await saveAnswersAction([pick(sizeId, aurelio, size("Adult M"))]);
    // The page was opened before the date passed.
    await due(sizeId, PAST);
    expect(await saveAnswersAction([pick(sizeId, aurelio, size("Adult S"), size("Adult M")), pick(sizeId, azalea, size("Youth M")), pick(rideId, null, ride("The bus"))])).toEqual({ ok: false, saved: [`${rideId}|family`], savedToo: `Saved: ${RIDE}.`, errors: [
      `${SIZE}, for Aurelio: The due date has passed. Ask the club if this needs to change.`,
      `${SIZE}, for Azalea: The due date has passed. Ask the club to answer this for you.`,
    ] });
    expect((await ours(now)).map((r) => r.choiceId).sort()).toEqual([size("Adult M"), ride("The bus")].sort());
    const page = text(await renderPage(QuestionsPage));
    expect(page).toContain("You chose Adult M");
    expect(page).toContain("Not answered · Was due 2020-08-06 The due date has passed. Ask the club to answer this for you.");
    expect(page).not.toContain("You can change an answer until its due date.");
    // Home keeps the line in those words, with no way to answer.
    const h = await home();
    expect(text(h)).toContain("Ask the club to answer this for you.");
    expect(h).not.toContain('href="/season/questions"');
    // Moved later, it is open again; and on the due date itself.
    await due(sizeId, new Date().toISOString().slice(0, 10));
    expect(await saveAnswersAction([pick(sizeId, azalea, size("Youth M"))])).toMatchObject({ ok: true });
  });

  it("an answer someone gave since the page was opened is not written over", async () => {
    const { a, now, sizeId, size, pick } = await asking();
    const aurelio = await S(AURELIO!.qboId);
    asParent(a.identity);
    await saveAnswersAction([pick(sizeId, aurelio, size("Adult M"))]);
    expect(await saveAnswersAction([pick(sizeId, aurelio, size("Youth M"))])).toEqual({ ok: false, saved: [], errors: [`${SIZE}, for Aurelio: Someone answered this since you opened the page. Reload it to see.`] });
    expect((await ours(now)).map((r) => r.choiceId)).toEqual([size("Adult M")]);
    // The same answer from the other guardian is simply saved.
    expect(await saveAnswersAction([pick(sizeId, aurelio, size("Adult M"))])).toMatchObject({ ok: true });
    expect(await audits("season.answer.save")).toHaveLength(1);
    // Left as this page showed it while staff changed it: said too, or "Saved." would stand beside the old answer.
    asStaff(await staffWith("ticks@example.org", ["Season.Progress.Read", "Season.Progress.ReadWrite"]));
    expect(await answerForAction(sizeId, await currentRosterTag(), aurelio, size("Adult S"), size("Adult M"))).toMatchObject({ ok: true });
    asParent(a.identity);
    expect(await saveAnswersAction([pick(sizeId, aurelio, size("Adult M"), size("Adult M"))])).toEqual({ ok: false, saved: [], errors: [`${SIZE}, for Aurelio: Someone answered this since you opened the page. Reload it to see.`] });
    expect((await ours(now)).map((r) => r.choiceId)).toEqual([size("Adult S")]);
  });

  it("the due date is the club's own day, wherever the club is", async () => {
    const { a, sizeId, size, pick } = await asking();
    const [aurelio, azalea] = [await S(AURELIO!.qboId), await S(AZALEA!.qboId)];
    asParent(a.identity);
    // At any moment one of these two is on another date than UTC.
    for (const [timeZone, who] of [["Etc/GMT+12", aurelio], ["Pacific/Kiritimati", azalea]] as const) {
      await db.insert(settingRow).values({ key: "club", value: { timeZone } }).onConflictDoUpdate({ target: settingRow.key, set: { value: { timeZone } } });
      const today = calendarDayIn(timeZone), yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
      await due(sizeId, yesterday);
      expect(await saveAnswersAction([pick(sizeId, who, size("Adult M"))]), timeZone).toMatchObject({ ok: false, saved: [] });
      await due(sizeId, today);
      expect(await saveAnswersAction([pick(sizeId, who, size("Adult M"))]), timeZone).toMatchObject({ ok: true });
    }
  });

  it("a choice staff take out while the answer is on its way is not saved", async () => {
    const { a, now, sizeId, size, pick } = await asking();
    const aurelio = await S(AURELIO!.qboId), chosen = size("Adult M");
    asParent(a.identity);
    let save: ReturnType<typeof saveAnswersAction> | undefined, settled = false;
    await db.transaction(async (tx) => {
      const [r] = await tx.select().from(requirement).where(eq(requirement.id, sizeId)).for("update");
      await tx.update(requirement).set({ question: { ...r!.question!, choices: r!.question!.choices.filter((c) => c.id !== chosen) } }).where(eq(requirement.id, sizeId));
      save = saveAnswersAction([pick(sizeId, aurelio, chosen)]).finally(() => { settled = true; });
      await new Promise((done) => setTimeout(done, 1000));
      expect(settled).toBe(false); // it waits for the staff change
    });
    expect(await save).toEqual(BROWSER);
    expect(await ours(now)).toEqual([]);
  });

  it("a student who moves family takes the answer along, and the old family no longer sees it", async () => {
    const { a, b, sizeId, size, pick } = await asking();
    const aurelio = await S(AURELIO!.qboId);
    asParent(a.identity);
    await saveAnswersAction([pick(sizeId, aurelio, size("Adult M"))]);
    await db.update(student).set({ familyId: b.identity.familyId }).where(eq(student.name, AURELIO!.name));
    expect(await renderPage(QuestionsPage)).not.toContain(AURELIO!.name);
    expect(await saveAnswersAction([pick(sizeId, aurelio, size("Youth M"), size("Adult M"))])).toEqual(BROWSER);
    asParent(b.identity);
    const page = await renderPage(QuestionsPage);
    expect(page).toContain(AURELIO!.name);
    // Its control starts at the answer that stands.
    expect(page).toMatch(new RegExp(`<input[^>]*checked=""[^>]*value="${size("Adult M")}"|value="${size("Adult M")}"[^>]*checked=""`));
  });

  it("waived reads Waived, and a season with no question says there is none", async () => {
    const { a, sizeId } = await asking();
    await db.insert(requirementProgress).values({ requirementId: sizeId, studentId: await recordOfCustomer(AURELIO!.qboId, "student") as never, waivedAt: new Date(), waivedReason: "Kept private QA99" });
    asParent(a.identity);
    const page = await renderPage(QuestionsPage);
    expect(text(page)).toContain(`${SIZE} Waived`);
    expect(page).not.toContain("QA99");
    await db.update(season).set({ isCurrent: false });
    expect(text(await renderPage(QuestionsPage))).toContain("The club has no questions for you right now.");
  });
});

describe("staff answer for a family", () => {
  it("before and after the due date, and in an old season: audited, and the parent reads that the club chose it", async () => {
    const { a, now, sizeId, size } = await asking({ sizeDue: PAST });
    const aurelio = await S(AURELIO!.qboId), tag = await currentRosterTag();
    const staff = await staffWith("ticks@example.org", ["Season.Progress.Read", "Season.Progress.ReadWrite"]);
    asStaff(staff);
    expect(await answerForAction(sizeId, tag, aurelio, size("Adult M"), null)).toEqual({ ok: true, message: "Saved. The family sees that the club chose it." });
    expect(await answerForAction(sizeId, tag, aurelio, size("Adult M"), null)).toEqual({ ok: true, message: "That is their answer already." });
    expect(await answerForAction(sizeId, tag, aurelio, size("Adult S"), null)).toEqual({ ok: false, errors: ["Someone answered this since you opened the page. Reload it to see."] });
    const log = await audits("season.answer.change");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ door: "staff", actorId: staff.id, permission: "Season.Progress.ReadWrite", targetId: `${sizeId}:${aurelio}`, before: { choiceId: null, requirement: SIZE, subject: AURELIO!.name }, after: { choiceId: size("Adult M") } });
    asParent(a.identity);
    expect(text(await renderPage(QuestionsPage))).toContain("The club chose Adult M for you");
    await db.update(season).set({ isCurrent: false });
    asStaff(staff);
    expect(await answerForAction(sizeId, tag, aurelio, size("Adult S"), size("Adult M"))).toMatchObject({ ok: true });
    expect(await ours(now)).toMatchObject([{ answeredByStaff: staff.id, answeredByParent: null, choiceId: size("Adult S") }]);
  });

  it("only with the permission, for someone it is asked of, with one of its own choices", async () => {
    const { now, sizeId, rideId, size, ride } = await asking();
    const aurelio = await S(AURELIO!.qboId), tag = await currentRosterTag();
    asStaff(await staffWith("reads@example.org", ["Season.Progress.Read", "Season.Steps.ReadWrite"]));
    await expect(answerForAction(sizeId, tag, aurelio, size("Adult M"), null)).rejects.toThrow(AccessDenied);
    asStaff(await staffWith("ticks@example.org", ["Season.Progress.ReadWrite"]));
    for (const args of [["x", tag, aurelio, size("Adult M"), null], [sizeId, "", aurelio, size("Adult M"), null], [sizeId, tag, "x", size("Adult M"), null], [sizeId, tag, aurelio, "x", null], [sizeId, tag, aurelio, size("Adult M"), "x"]] as const)
      expect(await answerForAction(...(args as unknown as [string, string, string, string, null]))).toEqual(STAFF_BROWSER);
    expect(await answerForAction(sizeId, tag, aurelio, "", null)).toEqual({ ok: false, errors: ["Choose an answer first."] });
    expect(await answerForAction(sizeId, tag, aurelio, ride("The bus"), null)).toMatchObject({ ok: false });
    expect(await answerForAction(sizeId, tag, NO_SUCH, size("Adult M"), null)).toMatchObject({ ok: false });
    expect(await answerForAction(rideId, tag, aurelio, ride("The bus"), null)).toMatchObject({ ok: false });
    expect(await answerForAction(NO_SUCH, tag, aurelio, size("Adult M"), null)).toMatchObject({ ok: false });
    expect(await ours(now)).toEqual([]);
  });
});

describe("staff read the answers", () => {
  it("counts each choice, lists each answer in words, and filters by choice", async () => {
    const { a, sizeId, size, pick } = await asking();
    asParent(a.identity);
    await saveAnswersAction([pick(sizeId, await S(AURELIO!.qboId), size("Adult M"))]);
    asStaff(await staffWith("reads@example.org", ["Season.Progress.Read"]));
    const page = await progress(sizeId), words = text(page);
    const asked = 2 + FAMILY_B.students.length;
    expect(words).toContain(`Choice Students Youth M 0 Adult S 0 Adult M 1 Not answered ${asked - 1}`);
    expect(words).toContain("Every student");
    expect(page).not.toContain("Change this answer"); // reading alone brings no button
    const some = text(await progress(sizeId, { choice: size("Adult M") }));
    expect(some).toContain(`${AURELIO!.name} ${FAMILY_A.family.name} Done Adult M`);
    expect(some).not.toContain(AZALEA!.name);
    const none = text(await progress(sizeId, { choice: "none" }));
    expect(none).toContain(AZALEA!.name);
    expect(none).not.toContain(AURELIO!.name);
    expect(text(await progress(sizeId, { choice: size("Youth M") }))).toContain("Nobody has that choice.");
    // Whoever is being answered for stays while their form is open, though the filter no longer names them.
    expect(text(await progress(sizeId, { choice: "none", answer: await S(AURELIO!.qboId) }))).toContain(AURELIO!.name);
    // Someone waived is excused: counted apart, and not in the list of who hasn't answered.
    await db.insert(requirementProgress).values({ requirementId: sizeId, studentId: await recordOfCustomer(AZALEA!.qboId, "student") as never, waivedAt: new Date(), waivedReason: "Not marching" });
    expect(text(await progress(sizeId))).toContain(`Not answered ${asked - 2} Waived 1`);
    expect(text(await progress(sizeId, { choice: "none" }))).not.toContain(AZALEA!.name);
    // Anything else in the address is every choice.
    expect(text(await progress(sizeId, { choice: "'; drop" }))).toContain(AZALEA!.name);
    // One family's page: the answer under where it stands.
    expect(text(await renderPage(FamilyProgressPage, { params: { familyId: String(a.identity.familyId) }, searchParams: {} }))).toContain("Done Answer: Adult M");
  });

  it("keeps the answer of someone no longer asked, apart, and out of the counts", async () => {
    const { a, sizeId, size, pick } = await asking();
    const aurelio = await S(AURELIO!.qboId);
    asParent(a.identity);
    await saveAnswersAction([pick(sizeId, aurelio, size("Adult M"))]);
    await db.update(requirement).set({ covers: "chosen" }).where(eq(requirement.id, sizeId));
    await db.insert(requirementCover).values({ requirementId: sizeId, studentId: await recordOfCustomer(AZALEA!.qboId, "student") as never });
    expect(await renderPage(QuestionsPage)).not.toContain(AURELIO!.name);
    const staff = await staffWith("ticks@example.org", ["Season.Progress.Read", "Season.Progress.ReadWrite"]);
    asStaff(staff);
    const words = text(await progress(sizeId));
    expect(words).toContain("Adult M 0 Not answered 1");
    expect(words).toMatch(new RegExp(`No longer asked .*${AURELIO!.name} Adult M`));
    // It can still be changed, so its choice can be freed.
    expect(await answerForAction(sizeId, await currentRosterTag(), aurelio, size("Adult S"), size("Adult M"))).toMatchObject({ ok: true });
    // Asked again, the answer counts again.
    await db.update(requirement).set({ covers: "everyone" }).where(eq(requirement.id, sizeId));
    expect(text(await progress(sizeId))).toContain("Adult S 1");
  });
});

describe("the downloaded list", () => {
  it("has the answer in the choice's words of now, narrowed as the page is, and only for a question", async () => {
    const { a, sizeId, size, pick } = await asking();
    asParent(a.identity);
    await saveAnswersAction([pick(sizeId, await S(AURELIO!.qboId), size("Adult M"))]);
    const [r] = await db.select().from(requirement).where(eq(requirement.id, sizeId));
    await db.update(requirement).set({ question: { ...r!.question!, choices: r!.question!.choices.map((c) => (c.id === size("Adult M") ? { ...c, label: "Medium" } : c)) } }).where(eq(requirement.id, sizeId));
    asStaff(await staffWith("reads@example.org", ["Season.Progress.Read"]));
    const file = async (id: string, q = "") => (await (await downloadRoute(new Request(`http://localhost/staff/seasons/progress/${id}/download${q}`), { params: Promise.resolve({ requirementId: id }) })).text()).replace("\uFEFF", "").trim().split("\r\n");
    const all = await file(sizeId);
    expect(all[0]!.replaceAll('"', "")).toBe("Student,Family,Status,Where it stands,Answer");
    expect(all.filter((l) => l.includes("Medium"))).toHaveLength(1);
    expect(all.find((l) => l.includes("Medium"))).toContain(AURELIO!.name);
    expect(all.join()).not.toContain("Adult M");
    const only = await file(sizeId, `?choice=${size("Adult M")}`);
    expect(only).toHaveLength(2);
    expect(only[1]).toContain(AURELIO!.name);
    expect(await file(sizeId, "?choice=none")).toHaveLength(all.length - 1);
    expect(await progress(sizeId, { choice: size("Adult M"), q: "a" })).toContain(`/download?q=a&amp;choice=${size("Adult M")}"`);
    expect((await audits("season.progress.downloaded")).map((x) => (x.after as { searched: boolean }).searched)).toEqual([false, true, true]);
    const [other] = await db.select().from(requirement).where(eq(requirement.title, "Handbook read"));
    expect((await file(other!.id))[0]).not.toContain("Answer");
  });
});

describe("staff write a question", () => {
  const FIELDS = { title: SIZE, required: true, amount: null, amountUnit: null, dueOn: null };
  const typed = (...labels: string[]) => labels.map((label) => ({ id: null, label }));
  const setting = async (id: string) => (await db.select().from(requirement).where(eq(requirement.id, id)))[0]!.question!;

  it("with 2 to 30 choices of up to 60 characters, each listed once, and a line of help", async () => {
    asStaff(await seedStaff({ email: "admin@example.org", admin: true }));
    const s = await seedSeason({ name: "Fall", steps: [{ name: "Camp" }] });
    const add = (question: { help: string | null; choices: { id: string | null; label: string }[] } | null, kind = "question") => addRequirementAction(s.stepIds.Camp!, kind, "student", { ...FIELDS, question });
    const refused = async (q: Parameters<typeof add>[0], words: string, kind?: string) => expect(await add(q, kind)).toEqual({ ok: false, errors: [words] });
    await refused(null, "Give the question 2 to 30 choices.");
    await refused({ help: null, choices: typed("One", " ", "") }, "Give the question 2 to 30 choices.");
    await refused({ help: null, choices: typed(...Array.from({ length: 31 }, (_, i) => `C${i}`)) }, "Give the question 2 to 30 choices.");
    await refused({ help: null, choices: typed("One", "x".repeat(61)) }, "A choice is too long (60 characters at most).");
    await refused({ help: null, choices: typed("Adult M", "adult  m") }, '"adult m" is there twice. Each choice is listed once.');
    await refused({ help: "x".repeat(201), choices: typed("One", "Two") }, "The line of help is too long (200 characters at most).");
    await refused({ help: null, choices: [{ id: NO_SUCH, label: "One" }, ...typed("Two")] }, "The choices have changed since this page was opened. Reload the page.");
    await refused({ help: null, choices: typed("One", "Two") }, "Only a question has choices.", "checklist");
    expect(await addRequirementAction(s.stepIds.Camp!, "question", "student", { ...FIELDS, question: { help: 3, choices: "x" } } as never)).toEqual(STAFF_BROWSER);
    expect(await add({ help: " They run small. ", choices: typed(" Adult M ", "", "Adult L") })).toMatchObject({ ok: true });
    const [r] = await db.select().from(requirement);
    expect(r).toMatchObject({ kind: "question", question: { help: "They run small.", choices: [{ label: "Adult M" }, { label: "Adult L" }] } });
  });

  it("a choice keeps its id when its words are fixed, so every page reads the new words; one somebody picked can't be removed", async () => {
    const { a, now, sizeId, size, pick } = await asking();
    asParent(a.identity);
    await saveAnswersAction([pick(sizeId, await S(AURELIO!.qboId), size("Adult M"))]);
    const admin = await seedStaff({ email: "admin@example.org", admin: true });
    asStaff(admin);
    const had = (await setting(sizeId)).choices;
    const save = async (choices: { id: string | null; label: string }[], shown?: { id: string; label: string }[]) => updateRequirementAction(sizeId, { ...FIELDS, question: { help: null, choices, shown: shown ?? (await setting(sizeId)).choices } });
    expect(await save(had.filter((c) => c.label !== "Adult M"))).toEqual({ ok: false, errors: ["1 student chose Adult M. Change that answer first."] });
    // Reordered, one renamed, one nobody picked removed, one added: ids stand.
    const m = had.find((c) => c.label === "Adult M")!, youth = had.find((c) => c.label === "Youth M")!;
    const r = await save([{ id: m.id, label: "Adult Medium" }, youth, { id: null, label: "Adult XL" }]);
    expect(r).toMatchObject({ ok: true, choices: [{ id: m.id, label: "Adult Medium" }, youth, { label: "Adult XL" }] });
    expect((await setting(sizeId)).choices.map((c) => c.label)).toEqual(["Adult Medium", "Youth M", "Adult XL"]);
    // A page opened before that would take Adult XL out again and bring the old words back: refused, whatever it changes.
    const since = { ok: false, errors: ["The choices have changed since this page was opened. Reload the page."] };
    expect(await save([m, youth], had)).toEqual(since);
    expect(await updateRequirementAction(sizeId, { ...FIELDS, question: { help: null, choices: [m, youth] } })).toEqual(since);
    expect((await setting(sizeId)).choices.map((c) => c.label)).toEqual(["Adult Medium", "Youth M", "Adult XL"]);
    expect(text(await progress(sizeId))).toContain(`Done Adult Medium`);
    await due(sizeId, PAST);
    asParent(a.identity);
    expect(text(await renderPage(QuestionsPage))).toContain("You chose Adult Medium");
    // Taken out and typed again, a choice is still the one that was picked.
    asStaff(admin);
    expect(await save([{ id: null, label: "Adult Medium" }, youth])).toMatchObject({ ok: true, choices: [{ id: m.id }, { id: youth.id }] });
    expect(text(await renderPage(RequirementPage, { params: { id: now.seasonId, requirementId: sizeId } }))).toContain("A student has answered it, so it can't be removed.");
  });

  it("can't be removed, nor its step, while it has an answer; copying the season copies the question and no answer", async () => {
    const { a, now, rideId, ride, pick } = await asking();
    asParent(a.identity);
    await saveAnswersAction([pick(rideId, null, ride("The bus"))]);
    asStaff(await seedStaff({ email: "admin@example.org", admin: true }));
    expect(await removeRequirementAction(rideId)).toEqual({ ok: false, errors: [`${RIDE} can't be removed: 1 family has answered it. Make it optional so it no longer holds the step open.`] });
    expect(await removeStepAction(now.stepIds["Band camp"]!)).toMatchObject({ ok: false });
    const before = (await answers()).length;
    const copy = await createSeasonAction(OLD, "last");
    expect(copy).toMatchObject({ ok: true });
    const copied = (await db.select().from(requirement).where(eq(requirement.title, RIDE))).filter((r) => r.id !== rideId);
    expect(copied).toHaveLength(1);
    expect(copied[0]!.question).toEqual(await setting(rideId));
    expect(await answers()).toHaveLength(before);
  });
});
