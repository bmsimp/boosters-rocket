import { describe, it, expect, beforeEach } from "vitest";
import { asc, eq, isNull, like } from "drizzle-orm";
import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, family, lentItem, lentLoan, lentPiece, role, roleAssignment, roleRule, student } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { justLent, lendPieces } from "@/lib/lent/hand-out";
import { justTakenBack, piecesOut, takeBack, undoTakeBack } from "@/lib/lent/take-back";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { changeBackByAction, movePieceAction, retireItemAction, takeBackAction, takeBackManyAction, undoLendAction, undoTakeBackAction } from "@/app/staff/(app)/lent/actions";
import LentItemsPage from "@/app/staff/(app)/lent/page";
import TakeBackPage from "@/app/staff/(app)/lent/in/page";
import LentItemPage from "@/app/staff/(app)/lent/[itemId]/page";
import LentPiecePage from "@/app/staff/(app)/lent/pieces/[pieceId]/page";
import RosterEntryPage from "@/app/staff/(app)/roster/[id]/page";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { studentRecord } from "../helpers/volunteer";
import { lending, seedLentItem, seedLoan } from "../helpers/lent";

/**
 * Lent items, slice L3 (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 2): Take back, one piece, all a
 * student has, or many ticked; its Undo; and a loan's back-by date. The staff home's line is in staff-home.test.ts.
 */
type Staff = { id: string; name: string; email: string };
const PERM = "Lent.Items.ReadWrite" as const;
const op = (s: Staff) => ({ actor: { door: "staff" as const, id: s.id, label: s.email }, ip: null, permission: PERM });
const audits = () => db.select().from(auditLog).where(like(auditLog.action, "lent.loan.%")).orderBy(asc(auditLog.id));
const NOT_FROM_PAGE = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const [aurelio, azalea] = FAMILY_A.students.map((s) => s.qboId) as [string, string], barnaby = FAMILY_B.students[0]!.qboId;

async function staffWith(email: string, ...patterns: string[]): Promise<Staff> {
  const s = await seedStaff({ email, name: email.split("@")[0] });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}
/** Who has what now: "Marching jacket 114: Aurelio Alderquist". */
const out = async () => (await db.select({ item: lentItem.name, number: lentPiece.number, who: student.name }).from(lentLoan).innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId))
  .innerJoin(lentItem, eq(lentItem.id, lentPiece.itemId)).innerJoin(student, eq(student.id, lentLoan.studentId)).where(isNull(lentLoan.endedOn))).map((r) => `${r.item} ${r.number}: ${r.who}`).sort();
const loan = async (id: string) => (await db.select().from(lentLoan).where(eq(lentLoan.id, id)))[0]!;
const rowsOf = (r: Awaited<ReturnType<typeof takeBackManyAction>>) => { if (!r.ok) throw new Error(r.errors.join()); return r; };

let a: SeededParent, keeper: Staff, second: Staff;
let jacket: Awaited<ReturnType<typeof seedLentItem>>, bibs: typeof jacket, shako: typeof jacket;
/** Aurelio's three loans, due in 20 days, lent by hand. */
let j114: string, b208: string, s31: string;
const lend = async (customer: string, itemId: string, number: string, by = keeper) =>
  lendPieces({ studentId: String(await studentRecord(customer)), groupId: null, backBy: null, boxes: [{ itemId, number, swap: null }] }, op(by));
const last = async (who = keeper) => (await justTakenBack(who.id))[0]!;

beforeEach(async () => {
  await resetDb();
  a = await seedSignedInParent(FAMILY_A);
  await seedSignedInParent(FAMILY_B);
  await lending(true);
  keeper = await staffWith("keeper@club.example", PERM);
  second = await staffWith("second@club.example", PERM);
  jacket = await seedLentItem("Marching jacket", ["114", "115", "118"], { size: "M" });
  bibs = await seedLentItem("Bib pants", ["114", "208"]);
  shako = await seedLentItem("Shako", ["31"]);
  j114 = await seedLoan(jacket.pieces["114"]!, aurelio, keeper.id, { backInDays: 20 });
  b208 = await seedLoan(bibs.pieces["208"]!, aurelio, keeper.id, { backInDays: 20 });
  s31 = await seedLoan(shako.pieces["31"]!, aurelio, keeper.id, { backInDays: 20 });
  asStaff(keeper);
});

describe("taking back", () => {
  it("ends one piece's loan, audited, and the piece can be lent to another student at once", async () => {
    expect(await takeBackAction([j114])).toEqual({ ok: true, message: "Marching jacket 114 is back from Aurelio Alderquist." });
    expect(await loan(j114)).toMatchObject({ endedHow: "returned", endedBy: keeper.id, endedOn: await clubToday() });
    const rows = await audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "lent.loan.back", permission: PERM, targetType: "student", targetId: String(await studentRecord(aurelio)), actorId: keeper.id,
      before: { student: "Aurelio Alderquist", loanId: j114, item: "Marching jacket", number: "114" }, after: { how: "returned" } });
    expect(await lend(barnaby, jacket.itemId, "114")).toMatchObject({ ok: true });
    expect(await out()).toContain("Marching jacket 114: Barnaby Brackenmoor");
  });

  it("takes a piece back once when two press at once, with one audit row, and tells the second it is back already", async () => {
    const both = await Promise.all([takeBack([j114], op(keeper)), takeBack([j114], op(second))]);
    expect(both.every((r) => r.ok)).toBe(true);
    expect(both.map((r) => r.ok && r.message).sort()).toEqual(["Marching jacket 114 is back already, so nothing changed.", "Marching jacket 114 is back from Aurelio Alderquist."]);
    expect(await audits()).toHaveLength(1);
  });

  it("is about the loan: an old page's press leaves a piece lent again alone, and says who has it", async () => {
    await takeBackAction([j114]);
    await lend(barnaby, jacket.itemId, "114");
    const before = await audits();
    expect(await takeBackAction([j114])).toEqual({ ok: false, errors: ["Marching jacket 114 is back already and is lent to Barnaby Brackenmoor now, so nothing changed."] });
    expect(await out()).toContain("Marching jacket 114: Barnaby Brackenmoor");
    expect(await audits()).toHaveLength(before.length);
  });

  it("all of a student's is one press of the pieces listed alone, whatever else they were lent since", async () => {
    await lend(aurelio, bibs.itemId, "114", second).then((r) => expect(r.ok).toBe(false)); // a second bib is a swap to answer
    await seedLoan(jacket.pieces["115"]!, aurelio, keeper.id);
    expect(await takeBackAction([j114, b208, s31])).toEqual({ ok: true, message: "Bib pants 208, marching jacket 114 and shako 31 are back from Aurelio Alderquist." });
    expect(await out()).toEqual(["Marching jacket 115: Aurelio Alderquist"]);
    expect((await audits()).map((r) => r.action)).toEqual(["lent.loan.back", "lent.loan.back", "lent.loan.back"]);
    expect(new Set((await db.select({ at: lentLoan.updatedAt }).from(lentLoan).where(eq(lentLoan.endedHow, "returned"))).map((r) => r.at.getTime())).size).toBe(1);
  });

  it("all of a student's takes what is still out and says what wasn't", async () => {
    await takeBackAction([j114]);
    await takeBackAction([s31]);
    await lend(barnaby, shako.itemId, "31");
    expect(await takeBackAction([j114, b208, s31])).toEqual({ ok: true, message: "Bib pants 208 is back from Aurelio Alderquist. Marching jacket 114 was back already. Shako 31 is lent to Barnaby Brackenmoor now, so it wasn't taken back." });
    expect(await out()).toEqual(["Shako 31: Barnaby Brackenmoor"]);
  });

  it("saves none of a set when one of its loans isn't there or is another student's", async () => {
    const other = await seedLoan(jacket.pieces["118"]!, barnaby, keeper.id);
    expect(await takeBackAction([j114, other])).toEqual({ ok: false, errors: ["Take back one student's pieces at a time."] });
    expect(await takeBackAction([j114, crypto.randomUUID()])).toEqual({ ok: false, errors: ["That loan isn't there any more. Reload the page."] });
    expect(await out()).toHaveLength(4);
    expect(await audits()).toEqual([]);
  });

  it("finds and takes back what a student or family no longer active has", async () => {
    await db.update(student).set({ active: false }).where(eq(student.id, await studentRecord(aurelio)));
    const other = await seedLoan(jacket.pieces["118"]!, azalea, keeper.id);
    await db.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId));
    expect((await piecesOut()).map((p) => [p.number, p.active])).toEqual([["208", false], ["114", false], ["31", false], ["118", false]]);
    expect(await renderPage(TakeBackPage, { searchParams: { q: "114" } })).toContain("No longer active");
    expect(await takeBackAction([j114, b208, s31])).toMatchObject({ ok: true });
    expect(await takeBackAction([other])).toMatchObject({ ok: true });
    // Undo opens it as it was, though they are inactive.
    const row = await last();
    expect(await undoTakeBackAction(row.loanId, row.moment)).toEqual({ ok: true, message: "Azalea Alderquist has marching jacket 118 again." });
  });

  it("is refused while lending is off, to a reader and a parent, and for anything no page sends", async () => {
    for (const bad of [null, "x", [], ["x"], [7], j114, Array.from({ length: 201 }, () => crypto.randomUUID())]) expect(await takeBackAction(bad), JSON.stringify(bad)).toEqual(NOT_FROM_PAGE);
    for (const bad of [null, [], ["x"]]) expect(await takeBackManyAction(bad)).toEqual(NOT_FROM_PAGE);
    for (const [id, moment] of [["x", "2026-12-01T00:00:00.000000Z"], [j114, "yesterday"], [j114, null], [j114, "2026-12-01T00:00:00.000Z"]]) expect(await undoTakeBackAction(id, moment)).toEqual(NOT_FROM_PAGE);
    for (const bad of [null, "", { to: "date", backBy: 7 }, { to: "date", backBy: "2026-02-30" }, { to: "", backBy: "" }, { backBy: "" }, {}]) expect(await changeBackByAction([j114], bad)).toEqual(NOT_FROM_PAGE);
    await takeBackAction([s31]);
    const row = await last(), presses = [() => takeBackAction([j114]), () => undoTakeBackAction(row.loanId, row.moment), () => takeBackManyAction([j114]), () => changeBackByAction([j114], { to: "none", backBy: "" })];
    await lending(false);
    for (const [i, press] of presses.entries()) expect(JSON.stringify(await press()), String(i)).toContain("Lending is turned off");
    await lending(true);
    asStaff(await staffWith("reader@club.example", "Lent.Items.Read"));
    for (const press of presses) await expect(press()).rejects.toBeInstanceOf(AccessDenied);
    asParent(a.identity);
    for (const press of presses) await expect(press()).rejects.toBeInstanceOf(AccessDenied);
    expect(await out()).toHaveLength(2);
    expect(await audits()).toHaveLength(1);
  });
});

describe("Undo", () => {
  it("opens the same loans again, the whole press, with their back-by date, audited", async () => {
    const before = await loan(j114);
    await takeBackAction([j114, b208]);
    const row = await last();
    expect(row).toMatchObject({ student: "Aurelio Alderquist", undo: true, pieces: [{ item: "Bib pants", number: "208" }, { item: "Marching jacket", number: "114" }] });
    expect(await undoTakeBackAction(row.loanId, row.moment)).toEqual({ ok: true, message: "Aurelio Alderquist has bib pants 208 and marching jacket 114 again." });
    expect(await loan(j114)).toMatchObject({ endedOn: null, endedHow: null, endedBy: null, backBy: before.backBy, studentId: before.studentId, lentBy: before.lentBy });
    expect(await db.select().from(lentLoan)).toHaveLength(3);
    expect((await audits()).at(-1)).toMatchObject({ action: "lent.loan.undo", targetType: "student", targetId: String(before.studentId), before: { student: "Aurelio Alderquist", how: "returned" },
      after: { lentAgain: [{ number: "208", loanId: b208 }, { number: "114", loanId: j114 }] } });
    expect(await justTakenBack(keeper.id)).toEqual([]);
    expect(await undoTakeBackAction(row.loanId, row.moment)).toEqual({ ok: true, message: "That was undone already, so nothing changed." });
    expect(await audits()).toHaveLength(3);
  });

  it("names the press: an old page's Undo never reverses a later taking back of the same loan", async () => {
    await takeBackAction([j114]);
    const first = await last();
    await undoTakeBackAction(first.loanId, first.moment);
    await takeBackAction([j114]);
    const later = await last();
    expect(later.loanId).toBe(first.loanId);
    expect(later.moment).not.toBe(first.moment);
    expect(await undoTakeBackAction(first.loanId, first.moment)).toEqual({ ok: true, message: "That was undone already, so nothing changed." });
    expect((await loan(j114)).endedHow).toBe("returned");
    expect(await undoTakeBackAction(later.loanId, later.moment)).toMatchObject({ ok: true });
    expect((await loan(j114)).endedOn).toBeNull();
  });

  it("is refused in words, changing nothing, once a piece of the press has moved on, and for someone else's", async () => {
    await takeBackAction([j114, b208]);
    const row = await last(), undo = () => undoTakeBackAction(row.loanId, row.moment);
    expect(await undoTakeBack(row.loanId, row.moment, op(second))).toEqual({ ok: false, errors: ["You can only undo what you took back yourself."] });
    await movePieceAction(jacket.pieces["114"], "set_aside");
    expect(await undo()).toEqual({ ok: false, errors: ["Marching jacket 114 is set aside now, so this can't be undone."] });
    expect(await last()).toMatchObject({ undo: false });
    await movePieceAction(jacket.pieces["114"], "back_in_use");
    await lend(barnaby, jacket.itemId, "114");
    expect(await undo()).toEqual({ ok: false, errors: ["Marching jacket 114 is lent to Barnaby Brackenmoor now, so this can't be undone."] });
    // Back from Barnaby, so free again; but he had it last, so the press before can't give it to Aurelio.
    await takeBackAction([(await piecesOut()).find((p) => p.number === "114")!.loanId]);
    expect((await justTakenBack(keeper.id)).map((r) => [r.student, r.undo])).toEqual([["Barnaby Brackenmoor", true], ["Aurelio Alderquist", false]]);
    expect(await undo()).toEqual({ ok: false, errors: ["Marching jacket 114 was lent to Barnaby Brackenmoor since, so this can't be undone."] });
    await movePieceAction(jacket.pieces["114"], "retire");
    expect(await undo()).toEqual({ ok: false, errors: ["Marching jacket 114 is retired now, so this can't be undone."] });
    await db.update(lentPiece).set({ state: "ready" }).where(eq(lentPiece.id, jacket.pieces["114"]!));
    expect(await retireItemAction(bibs.itemId)).toMatchObject({ ok: true });
    expect(await undo()).toEqual({ ok: false, errors: ["Bib pants is retired now, so this can't be undone."] });
    expect(await out()).toEqual(["Shako 31: Aurelio Alderquist"]);
  });

  it("can still be undone after the piece was lent to someone by mistake and that was undone", async () => {
    await takeBackAction([j114]);
    const row = await last();
    await lend(barnaby, jacket.itemId, "114");
    await undoLendAction((await piecesOut()).find((p) => p.number === "114")!.loanId);
    expect(await last()).toMatchObject({ undo: true });
    expect(await undoTakeBackAction(row.loanId, row.moment)).toMatchObject({ ok: true });
    expect(await out()).toContain("Marching jacket 114: Aurelio Alderquist");
  });

  it("keeps Hand out's own Undo working: after a piece is taken back and that undone, and with a swap in neither list twice", async () => {
    await lend(barnaby, jacket.itemId, "115");
    const lent = async () => (await justLent(keeper.id, new Date(Date.now() - 60_000)))[0]!;
    const swapAsked = await lend(barnaby, jacket.itemId, "118");
    if (swapAsked.ok || !swapAsked.swap) throw new Error("no swap was asked about");
    await lendPieces({ studentId: String(await studentRecord(barnaby)), groupId: null, backBy: null, boxes: [{ itemId: jacket.itemId, number: "118", swap: { loanId: swapAsked.swap.loanId, take: true } }] }, op(keeper));
    expect(await justTakenBack(keeper.id)).toEqual([]); // a swap is Hand out's to undo
    const given = await lent();
    await takeBackAction([given.loanId]);
    expect(await undoLendAction(given.loanId)).toMatchObject({ ok: false });
    const row = await last();
    expect(row.pieces.map((p) => p.number)).toEqual(["118"]);
    await undoTakeBackAction(row.loanId, row.moment);
    await changeBackByAction([given.loanId], { to: "date", backBy: daysAfter(await clubToday(), 5) });
    expect(await undoLendAction(given.loanId)).toEqual({ ok: true, message: "Marching jacket 118 isn't lent to Barnaby Brackenmoor any more. Barnaby has marching jacket 115 again." });
  });

  it("lists this person's last five presses of the last day", async () => {
    const { pieces } = await seedLentItem("Plume", ["1", "2", "3", "4", "5", "6"]);
    for (const n of ["1", "2", "3", "4", "5", "6"]) await takeBackAction([await seedLoan(pieces[n]!, barnaby, second.id)]);
    expect((await justTakenBack(keeper.id)).map((r) => r.pieces[0]!.number)).toEqual(["6", "5", "4", "3", "2"]);
    expect(await justTakenBack(second.id)).toEqual([]);
    expect(await justTakenBack(keeper.id, new Date(Date.now() + 25 * 3_600_000))).toEqual([]);
  });
});

describe("many at once", () => {
  it("takes back each ticked piece by the single press, skipping one that is back or lent again and stopping no other", async () => {
    const other = await seedLoan(jacket.pieces["118"]!, barnaby, keeper.id);
    await takeBackAction([b208]);
    await takeBackAction([s31]);
    await lend(barnaby, shako.itemId, "31");
    const r = rowsOf(await takeBackManyAction([b208, j114, s31, other]));
    expect(r.message).toBe("2 taken back, 2 skipped.");
    expect(r.rows).toEqual([{ id: b208, outcome: "skipped", why: "Bib pants 208 is back already, so nothing changed." }, { id: j114, outcome: "done" },
      { id: s31, outcome: "skipped", why: "Shako 31 is back already and is lent to Barnaby Brackenmoor now, so nothing changed." }, { id: other, outcome: "done" }]);
    expect(await out()).toEqual(["Shako 31: Barnaby Brackenmoor"]);
    expect((await justTakenBack(keeper.id)).map((x) => x.pieces.length)).toEqual([1, 1, 1, 1]);
  });

  it("changes the back-by date, audited with before and after, and it shows on the item's page, the piece's and the family's, Late with it", async () => {
    const today = await clubToday(), was = (await loan(j114)).backBy, next = daysAfter(today, 3), other = await seedLoan(jacket.pieces["118"]!, barnaby, keeper.id, { backInDays: 3 });
    await takeBackAction([s31]);
    const r = rowsOf(await changeBackByAction([j114, other, s31], { to: "date", backBy: next }));
    expect(r.message).toBe("2 done, 1 skipped.");
    expect(r.rows).toEqual([{ id: j114, outcome: "done" }, { id: other, outcome: "done", said: "Had that date already" }, { id: s31, outcome: "skipped", why: "Shako 31 isn't lent to Aurelio any more, so its date didn't change." }]);
    const rows = (await audits()).filter((x) => x.action === "lent.loan.date");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetType: "student", targetId: String(await studentRecord(aurelio)), before: { student: "Aurelio Alderquist", number: "114", backBy: was }, after: { backBy: next } });
    asStaff(await staffWith("both@club.example", "Roster.Read", PERM));
    const pages = () => Promise.all([renderPage(LentItemPage, { params: { itemId: jacket.itemId } }), renderPage(LentPiecePage, { params: { pieceId: jacket.pieces["114"]! } }), renderPage(RosterEntryPage, { params: { id: String(a.identity.familyId) } })]);
    for (const html of await pages()) { expect(html).toContain(`dateTime="${next}"`); expect(html).not.toContain("badge-late"); }
    await db.update(lentLoan).set({ backBy: daysAfter(today, -1) }).where(eq(lentLoan.id, j114));
    for (const html of await pages()) expect(html).toContain("badge-late");
    asStaff(keeper);
    // A day gone by is refused before any row; none takes the date off.
    expect(await changeBackByAction([j114], { to: "date", backBy: daysAfter(today, -1) })).toEqual({ ok: false, errors: ["Choose today or a later day, or No date."] });
    // An empty date takes none off: No date is a choice of its own.
    expect(await changeBackByAction([j114], { to: "date", backBy: "" })).toEqual({ ok: false, errors: ["Choose today or a later day, or No date."] });
    expect((await loan(j114)).backBy).not.toBeNull();
    expect(rowsOf(await changeBackByAction([j114], { to: "date", backBy: today })).message).toBe("1 done.");
    expect(rowsOf(await changeBackByAction([j114], { to: "none", backBy: "" })).message).toBe("1 done.");
    expect((await loan(j114)).backBy).toBeNull();
  });
});

describe("the pages", () => {
  const page = (q?: string) => renderPage(TakeBackPage, { searchParams: q === undefined ? {} : { q } });
  const words = (html: string) => html.replace(/<[^>]+>/g, "").replaceAll("&#x27;", "'");

  it("finds by a whole number, naming the item, the student and the date, and by part of a name, with all they have", async () => {
    await seedLoan(bibs.pieces["114"]!, barnaby, keeper.id);
    const byNumber = await page("114");
    expect(words(byNumber)).toContain("Bib pants 114Barnaby Brackenmoor");
    expect(words(byNumber)).toContain("Marching jacket 114Aurelio Alderquist · Back by ");
    expect(words(byNumber)).toContain("Take back 114");
    expect(byNumber).not.toContain("Take back all");
    expect(byNumber).not.toContain("Shako 31"); // that number's pieces, not the rest of the set
    expect(words(await page("aur"))).toContain("Take back all 3 pieces from Aurelio Alderquist");
    expect(await page("barn")).not.toContain("Take back all"); // one piece needs no second button
    expect(words(await page("11"))).toContain("Nothing with number 11 is out.");
    expect(words(await page("115"))).toContain("Nothing with number 115 is out.");
    expect(words(await page("zz"))).toContain("No student by that name has anything out.");
    expect(words(await page())).not.toMatch(/Nothing with|No student/);
  });

  it("tells two students of one name apart by their family, though one has nothing out", async () => {
    expect((await piecesOut()).every((p) => p.family === undefined)).toBe(true);
    await db.update(student).set({ name: "Aurelio Alderquist" }).where(eq(student.id, await studentRecord(barnaby)));
    expect((await piecesOut()).map((p) => p.family)).toEqual(Array(3).fill("Alderquist Family"));
    await seedLoan(jacket.pieces["118"]!, barnaby, keeper.id);
    const html = words(await page("aurelio"));
    expect(html).toContain("Aurelio Alderquist, Alderquist Family");
    expect(html).toContain("Aurelio Alderquist, Brackenmoor Family");
    expect(html).toContain("Take back all 3 pieces");
    expect(html).not.toContain("Take back all 4");
  });

  it("is reached from Lent items while anything is lent, and from a lent piece's page, by someone who may; Not found while lending is off", async () => {
    const list = () => renderPage(LentItemsPage), piece = () => renderPage(LentPiecePage, { params: { pieceId: jacket.pieces["114"]! } }), item = () => renderPage(LentItemPage, { params: { itemId: jacket.itemId } });
    expect(await list()).toContain('href="/staff/lent/in"');
    expect(await piece()).toContain("Take back");
    expect(await item()).toContain("Select 114");
    expect(await item()).not.toContain("Select 115"); // ready: nothing to take back
    asStaff(await staffWith("reader@club.example", "Lent.Items.Read"));
    for (const html of [await list(), await piece(), await item()]) expect(html).not.toMatch(/Take back|\/staff\/lent\/in|Select 114/);
    await expect(page()).rejects.toThrow();
    asStaff(keeper);
    await takeBackAction([j114, b208, s31]);
    expect(await list()).not.toContain("/staff/lent/in");
    expect(await piece()).not.toContain("Take back");
    expect(await item()).not.toContain("Select ");
    const empty = await page();
    expect(empty).toContain("Nothing is lent.");
    expect(empty).toContain(`href="/staff/lent/pieces/${jacket.pieces["114"]}"`);
    await lending(false);
    expect(await pageOutcome(TakeBackPage)).toEqual({ notFound: true });
  });
});
