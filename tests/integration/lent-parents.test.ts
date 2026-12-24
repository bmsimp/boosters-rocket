import { describe, it, expect, beforeEach } from "vitest";
import { asParent, renderPage } from "../helpers/signed-in";
import { and, eq, isNull } from "drizzle-orm";
import { GET } from "@/app/api/calendar/[file]/route";
import CalendarPage from "@/app/(parent)/calendar/page";
import FamilyPage from "@/app/(parent)/family/page";
import HomePage from "@/app/(parent)/page";
import { myCalendar, type DueItem } from "@/lib/calendar/my-calendar";
import { db } from "@/lib/db/client";
import { family, lentLoan, lentPiece, student } from "@/lib/db/schema";
import { myLent } from "@/lib/lent/my-lent";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { resetDb, seedStaff } from "../helpers/db";
import { lending, seedLentItem, seedLoan } from "../helpers/lent";
import { FAMILY_A, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { studentRecord } from "../helpers/volunteer";

/**
 * What a family sees of the pieces its students were lent (docs/superpowers/specs/2026-12-22-lent-items-design.md,
 * section 3; slice L4): Family's two boxes, the calendar's line, and the calendar link. Both read through myLent(), which
 * takes the session's family alone. seedTwoFamilies() lends each family's first student one piece, back in 20 days.
 */
const [AURELIO, AZALEA] = FAMILY_A.students;
let a: SeededParent, b: SeededParent, staff: string, today: string;
beforeEach(async () => {
  await resetDb();
  ({ a, b } = await seedTwoFamilies());
  staff = (await seedStaff({ email: "lender@club.example" })).id;
  today = await clubToday();
});

const familyPage = async (p: SeededParent) => { asParent(p.identity); return renderPage(FamilyPage); };
/** A page's words alone, as a person reads them. */
const words = (html: string) => html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
const backLines = async (p: SeededParent) => (await myCalendar(p.identity, daysAfter(today, -30), daysAfter(today, 200))).filter((i): i is DueItem => i.type === "due" && i.requirementKind === "lent");
const giveBack = (loanId: string) => db.update(lentLoan).set({ endedOn: today, endedHow: "returned", endedBy: staff, updatedAt: new Date(Date.now() + 5000) }).where(eq(lentLoan.id, loanId));
async function feed(p: SeededParent): Promise<string> {
  const file = `${p.calendar!.feed!.token}.ics`;
  const r = await GET(new Request(`http://localhost/api/calendar/${file}`), { params: Promise.resolve({ file }) });
  expect(r.status).toBe(200);
  return (await r.text()).replace(/\r\n /g, "");
}
const eventWith = (file: string, summary: string) => file.split("BEGIN:VEVENT").find((e) => e.includes(`SUMMARY:${summary}`));
const field = (event: string, name: string) => new RegExp(`^${name}[^:]*:(.*)$`, "m").exec(event)?.[1]?.trim();

describe("the Family page", () => {
  it("lists what the club lent and what the school lent apart, by student, item and number, leaving out what isn't known", async () => {
    const jacket = await seedLentItem("Marching jacket", ["114", "9"], { size: "M" });
    const horn = await seedLentItem("Trombone", ["T-7"], { sort: "instrument", belongsTo: "school" });
    await seedLoan(jacket.pieces["114"]!, AZALEA!.qboId, staff);
    await seedLoan(jacket.pieces["9"]!, AZALEA!.qboId, staff);
    await seedLoan(horn.pieces["T-7"]!, AURELIO!.qboId, staff);
    const html = await familyPage(a), text = words(html);
    const at = ["Lent by the club", "Quillfeather plume QA91 114", "Marching jacket 9", "Marching jacket 114", "Lent by the school", "Trombone T-7"].map((w) => text.indexOf(w));
    expect(at.every((n) => n >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((x, y) => x - y));
    expect(text).toContain("Azalea");
    expect(text.match(/Size M/g)).toHaveLength(2);
    expect(text.match(/Back by/g)).toHaveLength(1); // only the plume has a date
    expect(await myLent(a.identity.familyId)).toMatchObject([
      { call: "Aurelio", item: "Quillfeather plume QA91", number: "114", size: null, belongsTo: "club", backBy: daysAfter(today, 20) },
      { call: "Aurelio", item: "Trombone", belongsTo: "school", backBy: null }, { call: "Azalea", number: "9" }, { call: "Azalea", number: "114", size: "M" },
    ]);
  });

  it("draws neither box with nothing lent, and nothing at all while lending is off", async () => {
    expect(await familyPage(a)).toContain("Lent by the club");
    expect(await familyPage(a)).not.toContain("Lent by the school");
    await lending(false);
    expect(await familyPage(a)).not.toContain("Lent by");
    expect(await myLent(a.identity.familyId)).toEqual([]);
    expect(await backLines(a)).toEqual([]);
    await lending(true);
    await giveBack(a.lent!.loanId);
    expect(await familyPage(a)).not.toContain("Lent by");
  });

  it("shows a changed date at the next load, and a passed one as it is", async () => {
    await db.update(lentLoan).set({ backBy: daysAfter(today, -2) }).where(eq(lentLoan.id, a.lent!.loanId));
    const text = words(await familyPage(a));
    expect(text).toContain("Back by");
    expect(text).not.toMatch(/\bLate\b/);
    expect((await myLent(a.identity.familyId))[0]!.backBy).toBe(daysAfter(today, -2));
  });

  it("never says who else had a piece, a staff note, a serial number, a cost, or whether it was set aside", async () => {
    const { itemId, pieces } = await seedLentItem("Mellophone", ["31", "32"], { staffNote: "Dented bell QS1", state: "ready" });
    await db.update(lentPiece).set({ serialNumber: "SER-QS2" }).where(eq(lentPiece.itemId, itemId));
    const before = await seedLoan(pieces["31"]!, b.spec.students[0]!.qboId, staff);
    await giveBack(before);
    await seedLoan(pieces["31"]!, AZALEA!.qboId, staff);
    const html = await familyPage(a);
    expect(html).toContain("Mellophone 31");
    for (const never of ["QS1", "SER-QS2", "Mellophone 32", b.spec.students[0]!.name, pieces["31"]!, itemId]) expect(html).not.toContain(never);
  });
});

describe("whose pieces they are", () => {
  it("go along with a student who moves: the new family sees them, the old one doesn't", async () => {
    await db.update(student).set({ familyId: b.identity.familyId }).where(eq(student.id, (await studentRecord(AURELIO!.qboId)) as never));
    expect(await myLent(a.identity.familyId)).toEqual([]);
    expect(await backLines(a)).toEqual([]);
    expect((await myLent(b.identity.familyId)).map((r) => r.item)).toContain("Quillfeather plume QA91");
    expect(await familyPage(a)).not.toContain("Quillfeather plume");
    expect(await familyPage(b)).toContain("Quillfeather plume QA91 114");
  });

  it("are not shown of a student who is no longer active, nor to a family that isn't", async () => {
    const id = (await studentRecord(AURELIO!.qboId)) as never;
    await db.update(student).set({ active: false }).where(eq(student.id, id));
    expect(await myLent(a.identity.familyId)).toEqual([]);
    await db.update(student).set({ active: true }).where(eq(student.id, id));
    expect(await myLent(a.identity.familyId)).toHaveLength(1);
    await db.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId));
    expect(await myLent(a.identity.familyId)).toEqual([]);
    expect(await backLines(a)).toEqual([]);
  });
});

describe("the calendar", () => {
  it("has one line for each student and day, counted and never named, opening Family, in the Agenda, the Month and Home", async () => {
    const { pieces } = await seedLentItem("Bibber QC5", ["1", "2", "3"]);
    await seedLoan(pieces["1"]!, AURELIO!.qboId, staff, { backInDays: 20 });
    await seedLoan(pieces["2"]!, AURELIO!.qboId, staff);
    await seedLoan(pieces["3"]!, AZALEA!.qboId, staff, { backInDays: 20 });
    expect((await backLines(a)).map((i) => [i.title, i.startsOn, i.stateWords, i.href]).sort()).toEqual([
      ["Aurelio: 2 things to bring back", daysAfter(today, 20), "To do", "/family"], ["Azalea: 1 thing to bring back", daysAfter(today, 20), "To do", "/family"]]);
    asParent(a.identity);
    const agenda = await renderPage(CalendarPage);
    expect(agenda).toContain("Aurelio: 2 things to bring back");
    expect(agenda).toContain("Lent items");
    // The Month opens on this month, whose grid may end before the day: the 12th is in every month's.
    await db.update(lentLoan).set({ backBy: `${today.slice(0, 8)}12` }).where(eq(lentLoan.backBy, daysAfter(today, 20)));
    const month = await renderPage(CalendarPage, { searchParams: Promise.resolve({ view: "month" }) } as never);
    for (const line of ["Aurelio: 2 things to bring back", "Azalea: 1 thing to bring back"]) expect(month).toContain(line);
    for (const html of [agenda, month]) for (const never of ["Bibber QC5", "Quillfeather plume", "Barnaby"]) expect(html).not.toContain(never);
    // Home's next three: the line comes first once it is due today.
    await db.update(lentLoan).set({ backBy: today }).where(isNull(lentLoan.endedOn));
    expect(await renderPage(HomePage)).toContain("to bring back");
  });

  it("keeps a passed day's line until the pieces are back", async () => {
    await db.update(lentLoan).set({ backBy: daysAfter(today, -3) }).where(eq(lentLoan.id, a.lent!.loanId));
    expect((await backLines(a)).map((i) => i.startsOn)).toEqual([daysAfter(today, -3)]);
    await giveBack(a.lent!.loanId);
    expect(await backLines(a)).toEqual([]);
  });

  it("in the calendar link: the same event while pieces come back, a higher SEQUENCE, gone with the last, and no record's id or item", async () => {
    const { pieces } = await seedLentItem("Gauntlet QC6", ["5"]);
    const second = await seedLoan(pieces["5"]!, AURELIO!.qboId, staff, { backInDays: 20 });
    const one = await feed(a), was = eventWith(one, "Aurelio: 2 things to bring back")!;
    expect(was).toBeDefined();
    await giveBack(second);
    const two = await feed(a), now = eventWith(two, "Aurelio: 1 thing to bring back")!;
    expect(now).toBeDefined();
    expect(field(now, "UID")).toBe(field(was, "UID"));
    expect(Number(field(now, "SEQUENCE"))).toBeGreaterThan(Number(field(was, "SEQUENCE")));
    const theirs = eventWith(await feed(b), "Barnaby: 1 thing to bring back")!;
    expect(field(theirs, "UID")).not.toBe(field(now, "UID"));
    const loans = await db.select().from(lentLoan);
    for (const file of [one, two]) for (const never of ["Gauntlet", "Quillfeather plume", "Barnaby", ...a.lent!.staffOnly, ...loans.flatMap((l) => [l.id, l.pieceId, l.studentId])]) expect(file).not.toContain(never);
    await giveBack(a.lent!.loanId);
    expect(await db.select().from(lentLoan).where(and(isNull(lentLoan.endedOn), eq(lentLoan.studentId, loans.find((l) => l.id === second)!.studentId)))).toEqual([]);
    expect(await feed(a)).not.toContain("to bring back");
  });
});
