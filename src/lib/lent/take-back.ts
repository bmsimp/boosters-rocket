// Staff only: Take back (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 2; the rules are in
// docs/agents/lent-items.md). What is out, the press that takes back one piece or all a student has, its Undo, and a
// loan's back-by date. It names students of every family: parent code never imports it (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts). Each write is one transaction with its audit rows and takes its locks in the
// one order: the switch, the items, the pieces.
import "server-only";
import { and, desc, eq, gte, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { family, lentItem, lentLoan, lentPiece, student } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { PRESS_MAX } from "@/lib/bulk";
import { recordNameWords } from "@/lib/families/words";
import { clubToday } from "@/lib/settings/club";
import { calledWords, lockedItems, lockedPiecesOf, openLoans, said, type Piece } from "./hand-out";
import { LENDING_OFF, lendingHeld, type LentOp } from "./items";
import { STATE_WORDS, byNumber, piecesListed, type PieceOut } from "./rules";

const refuse = (...errors: string[]) => ({ ok: false as const, errors });
export const LOAN_GONE = "That loan isn't there any more. Reload the page.";
const byItem = (a: { item: string; number: string }, b: { item: string; number: string }) => a.item.localeCompare(b.item, "en") || byNumber(a, b);

// ---- What the page shows ----

/** Every piece that is out, by student, item and number, those of students no longer active too. Not audited: like the item's page, it shows no one family's data. */
export async function piecesOut(): Promise<PieceOut[]> {
  const today = await clubToday();
  const rows = await db.select({
    loanId: lentLoan.id, item: lentItem.name, number: lentPiece.number, studentId: lentLoan.studentId, name: student.name, family: family.name, backBy: lentLoan.backBy, studentActive: student.active, familyActive: family.active,
    // Whether anyone else has the name, with something out or not: a piece handed over by the other one is then not taken for this one's.
    shared: sql<boolean>`exists (select 1 from student s where s.id <> ${student.id} and lower(coalesce(s.name, '')) = lower(coalesce(${student.name}, '')))`,
  }).from(lentLoan).innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId)).innerJoin(lentItem, eq(lentItem.id, lentPiece.itemId))
    .innerJoin(student, eq(student.id, lentLoan.studentId)).leftJoin(family, eq(family.id, student.familyId)).where(isNull(lentLoan.endedOn));
  return rows.map((r) => ({ loanId: r.loanId, item: r.item, number: r.number, studentId: String(r.studentId), student: recordNameWords(r.name, "student"),
    ...(r.shared ? { family: recordNameWords(r.family, "family") } : {}), active: r.studentActive && r.familyActive === true, backBy: r.backBy, late: r.backBy !== null && r.backBy < today }))
    .sort((a, b) => a.student.localeCompare(b.student, "en", { sensitivity: "base" }) || (a.studentId < b.studentId ? -1 : a.studentId > b.studentId ? 1 : 0) || byItem(a, b));
}

/**
 * A press of Take back has no row of its own: the loans it ended share who ended them, the student, and the moment
 * (`updated_at`, the transaction's). The moment is carried as text and compared as text, since a JavaScript date drops
 * the microseconds. It is what tells two takings back of one loan apart, an Undo between them.
 */
const momentOf = sql<string>`to_char(${lentLoan.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
export const isMoment = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(v);
/** Not what a swap ended: that is Hand out's, which undoes it with the loan the swap began. */
const notSwapped = sql`not exists (select 1 from lent_loan n where n.student_id = ${lentLoan.studentId} and n.lent_by = ${lentLoan.endedBy} and n.created_at = ${lentLoan.updatedAt})`;

/** Whether loan `o` was going after that moment, and not undone: someone has had the piece since, though it may be back. By `updated_at`, since a hand-out that waited for its lock was created before it. */
const lentSince = (moment: SQL) => sql`(o.updated_at > ${moment} and o.ended_how is distinct from 'undone')`;

export type JustTakenBack = { loanId: string; moment: string; student: string; pieces: { id: string; item: string; number: string }[]; undo: boolean };
const JUST_BACK_MAX = 5;
const DAY_MS = 86_400_000;

/** This staff member's last few presses of the last day, on any page, newest first; Undo while every piece of one is free and ready, and no one has had it since. */
export async function justTakenBack(staffId: string, now: Date = new Date()): Promise<JustTakenBack[]> {
  const rows = await db.select({
    loanId: lentLoan.id, moment: momentOf, studentId: lentLoan.studentId, name: student.name, pieceId: lentPiece.id, item: lentItem.name, number: lentPiece.number,
    free: sql<boolean>`${lentPiece.state} = 'ready' and ${lentItem.active} and not exists (select 1 from lent_loan o where o.piece_id = ${lentPiece.id} and (o.ended_on is null or ${lentSince(sql`${lentLoan.updatedAt}`)}))`,
  }).from(lentLoan).innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId)).innerJoin(lentItem, eq(lentItem.id, lentPiece.itemId)).innerJoin(student, eq(student.id, lentLoan.studentId))
    .where(and(eq(lentLoan.endedBy, staffId), eq(lentLoan.endedHow, "returned"), gte(lentLoan.updatedAt, new Date(now.getTime() - DAY_MS)), notSwapped))
    .orderBy(desc(lentLoan.updatedAt)).limit(JUST_BACK_MAX * PRESS_MAX);
  const presses = new Map<string, typeof rows>();
  for (const r of rows) { const key = `${r.moment} ${String(r.studentId)}`; presses.set(key, [...(presses.get(key) ?? []), r]); }
  return [...presses.values()].slice(0, JUST_BACK_MAX).map((p) => ({
    loanId: p[0]!.loanId, moment: p[0]!.moment, student: recordNameWords(p[0]!.name, "student"), undo: p.every((r) => r.free),
    pieces: p.map((r) => ({ id: r.pieceId, item: r.item, number: r.number })).sort(byItem),
  }));
}

// ---- The writes ----

export type HeldLoan = { id: string; studentId: string; student: string; backBy: string | null; endedHow: string | null; endedBy: string | null; open: boolean; moment: string; piece: Piece; state: typeof lentPiece.$inferSelect.state; itemActive: boolean };
/** The loans matching `where`, by item and number, read again once their items and pieces are held: nothing else ends, starts or changes a loan of them meanwhile. */
export async function heldLoans(tx: Tx, where: SQL | undefined): Promise<HeldLoan[]> {
  const at = await tx.select({ pieceId: lentLoan.pieceId, itemId: lentPiece.itemId }).from(lentLoan).innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId)).where(where);
  if (at.length === 0) return [];
  const items = await lockedItems(tx, [...new Set(at.map((a) => a.itemId))]), pieces = await lockedPiecesOf(tx, [...new Set(at.map((a) => a.pieceId))]);
  const loans = await tx.select({ id: lentLoan.id, pieceId: lentLoan.pieceId, studentId: lentLoan.studentId, name: student.name, backBy: lentLoan.backBy, endedOn: lentLoan.endedOn, endedHow: lentLoan.endedHow, endedBy: lentLoan.endedBy, moment: momentOf })
    .from(lentLoan).innerJoin(student, eq(student.id, lentLoan.studentId)).where(where);
  return loans.map((l) => {
    const p = pieces.find((x) => x.id === l.pieceId)!, item = items.find((i) => i.id === p.itemId)!;
    return { id: l.id, studentId: String(l.studentId), student: recordNameWords(l.name, "student"), backBy: l.backBy, endedHow: l.endedHow, endedBy: l.endedBy, open: l.endedOn === null, moment: l.moment,
      piece: { id: p.id, itemId: item.id, item: item.name, number: p.number }, state: p.state, itemActive: item.active };
  }).sort((a, b) => byItem(a.piece, b.piece));
}
const isAre = (n: number) => (n === 1 ? "is" : "are");

/** `already`: nothing was changed, since every piece named had come back. */
export type TakeBackAnswer = { ok: true; message: string; already?: true } | { ok: false; errors: string[] };

/**
 * Takes back what one student has, by its loans: one piece, or all a page listed, in one press. A loan ended already is
 * left as it is and said so, so a press made twice takes a piece back once; and a piece lent again since is another
 * loan, which an old page's press never touches.
 */
export async function takeBack(loanIds: readonly string[], o: LentOp): Promise<TakeBackAnswer> {
  const today = await clubToday();
  return db.transaction(async (tx): Promise<TakeBackAnswer> => {
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    const loans = await heldLoans(tx, inArray(lentLoan.id, [...loanIds])), first = loans[0];
    if (!first || loans.length < loanIds.length) return refuse(LOAN_GONE);
    if (loans.some((l) => l.studentId !== first.studentId)) return refuse("Take back one student's pieces at a time.");
    const now = loans.filter((l) => l.open), ended = loans.filter((l) => !l.open), name = first.student;
    const since = ended.length ? await openLoans(tx, ended.map((l) => l.piece.id)) : [];
    const again = ended.flatMap((l) => { const x = since.find((s) => s.pieceId === l.piece.id); return x ? [{ ...l.piece, to: recordNameWords(x.name, "student") }] : []; });
    const rest = ended.filter((l) => !since.some((s) => s.pieceId === l.piece.id));
    const back = rest.filter((l) => l.endedHow === "returned").map((l) => l.piece), lostNow = (l: HeldLoan) => l.endedHow === "lost" && l.state === "lost";
    const lost = rest.filter(lostNow).map((l) => l.piece), other = rest.filter((l) => l.endedHow !== "returned" && !lostNow(l)).map((l) => l.piece);
    if (now.length === 0) {
      const words = [
        ...(back.length ? [`${piecesListed(back, true)} ${isAre(back.length)} back already`] : []),
        ...(lost.length ? [`${piecesListed(lost, true)} ${isAre(lost.length)} marked as lost`] : []),
        ...(other.length ? [`${piecesListed(other, true)} ${other.length === 1 ? "isn't" : "aren't"} lent to ${calledWords(name)} any more`] : []),
        ...again.map((p) => `${p.item} ${p.number} is back already and is lent to ${p.to} now`),
      ];
      const message = `${words.join(". ")}, so nothing changed.`;
      return again.length ? refuse(message) : { ok: true, message, already: true };
    }
    await tx.update(lentLoan).set({ endedOn: today, endedHow: "returned", endedBy: o.actor.id, updatedAt: sql`now()` }).where(inArray(lentLoan.id, now.map((l) => l.id)));
    for (const l of now) await writeAudit({ actor: o.actor, action: "lent.loan.back", permission: o.permission, targetType: "student", targetId: l.studentId, ip: o.ip,
      before: { student: name, loanId: l.id, ...said(l.piece) }, after: { how: "returned" } }, tx);
    const notes = [
      ...(back.length ? [` ${piecesListed(back, true)} ${back.length === 1 ? "was" : "were"} back already.`] : []),
      ...(lost.length ? [` ${piecesListed(lost, true)} ${isAre(lost.length)} marked as lost, so ${lost.length === 1 ? "it wasn't" : "they weren't"} taken back.`] : []),
      ...(other.length ? [` ${piecesListed(other, true)} ${other.length === 1 ? "wasn't" : "weren't"} lent to ${calledWords(name)} any more.`] : []),
      ...again.map((p) => ` ${p.item} ${p.number} is lent to ${p.to} now, so it wasn't taken back.`),
    ];
    return { ok: true, message: `${piecesListed(now.map((l) => l.piece), true)} ${isAre(now.length)} back from ${name}.${notes.join("")}` };
  });
}

/**
 * Undoes one of this person's own presses of Take back, named by any loan of it and its moment: the same loans are open
 * again, with their student and back-by date, whoever is still active. Refused, changing nothing, once a piece of it has
 * moved on. A press undone already, its loan taken back again since or not, changes nothing.
 */
export async function undoTakeBack(loanId: string, moment: string, o: LentOp): Promise<{ ok: true; message: string } | { ok: false; errors: string[] }> {
  return db.transaction(async (tx) => {
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    const [of] = await tx.select({ studentId: lentLoan.studentId }).from(lentLoan).where(eq(lentLoan.id, loanId));
    if (!of) return refuse(LOAN_GONE);
    const held = await heldLoans(tx, and(eq(lentLoan.studentId, of.studentId), eq(lentLoan.endedHow, "returned"), sql`${momentOf} = ${moment}`, notSwapped));
    const named = held.find((l) => l.id === loanId.toLowerCase());
    if (!named) return { ok: true as const, message: "That was undone already, so nothing changed." };
    if (named.endedBy !== o.actor.id) return refuse("You can only undo what you took back yourself.");
    const press = held.filter((l) => l.endedBy === o.actor.id), since = await openLoans(tx, press.map((l) => l.piece.id));
    const hadSince = await tx.select({ pieceId: sql<string>`o.piece_id`, name: student.name }).from(sql`lent_loan o`).innerJoin(student, sql`${student.id} = o.student_id`)
      .where(and(inArray(sql`o.piece_id`, press.map((l) => l.piece.id)), lentSince(sql`${moment}::timestamptz`))).orderBy(sql`o.created_at desc`);
    for (const l of press) {
      const p = `${l.piece.item} ${l.piece.number}`, now = since.find((s) => s.pieceId === l.piece.id);
      if (now) return refuse(`${p} is lent to ${recordNameWords(now.name, "student")} now, so this can't be undone.`);
      if (!l.itemActive) return refuse(`${l.piece.item} is retired now, so this can't be undone.`);
      if (l.state !== "ready") return refuse(`${p} is ${STATE_WORDS[l.state]} now, so this can't be undone.`);
      const had = hadSince.find((s) => s.pieceId === l.piece.id);
      if (had) return refuse(`${p} was lent to ${recordNameWords(had.name, "student")} since, so this can't be undone.`);
    }
    await tx.update(lentLoan).set({ endedOn: null, endedHow: null, endedBy: null, updatedAt: sql`now()` }).where(inArray(lentLoan.id, press.map((l) => l.id)));
    await writeAudit({ actor: o.actor, action: "lent.loan.undo", permission: o.permission, targetType: "student", targetId: named.studentId, ip: o.ip,
      before: { student: named.student, how: "returned" }, after: { lentAgain: press.map((l) => ({ ...said(l.piece), loanId: l.id })) } }, tx);
    return { ok: true as const, message: `${named.student} has ${piecesListed(press.map((l) => l.piece))} again.` };
  });
}

const DATE_NEEDED = "Choose today or a later day, or No date.";
/** Why a back-by date can't be set: a day gone by, or none typed (""). Null for one that can, no date (null) included. */
export const backByWrong = async (backBy: string | null) => (backBy !== null && backBy < (await clubToday()) ? DATE_NEEDED : null);

/** Gives a loan another back-by date, or none. `same`: it had that one already, so nothing was written. */
export async function changeBackBy(loanId: string, backBy: string | null, o: LentOp): Promise<{ ok: true; message: string; same?: true } | { ok: false; errors: string[] }> {
  const wrong = await backByWrong(backBy);
  if (wrong) return refuse(wrong);
  return db.transaction(async (tx) => {
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    const [l] = await heldLoans(tx, eq(lentLoan.id, loanId));
    if (!l) return refuse(LOAN_GONE);
    if (!l.open) return refuse(`${l.piece.item} ${l.piece.number} isn't lent to ${calledWords(l.student)} any more, so its date didn't change.`);
    if (l.backBy === backBy) return { ok: true as const, message: "It had that date already, so nothing changed.", same: true as const };
    await tx.update(lentLoan).set({ backBy, updatedAt: sql`now()` }).where(eq(lentLoan.id, l.id));
    await writeAudit({ actor: o.actor, action: "lent.loan.date", permission: o.permission, targetType: "student", targetId: l.studentId, ip: o.ip,
      before: { student: l.student, loanId: l.id, ...said(l.piece), backBy: l.backBy }, after: { backBy } }, tx);
    return { ok: true as const, message: "The back-by date is changed." };
  });
}
