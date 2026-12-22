// The line for a full volunteer shift (docs/superpowers/specs/2026-12-21-volunteer-waitlist-design.md): what signing
// up, joining, the staff pages and the worker's step all go by, so they agree on who is next. It reads waits of every
// family, on the server alone: parent code takes from it a number (how many places are held back, one's own place in
// line) and never a row of another family (my-volunteer.ts, my-waitlist.ts, which hold to that; PARENT_CODE_ELSEWHERE in
// tests/integration/page-guards.test.ts). Giving a place and telling people are the worker's (./waitlist.ts).
import "server-only";
import { and, asc, eq, exists, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { family, guardian, parent, student, volunteerEvent, volunteerShift, volunteerSignup, volunteerWaitlist } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { mailWorking } from "@/lib/mail/settings";
import { guardianRowCounts, studentsRuleInForce } from "@/lib/parents/sessions";
import { getParentSettings } from "@/lib/parents/settings";
import { partInUse } from "@/lib/settings/parts";
import { beforeCutoff, shiftInstants } from "./clock";

// Whatever a transaction here reads, it reads in itself (`tx`), the settings too: it holds a shift's row that others wait
// for, each with a connection of the pool, so asking the pool for another could wait on the very people waiting for it.

export type WaitRow = typeof volunteerWaitlist.$inferSelect;
export type ShiftWhen = { id: string; start: Date; end: Date };
type Person = Pick<WaitRow, "fillerParentId" | "studentId">;

/** The turnover comes this long before the club's cancelling cut-off, so whoever is given a place has at least a day to cancel it. */
export const TURNOVER_HOURS = 24;
export const turnoverAt = (start: Date, cutoffHours: number): Date => new Date(start.getTime() - (cutoffHours + TURNOVER_HOURS) * 3_600_000);
/** Whether the next in line is still given a place that opens. At the turnover itself, and after it, nobody is. */
export const beforeTurnover = (start: Date, cutoffHours: number, now: Date): boolean => beforeCutoff(start, cutoffHours + TURNOVER_HOURS, now);

/** While this holds no place is given and none is held back: nobody is signed up without being told. */
export async function waitlistPaused(tx?: Tx): Promise<boolean> {
  return !(await partInUse("volunteering", tx)) || !(await getParentSettings(tx)).signin || !(await mailWorking(tx));
}

const personOf = (p: Person): string => String(p.fillerParentId ?? p.studentId);

/**
 * One at a time for each of these people, until the transaction ends: whoever takes a place for a person holds this
 * while it looks at the places that person has, so two shifts at the same time never both take them. Taken after the
 * shift's row, and in one order, so two of these never wait on each other.
 */
export async function lockPeople(tx: Tx, people: readonly Person[]): Promise<void> {
  for (const id of [...new Set(people.map(personOf))].sort()) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`volunteer.person:${id}`}, 0))`);
}

const overlap = (a: { start: Date; end: Date }, b: { start: Date; end: Date }) => a.start.getTime() < b.end.getTime() && b.start.getTime() < a.end.getTime();

/** Which of these people hold a live place, on any shift still on, at a time that overlaps `when`. */
export async function busyDuring(people: readonly Person[], when: { start: Date; end: Date }, zone: string, q: Tx | typeof db = db): Promise<Set<string>> {
  const parents = people.flatMap((p) => (p.fillerParentId ? [p.fillerParentId] : [])), students = people.flatMap((p) => (p.studentId ? [p.studentId] : []));
  if (parents.length + students.length === 0) return new Set();
  const held = await q.select({ fillerParentId: volunteerSignup.fillerParentId, studentId: volunteerSignup.studentId, onDate: volunteerEvent.onDate, startsAt: volunteerShift.startsAt, endsAt: volunteerShift.endsAt })
    .from(volunteerSignup).innerJoin(volunteerShift, eq(volunteerShift.id, volunteerSignup.shiftId)).innerJoin(volunteerEvent, eq(volunteerEvent.id, volunteerShift.eventId))
    .where(and(isNull(volunteerSignup.cancelledAt), isNull(volunteerShift.cancelledAt), isNull(volunteerEvent.cancelledAt),
      or(parents.length ? inArray(volunteerSignup.fillerParentId, parents) : undefined, students.length ? inArray(volunteerSignup.studentId, students) : undefined)));
  return new Set(held.filter((h) => overlap(shiftInstants(h.onDate, h.startsAt, h.endsAt, zone), when)).map(personOf));
}

/**
 * One live wait, and whether it could be given a place now. `gone`: its student has moved or is inactive, or its
 * family is, so the wait is over. `passed`: it stays in line and the next person is tried, because whoever asked can't
 * be reached now (blocked, or their guardian row doesn't count at the gate) or the person holds a place at that time.
 */
export type Waiting = { wait: WaitRow; standing: "ok" | "passed" | "gone" };

/** The live waits of these shifts, first in line first. `lock` holds their rows until the transaction ends. */
export async function linesFor(shifts: readonly ShiftWhen[], zone: string, q: Tx | typeof db = db, o: { lock?: boolean } = {}): Promise<Map<string, Waiting[]>> {
  const out = new Map<string, Waiting[]>(shifts.map((s) => [s.id, []]));
  if (shifts.length === 0) return out;
  const reachable = exists(db.select({ one: sql`1` }).from(guardian).innerJoin(parent, eq(parent.id, guardian.parentId))
    .where(and(eq(guardian.parentId, volunteerWaitlist.askedBy), eq(guardian.familyId, volunteerWaitlist.familyId), eq(parent.blocked, false), guardianRowCounts(await studentsRuleInForce(q === db ? undefined : q as Tx)))));
  const query = q.select({ wait: volunteerWaitlist, familyActive: family.active, studentActive: student.active, studentFamily: student.familyId, reachable: sql<boolean>`${reachable}` })
    .from(volunteerWaitlist).innerJoin(family, eq(family.id, volunteerWaitlist.familyId)).leftJoin(student, eq(student.id, volunteerWaitlist.studentId))
    .where(and(inArray(volunteerWaitlist.shiftId, shifts.map((s) => s.id)), isNull(volunteerWaitlist.endedAt)))
    .orderBy(asc(volunteerWaitlist.createdAt), asc(volunteerWaitlist.id));
  const rows = await (o.lock ? query.for("update", { of: volunteerWaitlist }) : query);
  for (const s of shifts) {
    const mine = rows.filter((r) => r.wait.shiftId === s.id);
    const busy = await busyDuring(mine.map((r) => r.wait), s, zone, q);
    out.set(s.id, mine.map((r) => ({ wait: r.wait,
      standing: !r.familyActive || (r.wait.studentId !== null && !(r.studentActive && String(r.studentFamily) === String(r.wait.familyId))) ? "gone"
        : !r.reachable || busy.has(personOf(r.wait)) ? "passed" : "ok" })));
  }
  return out;
}

/**
 * How many free places each of these shifts holds back for people in line: before the turnover, one for each person
 * who could be given one, until the worker has given them. None while the waitlist is paused. A number per shift, the
 * one thing of the line a parent's page is drawn from; a shift that holds none back is left out.
 */
export async function heldBack(shifts: readonly (ShiftWhen & { places: number; filled: number })[], o: { zone: string; cutoffHours: number; now: Date }): Promise<Map<string, number>> {
  const open = shifts.filter((s) => s.filled < s.places && beforeTurnover(s.start, o.cutoffHours, o.now));
  if (open.length === 0) return new Map();
  const waited = await db.selectDistinct({ id: volunteerWaitlist.shiftId }).from(volunteerWaitlist)
    .where(and(inArray(volunteerWaitlist.shiftId, open.map((s) => s.id)), isNull(volunteerWaitlist.endedAt)));
  if (waited.length === 0 || (await waitlistPaused())) return new Map();
  const lines = await linesFor(open.filter((s) => waited.some((w) => w.id === s.id)), o.zone);
  return new Map([...lines].flatMap(([id, line]) => { const n = line.filter((w) => w.standing === "ok").length; return n > 0 ? [[id, n] as const] : []; }));
}

/** Each of these live waits' place in line: how many joined before it and still stand, plus one. */
export async function placesInLine(waitIds: readonly string[], q: Tx | typeof db = db): Promise<Map<string, number>> {
  if (waitIds.length === 0) return new Map();
  const rows = await q.select({ id: volunteerWaitlist.id,
    n: sql<number>`(select count(*)::int + 1 from volunteer_waitlist b where b.shift_id = "volunteer_waitlist"."shift_id" and b.ended_at is null and (b.created_at, b.id) < ("volunteer_waitlist"."created_at", "volunteer_waitlist"."id"))` })
    .from(volunteerWaitlist).where(inArray(volunteerWaitlist.id, [...waitIds]));
  return new Map(rows.map((r) => [r.id, r.n]));
}

const samePerson = (p: Person) => (p.studentId ? eq(volunteerWaitlist.studentId, p.studentId) : eq(volunteerWaitlist.fillerParentId, p.fillerParentId!));

/** Holds every live wait of these people at once, in the one order all take them (by id), for a caller about to end some for each in turn. */
export async function holdWaitsOf(tx: Tx, people: readonly Person[]): Promise<void> {
  if (people.length > 0) await tx.select({ id: volunteerWaitlist.id }).from(volunteerWaitlist).where(and(isNull(volunteerWaitlist.endedAt), or(...people.map(samePerson)))).orderBy(asc(volunteerWaitlist.id)).for("update");
}

/** Ends these waits in the caller's transaction, each with its audit row. `tell`: the email owed for it, sent by the worker. */
export async function endWaits(tx: Tx, waits: readonly WaitRow[], why: Exclude<WaitRow["endedWhy"], null | "given" | "left">, o: { actor: Actor; now: Date; ip?: string | null; permission?: string; tell?: "changed" | "cancelled" }): Promise<void> {
  for (const w of waits) {
    await tx.update(volunteerWaitlist).set({ endedAt: o.now, endedWhy: why, tell: o.tell ?? null, triedAt: null, outcome: null }).where(eq(volunteerWaitlist.id, w.id));
    await writeAudit({ actor: o.actor, action: "volunteer.waitlist.ended", permission: o.permission, targetType: "volunteer_waitlist", targetId: w.id, ip: o.ip ?? null,
      before: { familyId: String(w.familyId), shiftId: w.shiftId, fillerName: w.fillerName }, after: { ended: why, toTell: o.tell !== undefined } }, tx);
  }
}

/** Ends every wait for these shifts, whose rows the caller holds: staff moved them to another time, or cancelled them. */
export async function endShiftWaits(tx: Tx, shiftIds: readonly string[], why: "shift_changed" | "cancelled", o: { actor: Actor; now: Date; ip?: string | null; permission?: string }): Promise<void> {
  if (shiftIds.length === 0) return;
  const waits = await tx.select().from(volunteerWaitlist).where(and(inArray(volunteerWaitlist.shiftId, [...shiftIds]), isNull(volunteerWaitlist.endedAt)))
    .orderBy(asc(volunteerWaitlist.id)).for("update"); // by id, as endWaitsDuring() takes them, so the two never wait on each other
  // Someone who had joined again since an earlier change is told once, of how the shift is now: not of both.
  for (const w of waits) {
    await tx.update(volunteerWaitlist).set({ tell: null, triedAt: null, outcome: null }).where(and(eq(volunteerWaitlist.shiftId, w.shiftId), isNotNull(volunteerWaitlist.endedAt), samePerson(w),
      inArray(volunteerWaitlist.tell, ["changed", "cancelled"]), or(isNull(volunteerWaitlist.triedAt), eq(volunteerWaitlist.outcome, "failed"))));
  }
  await endWaits(tx, waits, why, { ...o, tell: why === "cancelled" ? "cancelled" : "changed" });
}

/** Someone holds a place now: their waits for shifts at that time end, this shift's own included. The caller holds lockPeople(). */
export async function endWaitsDuring(tx: Tx, person: Person, when: { start: Date; end: Date }, zone: string, o: { actor: Actor; now: Date; ip?: string | null }): Promise<void> {
  const rows = await tx.select({ wait: volunteerWaitlist, onDate: volunteerEvent.onDate, startsAt: volunteerShift.startsAt, endsAt: volunteerShift.endsAt }).from(volunteerWaitlist)
    .innerJoin(volunteerShift, eq(volunteerShift.id, volunteerWaitlist.shiftId)).innerJoin(volunteerEvent, eq(volunteerEvent.id, volunteerShift.eventId))
    .where(and(isNull(volunteerWaitlist.endedAt), samePerson(person)))
    .orderBy(asc(volunteerWaitlist.id)).for("update", { of: volunteerWaitlist });
  await endWaits(tx, rows.filter((r) => overlap(shiftInstants(r.onDate, r.startsAt, r.endsAt, zone), when)).map((r) => r.wait), "signed_up", o);
}

/** The shift is full, or its places are given in turn: a place that opens after this is news again, and news of the last one not yet sent is dropped. */
export async function closeOpening(tx: Tx, shiftId: string): Promise<void> {
  await tx.update(volunteerWaitlist).set({ tell: null, triedAt: null, outcome: null })
    .where(and(eq(volunteerWaitlist.shiftId, shiftId), isNull(volunteerWaitlist.endedAt), eq(volunteerWaitlist.tell, "opened")));
}
