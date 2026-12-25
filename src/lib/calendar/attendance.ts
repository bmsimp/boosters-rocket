// Staff only: who can't make a club event, and who came (docs/superpowers/specs/2026-12-22-cant-make-it-design.md,
// section 4). It reads the students of every family an event is for, with the reasons their families wrote, and names the
// staff who may be emailed: parent code never imports it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts). A
// family reads its own students through ./my-calendar.ts. Every write is one transaction with its audit row, and no audit
// row or download holds a reason.
import "server-only";
import { and, asc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { absenceMail, clubEvent, eventAbsence, eventAttendance, family, staffUser, student } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { csvLine } from "@/lib/audit/csv";
import { asAppStudentId } from "@/lib/families/ids";
import { recordNameWords } from "@/lib/families/words";
import { can, effectivePermissions } from "@/lib/permissions/effective";
import type { Permission } from "@/lib/permissions/registry";
import { isUuid } from "@/lib/seasons/ids";
import { clubToday, getClubSettings } from "@/lib/settings/club";
import { endsAtInstant, listOpen, mayMark, startingMark, startsAtInstant } from "./absence-rules";
import { isForStudent, joinedAt } from "./audience";

export type AttendanceOp = { actor: Actor; ip: string | null; permission: Permission };

/** Every student an event is for, by name, with their family, whether they are out (said, and not for a day since moved), any mark, and when they joined those it is for. */
async function studentsOf(eventId: string, tx?: Tx) {
  const rows = await (tx ?? db).select({ id: student.id, name: student.name, family: family.name, saidAt: eventAbsence.saidAt, reason: eventAbsence.reason, dayMovedAt: eventAbsence.dayMovedAt, came: eventAttendance.came, joinedAt: joinedAt() })
    .from(clubEvent).innerJoin(student, sql`true`).innerJoin(family, eq(family.id, student.familyId))
    .leftJoin(eventAbsence, and(eq(eventAbsence.eventId, clubEvent.id), eq(eventAbsence.studentId, student.id)))
    .leftJoin(eventAttendance, and(eq(eventAttendance.eventId, clubEvent.id), eq(eventAttendance.studentId, student.id)))
    .where(and(eq(clubEvent.id, eventId), isForStudent()));
  return rows.map((r) => {
    const out = r.saidAt !== null && r.dayMovedAt === null;
    return { id: String(r.id), name: recordNameWords(r.name, "student"), family: recordNameWords(r.family, "family"), out, saidAt: out ? r.saidAt : null, reason: out ? r.reason : null, came: r.came, joinedAt: r.joinedAt };
  }).sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.family.localeCompare(b.family, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id));
}

export type AbsentStudent = { id: string; name: string; family: string; saidAt: Date; reason: string | null };
export type Absences = { of: number; out: AbsentStudent[]; /** Emails about them that couldn't be sent. */ mailFailed: number };

/** Who can't make an event: the students out, with any reason still kept, among how many it is for. */
export async function eventAbsences(eventId: string, now: Date = new Date()): Promise<Absences> {
  const [all, [e], [failed], club] = await Promise.all([studentsOf(eventId), db.select({ endsOn: clubEvent.endsOn }).from(clubEvent).where(eq(clubEvent.id, eventId)),
    db.select({ n: sql<number>`count(*)::int` }).from(absenceMail).where(and(eq(absenceMail.eventId, eventId), eq(absenceMail.status, "failed"), inArray(absenceMail.kind, ["said", "undone"]))), getClubSettings()]);
  const kept = !!e && listOpen(e, now, club.timeZone);
  return { of: all.length, mailFailed: failed!.n,
    out: all.flatMap((s) => (s.saidAt ? [{ id: s.id, name: s.name, family: s.family, saidAt: s.saidAt, reason: kept ? s.reason : null }] : [])) };
}

/** The staff an event may name to be emailed each time: active staff who may open the list, by name. */
export async function tellChoices(): Promise<{ id: string; name: string }[]> {
  const staff = await db.select({ id: staffUser.id, name: staffUser.name, email: staffUser.email }).from(staffUser).where(eq(staffUser.status, "active")).orderBy(asc(sql`lower(${staffUser.name})`), asc(staffUser.id));
  const may = await Promise.all(staff.map(async (s) => { const e = await effectivePermissions(s.id); return can(e, "Calendar.Event.Read") && can(e, "Calendar.Attendance.Read"); }));
  return staff.filter((_, i) => may[i]).map((s) => ({ id: s.id, name: s.name || s.email }));
}

/** The staff home's lines on the day: each event on today that asks and has students out, by title and count, naming no one. */
export async function absencesToday(now: Date = new Date()): Promise<{ id: string; title: string; out: number }[]> {
  const today = await clubToday(now);
  const rows = await db.select({ id: clubEvent.id, title: clubEvent.title, out: sql<number>`count(*)::int` }).from(clubEvent)
    .innerJoin(eventAbsence, and(eq(eventAbsence.eventId, clubEvent.id), isNull(eventAbsence.dayMovedAt)))
    .innerJoin(student, eq(student.id, eventAbsence.studentId)).innerJoin(family, eq(family.id, student.familyId))
    .where(and(eq(clubEvent.asksAbsence, true), isNull(clubEvent.cancelledAt), lte(clubEvent.startsOn, today), gte(clubEvent.endsOn, today), isForStudent()))
    .groupBy(clubEvent.id).orderBy(asc(clubEvent.startsOn), asc(clubEvent.startsAt), asc(clubEvent.id));
  return rows;
}

/** Whether anyone has been marked at an event, a student it is no longer for included. */
const anyMarked = async (eventId: string, tx?: Tx): Promise<boolean> =>
  (await (tx ?? db).select({ id: eventAttendance.id }).from(eventAttendance).where(eq(eventAttendance.eventId, eventId)).limit(1)).length > 0;

/** Who came, as the page draws it: the event, whether anyone is marked yet, and every student it is for as they start (startingMark()), null for one drawn as not marked. */
export type AttendanceSheet = { id: string; title: string; startsOn: string; marked: boolean; students: { id: string; name: string; out: boolean; starts: boolean | null }[] };
type EventRow = typeof clubEvent.$inferSelect;
const markable = (e: EventRow | undefined, now: Date, zone: string): e is EventRow => !!e && e.asksAbsence && e.cancelledAt === null && mayMark(e, now, zone);

/** The sheet, only while who came may be marked: an event that asks, on, from its start until 14 days after it. Null otherwise. */
export async function attendanceSheet(id: unknown, now: Date = new Date()): Promise<AttendanceSheet | null> {
  if (!isUuid(id)) return null;
  const [e] = await db.select().from(clubEvent).where(eq(clubEvent.id, id));
  const zone = (await getClubSettings()).timeZone;
  if (!markable(e, now, zone)) return null;
  const [all, marked] = await Promise.all([studentsOf(e.id), anyMarked(e.id)]);
  return { id: e.id, title: e.title, startsOn: e.startsOn, marked, students: all.map((s) => ({ id: s.id, name: s.name, out: s.out, starts: startingMark(s, marked, endsAtInstant(e, zone)) })) };
}

/** One student as the page sends it: there or not, and as it was when the page was drawn (or last saved); null is not marked. */
export type Mark = { id: string; came: boolean | null; was: boolean | null };
const CLOSED = "Who came can't be marked for this event now. Reload the page.";
const NO_ONE = "No one is marked yet. Choose There or Not there for a student first.";

/**
 * Saves who came: a row this person changed is written over whatever is there, so two people saving at once each keep
 * their own changes. One they left alone is written only by the event's first save, as the student starts; after it, and
 * for a student who joined once the event had ended, no mark is made unless staff choose one (issue #479). Only students
 * the event is for are written, whatever is sent. The answer counts those marked now, and no one who isn't.
 */
export async function saveAttendance(id: string, marks: readonly Mark[], o: AttendanceOp, now: Date = new Date()): Promise<{ ok: true; message: string } | { ok: false; errors: string[] }> {
  const zone = (await getClubSettings()).timeZone;
  return db.transaction(async (tx) => {
    const [e] = await tx.select().from(clubEvent).where(eq(clubEvent.id, id)).for("update");
    if (!markable(e, now, zone)) return { ok: false as const, errors: [CLOSED] };
    const before = await studentsOf(e.id, tx), marked = await anyMarked(e.id, tx), endedAt = endsAtInstant(e, zone);
    const sent = new Map(marks.map((m) => [m.id, m]));
    const write = before.flatMap((s) => {
      const m = sent.get(s.id);
      if (!m) return [];
      // A row nobody touched or marked is saved as it starts now, not as it was drawn: the family may have said it since.
      const came = m.came !== null && m.came !== m.was ? m.came : startingMark(s, marked, endedAt);
      return came === null || came === s.came ? [] : [{ s, came }];
    });
    for (let i = 0; i < write.length; i += 500) {
      await tx.insert(eventAttendance).values(write.slice(i, i + 500).map(({ s, came }) => ({ eventId: e.id, studentId: asAppStudentId(s.id), came, markedBy: o.actor.id! })))
        .onConflictDoUpdate({ target: [eventAttendance.eventId, eventAttendance.studentId], set: { came: sql`excluded.came`, markedBy: sql`excluded.marked_by`, markedAt: sql`now()` } });
    }
    const written = new Map(write.map(({ s, came }) => [s.id, came]));
    const standing = before.flatMap((s) => written.get(s.id) ?? s.came ?? []), came = standing.filter(Boolean).length;
    if (standing.length === 0) return { ok: false as const, errors: [NO_ONE] };
    if (write.length > 0) {
      await writeAudit({ actor: o.actor, action: "calendar.attendance.save", permission: o.permission, targetType: "club_event", targetId: e.id, ip: o.ip,
        after: { came, of: standing.length, changed: write.map(({ s, came: c }) => ({ studentId: s.id, was: s.came, came: c })) } }, tx);
    }
    return { ok: true as const, message: `Saved. ${came} of ${standing.length} came.` };
  });
}

export const ATTENDANCE_CSV_HEADER = ["Student", "Family", "Who came"];
/**
 * The list as a CSV's lines, without any reason: "Came", "Didn't come" or, for one nobody marked there, "Said they can't
 * make it". A student who joined after the event had ended is in it only once staff have marked them.
 */
async function attendanceCsv(id: string, endedAt: Date): Promise<{ lines: string[] }> {
  const rows = (await studentsOf(id)).filter((s) => s.came !== null || s.joinedAt.getTime() < endedAt.getTime());
  const words = (s: (typeof rows)[number]) => (s.came === true ? "Came" : s.out ? "Said they can't make it" : s.came === false ? "Didn't come" : "Not marked");
  return { lines: rows.map((s) => csvLine([s.name, s.family, words(s)])) };
}

/** The list to download, for an event that asked, from its start for as long as its marks are kept; null for any other. */
export async function attendanceDownload(id: unknown, now: Date = new Date()): Promise<{ id: string; lines: string[] } | null> {
  if (!isUuid(id)) return null;
  const [e] = await db.select().from(clubEvent).where(eq(clubEvent.id, id));
  const zone = (await getClubSettings()).timeZone;
  if (!e || !e.asksAbsence || e.cancelledAt !== null || now.getTime() < startsAtInstant(e, zone).getTime()) return null;
  return { id: e.id, lines: (await attendanceCsv(e.id, endsAtInstant(e, zone))).lines };
}
