// Privacy: a guardian says one of their own students can't make an event, takes it back, or writes a reason
// (docs/superpowers/specs/2026-12-22-cant-make-it-design.md, sections 2 and 6). The family and the person come from the
// session. The event's id and the student's come from the page, so both are looked up again inside the write: the event
// among those this family may see that ask, aren't cancelled and haven't started, and the student among the family's own
// whom the event is for. Anything else gets one answer, whatever the reason. Each write is one transaction with its audit
// row, which never holds a reason's words. Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { absenceMail, clubEvent, eventAbsence, student } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { asAppStudentId, type AppFamilyId, type AppStudentId } from "@/lib/families/ids";
import { activeFamilyOf } from "@/lib/families/session-family";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { isUuid } from "@/lib/seasons/ids";
import { getClubSettings } from "@/lib/settings/club";
import { cleanReason, maySay, REASON_MAX } from "./absence-rules";
import { toldName } from "./absence-told";
import { myStudentsFor, seenBy } from "./audience";

/** Who presses, from the session, and nothing the page sends. */
export type AbsencePress = { familyId: AppFamilyId; parentId: string; actor: Actor; ip: string | null };
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const refuse = (words: string): Done => ({ ok: false, errors: [words] });

const NOT_NOW = "That didn't go through. Reload the page to see the event as it is now.";
const TOO_MANY = "That's a lot of changes in a short time. Try again in an hour.";

type Held = { event: typeof clubEvent.$inferSelect; student: { id: AppStudentId; name: string } };
/** Whom the event names, and whether they may be told, read before the write's transaction. */
type Told = { staffId: string | null; may: boolean };

/**
 * The event and the student, found again and held: the event FOR SHARE, so staff moving its day, cancelling it or turning
 * the question off waits for this press or is seen by it; and the student's row, so a move of family does too.
 */
async function held(tx: Tx, o: AbsencePress, eventId: string, studentId: string, at: { now: Date; zone: string }): Promise<Held | null> {
  const familyId = await activeFamilyOf(o.familyId, tx);
  if (familyId === null) return null;
  const [event] = await tx.select().from(clubEvent).where(and(eq(clubEvent.id, eventId), seenBy(familyId))).for("share");
  if (!event || !event.asksAbsence || event.cancelledAt !== null || !maySay(event, at.now, at.zone)) return null;
  const [own] = await tx.select({ id: student.id }).from(student).where(and(eq(student.id, asAppStudentId(studentId)), eq(student.familyId, familyId))).for("share");
  if (!own) return null;
  const mine = (await myStudentsFor(familyId, event.id, tx)).find((s) => s.id === own.id);
  return mine ? { event, student: mine } : null;
}

/** One press: its ids checked, counted per person (a full window audited once), then `work` with the event and student held. */
async function press(o: AbsencePress, eventId: unknown, studentId: unknown, now: Date, work: (tx: Tx, h: Held, told: Told) => Promise<Done>): Promise<Done> {
  if (!isUuid(eventId) || !isUuid(studentId)) return refuse(NOT_NOW);
  const take = await takeRateLimit("absence_parent", o.parentId);
  if (take !== "taken") {
    if (take === "first_refusal") await writeAudit({ actor: o.actor, action: "calendar.absence.refused", targetType: "family", targetId: String(o.familyId), after: { code: "rate_limited" }, ip: o.ip });
    return refuse(TOO_MANY);
  }
  // Read before the transaction, so it asks for no second connection; staff naming someone else in between refuses the
  // press, whose page named the person before.
  const [names] = await db.select({ staffId: clubEvent.absenceToldTo }).from(clubEvent).where(eq(clubEvent.id, eventId));
  const told: Told = { staffId: names?.staffId ?? null, may: (await toldName(names?.staffId ?? null)) !== null };
  const at = { now, zone: (await getClubSettings()).timeZone };
  return db.transaction(async (tx) => {
    const h = await held(tx, o, eventId, studentId, at);
    return h && h.event.absenceToldTo === told.staffId ? work(tx, h, told) : refuse(NOT_NOW);
  });
}

const about = (o: AbsencePress, h: Held) => ({ actor: o.actor, targetType: "club_event", targetId: h.event.id, ip: o.ip });
const ids = (o: AbsencePress, h: Held) => ({ studentId: String(h.student.id), familyId: String(o.familyId) });

/** Queues the email to the person the event names, while they may be told and mail works; true when one is on its way. */
async function tell(tx: Tx, h: Held, told: Told, kind: "said" | "undone"): Promise<boolean> {
  if (!told.may) return false;
  await tx.insert(absenceMail).values({ eventId: h.event.id, studentId: h.student.id, kind, toStaffId: told.staffId });
  return true;
}

/** The student can't make it. Said already (by the other guardian, or a press sent twice), it stands and nobody is emailed again. */
export const sayAbsence = (o: AbsencePress, eventId: unknown, studentId: unknown, now: Date = new Date()): Promise<Done> =>
  press(o, eventId, studentId, now, async (tx, h, told) => {
    const message = `The club knows ${h.student.name} can't make it.`;
    // In place of one the day's move cleared; the email's row, made in this transaction, has the same time.
    const said = await tx.insert(eventAbsence).values({ eventId: h.event.id, studentId: h.student.id, saidBy: o.parentId })
      .onConflictDoUpdate({ target: [eventAbsence.eventId, eventAbsence.studentId], setWhere: sql`${eventAbsence.dayMovedAt} is not null`,
        set: { saidBy: o.parentId, saidAt: sql`now()`, reason: null, dayMovedAt: null } }).returning({ id: eventAbsence.id });
    if (said.length === 0) return { ok: true, message };
    const emailed = await tell(tx, h, told, "said");
    await writeAudit({ ...about(o, h), action: "calendar.absence.say", after: { ...ids(o, h), emailed } }, tx);
    return { ok: true, message };
  });

/** The student can make it after all: the row goes, its reason with it, and the person who was told is told. */
export const undoAbsence = (o: AbsencePress, eventId: unknown, studentId: unknown, now: Date = new Date()): Promise<Done> =>
  press(o, eventId, studentId, now, async (tx, h, told) => {
    const message = `The club expects ${h.student.name}.`;
    const gone = await tx.delete(eventAbsence)
      .where(and(eq(eventAbsence.eventId, h.event.id), eq(eventAbsence.studentId, h.student.id), isNull(eventAbsence.dayMovedAt))).returning({ reason: eventAbsence.reason });
    if (gone.length === 0) return { ok: true, message };
    const emailed = await tell(tx, h, told, "undone");
    await writeAudit({ ...about(o, h), action: "calendar.absence.undo", before: { ...ids(o, h), hadReason: gone[0]!.reason !== null }, after: { emailed } }, tx);
    return { ok: true, message };
  });

/** Writes, changes or (empty) takes away the reason, only while the student is said to be out. Nobody is emailed about it. */
export const saveAbsenceReason = async (o: AbsencePress, eventId: unknown, studentId: unknown, raw: unknown, now: Date = new Date()): Promise<Done> => {
  if (typeof raw !== "string" || raw.length > REASON_MAX * 10) return refuse(NOT_NOW);
  const reason = cleanReason(raw);
  if (reason !== null && [...reason].length > REASON_MAX) return refuse(`Make the reason ${REASON_MAX} characters or fewer.`);
  return press(o, eventId, studentId, now, async (tx, h) => {
    const [row] = await tx.select().from(eventAbsence)
      .where(and(eq(eventAbsence.eventId, h.event.id), eq(eventAbsence.studentId, h.student.id), isNull(eventAbsence.dayMovedAt))).for("update");
    if (!row) return refuse(NOT_NOW);
    const message = reason === null ? "Saved. There's no reason on it now." : "Saved. Staff who see who's out can read it.";
    if (row.reason === reason) return { ok: true, message };
    await tx.update(eventAbsence).set({ reason }).where(eq(eventAbsence.id, row.id));
    await writeAudit({ ...about(o, h), action: "calendar.absence.reason", after: { ...ids(o, h), change: reason === null ? "taken away" : row.reason === null ? "written" : "changed" } }, tx);
    return { ok: true, message };
  });
};

/** In the transaction that moves students to another family: the reasons the old family wrote go, and what was said goes along. */
export async function dropReasonsOfMoved(tx: Tx, studentId: AppStudentId): Promise<void> {
  await tx.update(eventAbsence).set({ reason: null }).where(and(eq(eventAbsence.studentId, studentId), sql`${eventAbsence.reason} is not null`));
}
