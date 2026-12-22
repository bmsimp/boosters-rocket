// Privacy: a parent's side of the waitlist (the waitlist spec, sections 2, 6 and 8), beside my-volunteer.ts and by its
// rules: the family is the session's (ctx.familyId) and nothing else, a shift, a student or a wait from the browser is
// looked up within it, and a wait of another family's is answered as one that isn't there. Of the line a parent
// learns one number, their own place in it, and never who else waits nor how many wait behind them. Giving a place is
// the worker's (./waitlist.ts, staff and worker only, never imported here).
import "server-only";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { parent, volunteerEvent, volunteerShift, volunteerShiftRequirement, volunteerSignup, volunteerWaitlist } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { RECORDS_LOCK } from "@/lib/families/records-lock";
import { activeFamilyOf, sessionFamily, studentsStillIn } from "@/lib/families/session-family";
import type { ParentCtx } from "@/lib/guards";
import { isUuid } from "@/lib/seasons/ids";
import { getClubSettings } from "@/lib/settings/club";
import { clockOf, dateWords, shiftInstants, shiftTimeWords } from "./clock";
import { fullForNewcomers, mayPressSignUp, NOT_FROM_PAGE, NOT_OFFERED, NOT_SET_UP, RATE_LIMITED, ROSTER_BUSY, takePlace, type Result } from "./my-volunteer";
import { ordinal } from "./rules";
import { getVolunteerSettings } from "./settings";
import { beforeTurnover, busyDuring, endWaits, lockPeople, placesInLine } from "./waitlist-line";

const no = (...errors: string[]): Result => ({ ok: false, errors });
const actorOf = (ctx: Pick<ParentCtx, "parentId" | "email">): Actor => ({ door: "parent", id: ctx.parentId, label: ctx.email });

export type MyWait = {
  id: string; shiftId: string; eventName: string; role: string | null; dateWords: string; timeWords: string; location: string;
  /** "You" for the guardian looking, otherwise the name of whoever in the family waits. */
  who: string;
  /** The student who waits, by the app's own id; null for a guardian. For the page to match, not to send on. */
  studentId: string | null;
  /** Where they stand, in words: their place in line, only while places are still given in turn. */
  words: string;
};

/** Where one wait stands. `asker`: who is emailed about it, "you" for the guardian reading, "them" when the person waiting asked. */
function standingWords(o: { who: string; asker: string; place: number | null }): string {
  const self = o.who === "You", mail = `we'll email ${o.asker}`;
  const none = `${self ? "You don't" : `${o.who} doesn't`} have a place yet.`;
  if (o.place === null) return `${none} If one opens, ${mail}, and the first to sign up gets it.`;
  return `${self ? "You're" : `${o.who} is`} ${ordinal(o.place)} in line. ${none} ${mail[0]!.toUpperCase()}${mail.slice(1)} if ${self ? "you get" : o.asker === "you" || o.asker === "them" ? "they get" : `${o.who} gets`} one.`;
}

/**
 * The family's own waits for shifts still to start, soonest first; `requirementId` leaves only those for shifts that
 * count toward one requirement (the pay-instead page). A student who has moved or is inactive took theirs along.
 */
export async function loadMyWaits(ctx: Pick<ParentCtx, "familyId" | "parentId">, o: { requirementId?: string } = {}, now: Date = new Date()): Promise<MyWait[]> {
  const familyId = await activeFamilyOf(ctx.familyId);
  if (familyId === null) return [];
  const [{ timeZone: zone }, { cutoffHours }] = await Promise.all([getClubSettings(), getVolunteerSettings()]);
  const toward = o.requirementId === undefined ? undefined
    : sql`exists (select 1 from ${volunteerShiftRequirement} where ${volunteerShiftRequirement.shiftId} = ${volunteerShift.id} and ${volunteerShiftRequirement.requirementId} = ${o.requirementId})`;
  const rows = await db.select({ w: volunteerWaitlist, shift: volunteerShift, event: volunteerEvent, askerName: parent.name }).from(volunteerWaitlist)
    .innerJoin(volunteerShift, eq(volunteerShift.id, volunteerWaitlist.shiftId)).innerJoin(volunteerEvent, eq(volunteerEvent.id, volunteerShift.eventId))
    .leftJoin(parent, eq(parent.id, volunteerWaitlist.askedBy)) // another guardian of this family, who asked
    .where(and(eq(volunteerWaitlist.familyId, familyId), isNull(volunteerWaitlist.endedAt), isNull(volunteerShift.cancelledAt), isNull(volunteerEvent.cancelledAt), toward))
    .orderBy(asc(volunteerEvent.onDate), asc(volunteerShift.startsAt), asc(volunteerWaitlist.createdAt), asc(volunteerWaitlist.id));
  const stillOurs = await studentsStillIn(familyId, rows.flatMap(({ w }) => (w.studentId ? [w.studentId] : [])));
  const places = await placesInLine(rows.map(({ w }) => w.id));
  return rows.flatMap(({ w, shift, event, askerName }) => {
    const { start } = shiftInstants(event.onDate, shift.startsAt, shift.endsAt, zone);
    if (start.getTime() <= now.getTime() || (w.studentId !== null && !stillOurs.has(String(w.studentId)))) return [];
    const who = w.fillerKind === "guardian" && w.fillerParentId === ctx.parentId ? "You" : w.fillerName;
    return [{ id: w.id, shiftId: shift.id, eventName: event.name, role: shift.role, dateWords: dateWords(event.onDate), timeWords: shiftTimeWords(clockOf(shift.startsAt), clockOf(shift.endsAt)),
      location: event.location, who, studentId: w.studentId === null ? null : String(w.studentId), words: standingWords({ who, asker: w.askedBy === ctx.parentId ? "you" : w.askedBy === w.fillerParentId ? "them" : askerName ?? "whoever asked", place: beforeTurnover(start, cutoffHours, now) ? places.get(w.id) ?? null : null }) }];
  });
}

/**
 * Puts the signed-in guardian or one of the family's active students (`who`, as signUpForShift() takes it) in line for
 * a full shift, up to its start. The checks are sign-up's own, under the same locks. A shift that isn't full any more
 * is refused in words, and the page offers Sign up. Waiting takes no place and counts for nothing.
 */
export async function joinWaitlist(ctx: ParentCtx, shiftId: unknown, who: unknown, now: Date = new Date()): Promise<Result> {
  if (!isUuid(shiftId) || (who !== "me" && !isUuid(who))) return no(NOT_FROM_PAGE);
  if (!(await mayPressSignUp(ctx))) return no(RATE_LIMITED);
  const mineFamily = await sessionFamily(ctx.familyId);
  if (!mineFamily) return no(NOT_SET_UP);
  const student = who === "me" ? null : mineFamily.students.find((s) => String(s.id) === who) ?? null;
  if (who !== "me" && !student) return no(NOT_FROM_PAGE);
  const [{ timeZone: zone }, { cutoffHours }] = await Promise.all([getClubSettings(), getVolunteerSettings()]);
  const person = { fillerParentId: student ? null : ctx.parentId, studentId: student?.id ?? null };
  const done = await takePlace(async (tx): Promise<Result> => {
    await tx.execute(sql`set local lock_timeout = '10s'`);
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${RECORDS_LOCK})`);
    const familyId = await activeFamilyOf(ctx.familyId, tx);
    if (familyId === null || String(familyId) !== String(mineFamily.familyId)) return no(NOT_FROM_PAGE);
    if (student && !(await studentsStillIn(familyId, [student.id], tx)).has(String(student.id))) return no(NOT_FROM_PAGE);
    const [shift] = await tx.select().from(volunteerShift).where(eq(volunteerShift.id, shiftId)).for("update");
    const [event] = shift ? await tx.select().from(volunteerEvent).where(eq(volunteerEvent.id, shift.eventId)) : [];
    if (!shift || !event || shift.cancelledAt || event.cancelledAt) return no(NOT_OFFERED);
    const when = shiftInstants(event.onDate, shift.startsAt, shift.endsAt, zone);
    if (when.start.getTime() <= now.getTime()) return no("That shift has started, so its waitlist is closed.");
    await lockPeople(tx, [person]);
    const is = student ? `${student.name} is` : "You're";
    const [already] = await tx.select({ id: volunteerSignup.id }).from(volunteerSignup).where(and(eq(volunteerSignup.shiftId, shift.id), isNull(volunteerSignup.cancelledAt),
      student ? eq(volunteerSignup.studentId, student.id) : eq(volunteerSignup.fillerParentId, ctx.parentId)));
    if (already) return no(`${is} signed up for this shift already.`);
    if ((await busyDuring([person], when, zone, tx)).size > 0) return no(`${is} signed up for another shift at that time.`);
    const [waiting] = await tx.select().from(volunteerWaitlist).where(and(eq(volunteerWaitlist.shiftId, shift.id), isNull(volunteerWaitlist.endedAt),
      student ? eq(volunteerWaitlist.studentId, student.id) : eq(volunteerWaitlist.fillerParentId, ctx.parentId))).for("update");
    // A student's wait from the family they were in before is over, though the worker may not have ended it yet.
    const left = waiting && student && String(waiting.familyId) !== String(familyId);
    if (waiting && !left) return no(student ? `${student.name} is on the waitlist for this shift already.` : "You're on the waitlist for this shift already.");
    if (!(await fullForNewcomers(tx, shift, when, { zone, cutoffHours, now }))) {
      return no("A place has opened on this shift, so there's no waitlist for it right now. You can sign up.");
    }
    if (left) await endWaits(tx, [waiting], "moved", { actor: actorOf(ctx), now, ip: ctx.ip });
    const [made] = await tx.insert(volunteerWaitlist).values({
      shiftId: shift.id, familyId, askedBy: ctx.parentId, fillerKind: student ? "student" : "guardian", ...person, fillerName: student?.name ?? ctx.name,
      // The order of the line is the order the shift was held in, not the order the transactions began in.
      createdAt: sql`clock_timestamp()`,
    }).returning();
    await writeAudit({ actor: actorOf(ctx), action: "volunteer.waitlist.join", targetType: "volunteer_waitlist", targetId: made!.id, ip: ctx.ip,
      after: { familyId: String(familyId), shiftId: shift.id, event: event.name, onDate: event.onDate, startsAt: clockOf(shift.startsAt),
        filler: student ? { studentId: String(student.id), name: student.name } : { parentId: ctx.parentId, name: ctx.name } } }, tx);
    const place = beforeTurnover(when.start, cutoffHours, now) ? `, ${ordinal((await placesInLine([made!.id], tx)).get(made!.id)!)} in line` : "";
    return { ok: true, message: student ? `${student.name} is on the waitlist${place}. ${student.name} doesn't have a place yet: we'll email you if they get one.`
      : `You're on the waitlist${place}. You don't have a place yet: we'll email you if you get one.` };
  });
  return done === "busy" ? no(ROSTER_BUSY) : done;
}

/** Takes one of the family's own waits out of the line, until the shift starts. Another family's is answered as one that isn't there. */
export async function leaveWaitlist(ctx: ParentCtx, waitId: unknown, now: Date = new Date()): Promise<Result> {
  if (!isUuid(waitId)) return no(NOT_FROM_PAGE);
  const zone = (await getClubSettings()).timeZone;
  const GONE = "That isn't on the waitlist any more. Reload the page.";
  return db.transaction(async (tx) => {
    const familyId = await activeFamilyOf(ctx.familyId, tx);
    if (familyId === null) return no(GONE);
    const [w] = await tx.select().from(volunteerWaitlist).where(and(eq(volunteerWaitlist.id, waitId), eq(volunteerWaitlist.familyId, familyId))).for("update");
    if (!w || (w.studentId !== null && !(await studentsStillIn(familyId, [w.studentId], tx)).has(String(w.studentId)))) return no(GONE);
    if (w.endedAt) {
      // The worker gave them the place while this page was open: "off the waitlist" would leave them holding it unknowing.
      const [holds] = w.signupId ? await tx.select({ id: volunteerSignup.id }).from(volunteerSignup).where(and(eq(volunteerSignup.id, w.signupId), isNull(volunteerSignup.cancelledAt))) : [];
      const self = w.fillerParentId === ctx.parentId;
      return no(holds ? `${self ? "You have" : `${w.fillerName} has`} a place on this shift now. You can cancel it on the Volunteer page, under Your sign-ups.` : GONE);
    }
    const [row] = await tx.select({ shift: volunteerShift, event: volunteerEvent }).from(volunteerShift).innerJoin(volunteerEvent, eq(volunteerEvent.id, volunteerShift.eventId)).where(eq(volunteerShift.id, w.shiftId));
    const { shift, event } = row!;
    if (shiftInstants(event.onDate, shift.startsAt, shift.endsAt, zone).start.getTime() <= now.getTime()) return no(GONE);
    await tx.update(volunteerWaitlist).set({ endedAt: now, endedWhy: "left", tell: null, triedAt: null, outcome: null }).where(eq(volunteerWaitlist.id, w.id));
    await writeAudit({ actor: actorOf(ctx), action: "volunteer.waitlist.leave", targetType: "volunteer_waitlist", targetId: w.id, ip: ctx.ip,
      before: { familyId: String(w.familyId), shiftId: w.shiftId, event: event.name, onDate: event.onDate, fillerName: w.fillerName }, after: { ended: "left" } }, tx);
    return { ok: true as const, message: w.fillerKind === "guardian" && w.fillerParentId === ctx.parentId ? "You're off the waitlist." : `${w.fillerName} is off the waitlist.` };
  });
}
