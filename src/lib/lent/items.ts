// Staff only: the list of what the club lends (docs/superpowers/specs/2026-12-22-lent-items-design.md; the rules are in
// docs/agents/lent-items.md). Items ("Marching jacket") and their numbered pieces, with who has each one now and who has
// had it: students of every family, by name, and staff notes. Parent code never imports it (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts). Every write is one transaction with its audit row, refused while lending is
// off, and takes its locks in one order: the switch, the item, the piece. Whatever lends a piece takes the same.
import "server-only";
import { and, asc, desc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { family, lentItem, lentLoan, lentPiece, setting, student } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { recordNameWords } from "@/lib/families/words";
import { isUuid } from "@/lib/seasons/ids";
import { typedCents } from "@/lib/seasons/setup";
import { clubToday } from "@/lib/settings/club";
import { PARTS_PLACE, PARTS_SETTING, partInUse } from "@/lib/settings/parts";
import type { Permission } from "@/lib/permissions/registry";
import {
  COST_MAX_CENTS, ITEM_NAME_MAX, LENT_OWNERS, LENT_SORTS, NOTE_MAX, SERIAL_MAX, SIZE_MAX, byNumber, itemStillLentWords, numbersFrom, numbersWords, oneLine, piecesWords,
  type LentCounts, type LentOwner, type LentSort, type LentState,
} from "./rules";

export type LentOp = { actor: Actor & { id: string }; ip: string | null; permission: Permission };
type Refused = { ok: false; errors: string[] };
type Done<T = object> = ({ ok: true; message: string } & T) | Refused;
const refuse = (...errors: string[]): Refused => ({ ok: false, errors });

export const ITEM_GONE = "That item isn't on the list any more. Reload the page.";
export const PIECE_GONE = "That piece isn't on the list any more. Reload the page.";
export const LENDING_OFF = `Lending is turned off, so nothing was saved. An Admin can turn it on in ${PARTS_PLACE}.`;
export const ITEM_RETIRED = "This item is retired, so it can't be changed.";

/** Whether lending is on, held as it is until this transaction ends: turning it off waits for the write, or the write for it. */
export async function lendingHeld(tx: Tx): Promise<boolean> {
  await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, PARTS_SETTING)).for("share");
  return partInUse("lending", tx);
}

// ---- What the pages read ----

export type ItemRow = { id: string; name: string; sort: LentSort; belongsTo: LentOwner; replacementCents: number | null; active: boolean; counts: LentCounts };

/** The items matching `where`, by name, each with its pieces counted by where they are. */
async function itemRows(where: ReturnType<typeof eq> | undefined): Promise<ItemRow[]> {
  const today = await clubToday();
  const open = sql`${lentLoan.id} is not null`;
  const n = (when: ReturnType<typeof sql>) => sql<number>`(count(${lentPiece.id}) filter (where ${when}))::int`;
  const inState = (state: LentState) => n(sql`not (${open}) and ${lentPiece.state} = ${state}`);
  const rows = await db.select({
    id: lentItem.id, name: lentItem.name, sort: lentItem.sort, belongsTo: lentItem.belongsTo, replacementCents: lentItem.replacementCents, active: lentItem.active,
    lent: n(open), late: n(sql`${lentLoan.backBy} < ${today}`), ready: inState("ready"), setAside: inState("set_aside"), lost: inState("lost"), retired: inState("retired"),
  }).from(lentItem).leftJoin(lentPiece, eq(lentPiece.itemId, lentItem.id))
    .leftJoin(lentLoan, and(eq(lentLoan.pieceId, lentPiece.id), isNull(lentLoan.endedOn)))
    .where(where).groupBy(lentItem.id).orderBy(asc(sql`lower(${lentItem.name})`), asc(lentItem.id));
  return rows.map(({ lent, late, ready, setAside, lost, retired, ...item }) => ({ ...item, counts: { pieces: lent + ready + setAside + lost, lent, late, ready, setAside, lost, retired } }));
}

/** Every item, the retired ones last. Not audited: it names no student. */
export async function listItems(): Promise<{ active: ItemRow[]; retired: ItemRow[] }> {
  const rows = await itemRows(undefined);
  return { active: rows.filter((i) => i.active), retired: rows.filter((i) => !i.active) };
}

/** How many pieces are past their back-by date, those of students no longer active too: a count alone, for the staff home. */
export async function piecesLate(): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(lentLoan).where(and(isNull(lentLoan.endedOn), lt(lentLoan.backBy, await clubToday())));
  return r!.n;
}

/** Who has a piece now: the loan, which a press on it names, the student in words, whether they are still active, and when it is due back. */
export type LentTo = { loanId: string; student: string; active: boolean; backBy: string | null; late: boolean };
export type PieceRow = { id: string; number: string; size: string | null; state: LentState; lentTo: LentTo | null };

const loanPick = { loanId: lentLoan.id, studentName: student.name, studentActive: student.active, familyActive: family.active, backBy: lentLoan.backBy };
const lentToOf = (r: { loanId: string | null; studentName: string | null; studentActive: boolean | null; familyActive: boolean | null; backBy: string | null }, today: string): LentTo | null =>
  (r.loanId === null ? null : { loanId: r.loanId, student: recordNameWords(r.studentName, "student"), active: r.studentActive === true && r.familyActive === true, backBy: r.backBy, late: r.backBy !== null && r.backBy < today });

/** In a query that joins `student`: whether anyone else has the student's name, so a page can tell the two apart by their family. */
export const nameShared = sql<boolean>`exists (select 1 from student s where s.id <> ${student.id} and lower(coalesce(s.name, '')) = lower(coalesce(${student.name}, '')))`;

/**
 * One item with its pieces by number, or null for any other id. Not audited: like the roster and a group, it lists
 * students of every family and shows no one family's data.
 */
export async function itemForStaff(id: unknown): Promise<{ item: ItemRow; pieces: PieceRow[]; everLent: boolean } | null> {
  if (!isUuid(id)) return null;
  const [item] = await itemRows(eq(lentItem.id, id));
  if (!item) return null;
  const today = await clubToday();
  const [rows, ever] = await Promise.all([
    db.select({ id: lentPiece.id, number: lentPiece.number, size: lentPiece.size, state: lentPiece.state, ...loanPick }).from(lentPiece)
      .leftJoin(lentLoan, and(eq(lentLoan.pieceId, lentPiece.id), isNull(lentLoan.endedOn)))
      .leftJoin(student, eq(student.id, lentLoan.studentId)).leftJoin(family, eq(family.id, student.familyId))
      .where(eq(lentPiece.itemId, item.id)),
    db.select({ id: lentLoan.id }).from(lentLoan).innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId)).where(eq(lentPiece.itemId, item.id)).limit(1),
  ]);
  return { item, pieces: rows.map((r) => ({ id: r.id, number: r.number, size: r.size, state: r.state, lentTo: lentToOf(r, today) })).sort(byNumber), everLent: ever.length > 0 };
}

export type StaffPiece = PieceRow & { itemId: string; itemName: string; itemActive: boolean; replacementCents: number | null; serialNumber: string | null; staffNote: string | null; everLent: boolean };

/** One piece, or null for any other id. */
export async function pieceForStaff(id: unknown): Promise<StaffPiece | null> {
  if (!isUuid(id)) return null;
  const today = await clubToday();
  const [r] = await db.select({
    id: lentPiece.id, number: lentPiece.number, size: lentPiece.size, state: lentPiece.state, serialNumber: lentPiece.serialNumber, staffNote: lentPiece.staffNote,
    itemId: lentItem.id, itemName: lentItem.name, itemActive: lentItem.active, replacementCents: lentItem.replacementCents, ...loanPick,
  }).from(lentPiece).innerJoin(lentItem, eq(lentItem.id, lentPiece.itemId))
    .leftJoin(lentLoan, and(eq(lentLoan.pieceId, lentPiece.id), isNull(lentLoan.endedOn)))
    .leftJoin(student, eq(student.id, lentLoan.studentId)).leftJoin(family, eq(family.id, student.familyId))
    .where(eq(lentPiece.id, id));
  if (!r) return null;
  return { id: r.id, number: r.number, size: r.size, state: r.state, serialNumber: r.serialNumber, staffNote: r.staffNote,
    itemId: r.itemId, itemName: r.itemName, itemActive: r.itemActive, replacementCents: r.replacementCents, lentTo: lentToOf(r, today), everLent: await everLent(db, [r.id]) };
}

/** One time a piece was lent, in words: `family` only when another student has the same name; `ended` null while it is still out. */
export type PastLoan = { student: string; family?: string; active: boolean; lentOn: string; ended: { how: "returned" | "lost"; on: string } | null };

/**
 * Who has had a piece: the loan that is open, then the others from the newest, all of them. A loan undone is left out; it
 * is in the audit log. The student is named as they are today. Not audited: it is a piece's list, of students of many
 * families, and shows no one family's data.
 */
export async function pieceLoans(pieceId: string): Promise<PastLoan[]> {
  const rows = await db.select({ name: student.name, family: family.name, shared: nameShared, studentActive: student.active, familyActive: family.active, lentOn: lentLoan.lentOn, endedOn: lentLoan.endedOn, endedHow: lentLoan.endedHow })
    .from(lentLoan).innerJoin(student, eq(student.id, lentLoan.studentId)).leftJoin(family, eq(family.id, student.familyId))
    .where(and(eq(lentLoan.pieceId, pieceId), or(isNull(lentLoan.endedHow), ne(lentLoan.endedHow, "undone"))))
    .orderBy(desc(isNull(lentLoan.endedOn)), desc(lentLoan.lentOn), desc(lentLoan.createdAt));
  return rows.map((r) => ({ student: recordNameWords(r.name, "student"), ...(r.shared ? { family: recordNameWords(r.family, "family") } : {}), active: r.studentActive && r.familyActive === true, lentOn: r.lentOn,
    ended: r.endedOn === null ? null : { how: r.endedHow === "lost" ? "lost" : "returned", on: r.endedOn } }));
}

// ---- Items ----

/** What the item's form sends, as typed. */
export type ItemFields = { name: string; sort: string; belongsTo: string; cost: string };
type ItemValues = { name: string; sort: LentSort; belongsTo: LentOwner; replacementCents: number | null };

function itemValues(f: ItemFields): { ok: true; values: ItemValues } | Refused {
  const name = oneLine(f.name), typed = f.cost.trim(), errors: string[] = [];
  if (!name) errors.push("Give the item a name, such as Marching jacket.");
  if (name.length > ITEM_NAME_MAX) errors.push(`Make the name ${ITEM_NAME_MAX} characters or fewer.`);
  const sort = LENT_SORTS.find((s) => s === f.sort), belongsTo = LENT_OWNERS.find((o) => o === f.belongsTo);
  if (!sort) errors.push("Choose what it is.");
  if (!belongsTo) errors.push("Choose who it belongs to.");
  const cents = typed === "" ? null : typedCents(typed);
  if (typed !== "" && (cents === null || cents > COST_MAX_CENTS)) errors.push("Enter the cost in dollars and cents, such as 185 or 185.00, up to $100,000, or leave it empty.");
  if (errors.length || !sort || !belongsTo) return refuse(...errors);
  return { ok: true, values: { name, sort, belongsTo, replacementCents: cents } };
}

/** Whether another active item has this name. Two staff naming items at once wait for each other here. */
async function nameTaken(tx: Tx, name: string, not?: string): Promise<boolean> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('booster.lent_item_name'))`);
  const rows = await tx.select({ id: lentItem.id }).from(lentItem).where(and(eq(lentItem.active, true), sql`lower(${lentItem.name}) = lower(${name})`));
  return rows.some((r) => r.id !== not);
}
const takenWords = (name: string) => refuse(`There's already an item called ${name}. Choose another name.`);

/**
 * What a change saves, given what the form asks for, what it started from and what is stored now: a field the person
 * left alone keeps what is stored, so a page opened a while ago undoes no one's work. Null when a field they did change
 * was changed by someone else since.
 */
function merged<T extends object>(asked: T, was: T, now: T): T | null {
  const out = { ...asked };
  for (const k of Object.keys(asked) as (keyof T)[]) {
    if (asked[k] === was[k]) out[k] = now[k];
    else if (now[k] !== was[k] && now[k] !== asked[k]) return null;
  }
  return out;
}
const CHANGED_SINCE = "Someone else changed this after you opened it, so nothing was saved. Reload the page to see it.";

const itemSaid = (i: typeof lentItem.$inferSelect) => ({ name: i.name, sort: i.sort, belongsTo: i.belongsTo, replacementCents: i.replacementCents, active: i.active });
const pieceSaid = (p: typeof lentPiece.$inferSelect) => ({ number: p.number, size: p.size, serialNumber: p.serialNumber, staffNote: p.staffNote, state: p.state });

/** Adds an item, with no pieces yet. Answers with its id, for its page. */
export async function addItem(fields: ItemFields, o: LentOp): Promise<Done<{ itemId: string }>> {
  const v = itemValues(fields);
  if (!v.ok) return v;
  return db.transaction(async (tx) => {
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    if (await nameTaken(tx, v.values.name)) return takenWords(v.values.name);
    const [i] = await tx.insert(lentItem).values(v.values).returning();
    await writeAudit({ actor: o.actor, action: "lent.item.add", permission: o.permission, targetType: "lent_item", targetId: i!.id, ip: o.ip, after: itemSaid(i!) }, tx);
    return { ok: true as const, itemId: i!.id, message: `${i!.name} added. Add its pieces next.` };
  });
}

const lockedItem = async (tx: Tx, id: string) => (await tx.select().from(lentItem).where(eq(lentItem.id, id)).for("update"))[0] ?? null;

/** Changes an item. `started` is what the form held when it was opened. */
export async function changeItem(id: string, fields: ItemFields, started: ItemFields, o: LentOp): Promise<Done> {
  if (!isUuid(id)) return refuse(ITEM_GONE);
  const v = itemValues(fields), was = itemValues(started);
  if (!v.ok) return v;
  if (!was.ok) return was;
  return db.transaction(async (tx) => {
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    const i = await lockedItem(tx, id);
    if (!i) return refuse(ITEM_GONE);
    if (!i.active) return refuse(ITEM_RETIRED);
    const values = merged<ItemValues>(v.values, was.values, { name: i.name, sort: i.sort, belongsTo: i.belongsTo, replacementCents: i.replacementCents });
    if (!values) return refuse(CHANGED_SINCE);
    if (await nameTaken(tx, values.name, i.id)) return takenWords(values.name);
    const same = (Object.keys(values) as (keyof ItemValues)[]).every((k) => values[k] === i[k]);
    if (same) return { ok: true as const, message: "Nothing was different, so nothing changed." };
    const [after] = await tx.update(lentItem).set({ ...values, updatedAt: new Date() }).where(eq(lentItem.id, i.id)).returning();
    await writeAudit({ actor: o.actor, action: "lent.item.change", permission: o.permission, targetType: "lent_item", targetId: i.id, ip: o.ip, before: itemSaid(i), after: itemSaid(after!) }, tx);
    return { ok: true as const, message: "Saved." };
  });
}

/** The item's pieces, locked, in one order whoever asks. */
const lockedPieces = (tx: Tx, itemId: string) => tx.select().from(lentPiece).where(eq(lentPiece.itemId, itemId)).orderBy(asc(lentPiece.id)).for("update");
const openAmong = async (tx: Tx, ids: string[]) =>
  (ids.length === 0 ? 0 : (await tx.select({ id: lentLoan.id }).from(lentLoan).where(and(inArray(lentLoan.pieceId, ids), isNull(lentLoan.endedOn)))).length);
/** Whether any of these pieces was ever lent, a loan undone included. */
const everLent = async (tx: Tx | typeof db, ids: string[]) =>
  ids.length > 0 && (await tx.select({ id: lentLoan.id }).from(lentLoan).where(inArray(lentLoan.pieceId, ids)).limit(1)).length > 0;

/** Retires an item: kept, with its pieces and who had them, and lent no more. Refused while a piece of it is lent. */
export async function retireItem(id: string, o: LentOp): Promise<Done> {
  if (!isUuid(id)) return refuse(ITEM_GONE);
  return db.transaction(async (tx) => {
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    const i = await lockedItem(tx, id);
    if (!i) return refuse(ITEM_GONE);
    if (!i.active) return { ok: true as const, message: `${i.name} is retired already, so nothing changed.` };
    const pieces = await lockedPieces(tx, i.id), out = await openAmong(tx, pieces.map((p) => p.id));
    if (out > 0) return refuse(itemStillLentWords(out));
    const [after] = await tx.update(lentItem).set({ active: false, updatedAt: new Date() }).where(eq(lentItem.id, i.id)).returning();
    await writeAudit({ actor: o.actor, action: "lent.item.retire", permission: o.permission, targetType: "lent_item", targetId: i.id, ip: o.ip, before: itemSaid(i), after: { ...itemSaid(after!), pieces: pieces.length } }, tx);
    return { ok: true as const, message: `${i.name} is retired.` };
  });
}

/** Takes an item added by mistake off the list, with its pieces. Refused once any of them was ever lent. */
export async function removeItem(id: string, o: LentOp): Promise<Done> {
  if (!isUuid(id)) return refuse(ITEM_GONE);
  return db.transaction(async (tx) => {
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    const i = await lockedItem(tx, id);
    if (!i) return refuse(ITEM_GONE);
    const pieces = await lockedPieces(tx, i.id);
    if (await everLent(tx, pieces.map((p) => p.id))) return refuse(`${i.name} has been lent, so it can't be removed. Retire it instead.`);
    await tx.delete(lentPiece).where(eq(lentPiece.itemId, i.id));
    await tx.delete(lentItem).where(eq(lentItem.id, i.id));
    await writeAudit({ actor: o.actor, action: "lent.item.remove", permission: o.permission, targetType: "lent_item", targetId: i.id, ip: o.ip, before: { ...itemSaid(i), pieces: pieces.map(pieceSaid) } }, tx);
    return { ok: true as const, message: `${i.name} removed.` };
  });
}

// ---- Pieces ----

/** What Add pieces sends, as typed. */
export type PiecesFields = { from: string; to: string; size: string; serialNumber: string };
/** Size and serial number as typed: null when left empty, or the refusal. */
function details(size: string, serial: string): { ok: true; size: string | null; serialNumber: string | null } | Refused {
  const s = oneLine(size), n = oneLine(serial);
  if (s.length > SIZE_MAX) return refuse(`Make the size ${SIZE_MAX} characters or fewer.`);
  if (n.length > SERIAL_MAX) return refuse(`Make the serial number ${SERIAL_MAX} characters or fewer.`);
  return { ok: true, size: s || null, serialNumber: n || null };
}

/**
 * Adds one piece, or every number from one to another, all or none. The item's lock makes two presses at once take
 * turns, so the second sees the first's numbers and says which are taken; the unique index stands behind it.
 */
export async function addPieces(itemId: string, f: PiecesFields, o: LentOp): Promise<Done> {
  if (!isUuid(itemId)) return refuse(ITEM_GONE);
  const n = numbersFrom(f.from, f.to), d = details(f.size, f.serialNumber);
  if (!n.ok) return refuse(n.error);
  if (!d.ok) return d;
  if (d.serialNumber !== null && n.numbers.length > 1) return refuse("A serial number is for one piece. Leave it empty, or add one piece at a time.");
  return db.transaction(async (tx) => {
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    const i = await lockedItem(tx, itemId);
    if (!i) return refuse(ITEM_GONE);
    if (!i.active) return refuse(ITEM_RETIRED);
    const there = await tx.select({ number: lentPiece.number }).from(lentPiece).where(and(eq(lentPiece.itemId, i.id), inArray(sql`lower(${lentPiece.number})`, n.numbers.map((x) => sql`lower(${x})`))));
    if (there.length) {
      const taken = there.sort(byNumber).map((p) => p.number);
      return refuse(taken.length === 1 ? `Number ${taken[0]} is on the list already, so nothing was added.` : `Numbers ${numbersWords(taken)} are on the list already, so nothing was added.`);
    }
    await tx.insert(lentPiece).values(n.numbers.map((number) => ({ itemId: i.id, number, size: d.size, serialNumber: d.serialNumber })));
    await writeAudit({ actor: o.actor, action: "lent.piece.add", permission: o.permission, targetType: "lent_item", targetId: i.id, ip: o.ip,
      after: { item: i.name, numbers: n.numbers, size: d.size, serialNumber: d.serialNumber } }, tx);
    return { ok: true as const, message: n.numbers.length === 1 ? `Number ${n.numbers[0]} added.` : `${piecesWords(n.numbers.length)} added, ${n.numbers[0]} to ${n.numbers.at(-1)}.` };
  });
}

/** A piece and its item, locked in the one order (the item first), with whether it is lent now. */
async function lockedPiece(tx: Tx, id: string) {
  const [at] = await tx.select({ itemId: lentPiece.itemId }).from(lentPiece).where(eq(lentPiece.id, id));
  const item = at ? await lockedItem(tx, at.itemId) : null;
  const [piece] = item ? await tx.select().from(lentPiece).where(eq(lentPiece.id, id)).for("update") : [];
  return item && piece ? { item, piece, lent: (await openAmong(tx, [piece.id])) > 0 } : null;
}

/** What Change this piece sends, as typed. */
export type PieceFields = { size: string; serialNumber: string; note: string };

/** Changes a piece's details. `started` is what the form held when it was opened. */
export async function changePiece(id: string, f: PieceFields, started: PieceFields, o: LentOp): Promise<Done> {
  if (!isUuid(id)) return refuse(PIECE_GONE);
  const d = details(f.size, f.serialNumber), was = details(started.size, started.serialNumber), staffNote = f.note.trim() || null;
  if (!d.ok) return d;
  if (!was.ok) return was;
  if (staffNote && staffNote.length > NOTE_MAX) return refuse(`Make the note ${NOTE_MAX} characters or fewer.`);
  return db.transaction(async (tx) => {
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    const at = await lockedPiece(tx, id);
    if (!at) return refuse(PIECE_GONE);
    const { piece: p, item } = at;
    if (!item.active) return refuse(ITEM_RETIRED);
    const values = merged({ size: d.size, serialNumber: d.serialNumber, staffNote }, { size: was.size, serialNumber: was.serialNumber, staffNote: started.note.trim() || null }, { size: p.size, serialNumber: p.serialNumber, staffNote: p.staffNote });
    if (!values) return refuse(CHANGED_SINCE);
    if (p.size === values.size && p.serialNumber === values.serialNumber && p.staffNote === values.staffNote) return { ok: true as const, message: "Nothing was different, so nothing changed." };
    const [after] = await tx.update(lentPiece).set({ ...values, updatedAt: new Date() }).where(eq(lentPiece.id, p.id)).returning();
    await writeAudit({ actor: o.actor, action: "lent.piece.change", permission: o.permission, targetType: "lent_piece", targetId: p.id, ip: o.ip,
      before: { item: item.name, ...pieceSaid(p) }, after: { item: item.name, ...pieceSaid(after!) } }, tx);
    return { ok: true as const, message: "Saved." };
  });
}

/** The three presses on a piece's state: from which state each may be made, what it leaves, and what it says. */
const MOVES = {
  set_aside: { from: "ready", to: "set_aside", done: (n: string) => `Number ${n} is set aside.` },
  back_in_use: { from: "set_aside", to: "ready", done: (n: string) => `Number ${n} is ready to lend.` },
  retire: { from: "ready", to: "retired", done: (n: string) => `Number ${n} is retired.` },
} as const satisfies Record<string, { from: LentState; to: LentState; done: (n: string) => string }>;
export type PieceMove = keyof typeof MOVES;
export const isPieceMove = (v: unknown): v is PieceMove => typeof v === "string" && Object.hasOwn(MOVES, v);

/** Sets a piece aside for repair, puts it back in use, or retires it. Never while it is lent. */
export async function movePiece(id: string, move: PieceMove, o: LentOp): Promise<Done> {
  if (!isUuid(id)) return refuse(PIECE_GONE);
  const m = MOVES[move];
  return db.transaction(async (tx) => {
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    const at = await lockedPiece(tx, id);
    if (!at) return refuse(PIECE_GONE);
    const { piece: p, item } = at;
    if (!item.active) return refuse(ITEM_RETIRED);
    if (at.lent) return refuse(`Number ${p.number} is lent, so it has to come back first.`);
    if (p.state === m.to) return { ok: true as const, message: m.done(p.number) };
    if (p.state !== m.from) return refuse("This piece has changed since the page was opened. Reload the page.");
    const [after] = await tx.update(lentPiece).set({ state: m.to, updatedAt: new Date() }).where(eq(lentPiece.id, p.id)).returning();
    await writeAudit({ actor: o.actor, action: "lent.piece.change", permission: o.permission, targetType: "lent_piece", targetId: p.id, ip: o.ip,
      before: { item: item.name, ...pieceSaid(p) }, after: { item: item.name, ...pieceSaid(after!) } }, tx);
    return { ok: true as const, message: m.done(p.number) };
  });
}

/** Takes a piece added by mistake off the list. Refused once it was ever lent. */
export async function removePiece(id: string, o: LentOp): Promise<Done> {
  if (!isUuid(id)) return refuse(PIECE_GONE);
  return db.transaction(async (tx) => {
    if (!(await lendingHeld(tx))) return refuse(LENDING_OFF);
    const at = await lockedPiece(tx, id);
    if (!at) return refuse(PIECE_GONE);
    const { piece: p, item } = at;
    if (!item.active) return refuse(ITEM_RETIRED);
    if (await everLent(tx, [p.id])) return refuse(`Number ${p.number} has been lent, so it can't be removed. Retire it instead.`);
    await tx.delete(lentPiece).where(eq(lentPiece.id, p.id));
    await writeAudit({ actor: o.actor, action: "lent.piece.remove", permission: o.permission, targetType: "lent_piece", targetId: p.id, ip: o.ip, before: { item: item.name, itemId: item.id, ...pieceSaid(p) } }, tx);
    return { ok: true as const, message: `Number ${p.number} removed.` };
  });
}
