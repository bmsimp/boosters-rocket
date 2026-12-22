// The worker's side of the volunteer waitlist (docs/superpowers/specs/2026-12-21-volunteer-waitlist-design.md, sections
// 3, 4 and 8), at every wake: each shift people wait for, in a transaction of its own, then the emails owed. Before the
// turnover the next in line is given a place that opened; after it everyone waiting is told, once each time the shift
// opens, and the first to sign up gets it. Staff and worker only (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts): it reads the waits of every family.
import "server-only";
import { and, asc, count, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { guardian, parent, volunteerEvent, volunteerShift, volunteerSignup, volunteerWaitlist } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { RECORDS_LOCK } from "@/lib/families/records-lock";
import { waitlistEndedMessage, waitlistOpenedMessage } from "@/lib/mail/messages";
import { currentBrand, sendMail } from "@/lib/mail/send";
import { mailWorking } from "@/lib/mail/settings";
import { guardianRowCounts, studentsRuleInForce } from "@/lib/parents/sessions";
import { queueParentPush } from "@/lib/push/queue";
import { getClubSettings } from "@/lib/settings/club";
import { clockOf, shiftInstants } from "./clock";
import { takePlace } from "./my-volunteer";
import { contactWords, shiftLink, shiftWords, signupConfirmation } from "./notices";
import { getVolunteerSettings } from "./settings";
import { factsOf } from "./setup";
import { beforeTurnover, closeOpening, endWaits, endWaitsDuring, holdWaitsOf, linesFor, lockPeople, waitlistPaused, type WaitRow } from "./waitlist-line";

export const WAITLIST_JOB = "volunteer.waitlist";
/** How many waitlist emails go in one wake. */
export const WAITLIST_BATCH = 10;
/** A send that failed, or that a stopped wake left without an outcome, is tried again after this long. */
export const WAITLIST_RETRY_MS = 15 * 60_000;
const ACTOR: Actor = { door: "system", id: null, label: "volunteer waitlist" };

const filledOf = async (shiftId: string, q: Tx | typeof db): Promise<number> =>
  (await q.select({ n: count() }).from(volunteerSignup).where(and(eq(volunteerSignup.shiftId, shiftId), isNull(volunteerSignup.cancelledAt))))[0]!.n;

/** One wake's settings, and its clock: the time it is now, whenever asked. */
type Wake = { zone: string; cutoffHours: number; paused: boolean; clock: () => Date };

/**
 * One shift's line, under the shift's row and the records lock: ends the waits that are over, then gives the free
 * places in turn (before the turnover) or marks who is to be told of them (after it). The email a change calls for is
 * written with it (`tell`), so a wake that stops here has lost nothing: the next one sends it. The time that decides is
 * the time once the locks are held: a wake may reach this shift minutes after it began, past the turnover.
 */
async function settleLine(tx: Tx, shiftId: string, { clock, ...rest }: Wake): Promise<number> {
  await tx.execute(sql`set local lock_timeout = '10s'`);
  await tx.execute(sql`select pg_advisory_xact_lock_shared(${RECORDS_LOCK})`);
  const [shift] = await tx.select().from(volunteerShift).where(eq(volunteerShift.id, shiftId)).for("update");
  const [event] = await tx.select().from(volunteerEvent).where(eq(volunteerEvent.id, shift!.eventId));
  const when = shiftInstants(event!.onDate, shift!.startsAt, shift!.endsAt, rest.zone), at = { id: shiftId, ...when };
  // Everyone in line first, then their rows: a sign-up elsewhere holds a person and then wants their waits.
  await lockPeople(tx, (await linesFor([at], rest.zone, tx)).get(shiftId)!.map((w) => w.wait));
  const line = (await linesFor([at], rest.zone, tx, { lock: true })).get(shiftId)!;
  const o = { ...rest, now: clock() }, by = { actor: ACTOR, now: o.now };
  if (when.start.getTime() <= o.now.getTime() || shift!.cancelledAt || event!.cancelledAt) {
    await endWaits(tx, line.map((w) => w.wait), "started", by);
    return 0;
  }
  await endWaits(tx, line.filter((w) => w.standing === "gone").map((w) => w.wait), "moved", by);
  if (o.paused) return 0;
  const able = line.filter((w) => w.standing === "ok").map((w) => w.wait);
  const free = shift!.places - (await filledOf(shiftId, tx));
  if (!beforeTurnover(when.start, o.cutoffHours, o.now)) {
    if (free <= 0) await closeOpening(tx, shiftId);
    else for (const w of able.filter((x) => x.tell === null)) await tx.update(volunteerWaitlist).set({ tell: "opened", triedAt: null, outcome: null }).where(eq(volunteerWaitlist.id, w.id));
    return 0;
  }
  await closeOpening(tx, shiftId); // the cut-off was shortened: places are given in turn again
  const next = able.slice(0, Math.max(0, free));
  await holdWaitsOf(tx, next);
  for (const w of next) {
    const [made] = await tx.insert(volunteerSignup).values({ shiftId, familyId: w.familyId, signedUpBy: w.askedBy, fillerKind: w.fillerKind, fillerParentId: w.fillerParentId, studentId: w.studentId, fillerName: w.fillerName }).returning({ id: volunteerSignup.id });
    await tx.update(volunteerWaitlist).set({ endedAt: o.now, endedWhy: "given", signupId: made!.id, tell: "place", triedAt: null, outcome: null }).where(eq(volunteerWaitlist.id, w.id));
    await writeAudit({ actor: ACTOR, action: "volunteer.waitlist.given", targetType: "volunteer_waitlist", targetId: w.id,
      before: { waitingSince: w.createdAt.toISOString() }, after: { familyId: String(w.familyId), shiftId, event: event!.name, onDate: event!.onDate, startsAt: clockOf(shift!.startsAt), fillerName: w.fillerName, signupId: made!.id } }, tx);
    await endWaitsDuring(tx, w, when, o.zone, by);
  }
  return next.length;
}

type Tell = NonNullable<WaitRow["tell"]>;
/** What is sent first: a place that is theirs, then what the club changed, then a place anyone may take. */
const ORDER: Record<Tell, number> = { place: 0, changed: 1, cancelled: 1, opened: 2 };

/** Sends a batch of the emails owed, each claimed first and to a guardian who may still see the family. */
async function tellThem({ clock, ...rest }: Wake): Promise<{ sent: number; failed: number }> {
  if (!(await mailWorking())) return { sent: 0, failed: 0 };
  const stale = new Date(clock().getTime() - WAITLIST_RETRY_MS);
  const due = or(isNull(volunteerWaitlist.triedAt), and(lt(volunteerWaitlist.triedAt, stale), sql`${volunteerWaitlist.outcome} is distinct from 'sent'`));
  const rows = await db.select({ w: volunteerWaitlist, shift: volunteerShift, event: volunteerEvent, email: parent.email, signupCancelled: volunteerSignup.cancelledAt }).from(volunteerWaitlist)
    .innerJoin(volunteerShift, eq(volunteerShift.id, volunteerWaitlist.shiftId)).innerJoin(volunteerEvent, eq(volunteerEvent.id, volunteerShift.eventId))
    .innerJoin(parent, eq(parent.id, volunteerWaitlist.askedBy))
    .innerJoin(guardian, and(eq(guardian.parentId, volunteerWaitlist.askedBy), eq(guardian.familyId, volunteerWaitlist.familyId)))
    .leftJoin(volunteerSignup, eq(volunteerSignup.id, volunteerWaitlist.signupId))
    .where(and(isNotNull(volunteerWaitlist.tell), due, guardianRowCounts(await studentsRuleInForce()), eq(parent.blocked, false)))
    .orderBy(asc(volunteerWaitlist.createdAt), asc(volunteerWaitlist.id));
  rows.sort((a, b) => ORDER[a.w.tell!] - ORDER[b.w.tell!]);
  const brand = await currentBrand();
  let sent = 0, failed = 0;
  for (const { w, shift, event, email, signupCancelled } of rows) {
    if (sent + failed >= WAITLIST_BATCH) break;
    const tell = w.tell!, o = { ...rest, now: clock() };
    if (tell === "opened" && o.paused) continue;
    const { start } = shiftInstants(event.onDate, shift.startsAt, shift.endsAt, o.zone);
    const off = shift.cancelledAt !== null || event.cancelledAt !== null;
    // Whether it is still so, as of now: what is over, or no longer true, isn't sent.
    const holds = start.getTime() > o.now.getTime() && (tell === "place" ? !off && signupCancelled === null
      : tell === "opened" ? !off && (await filledOf(shift.id, db)) < shift.places
      : !(await backOn(w)));
    const [claimed] = await db.update(volunteerWaitlist).set(holds ? { triedAt: o.now, outcome: null } : { tell: null, triedAt: null, outcome: null })
      .where(and(eq(volunteerWaitlist.id, w.id), eq(volunteerWaitlist.tell, tell), due, tell === "opened" ? isNull(volunteerWaitlist.endedAt) : undefined)).returning({ id: volunteerWaitlist.id });
    if (!claimed || !holds) continue;
    const facts = factsOf(event, shift), contact = contactWords(facts.event), link = shiftLink(shift.id);
    const who = w.fillerKind === "guardian" && w.fillerParentId === w.askedBy ? { self: true as const } : { self: false as const, name: w.fillerName };
    const mail = tell === "place" ? await signupConfirmation({ signupId: w.signupId!, to: email, who }, facts, { zone: o.zone, cutoffHours: o.cutoffHours, now: o.now, fromWaitlist: true })
      : tell === "opened" ? waitlistOpenedMessage(brand, email, { who, shift: shiftWords(facts), contact, link })
      : waitlistEndedMessage(brand, email, { who, shift: shiftWords(facts), why: off ? "cancelled" : "changed", contact, link });
    const out = await sendMail(mail, { purpose: "volunteer_waitlist", actor: ACTOR });
    // Only this try's own row: a shift that filled while it was sent has been cleared, for the next place that opens.
    await db.update(volunteerWaitlist).set({ outcome: out.ok ? "sent" : "failed" }).where(and(eq(volunteerWaitlist.id, w.id), eq(volunteerWaitlist.tell, tell), eq(volunteerWaitlist.triedAt, o.now)));
    if (out.ok) sent++; else failed++;
    if (out.ok && tell === "place") await queueParentPush(w.askedBy, "waitlist_place", "/volunteer");
    if (out.ok && tell === "opened") await queueParentPush(w.askedBy, "waitlist_opened", `/volunteer/shifts/${shift.id}`);
  }
  if (sent + failed > 0) await writeAudit({ actor: ACTOR, action: "volunteer.waitlist.told", targetType: "volunteer_waitlist", after: { sent, failed } });
  return { sent, failed };
}

/** Whether this person is back on the shift, waiting or signed up: they have seen its new time, and "you're off the waitlist" would be wrong. */
async function backOn(w: WaitRow): Promise<boolean> {
  const same = (t: typeof volunteerWaitlist | typeof volunteerSignup) => (w.studentId ? eq(t.studentId, w.studentId) : eq(t.fillerParentId, w.fillerParentId!));
  const [waits] = await db.select({ id: volunteerWaitlist.id }).from(volunteerWaitlist).where(and(eq(volunteerWaitlist.shiftId, w.shiftId), isNull(volunteerWaitlist.endedAt), same(volunteerWaitlist))).limit(1);
  const [holds] = await db.select({ id: volunteerSignup.id }).from(volunteerSignup).where(and(eq(volunteerSignup.shiftId, w.shiftId), isNull(volunteerSignup.cancelledAt), same(volunteerSignup))).limit(1);
  return Boolean(waits ?? holds);
}

/** One wake's work on the waitlist, `clock` giving the time as it goes. A shift that can't be settled doesn't stop the others, nor the emails owed; the error is thrown once they are done. */
export async function runWaitlist(clock: () => Date = () => new Date()): Promise<{ given: number; sent: number; failed: number }> {
  const waiting = await db.selectDistinct({ id: volunteerWaitlist.shiftId }).from(volunteerWaitlist).where(isNull(volunteerWaitlist.endedAt));
  const [{ timeZone: zone }, { cutoffHours }, paused] = await Promise.all([getClubSettings(), getVolunteerSettings(), waitlistPaused()]);
  const o = { zone, cutoffHours, paused, clock };
  let given = 0, broke: unknown = null;
  for (const { id } of waiting) {
    try {
      const n = await takePlace((tx) => settleLine(tx, id, o));
      if (n !== "busy") given += n; // the list of families is being read: the next wake does it
    } catch (e) {
      broke ??= e;
    }
  }
  const told = await tellThem(o);
  if (broke) throw broke;
  return { given, ...told };
}
