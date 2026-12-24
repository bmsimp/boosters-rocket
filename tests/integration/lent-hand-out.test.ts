import { describe, it, expect, beforeEach } from "vitest";
import { and, asc, eq, isNull, like } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, clubGroup, family, lentItem, lentLoan, lentPiece, role, roleAssignment, roleRule, student } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { handOutStudents, justLent, lendPieces, stillWithout, undoLend, type HandOutAnswer, type HandOutPress } from "@/lib/lent/hand-out";
import { stillHas } from "@/lib/lent/on-records";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { lendAction, undoLendAction } from "@/app/staff/(app)/lent/actions";
import LentItemsPage from "@/app/staff/(app)/lent/page";
import HandOutPage from "@/app/staff/(app)/lent/out/page";
import RosterEntryPage from "@/app/staff/(app)/roster/[id]/page";
import { LentNote } from "@/app/staff/(app)/roster/lent-note";
import { accountingOff, resetDb, seedStaff, untilALockIsAwaited } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { join } from "../helpers/groups";
import { studentRecord } from "../helpers/volunteer";
import { endLoan, lending, seedLentItem, seedLoan } from "../helpers/lent";

/**
 * Lent items, slice L2 (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 2): Hand out, its swap and Undo;
 * the family page's box; and what is said before a press that makes someone inactive.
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
const loansOf = (pieceId: string) => db.select().from(lentLoan).where(eq(lentLoan.pieceId, pieceId)).orderBy(asc(lentLoan.createdAt));

let a: SeededParent, keeper: Staff, second: Staff;
let jacket: Awaited<ReturnType<typeof seedLentItem>>, bibs: typeof jacket, shako: typeof jacket;
/** A press as the form sends it: what is typed for each item, and the swaps answered. */
async function press(customer: string, typed: { jacket?: string; bibs?: string; shako?: string }, more: Partial<HandOutPress> & { swaps?: Record<string, { loanId: string; take: boolean }> } = {}): Promise<HandOutPress> {
  const { swaps = {}, ...over } = more;
  const box = (itemId: string, number = "") => ({ itemId, number, swap: swaps[itemId] ?? null });
  return { studentId: String(await studentRecord(customer)), groupId: null, backBy: null, boxes: [box(jacket.itemId, typed.jacket), box(bibs.itemId, typed.bibs), box(shako.itemId, typed.shako)], ...over };
}
const handOut = async (...p: Parameters<typeof press>): Promise<HandOutAnswer> => lendAction(await press(...p));
const swapOf = (r: HandOutAnswer) => { if (r.ok || !r.swap) throw new Error(`no swap was asked about: ${JSON.stringify(r)}`); return r.swap; };

beforeEach(async () => {
  await resetDb();
  a = await seedSignedInParent(FAMILY_A);
  await seedSignedInParent(FAMILY_B);
  await lending(true);
  keeper = await staffWith("keeper@club.example", PERM);
  second = await staffWith("second@club.example", PERM);
  jacket = await seedLentItem("Marching jacket", ["114", "115", "118", "123"], { size: "M" });
  bibs = await seedLentItem("Bib pants", ["204", "208"]);
  shako = await seedLentItem("Shako", ["31", "T-7"]);
  asStaff(keeper);
});

describe("lending a set", () => {
  it("saves every piece typed in one press, a box left empty, audited in one row that names the student", async () => {
    const backBy = daysAfter(await clubToday(), 40);
    expect(await handOut(aurelio, { jacket: " 114 ", bibs: "208", shako: "" }, { backBy })).toEqual({ ok: true, message: "Aurelio Alderquist has marching jacket 114 and bib pants 208." });
    expect(await out()).toEqual(["Bib pants 208: Aurelio Alderquist", "Marching jacket 114: Aurelio Alderquist"]);
    const [loan] = await loansOf(jacket.pieces["114"]!);
    expect(loan).toMatchObject({ backBy, lentBy: keeper.id, lentOn: await clubToday(), endedOn: null });
    const rows = await audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "lent.loan.give", permission: PERM, targetType: "student", targetId: String(await studentRecord(aurelio)), actorId: keeper.id,
      after: { student: "Aurelio Alderquist", backBy, pieces: [{ item: "Marching jacket", number: "114", loanId: loan!.id }, { item: "Bib pants", number: "208" }] } });
  });

  it("saves nothing unless every number is right, and says what to fix by each box", async () => {
    await seedLoan(jacket.pieces["118"]!, barnaby, keeper.id);
    await db.update(lentPiece).set({ state: "set_aside" }).where(eq(lentPiece.id, bibs.pieces["208"]!));
    const r = await handOut(aurelio, { jacket: "118", bibs: "208", shako: "999" });
    expect(r).toEqual({ ok: false, errors: [], boxes: { [jacket.itemId]: "Marching jacket 118 is lent to Barnaby Brackenmoor.", [bibs.itemId]: "Bib pants 208 is set aside, so it can't be lent.", [shako.itemId]: "No shako has number 999." } });
    // One right number beside a wrong one isn't lent either.
    expect(await handOut(aurelio, { jacket: "114", shako: "999" })).toEqual({ ok: false, errors: [], boxes: { [shako.itemId]: "No shako has number 999." } });
    for (const [state, words] of [["lost", "lost"], ["retired", "retired"]] as const) {
      await db.update(lentPiece).set({ state }).where(eq(lentPiece.id, bibs.pieces["208"]!));
      expect(await handOut(aurelio, { bibs: "208" })).toMatchObject({ boxes: { [bibs.itemId]: `Bib pants 208 is ${words}, so it can't be lent.` } });
    }
    expect(await out()).toEqual(["Marching jacket 118: Barnaby Brackenmoor"]);
    expect(await audits()).toEqual([]);
    expect(await handOut(aurelio, {})).toEqual({ ok: false, errors: ["Type at least one number."] });
    // Letters are matched in either case.
    expect(await handOut(aurelio, { shako: "t-7" })).toEqual({ ok: true, message: "Aurelio Alderquist has shako T-7." });
  });

  it("makes one loan of two presses at once, and tells the second who has it", async () => {
    const mine = await press(aurelio, { jacket: "114", bibs: "204" }), theirs = await press(barnaby, { jacket: "114", shako: "31" });
    const both = await Promise.all([lendPieces(mine, op(keeper)), lendPieces(theirs, op(second))]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    const winner = both[0]!.ok ? "Aurelio Alderquist" : "Barnaby Brackenmoor";
    expect(both.find((r) => !r.ok)).toEqual({ ok: false, errors: [], boxes: { [jacket.itemId]: `Marching jacket 114 is lent to ${winner}.` } });
    expect((await loansOf(jacket.pieces["114"]!)).length).toBe(1);
    expect(await out()).toHaveLength(2); // the winner's two pieces, and none of the other's
    expect(await audits()).toHaveLength(1);
  });

  it("never waits in a ring: many presses for the same items, their boxes in any order, all answer", async () => {
    const mine = await press(aurelio, { jacket: "114", bibs: "204", shako: "31" }), theirs = await press(barnaby, { jacket: "115", bibs: "208", shako: "T-7" });
    const turned = { ...theirs, boxes: [...theirs.boxes].reverse() };
    const all = await Promise.all([lendPieces(mine, op(keeper)), lendPieces(turned, op(second)), lendPieces(mine, op(keeper)), lendPieces(turned, op(second))]);
    expect(all.every((r) => r.ok)).toBe(true);
    expect(await out()).toHaveLength(6);
    expect(await audits()).toHaveLength(2);
  });

  it("pressed again after its answer was lost says the loans are made, and makes no second one", async () => {
    const same = { jacket: "114", bibs: "208" };
    expect(await handOut(aurelio, same)).toMatchObject({ ok: true });
    expect(await handOut(aurelio, same)).toEqual({ ok: true, message: "Aurelio Alderquist already has marching jacket 114 and bib pants 208, so nothing changed." });
    expect(await db.select().from(lentLoan)).toHaveLength(2);
    expect(await audits()).toHaveLength(1);
    // With one piece more typed, only that one is lent.
    expect(await handOut(aurelio, { ...same, shako: "31" })).toEqual({ ok: true, message: "Aurelio Alderquist has shako 31. Aurelio already had marching jacket 114 and bib pants 208." });
    expect(await db.select().from(lentLoan)).toHaveLength(3);
  });

  it("checks the student, their family, the group and the item again, and holds the student while it does", async () => {
    const studentId = await studentRecord(aurelio), GONE = { ok: false, errors: [], student: "That student isn't active in the club any more. Choose another." };
    const [group] = await db.insert(clubGroup).values({ name: "Brass" }).returning();
    await join(group!.id, azalea);
    expect(await handOut(aurelio, { jacket: "114" }, { groupId: group!.id })).toEqual({ ok: false, errors: [], student: "Aurelio isn't in Brass any more. Choose another student." });
    expect(await handOut(azalea, { jacket: "114" }, { groupId: group!.id })).toMatchObject({ ok: true });
    await db.update(clubGroup).set({ active: false, inactiveSince: await clubToday() }).where(eq(clubGroup.id, group!.id));
    expect(await handOut(azalea, { bibs: "208" }, { groupId: group!.id })).toMatchObject({ ok: false, errors: ["That group isn't there any more. Go back to what you're handing out and choose again."] });
    expect(await handOut(aurelio, { bibs: "208" }, { backBy: daysAfter(await clubToday(), -1) })).toMatchObject({ ok: false, errors: ["The back-by date has passed. Go back to what you're handing out and choose another."] });
    await db.update(lentItem).set({ active: false }).where(eq(lentItem.id, shako.itemId));
    expect(await handOut(aurelio, { shako: "31" })).toMatchObject({ boxes: { [shako.itemId]: "Shako is retired, so it can't be lent." } });

    // Made inactive while the press waits for them: the press sees it.
    let answer: Promise<HandOutAnswer> | undefined;
    const waiting = await press(aurelio, { bibs: "208" });
    await db.transaction(async (tx) => {
      await tx.update(student).set({ active: false }).where(eq(student.id, studentId));
      answer = lendPieces(waiting, op(keeper));
      await untilALockIsAwaited();
    });
    expect(await answer).toEqual(GONE);
    await db.update(student).set({ active: true }).where(eq(student.id, studentId));
    await db.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId));
    expect(await lendPieces(waiting, op(keeper))).toEqual(GONE);
    expect(await lendPieces({ ...waiting, studentId: crypto.randomUUID() }, op(keeper))).toEqual(GONE);
    expect(await out()).toEqual(["Marching jacket 114: Azalea Alderquist"]);
  });

  it("lends to a student moved to another family while the press waits for them", async () => {
    const studentId = await studentRecord(aurelio), waiting = await press(aurelio, { bibs: "208" });
    const [other] = await db.select({ familyId: student.familyId }).from(student).where(eq(student.id, await studentRecord(barnaby)));
    let answer: Promise<HandOutAnswer> | undefined;
    await db.transaction(async (tx) => {
      await tx.update(student).set({ familyId: other!.familyId }).where(eq(student.id, studentId));
      answer = lendPieces(waiting, op(keeper));
      await untilALockIsAwaited();
    });
    expect(await answer).toMatchObject({ ok: true });
  });

  it("is refused while lending is off, to a reader, a stranger and a parent, and for anything no form sends", async () => {
    const good = await press(aurelio, { jacket: "114" }), box = good.boxes[0]!;
    for (const bad of [null, "x", {}, { ...good, boxes: [] }, { ...good, boxes: [box, box] }, { ...good, boxes: [{ ...box, number: 114 }] }, { ...good, boxes: [{ ...box, number: "x".repeat(201) }] },
      { ...good, boxes: [{ ...box, itemId: "x" }] }, { ...good, boxes: [{ ...box, swap: { loanId: "x", take: true } }] }, { ...good, boxes: [{ ...box, swap: "yes" }] }, { ...good, studentId: "7" },
      { ...good, groupId: "" }, { ...good, backBy: "2026-02-30" }, { ...good, boxes: Array.from({ length: 7 }, () => ({ ...box, itemId: crypto.randomUUID() })) }]) {
      expect(await lendAction(bad), JSON.stringify(bad)).toEqual(NOT_FROM_PAGE);
    }
    for (const bad of [null, "x", 7]) expect(await undoLendAction(bad)).toEqual(NOT_FROM_PAGE);
    await lending(false);
    const off = { ok: false, errors: [expect.stringContaining("Lending is turned off")] };
    expect(await lendAction(good)).toEqual(off);
    expect(await undoLendAction(crypto.randomUUID())).toEqual(off);
    await lending(true);
    asStaff(await staffWith("reader@club.example", "Lent.Items.Read"));
    await expect(lendAction(good)).rejects.toBeInstanceOf(AccessDenied);
    await expect(undoLendAction(crypto.randomUUID())).rejects.toBeInstanceOf(AccessDenied);
    asParent(a.identity);
    await expect(lendAction(good)).rejects.toBeInstanceOf(AccessDenied);
    expect(await db.select().from(lentLoan)).toEqual([]);
  });
});

describe("a second one of the same item", () => {
  it("is asked about first, with nothing saved; Swap ends the first loan, starts the second and lends the rest", async () => {
    await handOut(aurelio, { jacket: "114" });
    const [first] = await loansOf(jacket.pieces["114"]!);
    const q = swapOf(await handOut(aurelio, { jacket: "123", bibs: "208" }));
    expect(q).toEqual({ itemId: jacket.itemId, loanId: first!.id, item: "Marching jacket", from: "114", to: "123", who: "Aurelio", rest: true });
    expect(await out()).toEqual(["Marching jacket 114: Aurelio Alderquist"]);
    const r = await handOut(aurelio, { jacket: "123", bibs: "208" }, { swaps: { [jacket.itemId]: { loanId: q.loanId, take: true } } });
    expect(r).toEqual({ ok: true, message: "Aurelio Alderquist has marching jacket 123 and bib pants 208. Marching jacket 114 is back." });
    expect(await out()).toEqual(["Bib pants 208: Aurelio Alderquist", "Marching jacket 123: Aurelio Alderquist"]);
    expect((await loansOf(jacket.pieces["114"]!))[0]).toMatchObject({ endedHow: "returned", endedBy: keeper.id, endedOn: await clubToday() });
    const rows = (await audits()).slice(1);
    expect(rows.map((x) => x.action)).toEqual(["lent.loan.back", "lent.loan.give"]);
    expect(rows[0]).toMatchObject({ targetType: "student", before: { student: "Aurelio Alderquist", item: "Marching jacket", number: "114" }, after: { how: "returned", swappedFor: "123" } });
    // The one taken back can be lent again at once.
    expect(await handOut(barnaby, { jacket: "114" })).toMatchObject({ ok: true });
  });

  it("Keep leaves the first where it is and lends the rest", async () => {
    await handOut(aurelio, { jacket: "114" });
    const { loanId } = swapOf(await handOut(aurelio, { jacket: "123", bibs: "208" }));
    expect(await handOut(aurelio, { jacket: "123", bibs: "208" }, { swaps: { [jacket.itemId]: { loanId, take: false } } }))
      .toEqual({ ok: true, message: "Aurelio Alderquist has bib pants 208. Aurelio keeps marching jacket 114." });
    expect(await out()).toEqual(["Bib pants 208: Aurelio Alderquist", "Marching jacket 114: Aurelio Alderquist"]);
    expect(await handOut(aurelio, { jacket: "123" }, { swaps: { [jacket.itemId]: { loanId, take: false } } })).toEqual({ ok: true, message: "Aurelio Alderquist keeps marching jacket 114. Nothing else was lent." });
  });

  it("asks about one item at a time, each answer standing for the loan it named alone", async () => {
    await handOut(aurelio, { jacket: "114", bibs: "204" });
    const typed = { jacket: "123", bibs: "208" }, one = swapOf(await handOut(aurelio, typed)), swaps = { [one.itemId]: { loanId: one.loanId, take: true } };
    const two = swapOf(await handOut(aurelio, typed, { swaps }));
    expect([one.item, two.item]).toEqual(["Marching jacket", "Bib pants"]);
    // Someone else swapped the jacket meanwhile: the answer was about another loan, so it is asked again.
    const other = swapOf(await lendPieces(await press(aurelio, { jacket: "115" }), op(second)));
    expect(await lendPieces(await press(aurelio, { jacket: "115" }, { swaps: { [jacket.itemId]: { loanId: other.loanId, take: true } } }), op(second))).toMatchObject({ ok: true });
    expect(swapOf(await handOut(aurelio, typed, { swaps: { ...swaps, [two.itemId]: { loanId: two.loanId, take: true } } }))).toMatchObject({ item: "Marching jacket", from: "115", to: "123" });
    expect(await out()).toEqual(["Bib pants 204: Aurelio Alderquist", "Marching jacket 115: Aurelio Alderquist"]);
  });
});

describe("Undo", () => {
  const last = async () => (await justLent(keeper.id, new Date(Date.now() - 60_000)))[0]!;

  it("ends the whole press as undone, audited, and each piece can be lent again at once", async () => {
    await handOut(aurelio, { jacket: "114", bibs: "208" });
    const row = await last();
    expect(row).toMatchObject({ student: "Aurelio Alderquist", undo: true, pieces: [{ item: "Bib pants", number: "208" }, { item: "Marching jacket", number: "114" }] });
    expect(await undoLendAction(row.loanId)).toEqual({ ok: true, message: "Bib pants 208 and marching jacket 114 aren't lent to Aurelio Alderquist any more." });
    expect((await db.select().from(lentLoan)).map((l) => [l.endedHow, l.endedBy, l.endedOn])).toEqual([["undone", keeper.id, await clubToday()], ["undone", keeper.id, await clubToday()]]);
    expect((await audits()).at(-1)).toMatchObject({ action: "lent.loan.undo", targetType: "student", targetId: String(await studentRecord(aurelio)), before: { student: "Aurelio Alderquist", pieces: [{ number: "208" }, { number: "114" }] } });
    expect(await justLent(keeper.id, new Date(Date.now() - 60_000))).toEqual([]);
    // Pressed twice, the second changes nothing.
    expect(await undoLendAction(row.loanId)).toEqual({ ok: true, message: "That was undone already, so nothing changed." });
    expect(await audits()).toHaveLength(2);
    expect(await handOut(barnaby, { jacket: "114", bibs: "208" })).toMatchObject({ ok: true });
  });

  it("of a swap gives the first piece back, and then the press before it can be undone too", async () => {
    await handOut(aurelio, { jacket: "114" });
    const { loanId } = swapOf(await handOut(aurelio, { jacket: "123" }));
    await handOut(aurelio, { jacket: "123" }, { swaps: { [jacket.itemId]: { loanId, take: true } } });
    const row = await last();
    expect(row.pieces).toEqual([{ item: "Marching jacket", number: "123", inPlaceOf: "114" }]);
    expect(await undoLendAction(row.loanId)).toEqual({ ok: true, message: "Marching jacket 123 isn't lent to Aurelio Alderquist any more. Aurelio has marching jacket 114 again." });
    expect(await out()).toEqual(["Marching jacket 114: Aurelio Alderquist"]);
    expect(await loansOf(jacket.pieces["114"]!)).toHaveLength(1); // the same loan, open again
    expect((await audits()).at(-1)).toMatchObject({ after: { how: "undone", lentAgain: [{ number: "114" }] } });
    const before = await last();
    expect(before.loanId).toBe(loanId);
    expect(await undoLendAction(before.loanId)).toMatchObject({ ok: true });
    expect(await out()).toEqual([]);
  });

  it("is refused, changing nothing, once any of it has moved on, and for what someone else lent", async () => {
    await handOut(aurelio, { jacket: "114", bibs: "208" });
    const row = await last();
    asStaff(second);
    expect(await undoLendAction(row.loanId)).toEqual({ ok: false, errors: ["You can only undo what you lent yourself."] });
    asStaff(keeper);
    await endLoan((await loansOf(bibs.pieces["208"]!))[0]!.id, second.id);
    expect(await undoLendAction(row.loanId)).toEqual({ ok: false, errors: ["Bib pants 208 isn't with Aurelio any more, so this can't be undone."] });
    expect(await last()).toMatchObject({ undo: false, pieces: [{ number: "114" }] });

    // The jacket a swap took back is lent to someone else, or set aside, since.
    const { loanId } = swapOf(await handOut(aurelio, { jacket: "123" }));
    await handOut(aurelio, { jacket: "123" }, { swaps: { [jacket.itemId]: { loanId, take: true } } });
    const swap = await last();
    await db.update(lentPiece).set({ state: "set_aside" }).where(eq(lentPiece.id, jacket.pieces["114"]!));
    expect(await undoLendAction(swap.loanId)).toEqual({ ok: false, errors: ["Marching jacket 114 is set aside now, so this can't be undone."] });
    await db.update(lentPiece).set({ state: "ready" }).where(eq(lentPiece.id, jacket.pieces["114"]!));
    await handOut(barnaby, { jacket: "114" });
    expect(await undoLendAction(swap.loanId)).toEqual({ ok: false, errors: ["Marching jacket 114 is lent to Barnaby Brackenmoor now, so this can't be undone."] });
    expect(await out()).toEqual(["Marching jacket 114: Barnaby Brackenmoor", "Marching jacket 123: Aurelio Alderquist"]);
    expect(await undoLend(crypto.randomUUID(), op(keeper))).toMatchObject({ ok: false });
  });
});

describe("the pages", () => {
  const page = (searchParams: Record<string, string | string[]> = {}) => renderPage(HandOutPage, { searchParams });

  it("Hand out is on Lent items once something is ready, for someone who may lend; the page is theirs alone, and Not found while lending is off", async () => {
    expect(await renderPage(LentItemsPage)).toContain('href="/staff/lent/out"');
    await db.update(lentPiece).set({ state: "set_aside" });
    expect(await renderPage(LentItemsPage)).not.toContain("/staff/lent/out");
    expect(await page()).toContain("Nothing is ready to lend.");
    await db.update(lentPiece).set({ state: "ready" });
    asStaff(await staffWith("reader@club.example", "Lent.Items.Read"));
    expect(await renderPage(LentItemsPage)).not.toContain("/staff/lent/out");
    await expect(page()).rejects.toThrow();
    asStaff(keeper);
    await lending(false);
    expect(await pageOutcome(HandOutPage)).toEqual({ notFound: true });
  });

  it("step 1 offers the items and the active groups, and says what to put right with the choices kept", async () => {
    const [brass, old, empty] = await db.insert(clubGroup).values([{ name: "Brass" }, { name: "Old line", active: false, inactiveSince: await clubToday() }, { name: "Drumline" }]).returning();
    await join(brass!.id, aurelio);
    const first = await page();
    expect(first).toContain("What are you handing out?");
    expect(first).toContain("Marching jacket (4 ready to lend)");
    expect(first).toContain("Brass (1 student)");
    expect(first).not.toContain("Old line");
    // The date's hint says what a date does (slice L4).
    expect(first).toContain("Families are reminded 14 and 3 days before. Leave it empty if there isn&#x27;t a date.");
    expect(first).not.toContain("field-error");
    const item = jacket.itemId;
    expect(await page({ since: "1", group: "", back: "" })).toContain("Choose at least one item.");
    const past = await page({ item, group: brass!.id, back: daysAfter(await clubToday(), -1) });
    expect(past).toContain("Choose today or a later day, or leave it empty.");
    expect(past).toMatch(new RegExp(`checked=""[^>]*value="${item}"|value="${item}"[^>]*checked=""`));
    expect(await page({ item, back: "2026-02-30" })).toContain("Choose today or a later day, or leave it empty.");
    for (const group of [old!.id, "x", crypto.randomUUID()]) expect(await page({ item, group })).toContain("That group isn&#x27;t there any more. Choose again.");
    expect(await page({ item, group: empty!.id })).toContain("Drumline has no active students. Choose again.");
    for (const id of ["x", crypto.randomUUID()]) expect(await page({ item: [item, id] })).toContain("An item you chose isn&#x27;t lent any more. Choose again.");
    expect(await page({ item: Array.from({ length: 7 }, () => crypto.randomUUID()) })).toContain("Choose 6 items or fewer.");
  });

  it("a load with the choices is step 2, for everyone or the group alone, with who still has none", async () => {
    const [brass] = await db.insert(clubGroup).values({ name: "Brass" }).returning();
    await join(brass!.id, aurelio);
    await join(brass!.id, azalea);
    await handOut(aurelio, { jacket: "114" });
    const since = String(Math.floor(Date.now() / 1000) - 60), back = daysAfter(await clubToday(), 40);
    const html = await page({ item: [jacket.itemId, shako.itemId], group: brass!.id, back, since });
    expect(html).toContain("For Brass. ");
    expect(html).toContain(back);
    expect(html).toContain("Just lent");
    expect(html).toContain("Marching jacket 114");
    expect(html).toContain("1 student still has no marching jacket.");
    expect(html).toContain("2 students still have no shako.");
    expect(html).toContain("Back to what you&#x27;re handing out");
    expect(html).toMatch(/inputMode="numeric"/i); // the jackets' numbers are digits; shako T-7 isn't, so its box has letters
    expect(html.match(/inputMode="numeric"/gi)).toHaveLength(1);
    // Back to step 1 keeps the choices, and says nothing is wrong.
    const change = await page({ item: jacket.itemId, group: brass!.id, back, since, change: "1" });
    expect(change).toContain("What are you handing out?");
    expect(change).not.toContain("field-error");
    // Another person's page lists what they lent, not what the first did.
    asStaff(second);
    expect(await page({ item: jacket.itemId, since })).toContain("Nothing yet.");
    asStaff(keeper);
    // This visit's alone.
    expect(await justLent(keeper.id, new Date(Date.now() + 5_000))).toEqual([]);
  });

  it("offers active students of active families alone, telling two of one name apart by their family", async () => {
    const all = await handOutStudents(null);
    expect(all.map((s) => s.name)).toEqual(["Aurelio Alderquist", "Azalea Alderquist", "Barnaby Brackenmoor", "Briseis Brackenmoor"]);
    expect(all.every((s) => s.family === undefined)).toBe(true);
    await db.update(student).set({ name: "Aurelio Alderquist" }).where(eq(student.id, await studentRecord(barnaby)));
    await db.update(student).set({ active: false }).where(eq(student.id, await studentRecord(azalea)));
    expect((await handOutStudents(null)).map((s) => [s.name, s.family])).toEqual([["Aurelio Alderquist", "Alderquist Family"], ["Aurelio Alderquist", "Brackenmoor Family"], ["Briseis Brackenmoor", undefined]]);
    await seedLoan(jacket.pieces["114"]!, azalea, keeper.id); // inactive: neither counted nor missed
    expect((await stillWithout([jacket.itemId], null)).get(jacket.itemId)).toBe(3);
  });
});

describe("on other pages", () => {
  const familyPage = () => renderPage(RosterEntryPage, { params: { id: String(a.identity.familyId) } });

  it.each([["with QuickBooks", false], ["with no books", true]])("a family's page has its active students' pieces, %s, to someone who may see them, while lending is on", async (_, none) => {
    await seedLoan(jacket.pieces["114"]!, aurelio, keeper.id, { backInDays: -2 });
    await seedLoan(bibs.pieces["208"]!, barnaby, keeper.id);
    if (none) await accountingOff();
    asStaff(await staffWith("both@club.example", "Roster.Read", "Lent.Items.Read"));
    const html = await familyPage();
    expect(html).toContain('id="entry-lent-h"');
    expect(html).toContain("Marching jacket 114");
    expect(html).toContain("Late");
    expect(html).not.toContain("Bib pants 208");
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "roster.family.read"), eq(auditLog.targetId, String(a.identity.familyId))))).toHaveLength(1);
    asStaff(await staffWith("roster@club.example", "Roster.Read"));
    expect(await familyPage()).not.toContain("entry-lent-h");
    asStaff(await staffWith("both2@club.example", "Roster.Read", "Lent.Items.Read"));
    await lending(false);
    expect(await familyPage()).not.toContain("entry-lent-h");
    await lending(true);
    await db.update(student).set({ active: false }).where(eq(student.id, await studentRecord(aurelio)));
    expect(await familyPage()).not.toContain("entry-lent-h");
  });

  it("a press that makes a student or a family inactive says what they still have, and nothing when they have nothing or lending is off", async () => {
    const id = String(await studentRecord(aurelio)), said = async (kind: "family" | "student", of: string) => renderToStaticMarkup(await LentNote({ of: { kind, id: of } }));
    expect(await said("student", id)).toBe("");
    await seedLoan(jacket.pieces["114"]!, aurelio, keeper.id);
    expect(await said("student", id)).toBe("<p>Aurelio still has 1 lent piece (marching jacket), which stays on the list until you take it back.</p>");
    await seedLoan(bibs.pieces["208"]!, aurelio, keeper.id);
    expect(await said("student", id)).toBe("<p>Aurelio still has 2 lent pieces (bib pants and marching jacket), which stay on the list until you take them back.</p>");
    await seedLoan(jacket.pieces["115"]!, azalea, keeper.id);
    expect(await said("family", String(a.identity.familyId))).toBe("<p>Its students still have 3 lent pieces (bib pants and marching jacket), which stay on the list until you take them back.</p>");
    expect(await stillHas({ kind: "student", id: "E2E-1" })).toBeNull();
    await lending(false);
    expect(await said("student", id)).toBe("");
  });
});
