// Staff only: the mail about who can't make a club event (docs/superpowers/specs/2026-12-22-cant-make-it-design.md,
// sections 3 and 4). Parent code never imports it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it reads
// a staff member's address and a guardian's. A parent's press queues `said` and `undone` for the staff member the event
// names (./my-absences.ts); a new day queues `moved` for each guardian who had said it (clearForNewDay(), in the change's
// own transaction). The worker sends them a batch at each wake as the calendar's other mail goes, and reads again right
// before each send who may still be told and what the event is now. It answers what a family told the club, so neither
// "Email the families" nor the club's message email holds it. No row and no email ever holds a reason.
import "server-only";
import { and, asc, eq, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { absenceMail, clubEvent, eventAbsence, eventAttendance, family, guardian, parent, staffUser, student } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { env } from "@/env";
import { recordNameWords } from "@/lib/families/words";
import { absenceDayMovedMail, absenceNoticeMail } from "@/lib/mail/messages";
import { currentBrand, sendMail } from "@/lib/mail/send";
import { mailWorking } from "@/lib/mail/settings";
import { MESSAGE_MAIL_BATCH, MESSAGE_MAIL_TRIES, outageWaitMinutes } from "@/lib/messages/mail";
import { guardianRowCounts, studentsRuleInForce } from "@/lib/parents/sessions";
import { getClubSettings } from "@/lib/settings/club";
import { shownContactEmail } from "@/lib/staff/contact-email";
import { dayWords, hasEnded, maySay, startWords } from "./absence-rules";
import { mayBeTold } from "./absence-told";
import { isForStudent } from "./audience";

export const ABSENCE_MAIL_JOB = "calendar.absence_mail";
const REASON_MAX = 200;
/** Only one wake sends at a time (the calendar's own lock is 7461058, club messages' 7461057). */
const SEND_LOCK = 7461059;
const ACTOR: Actor = { door: "system", id: null, label: "club calendar mail" };

/**
 * What a new day clears: how many families said, for the day the event is on now, that a student it is for can't make it;
 * the names of those no email reaches (whoever said it is blocked, or no longer counts as a guardian of the family); and
 * how many students staff have marked.
 */
export async function clearedByNewDay(tx: Tx, eventId: string): Promise<{ families: number; unreached: string[]; marks: number }> {
  const rows = await tx.select({ name: family.name, reached: sql<boolean>`coalesce(bool_or(${guardian.id} is not null and not ${parent.blocked}), false)` }).from(eventAbsence)
    .innerJoin(clubEvent, eq(clubEvent.id, eventAbsence.eventId)).innerJoin(student, eq(student.id, eventAbsence.studentId)).innerJoin(family, eq(family.id, student.familyId))
    .innerJoin(parent, eq(parent.id, eventAbsence.saidBy))
    .leftJoin(guardian, and(eq(guardian.parentId, eventAbsence.saidBy), eq(guardian.familyId, student.familyId), guardianRowCounts(await studentsRuleInForce())))
    .where(and(eq(eventAbsence.eventId, eventId), isNull(eventAbsence.dayMovedAt), isForStudent())).groupBy(family.id).orderBy(asc(family.name));
  return { families: rows.length, unreached: rows.filter((r) => !r.reached).map((r) => recordNameWords(r.name, "family")), marks: await tx.$count(eventAttendance, eq(eventAttendance.eventId, eventId)) };
}

/**
 * In the transaction that gives an event a new first day: what families said was about the old day, so it no longer
 * counts and its reasons go; each guardian who said it is emailed to be asked again, while the event still asks
 * (`ask`); an email about the old day not yet sent to staff is dropped; and marks of who came on the old day go. The
 * answer is for the change's audit row, in counts.
 */
export async function clearForNewDay(tx: Tx, eventId: string, ask: boolean): Promise<{ absencesCleared: number; askedAgain: number; marksCleared: number }> {
  // The students first, as a move of family holds its student before it takes the reasons away: never one of each.
  await tx.select({ id: student.id }).from(student).where(inArray(student.id, tx.select({ id: eventAbsence.studentId }).from(eventAbsence).where(eq(eventAbsence.eventId, eventId)))).orderBy(asc(student.id)).for("key share");
  await tx.delete(absenceMail).where(and(eq(absenceMail.eventId, eventId), eq(absenceMail.status, "queued"), ne(absenceMail.kind, "moved")));
  const marks = await tx.delete(eventAttendance).where(eq(eventAttendance.eventId, eventId)).returning({ id: eventAttendance.id });
  const cleared = await tx.update(eventAbsence).set({ dayMovedAt: sql`now()`, reason: null })
    .where(and(eq(eventAbsence.eventId, eventId), isNull(eventAbsence.dayMovedAt))).returning({ studentId: eventAbsence.studentId, saidBy: eventAbsence.saidBy });
  if (ask && cleared.length > 0) await tx.insert(absenceMail).values(cleared.map((c) => ({ eventId, studentId: c.studentId, kind: "moved" as const, toParentId: c.saidBy })));
  return { absencesCleared: cleared.length, askedAgain: ask ? cleared.length : 0, marksCleared: marks.length };
}

// --- the worker ----------------------------------------------------------------------------------------------------

type Ctx = { brand: Awaited<ReturnType<typeof currentBrand>>; timeZone: string; appUrl: string; now: Date };
type Row = typeof absenceMail.$inferSelect;

/**
 * What one queued email says and to whom, read as things are now; null when it should no longer go, and the row is
 * dropped unsent. Staff: while the event is on, asks, hasn't ended and still names this person, who may still open the
 * list. A guardian: while the event still asks and hasn't started, the family hasn't answered for the new day, and
 * they aren't blocked and still count as a guardian of the student's family now.
 */
async function mailFor(row: Row, c: Ctx) {
  const [found] = await db.select({ e: clubEvent, name: student.name, familyId: student.familyId }).from(clubEvent)
    .innerJoin(student, eq(student.id, row.studentId)).innerJoin(family, eq(family.id, student.familyId))
    .where(and(eq(clubEvent.id, row.eventId), isForStudent()));
  if (!found) return null;
  const { e } = found, name = recordNameWords(found.name, "student");
  if (e.cancelledAt !== null || !e.asksAbsence) return null;
  if (row.kind === "moved") {
    if (!maySay(e, c.now, c.timeZone) || found.familyId === null) return null;
    const [still] = await db.select({ id: eventAbsence.id }).from(eventAbsence)
      .where(and(eq(eventAbsence.eventId, e.id), eq(eventAbsence.studentId, row.studentId), sql`${eventAbsence.dayMovedAt} is not null`));
    if (!still) return null;
    const [to] = await db.select({ email: parent.email }).from(parent).innerJoin(guardian, eq(guardian.parentId, parent.id))
      .where(and(eq(parent.id, row.toParentId!), eq(parent.blocked, false), eq(guardian.familyId, found.familyId), guardianRowCounts(await studentsRuleInForce()))).limit(1);
    if (!to) return null;
    return { to: to.email, purpose: "absence_day_moved" as const, build: (a: string) => absenceDayMovedMail(c.brand, a, { student: name, event: e.title, day: dayWords(e.startsOn), link: `${c.appUrl}/calendar/${e.id}` }) };
  }
  if (e.absenceToldTo !== row.toStaffId || hasEnded(e, c.now, c.timeZone) || !(await mayBeTold(row.toStaffId))) return null;
  const [to] = await db.select({ email: staffUser.email, contactEmail: staffUser.contactEmail }).from(staffUser).where(eq(staffUser.id, row.toStaffId!));
  if (!to) return null;
  return { to: shownContactEmail(to), purpose: "absence_notice" as const,
    build: (a: string) => absenceNoticeMail(c.brand, a, { student: name, out: row.kind === "said", event: e.title, when: startWords(e), link: `${c.appUrl}/staff/calendar/${e.id}` }) };
}

/** Whether an older email to the same person about the same student and event is still queued, put off or being tried again. */
async function olderWaits(row: Row): Promise<boolean> {
  const n = await db.$count(absenceMail, and(eq(absenceMail.eventId, row.eventId), eq(absenceMail.studentId, row.studentId), eq(absenceMail.toStaffId, row.toStaffId!), eq(absenceMail.status, "queued"),
    ne(absenceMail.id, row.id), sql`${absenceMail.createdAt} < (select me.created_at from absence_mail me where me.id = ${row.id})`));
  return n > 0;
}

/**
 * One wake's share of this mail, while outgoing mail works: at most MESSAGE_MAIL_BATCH emails that are due, oldest first,
 * so a press and its taking back arrive in order. Tries, waits and failures are the calendar mail's (./mail.ts,
 * sendCalendarMail()): only a refusal of the address counts a try, and a failure of the mail itself puts every queued
 * one off. Audited once per wake that sent or tried something, in counts. `now` is for tests.
 */
export async function sendAbsenceMail(now: Date = new Date()): Promise<{ sent: number; failed: number; retrying: number }> {
  const none = { sent: 0, failed: 0, retrying: 0 };
  if (!(await mailWorking())) return none;
  return db.transaction(async (lockTx) => {
    const [lock] = (await lockTx.execute(sql`select pg_try_advisory_xact_lock(${SEND_LOCK}) as locked`)) as unknown as { locked: boolean }[];
    if (!lock?.locked) return none;
    const due = await db.select({ id: absenceMail.id }).from(absenceMail)
      .where(and(eq(absenceMail.status, "queued"), or(isNull(absenceMail.nextTryAt), lte(absenceMail.nextTryAt, now))))
      .orderBy(asc(absenceMail.createdAt), asc(absenceMail.id)).limit(MESSAGE_MAIL_BATCH);
    if (!due.length) return none;
    const [brand, club] = await Promise.all([currentBrand(), getClubSettings()]);
    const c: Ctx = { brand, timeZone: club.timeZone, appUrl: env.APP_URL.replace(/\/+$/, ""), now };
    let sent = 0, failed = 0, retrying = 0, refused = 0;
    for (const { id } of due) {
      const [row] = await db.select().from(absenceMail).where(and(eq(absenceMail.id, id), eq(absenceMail.status, "queued")));
      if (!row) continue;
      // One about the same student still waiting its turn goes first, or the last email staff read would be the older news.
      if (row.toStaffId !== null && (await olderWaits(row))) continue;
      const m = await mailFor(row, c);
      if (!m) { await db.delete(absenceMail).where(and(eq(absenceMail.id, id), eq(absenceMail.status, "queued"))); continue; }
      const out = await sendMail(m.build(m.to), { purpose: m.purpose, actor: ACTOR });
      if (out.ok) {
        await db.update(absenceMail).set({ status: "sent", sentAt: new Date(), reason: null, nextTryAt: null }).where(eq(absenceMail.id, id));
        sent++;
        continue;
      }
      const reason = out.error.slice(0, REASON_MAX);
      if (!out.recipientRefused) {
        const until = new Date(now.getTime() + outageWaitMinutes(row, now) * 60_000);
        await db.update(absenceMail).set({ reason }).where(eq(absenceMail.id, id));
        await db.update(absenceMail).set({ nextTryAt: sql`greatest(${absenceMail.nextTryAt}, ${until.toISOString()}::timestamptz)` }).where(eq(absenceMail.status, "queued"));
        retrying++;
        break;
      }
      const [tried] = await db.update(absenceMail).set({ tries: sql`${absenceMail.tries} + 1`, reason }).where(eq(absenceMail.id, id)).returning({ tries: absenceMail.tries });
      const last = (tried?.tries ?? MESSAGE_MAIL_TRIES) >= MESSAGE_MAIL_TRIES;
      if (last) await db.update(absenceMail).set({ status: "failed" }).where(eq(absenceMail.id, id));
      if (last) failed++; else retrying++;
      if (++refused >= 2 && sent === 0) break;
    }
    if (sent + failed + retrying > 0) {
      await writeAudit({ actor: ACTOR, action: "calendar.absence.mail.sent", targetType: "absence_mail", after: { sent, failed, retrying } });
    }
    return { sent, failed, retrying };
  });
}
