import { describe, it, expect, beforeEach } from "vitest";
import { asc, eq } from "drizzle-orm";
import { asParent, asStaff, renderPage } from "../helpers/signed-in";
import { GET } from "@/app/api/calendar/[file]/route";
import HomePage from "@/app/(parent)/page";
import SeasonPage from "@/app/(parent)/season/page";
import SeasonSetupPage from "@/app/staff/(app)/seasons/[id]/page";
import RequirementPage from "@/app/staff/(app)/seasons/[id]/requirements/[requirementId]/page";
import OverviewPage from "@/app/staff/(app)/seasons/progress/page";
import RequirementProgressPage from "@/app/staff/(app)/seasons/progress/[requirementId]/page";
import FamilyProgressPage from "@/app/staff/(app)/seasons/progress/family/[familyId]/page";
import { addRequirementAction, createSeasonAction, removeWaiverAction, setTicksAction, updateRequirementAction, waiveAction } from "@/app/staff/(app)/seasons/actions";
import { takeBackAction, undoTakeBackAction } from "@/app/staff/(app)/lent/actions";
import { myCalendar, type DueItem } from "@/lib/calendar/my-calendar";
import { db } from "@/lib/db/client";
import { auditLog, requirement, season, seasonStep, setting, student } from "@/lib/db/schema";
import { SHAPE_KEY, type MembershipShape } from "@/plugins/quickbooks/books/shape";
import { progressList } from "@/lib/families/download";
import { justTakenBack } from "@/lib/lent/take-back";
import { currentRosterTag } from "@/lib/seasons/roster-lock";
import { LENDING_IS_OFF, RETURN_PER_STUDENT } from "@/lib/seasons/setup";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { resetDb, seedStaff } from "../helpers/db";
import { seedClubGroup } from "../helpers/calendar";
import { askGroups, join, leave } from "../helpers/groups";
import { endLoan, lending, seedLentItem, seedLoan } from "../helpers/lent";
import { FAMILY_A, FAMILY_B, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { seedSeason, type SeededSeason } from "../helpers/season";
import { studentRecord } from "../helpers/volunteer";

/**
 * A season asks for lent things back (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 4; slice L5):
 * staff add, change, copy and waive it, nobody ticks it, and a family reads its own students' counts and nothing more.
 * Its reminders are in tests/integration/due-reminders.test.ts, its rules in tests/unit/return-rules.test.ts.
 */
const [AURELIO, AZALEA] = FAMILY_A.students, [BARNABY] = FAMILY_B.students;
const UNIFORM = "Uniform turned in QR51", OFF = "Lending is off, so families don't see this.";
const FIELDS = { title: UNIFORM, required: true, amount: null, amountUnit: null, dueOn: null };
const text = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'");
const audits = async (action: string) => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action === action);
const rowOf = async (id: string) => (await db.select().from(requirement).where(eq(requirement.id, id)))[0]!;

let a: SeededParent, b: SeededParent, staff: Awaited<ReturnType<typeof seedStaff>>, now: SeededSeason, id: string, today: string;
/** A current season asking every student for their uniform; Aurelio has a jacket (dated by `jacketIn`) and a trombone. */
beforeEach(async () => {
  await resetDb();
  ({ a, b } = await seedTwoFamilies());
  staff = await seedStaff({ email: "admin@club.example", admin: true });
  await endLoan(a.lent!.loanId, staff.id);
  await endLoan(b.lent!.loanId, staff.id);
  await db.update(season).set({ isCurrent: false });
  now = await seedSeason({ name: "Spring Return", steps: [{ name: "Turn in", requirements: [{ title: UNIFORM, appliesTo: "student", kind: "return", returnOf: "uniform" }] }] });
  id = now.requirementIds[UNIFORM]!;
  today = await clubToday();
});
let numbered = 0;
const lend = async (sort: "uniform" | "instrument" | "other", who: { qboId: string }, backInDays?: number) => {
  const number = `Q${(numbered += 1)}`, { pieces } = await seedLentItem(`Secretive ${sort} ${number}`, [number], { sort, staffNote: "Moth holes QR52" });
  return seedLoan(pieces[number]!, who.qboId, staff.id, { backInDays });
};
const seen = async (p: SeededParent, page: Parameters<typeof renderPage>[0] = SeasonPage) => { asParent(p.identity); return text(await renderPage(page)); };
const progress = async () => { asStaff(staff); return text(await renderPage(RequirementProgressPage, { params: { requirementId: id }, searchParams: {} })); };

describe("what a family reads", () => {
  it("counts each student's pieces of the sort asked for, on Home and Season, with no item, number or note", async () => {
    await lend("uniform", AURELIO!); await lend("uniform", AURELIO!, 9); await lend("instrument", AURELIO!); await lend("instrument", AZALEA!); await lend("uniform", BARNABY!);
    await db.update(requirement).set({ dueOn: daysAfter(today, 40) }).where(eq(requirement.id, id));
    for (const page of [HomePage, SeasonPage]) {
      const words = await seen(a, page);
      expect(words).toContain(UNIFORM);
      expect(words).toContain("2 uniform pieces to bring back");
      for (const never of ["Secretive", "QR52", BARNABY!.name, "1 uniform piece to bring back"]) expect(words).not.toContain(never);
    }
    // Azalea has only a trombone: done, in the uniform words.
    expect(await seen(a)).toContain("No uniform to bring back");
    expect(await seen(b)).toContain("1 uniform piece to bring back");
    asParent(a.identity);
    expect(await renderPage(HomePage)).toMatch(/href="\/family"[^>]*>Open/);
  });

  it("follows Take back and its Undo at the next load, and a changed setting at once", async () => {
    const loan = await lend("uniform", AURELIO!);
    asStaff(staff);
    expect(await takeBackAction([loan])).toMatchObject({ ok: true });
    expect(await seen(a)).not.toContain("1 uniform piece to bring back");
    const [press] = await justTakenBack(staff.id);
    asStaff(staff);
    expect(await undoTakeBackAction(press!.loanId, press!.moment)).toMatchObject({ ok: true });
    expect(await seen(a)).toContain("1 uniform piece to bring back");
    asStaff(staff);
    expect(await updateRequirementAction(id, { ...FIELDS, returnOf: "instrument" })).toMatchObject({ ok: true });
    expect((await audits("season.requirement.update")).at(-1)).toMatchObject({ before: { returnOf: "uniform" }, after: { returnOf: "instrument" } });
    expect(await seen(a)).toContain("No instrument to bring back");
  });

  it("goes along with a student who moves, in the new family alone", async () => {
    await lend("uniform", AURELIO!);
    await db.update(student).set({ familyId: b.identity.familyId }).where(eq(student.id, await studentRecord(AURELIO!.qboId)));
    expect(await seen(a)).not.toContain("1 uniform piece to bring back");
    expect(await seen(b)).toContain("1 uniform piece to bring back");
  });

  it("reads only Waived once staff waive it, and never the reason", async () => {
    await lend("uniform", AURELIO!);
    asStaff(staff);
    const tag = (await currentRosterTag())!, who = String(await studentRecord(AURELIO!.qboId));
    expect(await waiveAction(id, tag, who, "Lost in the flood QR53")).toMatchObject({ ok: true });
    const words = await seen(a);
    expect(words).toContain("Waived");
    expect(words).not.toContain("QR53");
    asStaff(staff);
    expect(await removeWaiverAction(id, tag, who)).toMatchObject({ ok: true });
    expect(await seen(a)).toContain("1 uniform piece to bring back");
  });

  it("doesn't see it while lending is off, and staff are told why; it is back when lending is", async () => {
    await lend("uniform", AURELIO!);
    await lending(false);
    for (const page of [HomePage, SeasonPage]) expect(await seen(a, page)).not.toContain(UNIFORM);
    expect(await progress()).toContain(OFF);
    asStaff(staff);
    expect(text(await renderPage(SeasonSetupPage, { params: { id: now.seasonId } }))).toContain(OFF);
    const ownPage = async () => text(await renderPage(RequirementPage, { params: { id: now.seasonId, requirementId: id } }));
    expect(await ownPage()).toContain(OFF);
    expect(await ownPage()).not.toContain("are reminded 14 and 3 days before");
    expect(text(await renderPage(OverviewPage, { searchParams: {} }))).toContain(OFF);
    await lending(true);
    expect(await seen(a)).toContain("1 uniform piece to bring back");
    expect(await progress()).not.toContain(OFF);
    asStaff(staff);
    expect(await ownPage()).toContain("are reminded 14 and 3 days before");
  });
});

describe("what staff do", () => {
  it("add it for each student, and are refused for a family, with no sort or a wrong one, on another kind, and while lending is off", async () => {
    asStaff(staff);
    const step = now.stepIds["Turn in"]!, add = (kind: string, appliesTo: "family" | "student", returnOf: unknown) => addRequirementAction(step, kind, appliesTo, { ...FIELDS, title: "Horn back", returnOf } as never);
    const SAY = "Say what has to come back: everything, uniforms or instruments.";
    expect(await add("return", "family", "uniform")).toEqual({ ok: false, errors: [RETURN_PER_STUDENT] });
    expect(await add("return", "student", null)).toEqual({ ok: false, errors: [SAY] });
    expect(await add("return", "student", undefined)).toEqual({ ok: false, errors: [SAY] });
    expect(await add("return", "student", "other")).toMatchObject({ ok: false });
    expect(await add("checklist", "student", "uniform")).toEqual({ ok: false, errors: ["Only bringing back lent items says what has to come back."] });
    await lending(false);
    expect(await add("return", "student", "instrument")).toEqual({ ok: false, errors: [LENDING_IS_OFF] });
    await lending(true);
    expect(await db.select().from(requirement).where(eq(requirement.title, "Horn back"))).toEqual([]);
    expect(await add("return", "student", "instrument")).toMatchObject({ ok: true });
    expect((await db.select().from(requirement).where(eq(requirement.title, "Horn back")))[0]).toMatchObject({ kind: "return", returnOf: "instrument", appliesTo: "student" });
    expect((await audits("season.requirement.add")).at(-1)).toMatchObject({ after: { returnOf: "instrument" } });
    // The database holds the same: this kind always says what, and no other does.
    await expect(db.update(requirement).set({ returnOf: null }).where(eq(requirement.id, id))).rejects.toThrow();
    await expect(db.update(requirement).set({ kind: "checklist" }).where(eq(requirement.id, id))).rejects.toThrow();
  });

  it("are offered the kind only while lending is on", async () => {
    asStaff(staff);
    const offered = async (seasonId: string) => (await renderPage(SeasonSetupPage, { params: { id: seasonId } })).includes(">Bring back lent items</option>");
    expect(await offered(now.seasonId)).toBe(true);
    await lending(false);
    expect(await offered(now.seasonId)).toBe(false);
  });

  it("can't tick it, on the page or past it", async () => {
    await lend("uniform", AURELIO!);
    const words = await progress();
    expect(words).toContain("1 uniform piece to bring back");
    expect(words).toContain("No uniform to bring back");
    for (const never of ["Secretive", "QR52", "Tick"]) expect(words).not.toContain(never);
    expect((await setTicksAction(id, (await currentRosterTag())!, [String(await studentRecord(AURELIO!.qboId))], true)).ok).toBe(false);
    expect(await seen(a)).toContain("1 uniform piece to bring back");
  });

  it("read the same words on a family's page and in the download, naming no piece", async () => {
    await lend("uniform", AURELIO!);
    asStaff(staff);
    const page = text(await renderPage(FamilyProgressPage, { params: { familyId: String(a.identity.familyId) }, searchParams: {} }));
    const list = (await progressList(id, "", { guardians: false, phones: false }))!.lines.join("\n");
    for (const words of [page, list]) {
      expect(words).toContain("1 uniform piece to bring back");
      expect(words).toContain("No uniform to bring back");
      for (const never of ["Secretive", "QR52"]) expect(words).not.toContain(never);
    }
  });

  it("copy it with its season, without its date or waivers, and leave it out while lending is off", async () => {
    await db.update(requirement).set({ dueOn: daysAfter(today, 9), required: false }).where(eq(requirement.id, id));
    asStaff(staff);
    await waiveAction(id, (await currentRosterTag())!, String(await studentRecord(AURELIO!.qboId)), "Moved away");
    const copy = async (name: string) => {
      asStaff(staff);
      const made = await createSeasonAction(name, "last");
      expect(made.ok).toBe(true);
      return db.select({ r: requirement }).from(requirement).innerJoin(seasonStep, eq(seasonStep.id, requirement.stepId)).innerJoin(season, eq(season.id, seasonStep.seasonId)).where(eq(season.name, name));
    };
    const copied = await copy("Next Spring");
    expect(copied.map((x) => x.r)).toMatchObject([{ title: UNIFORM, kind: "return", returnOf: "uniform", required: false, covers: "everyone", dueOn: null }]);
    // The copy's audit row names the season it came from and counts what it took, as it does for every other setting.
    expect((await audits("season.create")).at(-1)).toMatchObject({ after: { requirements: 1, copiedFrom: { name: "Spring Return" } } });
    await lending(false);
    expect(await copy("Spring After")).toEqual([]);
    expect((await rowOf(id)).returnOf).toBe("uniform");
  });

  it("ask it of a group: who is outside isn't asked, and who joins is asked at once", async () => {
    await lend("uniform", AURELIO!); await lend("uniform", BARNABY!);
    const group = await seedClubGroup("Drumline", [AURELIO!.qboId]);
    await askGroups(id, [group]);
    expect(await seen(a)).toContain("1 uniform piece to bring back");
    expect(await seen(b)).not.toContain(UNIFORM);
    await join(group, BARNABY!.qboId);
    expect(await seen(b)).toContain("1 uniform piece to bring back");
    await leave(group, BARNABY!.qboId);
    expect(await seen(b)).not.toContain(UNIFORM);
  });
});

describe("the calendar", () => {
  const lines = async (p: SeededParent) => (await myCalendar(p.identity, daysAfter(today, -30), daysAfter(today, 200))).filter((i): i is DueItem => i.type === "due" && ["lent", "return"].includes(i.requirementKind)).map((i) => [i.title, i.stateWords, i.href]);
  const dueIn = (days: number, o: Partial<typeof requirement.$inferInsert> = {}) => db.update(requirement).set({ dueOn: daysAfter(today, days), updatedAt: new Date(), ...o }).where(eq(requirement.id, id));
  async function feed(p: SeededParent): Promise<string> {
    const file = `${p.calendar!.feed!.token}.ics`, r = await GET(new Request(`http://localhost/api/calendar/${file}`), { params: Promise.resolve({ file }) });
    return (await r.text()).replace(/\r\n /g, "");
  }
  const eventWith = (file: string, words: string) => file.split("BEGIN:VEVENT").find((e) => e.includes(words));
  const sequence = (event: string | undefined) => Number(/^SEQUENCE:(\d+)/m.exec(event ?? "")?.[1]);
  const OWN = `${UNIFORM} due for ${AURELIO!.name}`;

  it("shows the requirement's date and leaves out only what it speaks for, in the calendar link too, each family's its own", async () => {
    await lend("uniform", AURELIO!, 20); await lend("instrument", AURELIO!, 20); await lend("uniform", BARNABY!, 20);
    const before = await feed(a);
    expect(eventWith(before, "Aurelio: 2 things to bring back")).toBeDefined();
    await dueIn(20);
    expect(await lines(a)).toEqual(expect.arrayContaining([[OWN, "To do", "/family"], ["Aurelio: 1 thing to bring back", "To do", "/family"]]));
    const after = await feed(a), event = eventWith(after, "Aurelio: 1 thing to bring back");
    expect(eventWith(after, OWN)).toBeDefined();
    // Another line than the one that counted both, so no calendar app holds the old count against it; and back to the first when nothing speaks.
    const uid = (e: string | undefined) => /^UID:(.*)$/m.exec(e ?? "")?.[1];
    expect(uid(event)).toBeDefined();
    expect(uid(event)).not.toBe(uid(eventWith(before, "Aurelio: 2 things to bring back")));
    await dueIn(21);
    const again = eventWith(await feed(a), "Aurelio: 2 things to bring back");
    expect([uid(again), sequence(again)]).toEqual([uid(eventWith(before, "Aurelio: 2 things to bring back")), sequence(eventWith(before, "Aurelio: 2 things to bring back"))]);
    await dueIn(20);
    for (const never of [...b.markers, "Secretive", "QR52", UNIFORM + " due for " + BARNABY!.name]) expect(after).not.toContain(never);
    const theirs = await feed(b);
    expect(eventWith(theirs, `${UNIFORM} due for ${BARNABY!.name}`)).toBeDefined();
    for (const never of [...a.markers, "Aurelio", "to bring back"]) expect(theirs).not.toContain(never);
  });

  it("speaks when optional and when waived, and leaves another day's piece its own line", async () => {
    await lend("uniform", AURELIO!, 20);
    await dueIn(20, { required: false });
    expect((await lines(a)).map((l) => l[0])).not.toContain("Aurelio: 1 thing to bring back");
    asStaff(staff);
    await waiveAction(id, (await currentRosterTag())!, String(await studentRecord(AURELIO!.qboId)), "Keeps it");
    expect(await lines(a)).toContainEqual([OWN, "Waived", "/family"]);
    expect((await lines(a)).map((l) => l[0])).not.toContain("Aurelio: 1 thing to bring back");
    await dueIn(21);
    expect((await lines(a)).map((l) => l[0])).toContain("Aurelio: 1 thing to bring back");
  });
});

describe("a portal with no student to ask", () => {
  it("isn't offered the kind, and the server refuses it", async () => {
    // Books whose members are their own families, and no active student: only "Each family" is offered.
    const flat: MembershipShape = { kind: "flat", memberTypeIds: ["M"] };
    await db.insert(setting).values({ key: SHAPE_KEY, value: flat }).onConflictDoUpdate({ target: setting.key, set: { value: flat } });
    asStaff(staff);
    const offered = async () => (await renderPage(SeasonSetupPage, { params: { id: now.seasonId } })).includes(">Bring back lent items</option>");
    expect(await offered()).toBe(true);
    await db.update(student).set({ active: false });
    expect(await offered()).toBe(false);
    expect(await addRequirementAction(now.stepIds["Turn in"]!, "return", "student", { ...FIELDS, returnOf: "uniform" })).toEqual({ ok: false, errors: ["The portal has no students yet, so there is nobody to ask this of."] });
  });
});
