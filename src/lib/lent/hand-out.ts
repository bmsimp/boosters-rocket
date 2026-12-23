// Staff only: Hand out (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 2; the rules are in
// docs/agents/lent-items.md). Step 1's choices read and checked, the students to choose from, the one press that lends a
// student every piece typed or nothing, the swap, and Undo. It names students of every family: parent code never imports
// it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts). Each write is one transaction with its audit rows and
// takes its locks in the one order: the switch, the items, the pieces (each in the order of their ids), the student.
import "server-only";
import { and, asc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { clubGroup, clubGroupMember, family, lentItem, lentLoan, lentPiece, student } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { asAppStudentId } from "@/lib/families/ids";
import { recordNameWords } from "@/lib/families/words";
import { listGroups, type GroupRow } from "@/lib/groups/groups";
import { firstName } from "@/lib/parents/first-name";
import { isUuid } from "@/lib/seasons/ids";
import { isCalendarDate } from "@/lib/seasons/progress";
import { clubToday } from "@/lib/settings/club";
import { LENDING_OFF, lendingHeld, listItems, type ItemRow, type LentOp } from "./items";
import { HAND_OUT_MAX, NUMBER_MAX, STATE_WORDS, byNumber, itemMidWords, oneLine, piecesListed } from "./rules";

/** What a student is called in a sentence: their first name, or the whole of it when that can't be told. */
export const calledWords = (name: string) => firstName(name) ?? name;

// ---- Step 1: what is handed out, to whom, and until when ----

/** Step 1's choices as the address has them. */
export type HandOutAsked = { items: string[]; group: string; back: string };
export type HandOutChoices = { items: { id: string; name: string; digits: boolean }[]; group: { id: string; name: string } | null; backBy: string | null };
/** What each of step 1's fields has to be put right, in words. */
export type HandOutWrong = { items?: string; group?: string; back?: string };

/** What step 1 offers: the active items with how many are ready, and the active groups. */
export async function handOutOffers(): Promise<{ items: ItemRow[]; groups: GroupRow[] }> {
  const [{ active }, groups] = await Promise.all([listItems(), listGroups()]);
  return { items: active, groups };
}

export const BACK_PASSED = "Choose today or a later day, or leave it empty.";

/** Step 1's choices, checked: each item on the list and in use, an active group with someone in it or everyone, and a day still to come or none. */
export async function handOutChoices(asked: HandOutAsked, offers: { items: ItemRow[]; groups: GroupRow[] }): Promise<{ ok: true; choices: HandOutChoices } | { ok: false; wrong: HandOutWrong }> {
  const wrong: HandOutWrong = {}, ids = [...new Set(asked.items)];
  const items = offers.items.filter((i) => ids.includes(i.id));
  if (ids.length === 0) wrong.items = "Choose at least one item.";
  else if (ids.length > HAND_OUT_MAX) wrong.items = `Choose ${HAND_OUT_MAX} items or fewer.`;
  else if (items.length !== ids.length) wrong.items = "An item you chose isn't lent any more. Choose again.";
  const group = asked.group === "" ? null : offers.groups.find((g) => g.id === asked.group);
  if (group === undefined) wrong.group = "That group isn't there any more. Choose again.";
  else if (group?.students === 0) wrong.group = `${group.name} has no active students. Choose again.`;
  if (asked.back !== "" && !(isCalendarDate(asked.back) && asked.back >= await clubToday())) wrong.back = BACK_PASSED;
  if (Object.keys(wrong).length || group === undefined) return { ok: false, wrong };
  // A box takes the phone's number pad only when every number of its item is digits: "T-7" can't be typed on one.
  const lettered = await db.selectDistinct({ id: lentPiece.itemId }).from(lentPiece).where(and(inArray(lentPiece.itemId, ids), sql`${lentPiece.number} !~ '^[0-9]+$'`));
  return { ok: true, choices: { items: items.map(({ id, name }) => ({ id, name, digits: !lettered.some((l) => l.id === id) })),
    group: group && { id: group.id, name: group.name }, backBy: asked.back || null } };
}

// ---- Step 2: what the page shows ----

const activeStudent = and(eq(student.active, true), eq(family.active, true));
const inGroup = (groupId: string | null) => (groupId === null ? undefined
  : inArray(student.id, db.select({ id: clubGroupMember.studentId }).from(clubGroupMember).where(eq(clubGroupMember.groupId, groupId))));

/** A student to choose: `family` only when another has the same name, to tell them apart by. */
export type HandOutStudent = { id: string; name: string; family?: string };
/** Every active student, or the group's, by name. Not audited: like the roster and a group, it shows no one family's data. */
export async function handOutStudents(groupId: string | null): Promise<HandOutStudent[]> {
  const rows = await db.select({ id: student.id, name: student.name, family: family.name }).from(student).innerJoin(family, eq(family.id, student.familyId))
    .where(and(activeStudent, inGroup(groupId)));
  const named = rows.map((r) => ({ id: String(r.id), name: recordNameWords(r.name, "student"), family: recordNameWords(r.family, "family") }));
  const times = new Map<string, number>();
  for (const s of named) times.set(s.name.toLowerCase(), (times.get(s.name.toLowerCase()) ?? 0) + 1);
  return named.map(({ family: f, ...s }): HandOutStudent => (times.get(s.name.toLowerCase())! > 1 ? { ...s, family: f } : s))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || (a.family ?? "").localeCompare(b.family ?? "", "en") || (a.id < b.id ? -1 : 1));
}

/** How many of those students have no piece of each item now. */
export async function stillWithout(itemIds: string[], groupId: string | null): Promise<Map<string, number>> {
  const [[all], having] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int` }).from(student).innerJoin(family, eq(family.id, student.familyId)).where(and(activeStudent, inGroup(groupId))),
    db.select({ itemId: lentPiece.itemId, n: sql<number>`count(distinct ${student.id})::int` }).from(lentLoan).innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId))
      .innerJoin(student, eq(student.id, lentLoan.studentId)).innerJoin(family, eq(family.id, student.familyId))
      .where(and(isNull(lentLoan.endedOn), inArray(lentPiece.itemId, itemIds), activeStudent, inGroup(groupId))).groupBy(lentPiece.itemId),
  ]);
  return new Map(itemIds.map((id) => [id, all!.n - (having.find((h) => h.itemId === id)?.n ?? 0)]));
}

/**
 * One press of Hand out: its loans share who lent them, to whom, and the moment (`created_at`, the transaction's). The
 * loan a swap ended has `updated_at` at that same moment. So a press needs no row of its own, and Undo finds all of it.
 */
export type JustLent = { loanId: string; student: string; pieces: { item: string; number: string; inPlaceOf?: string }[]; undo: boolean };
const JUST_LENT_MAX = 5;

/** This staff member's last few presses since `since`, newest first, each with the pieces still out; Undo while all of them are. */
export async function justLent(staffId: string, since: Date): Promise<JustLent[]> {
  const rows = await db.select({
    loanId: lentLoan.id, at: sql<string>`${lentLoan.createdAt}::text`, studentId: lentLoan.studentId, name: student.name, item: lentItem.name, itemId: lentItem.id, number: lentPiece.number, open: sql<boolean>`${lentLoan.endedOn} is null`,
    // The number of the same item this press took back, when it was a swap.
    inPlaceOf: sql<string | null>`(select p.number from lent_loan l join lent_piece p on p.id = l.piece_id where l.student_id = ${lentLoan.studentId} and l.ended_how = 'returned'
      and l.ended_by = ${lentLoan.lentBy} and l.updated_at = ${lentLoan.createdAt} and p.item_id = ${lentPiece.itemId} limit 1)`,
  }).from(lentLoan).innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId)).innerJoin(lentItem, eq(lentItem.id, lentPiece.itemId)).innerJoin(student, eq(student.id, lentLoan.studentId))
    .where(and(eq(lentLoan.lentBy, staffId), gte(lentLoan.createdAt, since), sql`${lentLoan.endedHow} is distinct from 'undone'`))
    .orderBy(sql`${lentLoan.createdAt} desc`, asc(sql`lower(${lentItem.name})`)).limit(100);
  const presses = new Map<string, typeof rows>();
  for (const r of rows) presses.set(`${r.at} ${String(r.studentId)}`, [...(presses.get(`${r.at} ${String(r.studentId)}`) ?? []), r]);
  return [...presses.values()].filter((p) => p.some((r) => r.open)).slice(0, JUST_LENT_MAX).map((p) => ({
    loanId: p[0]!.loanId, student: recordNameWords(p[0]!.name, "student"), undo: p.every((r) => r.open),
    pieces: p.filter((r) => r.open).map((r) => ({ item: r.item, number: r.number, ...(r.inPlaceOf !== null ? { inPlaceOf: r.inPlaceOf } : {}) })),
  }));
}

// ---- The writes ----

/** One number box: its item, what was typed, and the answer to the swap it was asked about, naming the loan it was about. */
export type HandOutBox = { itemId: string; number: string; swap: { loanId: string; take: boolean } | null };
export type HandOutPress = { boxes: HandOutBox[]; groupId: string | null; backBy: string | null; studentId: string };
/** `boxes`: what to put right, by item. `student`: by the student's field. `swap`: the question to answer first; nothing is saved yet. */
export type HandOutAnswer = { ok: true; message: string }
  | { ok: false; errors: string[]; boxes?: Record<string, string>; student?: string; swap?: { itemId: string; loanId: string; item: string; from: string; to: string; who: string; rest: boolean } };
const refuse = (...errors: string[]) => ({ ok: false as const, errors });

export type Piece = { id: string; itemId: string; item: string; number: string };
/** A piece as an audit row names it. */
export const said = (p: Piece) => ({ item: p.item, number: p.number, pieceId: p.id });
/** These items, locked in the order of their ids: two presses for several items never wait for each other in a ring. */
export const lockedItems = (tx: Tx, ids: string[]) => tx.select().from(lentItem).where(inArray(lentItem.id, ids)).orderBy(asc(lentItem.id)).for("update");
export const lockedPiecesOf = (tx: Tx, ids: string[]) => tx.select().from(lentPiece).where(inArray(lentPiece.id, ids)).orderBy(asc(lentPiece.id)).for("update");
/** The open loans of these pieces, with who has each. */
export const openLoans = (tx: Tx, pieceIds: string[]) => tx.select({ id: lentLoan.id, pieceId: lentLoan.pieceId, studentId: lentLoan.studentId, name: student.name }).from(lentLoan)
  .innerJoin(student, eq(student.id, lentLoan.studentId)).where(and(inArray(lentLoan.pieceId, pieceIds), isNull(lentLoan.endedOn)));

/**
 * Lends a student every piece typed, or nothing. A piece this student has already counts as lent and is said so: a
 * press made again after its answer was lost makes no second loan. A second piece of an item they have one of is asked
 * about first (`swap`); the answer given holds only for the loan it named.
 */
export async function lendPieces(press: HandOutPress, o: LentOp): Promise<HandOutAnswer> {
  const typed = press.boxes.map((b) => ({ ...b, number: oneLine(b.number) })).filter((b) => b.number !== "");
  if (typed.length === 0) return refuse("Type at least one number.");
  const today = await clubToday();
  if (press.backBy !== null && press.backBy < today) return refuse("The back-by date has passed. Go back to what you're handing out and choose another.");
  return db.transaction(async (tx): Promise<HandOutAnswer> => {
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    const items = new Map((await lockedItems(tx, typed.map((b) => b.itemId))).map((i) => [i.id, i]));
    const studentId = asAppStudentId(press.studentId);
    // What was typed, and what of the same items the student has now: found once the items are held, then locked together.
    const found = await tx.select({ id: lentPiece.id }).from(lentPiece).where(or(...typed.map((b) => and(eq(lentPiece.itemId, b.itemId), sql`lower(${lentPiece.number}) = lower(${b.number})`))));
    const theirs = await tx.select({ id: lentLoan.id, pieceId: lentLoan.pieceId }).from(lentLoan).innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId))
      .where(and(eq(lentLoan.studentId, studentId), isNull(lentLoan.endedOn), inArray(lentPiece.itemId, typed.map((b) => b.itemId)))).orderBy(sql`${lentLoan.createdAt} desc`, asc(lentLoan.id));
    const held = [...new Set([...found, ...theirs.map((t) => ({ id: t.pieceId }))].map((p) => p.id))];
    const pieces = held.length === 0 ? [] : await lockedPiecesOf(tx, held);
    const loans = held.length === 0 ? [] : await openLoans(tx, held);
    // Held as they are until this ends: a press that makes them inactive waits, and their family's makes them so too.
    // Their family is read once they are held: one joined here would be the family they were moved from meanwhile.
    const [who] = await tx.select({ name: student.name, active: student.active, familyId: student.familyId }).from(student).where(eq(student.id, studentId)).for("share");
    const [theirFamily] = who?.familyId ? await tx.select({ active: family.active }).from(family).where(eq(family.id, who.familyId)) : [];
    if (!who?.active || !theirFamily?.active) return { ok: false, errors: [], student: "That student isn't active in the club any more. Choose another." };
    const name = recordNameWords(who.name, "student"), called = calledWords(name);
    if (press.groupId !== null) {
      const [group] = await tx.select({ name: clubGroup.name, active: clubGroup.active }).from(clubGroup).where(eq(clubGroup.id, press.groupId));
      if (!group?.active) return refuse("That group isn't there any more. Go back to what you're handing out and choose again.");
      const [member] = await tx.select({ id: clubGroupMember.studentId }).from(clubGroupMember).where(and(eq(clubGroupMember.groupId, press.groupId), eq(clubGroupMember.studentId, studentId)));
      if (!member) return { ok: false, errors: [], student: `${called} isn't in ${group.name} any more. Choose another student.` };
    }

    const boxes: Record<string, string> = {}, already: Piece[] = [], give: { box: HandOutBox; piece: Piece }[] = [];
    for (const b of typed) {
      const item = items.get(b.itemId);
      if (!item) { boxes[b.itemId] = "This item isn't on the list any more. Go back to what you're handing out."; continue; }
      const p = pieces.find((x) => x.itemId === item.id && x.number.toLowerCase() === b.number.toLowerCase()), loan = p && loans.find((l) => l.pieceId === p.id);
      const piece = p && { id: p.id, itemId: item.id, item: item.name, number: p.number };
      if (!piece) boxes[item.id] = `No ${itemMidWords(item.name)} has number ${b.number.slice(0, NUMBER_MAX)}.`;
      else if (loan && loan.studentId === studentId) already.push(piece);
      else if (loan) boxes[item.id] = `${piece.item} ${piece.number} is lent to ${recordNameWords(loan.name, "student")}.`;
      else if (!item.active) boxes[item.id] = `${item.name} is retired, so it can't be lent.`;
      else if (p.state !== "ready") boxes[item.id] = `${piece.item} ${piece.number} is ${STATE_WORDS[p.state]}, so it can't be lent.`;
      else give.push({ box: b, piece });
    }
    if (Object.keys(boxes).length) return { ok: false, errors: [], boxes };

    // One they have of an item typed, and not the one typed: ask, or do as was answered.
    const lend: Piece[] = [], back: { loanId: string; piece: Piece; for: string }[] = [], kept: Piece[] = [];
    for (const { box, piece } of give) {
      const has = theirs.find((t) => pieces.some((p) => p.id === t.pieceId && p.itemId === piece.itemId));
      if (!has) { lend.push(piece); continue; }
      const first = pieces.find((p) => p.id === has.pieceId)!, old: Piece = { id: first.id, itemId: piece.itemId, item: piece.item, number: first.number };
      if (box.swap?.loanId !== has.id) return { ok: false, errors: [], swap: { itemId: piece.itemId, loanId: has.id, item: piece.item, from: old.number, to: piece.number, who: called, rest: typed.length > 1 } };
      if (box.swap.take) { lend.push(piece); back.push({ loanId: has.id, piece: old, for: piece.number }); } else kept.push(old);
    }
    const alreadySaid = already.length ? ` ${called} already had ${piecesListed(already)}.` : "", keptSaid = kept.length ? ` ${called} keeps ${piecesListed(kept)}.` : "";
    if (lend.length === 0) return { ok: true, message: already.length ? `${name} already has ${piecesListed(already)}, so nothing changed.${keptSaid}` : `${name} keeps ${piecesListed(kept)}. Nothing else was lent.` };

    const audit = { actor: o.actor, permission: o.permission, targetType: "student", targetId: press.studentId, ip: o.ip };
    if (back.length) {
      await tx.update(lentLoan).set({ endedOn: today, endedHow: "returned", endedBy: o.actor.id, updatedAt: sql`now()` }).where(inArray(lentLoan.id, back.map((b) => b.loanId)));
      for (const b of back) await writeAudit({ ...audit, action: "lent.loan.back", before: { student: name, loanId: b.loanId, ...said(b.piece) }, after: { how: "returned", swappedFor: b.for } }, tx);
    }
    const made = await tx.insert(lentLoan).values(lend.map((p) => ({ pieceId: p.id, studentId, lentOn: today, backBy: press.backBy, lentBy: o.actor.id }))).returning({ id: lentLoan.id, pieceId: lentLoan.pieceId });
    await writeAudit({ ...audit, action: "lent.loan.give", after: { student: name, backBy: press.backBy, pieces: lend.map((p) => ({ ...said(p), loanId: made.find((m) => m.pieceId === p.id)!.id })) } }, tx);
    const backSaid = back.length ? ` ${piecesListed(back.map((b) => b.piece), true)} ${back.length === 1 ? "is" : "are"} back.` : "";
    return { ok: true, message: `${name} has ${piecesListed(lend)}.${backSaid}${alreadySaid}${keptSaid}` };
  });
}

/**
 * Undoes one of this person's own presses, given any of its loans: every loan of it ends as `undone`, and a piece a swap
 * took back is with the student again. Refused, changing nothing, once any of it has moved on. Pressed twice, the second
 * finds it undone.
 */
export async function undoLend(loanId: string, o: LentOp): Promise<{ ok: true; message: string } | { ok: false; errors: string[] }> {
  if (!isUuid(loanId)) return refuse("That loan isn't there any more. Reload the page.");
  const today = await clubToday();
  return db.transaction(async (tx) => {
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    // The press's own moment is compared in the database: a JavaScript date drops the microseconds.
    const moment = sql`(select created_at from lent_loan where id = ${loanId})`;
    const [of] = await tx.select({ studentId: lentLoan.studentId, lentBy: lentLoan.lentBy }).from(lentLoan).where(eq(lentLoan.id, loanId));
    if (!of || of.lentBy !== o.actor.id) return refuse("You can only undo what you lent yourself.");
    const inPress = and(eq(lentLoan.lentBy, of.lentBy), eq(lentLoan.studentId, of.studentId), sql`${lentLoan.createdAt} = ${moment}`);
    const swappedOut = and(eq(lentLoan.endedBy, of.lentBy), eq(lentLoan.studentId, of.studentId), eq(lentLoan.endedHow, "returned"), sql`${lentLoan.updatedAt} = ${moment}`);
    const touched = await tx.select({ pieceId: lentLoan.pieceId, itemId: lentPiece.itemId }).from(lentLoan).innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId)).where(or(inPress, swappedOut));
    const items = await lockedItems(tx, touched.map((t) => t.itemId)), pieces = await lockedPiecesOf(tx, touched.map((t) => t.pieceId));
    const named = (pieceId: string): Piece => { const p = pieces.find((x) => x.id === pieceId)!; return { id: p.id, itemId: p.itemId, item: items.find((i) => i.id === p.itemId)!.name, number: p.number }; };
    // Read again now that the items are held: nothing else ends or starts a loan of them meanwhile.
    const loans = await tx.select().from(lentLoan).where(inPress), swapped = await tx.select().from(lentLoan).where(swappedOut);
    if (loans.every((l) => l.endedHow === "undone")) return { ok: true as const, message: "That was undone already, so nothing changed." };
    const [who] = await tx.select({ name: student.name }).from(student).where(eq(student.id, of.studentId));
    const name = recordNameWords(who?.name ?? null, "student"), called = calledWords(name);
    const gone = loans.find((l) => l.endedOn !== null);
    if (gone) { const p = named(gone.pieceId); return refuse(`${p.item} ${p.number} isn't with ${called} any more, so this can't be undone.`); }
    const since = swapped.length ? await openLoans(tx, swapped.map((l) => l.pieceId)) : [];
    for (const l of swapped) {
      const p = named(l.pieceId), now = since.find((x) => x.pieceId === l.pieceId), state = pieces.find((x) => x.id === l.pieceId)!.state;
      if (now) return refuse(`${p.item} ${p.number} is lent to ${recordNameWords(now.name, "student")} now, so this can't be undone.`);
      if (state !== "ready") return refuse(`${p.item} ${p.number} is ${STATE_WORDS[state]} now, so this can't be undone.`);
    }
    await tx.update(lentLoan).set({ endedOn: today, endedHow: "undone", endedBy: o.actor.id, updatedAt: sql`now()` }).where(inArray(lentLoan.id, loans.map((l) => l.id)));
    if (swapped.length) await tx.update(lentLoan).set({ endedOn: null, endedHow: null, endedBy: null, updatedAt: sql`now()` }).where(inArray(lentLoan.id, swapped.map((l) => l.id)));
    const undone = loans.map((l) => ({ ...named(l.pieceId), loanId: l.id })).sort((a, b) => a.item.localeCompare(b.item, "en") || byNumber(a, b)), again = swapped.map((l) => ({ ...named(l.pieceId), loanId: l.id }));
    await writeAudit({ actor: o.actor, action: "lent.loan.undo", permission: o.permission, targetType: "student", targetId: String(of.studentId), ip: o.ip,
      before: { student: name, pieces: undone.map((p) => ({ ...said(p), loanId: p.loanId })) }, after: { how: "undone", lentAgain: again.map((p) => ({ ...said(p), loanId: p.loanId })) } }, tx);
    return { ok: true as const, message: `${piecesListed(undone, true)} ${undone.length === 1 ? "isn't" : "aren't"} lent to ${name} any more.${again.length ? ` ${called} has ${piecesListed(again)} again.` : ""}` };
  });
}
