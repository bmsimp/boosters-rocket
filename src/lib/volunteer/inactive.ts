// The worker's step that frees the volunteer places of students and families made inactive (issue #332), at every wake,
// before the waitlist's: one step, not a call in each way a record goes inactive (by hand with no books, and
// QuickBooks' own), so none can be forgotten, and places left behind before it existed are freed too. Staff and worker
// only (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it reads the sign-ups of every family.
import "server-only";
import { and, asc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { family, guardian, student, volunteerEvent, volunteerShift, volunteerSignup } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import { RECORDS_LOCK } from "@/lib/families/records-lock";
import { guardianRowCounts, studentsRuleInForce } from "@/lib/parents/sessions";
import { getParentSettings } from "@/lib/parents/settings";
import { calendarDayIn, getClubSettings } from "@/lib/settings/club";
import { clockOf, shiftInstants } from "./clock";
import { creditedSignups } from "./credit";
import { takePlace } from "./my-volunteer";
import { sendNotices, type Notice } from "./notices";
import { placesToGiveUp } from "./rules";
import { factsOf, signupsOn } from "./setup";

export const INACTIVE_PLACES_JOB = "volunteer.inactive_places";
/** A wake stops after the record that brings it to this many places, each an email: the next wake carries on. */
export const INACTIVE_PLACES_BATCH = 20;
const ACTOR: Actor = { door: "system", id: null, label: "inactive records" };

/** An inactive family, for every place taken from it, or an inactive student of an active one, for their own. */
type Gone = { kind: "family"; id: AppFamilyId } | { kind: "student"; id: AppStudentId };

/** The live places `which` names, on shifts from the club's today on, with their shift and event; `lock` holds the sign-ups. */
async function placesOf(q: Tx | typeof db, which: ReturnType<typeof and>, today: string, lock = false) {
  const query = q.select({ s: volunteerSignup, shift: volunteerShift, event: volunteerEvent, familyActive: family.active }).from(volunteerSignup)
    .innerJoin(volunteerShift, eq(volunteerShift.id, volunteerSignup.shiftId)).innerJoin(volunteerEvent, eq(volunteerEvent.id, volunteerShift.eventId))
    .innerJoin(family, eq(family.id, volunteerSignup.familyId)).leftJoin(student, eq(student.id, volunteerSignup.studentId))
    .where(and(isNull(volunteerSignup.cancelledAt), gte(volunteerEvent.onDate, today), which)).orderBy(asc(volunteerSignup.createdAt), asc(volunteerSignup.id));
  return lock ? query.for("update", { of: volunteerSignup }) : query;
}
type Place = Awaited<ReturnType<typeof placesOf>>[number];

/** Of these places, the ones to free: placesToGiveUp()'s rule, as for a student who moves. */
async function toFree(rows: readonly Place[], zone: string, now: Date, tx?: Tx): Promise<Place[]> {
  const credited = await creditedSignups(rows.map((r) => r.s.id), tx);
  const ids = placesToGiveUp(rows.map((r) => ({ id: r.s.id, start: shiftInstants(r.event.onDate, r.shift.startsAt, r.shift.endsAt, zone).start,
    cancelled: r.shift.cancelledAt !== null || r.event.cancelledAt !== null, checkedIn: credited.has(r.s.id) })), now);
  return rows.filter((r) => ids.includes(r.s.id));
}

/**
 * Frees one record's places, under the records lock, once the record is seen to be inactive still: one made active
 * again since keeps them. Answers the emails to send after the commit, to the guardians who took the places. One who
 * can no longer sign in to the family is given no link to it.
 */
async function freeFor(tx: Tx, gone: Gone, zone: string, clock: () => Date): Promise<{ freed: number; notices: Notice[] }> {
  await tx.execute(sql`set local lock_timeout = '10s'`);
  await tx.execute(sql`select pg_advisory_xact_lock_shared(${RECORDS_LOCK})`);
  const [record] = gone.kind === "family" ? await tx.select({ active: family.active }).from(family).where(eq(family.id, gone.id))
    : await tx.select({ active: student.active }).from(student).where(eq(student.id, gone.id));
  if (!record || record.active) return { freed: 0, notices: [] };
  const now = clock();
  const rows = await placesOf(tx, gone.kind === "family" ? eq(volunteerSignup.familyId, gone.id) : eq(volunteerSignup.studentId, gone.id), calendarDayIn(zone, now), true);
  const giving = await toFree(rows, zone, now, tx);
  if (giving.length === 0) return { freed: 0, notices: [] };
  const ids = giving.map((r) => r.s.id);
  // Who to tell, read while the places are still live: the guardian who took each, unless blocked or removed.
  const told = (await signupsOn([...new Set(giving.map((r) => r.shift.id))], tx)).filter((x) => ids.includes(x.signupId));
  const { signin } = await getParentSettings(tx);
  const canEnter = new Set(!signin ? [] : (await tx.select({ parentId: guardian.parentId, familyId: guardian.familyId }).from(guardian)
    .where(and(inArray(guardian.parentId, giving.map((r) => r.s.signedUpBy)), guardianRowCounts(await studentsRuleInForce(tx))))).map((g) => `${g.parentId}:${g.familyId}`));
  await tx.update(volunteerSignup).set({ cancelledAt: now, cancelledByDoor: "staff", cancelledBy: null }).where(inArray(volunteerSignup.id, ids));
  await writeAudit({ actor: ACTOR, action: "volunteer.signup.inactive", targetType: gone.kind, targetId: String(gone.id),
    before: { signups: giving.map((r) => ({ id: r.s.id, familyId: String(r.s.familyId), studentId: r.s.studentId === null ? null : String(r.s.studentId), shiftId: r.shift.id, event: r.event.name, onDate: r.event.onDate, startsAt: clockOf(r.shift.startsAt) })) },
    after: { freed: giving.length, guardiansTold: told.length } }, tx);
  return { freed: giving.length, notices: told.map((signup): Notice => {
    const r = giving.find((g) => g.s.id === signup.signupId)!;
    return { kind: "removed", signup, facts: factsOf(r.event, r.shift), why: "inactive", noLink: !canEnter.has(`${r.s.signedUpBy}:${r.s.familyId}`) };
  }) };
}

/**
 * One wake's work: every inactive record that still holds a place to free, each in a transaction of its own, its emails
 * after it. An email that fails never puts a place back, and isn't sent again. A record that can't be done doesn't stop
 * the others; the error is thrown once they are.
 */
export async function freeInactivePlaces(clock: () => Date = () => new Date()): Promise<{ freed: number; sent: number; failed: number }> {
  const zone = (await getClubSettings()).timeZone, done = { freed: 0, sent: 0, failed: 0 };
  // Looked at with no lock first, by the same rule, so a place that is kept never takes a turn from one to free.
  const found = await toFree(await placesOf(db, or(eq(family.active, false), eq(student.active, false)), calendarDayIn(zone, clock())), zone, clock());
  const records = new Map(found.map((r): [string, Gone] => (r.familyActive ? [`student:${r.s.studentId}`, { kind: "student", id: r.s.studentId! }] : [`family:${r.s.familyId}`, { kind: "family", id: r.s.familyId }])));
  let broke: unknown = null;
  for (const gone of records.values()) {
    if (done.freed >= INACTIVE_PLACES_BATCH) break;
    try {
      const r = await takePlace((tx) => freeFor(tx, gone, zone, clock));
      if (r === "busy") break; // the list of families is being changed: the next wake does it
      done.freed += r.freed;
      const told = await sendNotices(r.notices, { zone, now: clock(), actor: ACTOR, targetType: gone.kind, targetId: String(gone.id) });
      done.sent += told.sent;
      done.failed += told.failed;
    } catch (e) {
      broke ??= e;
    }
  }
  if (broke) throw broke;
  return done;
}
