import { describe, it, expect, beforeEach, vi } from "vitest";
import { and, asc, count, eq, isNull } from "drizzle-orm";
import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";
import CalendarPage from "@/app/(parent)/calendar/page";
import FamilyPage from "@/app/(parent)/family/page";
import HomePage from "@/app/(parent)/page";
import SeasonPage from "@/app/(parent)/season/page";
import LentPiecePage from "@/app/staff/(app)/lent/pieces/[pieceId]/page";
import { db } from "@/lib/db/client";
import { auditLog, family, lentLoan, student } from "@/lib/db/schema";
import { justLent, lendPieces, undoLend, type HandOutBox } from "@/lib/lent/hand-out";
import { movePiece, pieceLoans, retireItem } from "@/lib/lent/items";
import { markLost, putBackInUse } from "@/lib/lent/lost";
import { justTakenBack, takeBack, undoTakeBack } from "@/lib/lent/take-back";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { resetDb } from "../helpers/db";
import { lending, seedLentItem } from "../helpers/lent";
import { FAMILY_A, FAMILY_B, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { staffWith } from "../helpers/roster-writes";
import { studentRecord } from "../helpers/volunteer";

/**
 * Who has had it, on a lent piece's page (issue #460; docs/superpowers/specs/2026-12-22-lent-items-design.md, sections 2
 * and 9): every loan but those undone. Each loan here is made and ended by the real presses, so the list agrees with what
 * they leave; only its days are moved into the past afterward.
 */
vi.setConfig({ testTimeout: 60_000 });
const WRITE = "Lent.Items.ReadWrite" as const;
const [AURELIO, AZALEA] = FAMILY_A.students as [{ qboId: string; name: string }, { qboId: string; name: string }], BARNABY = FAMILY_B.students[0]!;
type Staff = Awaited<ReturnType<typeof staffWith>>;
type Student = { qboId: string };

let a: SeededParent, b: SeededParent, keeper: Staff, today: string, itemId: string, p114: string, p115: string;
const op = () => ({ actor: { door: "staff" as const, id: keeper.id, label: keeper.email }, ip: null, permission: WRITE });
beforeEach(async () => {
  await resetDb();
  ({ a, b } = await seedTwoFamilies());
  keeper = await staffWith("keeper@club.example", [WRITE]);
  today = await clubToday();
  const jacket = await seedLentItem("Marching jacket HX71", ["114", "115"]);
  itemId = jacket.itemId; p114 = jacket.pieces["114"]!; p115 = jacket.pieces["115"]!;
  asStaff(keeper);
});

const openLoan = async (pieceId: string) => (await db.select({ id: lentLoan.id }).from(lentLoan).where(and(eq(lentLoan.pieceId, pieceId), isNull(lentLoan.endedOn))))[0]!.id;
async function lend(to: Student, number = "114", swap: HandOutBox["swap"] = null): Promise<string> {
  expect(await lendPieces({ studentId: String(await studentRecord(to.qboId)), groupId: null, backBy: null, boxes: [{ itemId, number, swap }] }, op())).toMatchObject({ ok: true });
  return openLoan(number === "114" ? p114 : p115);
}
const back = async (loanId: string) => { expect(await takeBack([loanId], op())).toMatchObject({ ok: true }); };
/** Moves a loan's days into the past: how many days ago it was lent and, for one that ended, when it did. */
const ago = (loanId: string, lent: number, ended?: number) => db.update(lentLoan).set({ lentOn: daysAfter(today, -lent), ...(ended === undefined ? {} : { endedOn: daysAfter(today, -ended) }) }).where(eq(lentLoan.id, loanId));
const day = (n: number) => daysAfter(today, -n);

const page = (pieceId = p114) => renderPage(LentPiecePage, { params: { pieceId } });
const words = (html: string) => html.replace(/<[^>]+>/g, "").replaceAll("&#x27;", "'").trim();
/** The box's rows, each as its three cells' words; null when the page draws no such box. */
function rowsIn(html: string): string[][] | null {
  const table = /<table[^>]*>(?:(?!<\/table>)[\s\S])*Loans of this piece[\s\S]*?<\/table>/.exec(html)?.[0];
  expect(html.includes("Who has had it")).toBe(table !== undefined);
  if (!table) return null;
  return [.../<tbody[^>]*>([\s\S]*?)<\/tbody>/.exec(table)![1]!.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)]
    .map((r) => [...r[1]!.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((c) => words(c[1]!.replace(/<span class="t-label"[^>]*>[\s\S]*?<\/span>/g, ""))));
}
const history = async (pieceId = p114) => rowsIn(await page(pieceId));

describe("who has had a piece", () => {
  it("is every loan, the open one first and then the newest, a student who had it twice on two rows", async () => {
    const first = await lend(AURELIO); await back(first); await ago(first, 700, 600);
    const second = await lend(BARNABY); await back(second); await ago(second, 400, 300);
    const third = await lend(AURELIO); await ago(third, 20);
    const html = await page();
    expect(rowsIn(html)).toEqual([[AURELIO.name, day(20), "Still out"], [BARNABY.name, day(400), `Returned ${day(300)}`], [AURELIO.name, day(700), `Returned ${day(600)}`]]);
    expect(html).toMatch(/<caption class="visually-hidden">Loans of this piece<\/caption>/);
    expect([...html.matchAll(/<th [^>]*scope="col"[^>]*>([^<]*)/g)].map((m) => m[1])).toEqual(["Student", "Lent", "Ended"]);
    expect(html).toMatch(new RegExp(`<th role="rowheader" scope="row"[^>]*>${BARNABY.name}</th>`));
    expect(html).toContain(`<time dateTime="${day(400)}">`);
    expect(html.indexOf("About this piece")).toBeLessThan(html.indexOf("Who has had it"));
  });

  it("puts the later of two loans of one day first, and goes by the day lent, not by when each was saved", async () => {
    const one = await lend(AURELIO); await back(one);
    const two = await lend(BARNABY); await back(two);
    const three = await lend(AZALEA); await back(three);
    expect((await history())!.map((r) => r[0])).toEqual([AZALEA.name, BARNABY.name, AURELIO.name]);
    await ago(one, 5); await ago(two, 20); await ago(three, 10);
    expect((await history())!.map((r) => r[0])).toEqual([AURELIO.name, AZALEA.name, BARNABY.name]);
  });

  it("puts the open loan above one lent after it", async () => {
    const returned = await lend(AURELIO); await back(returned); await ago(returned, 5);
    const open = await lend(BARNABY); await ago(open, 30);
    await db.update(lentLoan).set({ createdAt: new Date(Date.now() - 30 * 86_400_000) }).where(eq(lentLoan.id, open));
    expect((await history())!.map((r) => [r[0], r[2]])).toEqual([[BARNABY.name, "Still out"], [AURELIO.name, `Returned ${today}`]]);
  });

  it("leaves an undone loan out, and draws no box for a piece whose only loan was undone or that nobody has had", async () => {
    expect(await history()).toBeNull();
    const wrong = await lend(AURELIO);
    expect(await history()).toEqual([[AURELIO.name, today, "Still out"]]);
    expect(await undoLend(wrong, op())).toMatchObject({ ok: true });
    expect(await history()).toBeNull();
    expect(await page()).not.toContain("Remove this piece"); // ever lent, as before
    await back(await lend(BARNABY));
    expect(await history()).toEqual([[BARNABY.name, today, `Returned ${today}`]]);
  });

  it("reads a swap's first loan as returned, and as one row still out once the swap is undone", async () => {
    const first = await lend(AURELIO); await ago(first, 10);
    const swapped = await lend(AURELIO, "115", { loanId: first, take: true });
    expect(await history()).toEqual([[AURELIO.name, day(10), `Returned ${today}`]]);
    expect(await history(p115)).toEqual([[AURELIO.name, today, "Still out"]]);
    expect((await justLent(keeper.id, new Date(Date.now() - 60_000)))[0]).toMatchObject({ undo: true });
    expect(await undoLend(swapped, op())).toMatchObject({ ok: true });
    expect(await history()).toEqual([[AURELIO.name, day(10), "Still out"]]);
    expect(await history(p115)).toBeNull();
  });

  it("is one row still out once Take back is undone", async () => {
    const loan = await lend(AURELIO); await ago(loan, 10); await back(loan);
    expect(await history()).toEqual([[AURELIO.name, day(10), `Returned ${today}`]]);
    const press = (await justTakenBack(keeper.id))[0]!;
    expect(await undoTakeBack(press.loanId, press.moment, op())).toMatchObject({ ok: true });
    expect(await history()).toEqual([[AURELIO.name, day(10), "Still out"]]);
  });

  it("keeps the Lost row of a piece put back in use, with the next loan above it", async () => {
    const loan = await lend(AURELIO); await ago(loan, 50);
    expect(await markLost(loan, op())).toMatchObject({ ok: true });
    const lostRow = [AURELIO.name, day(50), `Lost ${today}`];
    expect(await history()).toEqual([lostRow]);
    expect(await putBackInUse(loan, op())).toMatchObject({ ok: true });
    expect(await history()).toEqual([lostRow]);
    await lend(BARNABY);
    expect(await history()).toEqual([[BARNABY.name, today, "Still out"], lostRow]);
  });

  it("is there for a piece set aside or retired, and for a retired item's", async () => {
    await back(await lend(AURELIO)); await back(await lend(BARNABY, "115"));
    const row = [[AURELIO.name, today, `Returned ${today}`]];
    expect(await movePiece(p114, "set_aside", op())).toMatchObject({ ok: true });
    expect(await history()).toEqual(row);
    expect(await movePiece(p114, "back_in_use", op())).toMatchObject({ ok: true });
    expect(await movePiece(p114, "retire", op())).toMatchObject({ ok: true });
    expect(await history()).toEqual(row);
    expect(await retireItem(itemId, op())).toMatchObject({ ok: true });
    expect(await history()).toEqual(row);
    expect(await history(p115)).toEqual([[BARNABY.name, today, `Returned ${today}`]]);
  });
});

describe("a student on the list", () => {
  const change = async (s: Student, set: Partial<typeof student.$inferInsert>) => db.update(student).set(set).where(eq(student.id, await studentRecord(s.qboId)));

  it("keeps their rows when they move family, and the old family is named nowhere", async () => {
    await back(await lend(AURELIO)); await lend(AURELIO);
    const before = await history();
    await change(AURELIO, { familyId: b.identity.familyId });
    expect(await history()).toEqual(before);
    await change(AZALEA, { name: AURELIO.name }); // one name, two students: the family told apart by is today's
    const html = await page();
    expect(rowsIn(html)!.map((r) => r[0])).toEqual(Array(2).fill(`${AURELIO.name}, ${FAMILY_B.family.name}`));
    expect(html).not.toContain(FAMILY_A.family.name);
  });

  it("is told from another of the same name by their family, whether or not the other had the piece", async () => {
    await back(await lend(AURELIO));
    await change(BARNABY, { name: AURELIO.name.toUpperCase() });
    expect((await history())!.map((r) => r[0])).toEqual([`${AURELIO.name}, ${FAMILY_A.family.name}`]);
  });

  it("is marked once they, or their family, are no longer active", async () => {
    await back(await lend(AURELIO)); await lend(BARNABY);
    await change(AURELIO, { active: false });
    await db.update(family).set({ active: false }).where(eq(family.id, b.identity.familyId));
    expect((await history())!.map((r) => r[0])).toEqual([`${BARNABY.name}, no longer active`, `${AURELIO.name}, no longer active`]);
  });

  it("reads as today's name, as text, and in words when the portal knows none", async () => {
    await back(await lend(AURELIO)); await back(await lend(BARNABY));
    await change(AURELIO, { name: "<b>Aurelio</b> Renamed" });
    await change(BARNABY, { name: null });
    const html = await page();
    expect(html).toContain("&lt;b&gt;Aurelio&lt;/b&gt; Renamed");
    expect(rowsIn(html)![0]![0]).toBe("A student whose name the portal doesn't know");
  });
});

describe("who may read it", () => {
  it("is anyone with Lent.Items.Read alone, no one without it, and no one while lending is off; opening it writes no audit row", async () => {
    await back(await lend(AURELIO));
    const rows = async () => (await db.select({ n: count() }).from(auditLog))[0]!.n;
    asStaff(await staffWith("reader@club.example", ["Lent.Items.Read"]));
    const before = await rows();
    expect(await history()).toEqual([[AURELIO.name, today, `Returned ${today}`]]);
    expect(await rows()).toBe(before);
    expect(await pageOutcome(LentPiecePage, { params: { pieceId: itemId } })).toEqual({ notFound: true });
    asStaff(await staffWith("other@club.example", ["Roster.Read"]));
    await expect(page()).rejects.toThrow("/refused");
    asStaff(keeper);
    await lending(false);
    expect(await pageOutcome(LentPiecePage, { params: { pieceId: p114 } })).toEqual({ notFound: true });
  });

  it("answers only what the table draws: no id, no contact detail and no staff member", async () => {
    await back(await lend(AURELIO)); await lend(BARNABY);
    expect(await pieceLoans(p114)).toEqual([
      { student: BARNABY.name, active: true, lentOn: today, ended: null },
      { student: AURELIO.name, active: true, lentOn: today, ended: { how: "returned", on: today } },
    ]);
    const html = await page(), ids = await db.select({ student: student.id, family: student.familyId }).from(student).orderBy(asc(student.id));
    for (const never of [...ids.flatMap((i) => [String(i.student), String(i.family)]), FAMILY_A.parent.name, FAMILY_A.parent.email, FAMILY_B.parent.name, FAMILY_B.parent.email, FAMILY_A.family.name, FAMILY_B.family.name]) expect(html).not.toContain(never);
  });

  it("is staff alone: a family with the piece never reads who had it before, and the family that had it reads nothing of it", async () => {
    await back(await lend(BARNABY)); await lend(AURELIO);
    expect((await history())!.map((r) => r[0])).toEqual([AURELIO.name, BARNABY.name]);
    const pages = async (who: SeededParent) => { asParent(who.identity); return [await renderPage(FamilyPage), await renderPage(CalendarPage), await renderPage(HomePage), await renderPage(SeasonPage)]; };
    const mine = await pages(a);
    expect(mine[0]).toContain("Marching jacket HX71 114");
    for (const html of mine) { expect(html).not.toContain(BARNABY.name); expect(html).not.toContain("Who has had it"); }
    for (const html of await pages(b)) for (const never of ["HX71", p114, itemId, AURELIO.name]) expect(html).not.toContain(never);
  });
});
