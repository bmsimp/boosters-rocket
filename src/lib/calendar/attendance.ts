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
import { listOpen, mayMark, startsAtInstant } from "./absence-rules";
import { isForStudent } from "./audience";

export type AttendanceOp = { actor: Actor; ip: string | null; permission: Permission };

/** Every student an event is for, by name, with their family, whether they are out (said, and not for a day since moved), and any mark. */
async function studentsOf(eventId: string, tx?: Tx) {
  const rows = await (tx ?? db).select({ id: student.id, name: student.name, family: family.name, saidAt: eventAbsence.saidAt, reason: eventAbsence.reason, dayMovedAt: eventAbsence.dayMovedAt, came: eventAttendance.came })
    .from(clubEvent).innerJoin(student, sql`true`).innerJoin(family, eq(family.id, student.familyId))
    .leftJoin(eventAbsence, and(eq(eventAbsence.eventId, clubEvent.id), eq(eventAbsence.studentId, student.id)))
    .leftJoin(eventAttendance, and(eq(eventAttendance.eventId, clubEvent.id), eq(eventAttendance.studentId, student.id)))
    .where(and(eq(clubEvent.id, eventId), isForStudent()));
  return rows.map((r) => {
    const out = r.saidAt !== null && r.dayMovedAt === null;
    return { id: String(r.id), name: recordNameWords(r.name, "student"), family: recordNameWords(r.family, "family"), out, saidAt: out ? r.saidAt : null, reason: out ? r.reason : null, came: r.came };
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

/** Who came, as the page draws it: the event, and every student it is for, `came` null where nobody has marked them. */
export type AttendanceSheet = { id: string; title: string; startsOn: string; students: { id: string; name: string; out: boolean; came: boolean | null }[] };
type EventRow = typeof clubEvent.$inferSelect;
const markable = (e: EventRow | undefined, now: Date, zone: string): e is EventRow => !!e && e.asksAbsence && e.cancelledAt === null && mayMark(e, now, zone);

/** The sheet, only while who came may be marked: an event that asks, on, from its start until 14 days after it. Null otherwise. */
export async function attendanceSheet(id: unknown, now: Date = new Date()): Promise<AttendanceSheet | null> {
  if (!isUuid(id)) return null;
  const [e] = await db.select().from(clubEvent).where(eq(clubEvent.id, id));
  if (!markable(e, now, (await getClubSettings()).timeZone)) return null;
  return { id: e.id, title: e.title, startsOn: e.startsOn, students: (await studentsOf(e.id)).map(({ id: studentId, name, out, came }) => ({ id: studentId, name, out, came })) };
}

/** One student as the page sends it: ticked or not, and as it was when the page was drawn (or last saved). */
export type Mark = { id: string; came: boolean; was: boolean };
const CLOSED = "Who came can't be marked for this event now. Reload the page.";

/**
 * Saves who came: a row this person changed is written over whatever is there, and one they left alone only where nobody
 * has marked the student yet, so two people saving at once each keep their own changes. Only students the event is for
 * are written, whatever is sent. The answer counts everyone the event is for, as marked now.
 */
export async function saveAttendance(id: string, marks: readonly Mark[], o: AttendanceOp, now: Date = new Date()): Promise<{ ok: true; message: string } | { ok: false; errors: string[] }> {
  const zone = (await getClubSettings()).timeZone;
  return db.transaction(async (tx) => {
    const [e] = await tx.select().from(clubEvent).where(eq(clubEvent.id, id)).for("update");
    if (!markable(e, now, zone)) return { ok: false as const, errors: [CLOSED] };
    const before = await studentsOf(e.id, tx);
    const sent = new Map(marks.map((m) => [m.id, m]));
    const write = before.flatMap((s) => {
      const m = sent.get(s.id);
      if (!m) return [];
      // A row nobody touched or marked is saved as it starts now, not as it was drawn: the family may have said it since.
      const came = m.came !== m.was ? m.came : s.came ?? !s.out;
      return came === s.came ? [] : [{ s, came }];
    });
    for (let i = 0; i < write.length; i += 500) {
      await tx.insert(eventAttendance).values(write.slice(i, i + 500).map(({ s, came }) => ({ eventId: e.id, studentId: asAppStudentId(s.id), came, markedBy: o.actor.id! })))
        .onConflictDoUpdate({ target: [eventAttendance.eventId, eventAttendance.studentId], set: { came: sql`excluded.came`, markedBy: sql`excluded.marked_by`, markedAt: sql`now()` } });
    }
    const marked = new Map(write.map(({ s, came }) => [s.id, came]));
    const came = before.filter((s) => marked.get(s.id) ?? s.came).length;
    if (write.length > 0) {
      await writeAudit({ actor: o.actor, action: "calendar.attendance.save", permission: o.permission, targetType: "club_event", targetId: e.id, ip: o.ip,
        after: { came, of: before.length, changed: write.map(({ s, came: c }) => ({ studentId: s.id, was: s.came, came: c })) } }, tx);
    }
    return { ok: true as const, message: `Saved. ${came} of ${before.length} came.` };
  });
}

export const ATTENDANCE_CSV_HEADER = ["Student", "Family", "Who came"];
/** The list as a CSV's lines, without any reason: "Came", "Didn't come" or, for one nobody marked there, "Said they can't make it". */
async function attendanceCsv(id: string): Promise<{ lines: string[] }> {
  const rows = await studentsOf(id);
  const words = (s: (typeof rows)[number]) => (s.came === true ? "Came" : s.out ? "Said they can't make it" : s.came === false ? "Didn't come" : "Not marked");
  return { lines: rows.map((s) => csvLine([s.name, s.family, words(s)])) };
}

/** The list to download, for an event that asked, from its start for as long as its marks are kept; null for any other. */
export async function attendanceDownload(id: unknown, now: Date = new Date()): Promise<{ id: string; lines: string[] } | null> {
  if (!isUuid(id)) return null;
  const [e] = await db.select().from(clubEvent).where(eq(clubEvent.id, id));
  if (!e || !e.asksAbsence || e.cancelledAt !== null || now.getTime() < startsAtInstant(e, (await getClubSettings()).timeZone).getTime()) return null;
  return { id: e.id, lines: (await attendanceCsv(e.id)).lines };
}
