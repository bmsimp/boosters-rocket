// Staff only: the mail about a club event staff cancelled or changed (the calendar spec, section 6; slice C5). Parent
// code never imports it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it reads the sign-in address of
// every guardian in the families an event is for. The queue is written in the cancel's or the change's own transaction
// (./staff.ts), while the club allows email (`messages.email_allowed`, read again there) and the staff member left
// "Email the families" ticked; the worker sends it a batch at each wake, as club messages' mail is sent
// (src/lib/messages/mail.ts, whose tries and waits it shares). The mail says only what the event is: the same words to
// every address, nothing of any family.
import "server-only";
import { and, asc, eq, exists, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { calendarMail, clubEvent, clubEventGroup, clubGroup, clubGroupMember, guardian, parent, student } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { env } from "@/env";
import { clubEventCancelledMail, clubEventChangedMail, type ClubEventWords } from "@/lib/mail/messages";
import { currentBrand, sendMail } from "@/lib/mail/send";
import { mailWorking } from "@/lib/mail/settings";
import { messagesEmailAllowed } from "@/lib/settings/messages";
import { clubToday, getClubSettings } from "@/lib/settings/club";
import { guardianRowCounts, studentsRuleInForce } from "@/lib/parents/sessions";
import { MESSAGE_MAIL_BATCH, MESSAGE_MAIL_TRIES, outageWaitMinutes } from "@/lib/messages/mail";
import { clockOf } from "@/lib/volunteer/clock";
import { clubEventMailFile, type MailFileEvent } from "./mail-file";
import { groupCounts } from "./audience";
import { isPast, whenWords } from "./rules";

export const CALENDAR_MAIL_JOB = "calendar.mail";
const REASON_MAX = 200;
/** Only one wake sends at a time (club messages' own lock is 7461057). */
const SEND_LOCK = 7461058;
const ACTOR: Actor = { door: "system", id: null, label: "club calendar mail" };

type EventRow = typeof clubEvent.$inferSelect;

/** An event's day and time in words, from its row. */
const whenOf = (e: EventRow): string =>
  whenWords({ startsOn: e.startsOn, endsOn: e.endsOn, allDay: e.allDay, startsAt: e.startsAt && clockOf(e.startsAt), endsAt: e.endsAt && clockOf(e.endsAt) });

/**
 * Who the mail about these events goes to: the sign-in address of every person who isn't blocked and has a guardian row
 * that counts at the gate (guardianRowCounts(), the rule club messages' mail and the reminders use) in a family one of
 * the events is for: every family for an Everyone event, else a family with an active student in one of the groups
 * that count for it (groupCounts(): an inactive group reaches no family for an upcoming event), the student read in the
 * family now (the rule of ./audience.ts, seenBy()). Each address once.
 */
async function recipients(eventIds: readonly string[], q?: Tx): Promise<string[]> {
  if (eventIds.length === 0) return [];
  const rule = await studentsRuleInForce(q);
  const tx = q ?? db;
  const forEveryone = (await tx.select({ id: clubEvent.id }).from(clubEvent)
    .where(and(inArray(clubEvent.id, [...eventIds]), eq(clubEvent.audience, "everyone"))).limit(1)).length > 0;
  const groupFamilies = tx.select({ familyId: student.familyId }).from(clubEventGroup)
    .innerJoin(clubEvent, and(eq(clubEvent.id, clubEventGroup.eventId), eq(clubEvent.audience, "groups")))
    .innerJoin(clubGroup, and(eq(clubGroup.id, clubEventGroup.groupId), groupCounts()))
    .innerJoin(clubGroupMember, eq(clubGroupMember.groupId, clubGroup.id))
    .innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true)))
    .where(inArray(clubEventGroup.eventId, [...eventIds]));
  const theirs = tx.select({ id: guardian.id }).from(guardian)
    .where(and(eq(guardian.parentId, parent.id), guardianRowCounts(rule), forEveryone ? undefined : inArray(guardian.familyId, groupFamilies)));
  const rows = await tx.selectDistinct({ email: sql<string>`lower(btrim(${parent.email}))` }).from(parent)
    .where(and(eq(parent.blocked, false), exists(theirs)));
  return rows.map((r) => r.email).filter((e) => e.length > 0).sort();
}

/**
 * For the Cancel and Change dialogs: how many addresses the mail about these events would go to now, or null while the
 * club doesn't allow email, which leaves the box out.
 */
export async function eventEmailReach(eventIds: readonly string[]): Promise<number | null> {
  return (await messagesEmailAllowed()) ? (await recipients(eventIds)).length : null;
}

/** How the last email about one event has gone: counts only, never an address. */
export type EventMailCounts = { kind: "cancelled" | "changed"; sent: number; waiting: number; failed: number };

/**
 * For the staff event page: how the last cancel or change email naming this event has gone, as counts of its
 * addresses sent, still waiting (queued, or held while the club's email is off or the mail is failing) and failed;
 * null when none was ever queued for it. The last is the rows queued together most recently (one transaction's, so
 * one `created_at`) that name this event, a cancel of a series' later events included; a change's email replaced
 * before it went, or one dropped with nothing left to say, is gone from the queue and not counted.
 */
export async function lastEventMail(eventId: string): Promise<EventMailCounts | null> {
  const names = sql`${eventId}::uuid = any(${calendarMail.eventIds})`;
  const rows = await db.select({ kind: calendarMail.kind, status: calendarMail.status, n: sql<number>`count(*)::int` }).from(calendarMail)
    .where(and(names, sql`${calendarMail.createdAt} = (select max(m.created_at) from calendar_mail m where ${eventId}::uuid = any(m.event_ids))`))
    .groupBy(calendarMail.kind, calendarMail.status);
  if (rows.length === 0) return null;
  const of = (status: "queued" | "sent" | "failed") => rows.filter((r) => r.status === status).reduce((n, r) => n + r.n, 0);
  return { kind: rows.some((r) => r.kind === "cancelled") ? "cancelled" : "changed", sent: of("sent"), waiting: of("queued"), failed: of("failed") };
}

async function insertRows(tx: Tx, rows: (typeof calendarMail.$inferInsert)[]): Promise<void> {
  for (let i = 0; i < rows.length; i += 1000) await tx.insert(calendarMail).values(rows.slice(i, i + 1000)).onConflictDoNothing();
}

/**
 * In a cancel's own transaction: the change mail still queued for these events is dropped (it would tell families of a
 * day that no longer stands), whether or not this cancel is emailed. Returns how many rows went.
 */
export async function dropChangeMail(tx: Tx, eventIds: readonly string[]): Promise<number> {
  if (eventIds.length === 0) return 0;
  const gone = await tx.delete(calendarMail)
    .where(and(inArray(calendarMail.eventId, [...eventIds]), eq(calendarMail.kind, "changed"), eq(calendarMail.status, "queued"))).returning({ id: calendarMail.id });
  return gone.length;
}

/**
 * Each address of these events' families, with the events (in the order given) its families are for. One event of a
 * series can be for other families than the rest (each is changed alone), so an address is told only of its own.
 */
async function eventsByAddress(events: readonly EventRow[], tx?: Tx): Promise<Map<string, EventRow[]>> {
  const out = new Map<string, EventRow[]>();
  for (const e of events) for (const address of await recipients([e.id], tx)) out.set(address, [...(out.get(address) ?? []), e]);
  return out;
}

/**
 * Queues the mail of one cancel, in its own transaction: one row per address, naming the events it cancelled that the
 * address's families are for (in the cancel's order, the first its `event_id`). The caller has read the club's switch
 * in this transaction and the box was ticked. Returns how many.
 */
export async function queueCancelMail(tx: Tx, events: readonly EventRow[]): Promise<number> {
  const by = await eventsByAddress(events, tx);
  await insertRows(tx, [...by].map(([address, its]) => ({ eventId: its[0]!.id, kind: "cancelled" as const, eventIds: its.map((e) => e.id), revision: its[0]!.revision, address })));
  return by.size;
}

/**
 * Queues the mail of a change of day, time or place, in the change's own transaction, after the event is saved. The
 * change mail still queued for the event is replaced: each address gets one email, saying what the event was when it
 * was last told (the older row's words, kept), and what it is now. The caller has read the club's switch in this
 * transaction and the box was ticked. Returns how many.
 */
export async function queueChangeMail(tx: Tx, before: EventRow, after: EventRow): Promise<number> {
  const older = await tx.delete(calendarMail)
    .where(and(eq(calendarMail.eventId, after.id), eq(calendarMail.kind, "changed"), eq(calendarMail.status, "queued")))
    .returning({ address: calendarMail.address, wasWhen: calendarMail.wasWhen, wasPlace: calendarMail.wasPlace });
  const was = new Map(older.map((r) => [r.address, r]));
  const addresses = await recipients([after.id], tx);
  const told = { wasWhen: whenOf(before), wasPlace: before.place };
  await insertRows(tx, addresses.map((address) => {
    const o = was.get(address);
    return { eventId: after.id, kind: "changed" as const, eventIds: [after.id], revision: after.revision, address,
      ...(o ? { wasWhen: o.wasWhen, wasPlace: o.wasPlace } : told) };
  }));
  return addresses.length;
}

// --- the worker ----------------------------------------------------------------------------------------------------

type Ctx = { brand: Awaited<ReturnType<typeof currentBrand>>; timeZone: string; appUrl: string; today: string; now: Date };
type Row = { id: string; eventId: string; kind: "cancelled" | "changed"; eventIds: string[]; wasWhen: string | null; wasPlace: string | null;
  address: string; nextTryAt: Date | null; createdAt: Date };

const fileEvent = (e: EventRow): MailFileEvent => ({ id: e.id, revision: e.revision, title: e.title, place: e.place, details: e.details,
  startsOn: e.startsOn, endsOn: e.endsOn, allDay: e.allDay, startsAt: e.startsAt && clockOf(e.startsAt), endsAt: e.endsAt && clockOf(e.endsAt), cancelWords: e.cancelWords });

/**
 * What one queued email says, read as the events are now and for this address: null when there is nothing left to say,
 * and the row is dropped unsent. Only the events this address's families are for now (`reach`, the queue's own rule
 * read again: an event made for other groups since, a student moved, a guardian row closed or a person blocked takes
 * an event out). A cancel's email names those it cancelled whose last day hasn't passed; a change's, the event as it is
 * now, unless it has since been cancelled or its last day has passed.
 */
async function mailFor(row: Row, c: Ctx, reach: (eventId: string) => Promise<Set<string>>) {
  const ids: string[] = [];
  for (const id of row.eventIds) if ((await reach(id)).has(row.address)) ids.push(id);
  if (ids.length === 0) return null;
  const rows = await db.select().from(clubEvent).where(inArray(clubEvent.id, ids));
  const events = ids.map((id) => rows.find((e) => e.id === id)).filter((e): e is EventRow => !!e && !isPast(e, c.today));
  const link = `${c.appUrl}/calendar/${events[0]?.id ?? row.eventId}`;
  if (row.kind === "cancelled") {
    const cancelled = events.filter((e) => e.cancelledAt);
    const first = cancelled[0];
    if (!first) return null;
    const calendar = clubEventMailFile(cancelled.map(fileEvent), { cancelled: true, timeZone: c.timeZone, appUrl: c.appUrl, stamp: c.now });
    return { purpose: "calendar_event_cancelled" as const, build: (to: string) => clubEventCancelledMail(c.brand, to, {
      event: first.title, events: cancelled.map((e): ClubEventWords => ({ when: whenOf(e), place: e.place })), words: first.cancelWords, link, calendar }) };
  }
  const e = events[0];
  if (!e || e.cancelledAt) return null;
  const calendar = clubEventMailFile([fileEvent(e)], { cancelled: false, timeZone: c.timeZone, appUrl: c.appUrl, stamp: c.now });
  const was = row.wasWhen === null ? null : { when: row.wasWhen, place: row.wasPlace ?? "" };
  return { purpose: "calendar_event_changed" as const, build: (to: string) => clubEventChangedMail(c.brand, to, {
    event: e.title, now: { when: whenOf(e), place: e.place }, was, link, calendar }) };
}

/** Reads one queued email again right before it is sent: none when it was sent, failed or dropped in the meantime. */
async function claim(id: string): Promise<Row | null> {
  const [row] = await db.select({ id: calendarMail.id, eventId: calendarMail.eventId, kind: calendarMail.kind, eventIds: calendarMail.eventIds, wasWhen: calendarMail.wasWhen,
    wasPlace: calendarMail.wasPlace, address: calendarMail.address, nextTryAt: calendarMail.nextTryAt, createdAt: calendarMail.createdAt })
    .from(calendarMail).where(and(eq(calendarMail.id, id), eq(calendarMail.status, "queued")));
  return row ?? null;
}

/**
 * One wake's share of the calendar's mail, while outgoing mail works and the club allows email (read again at each
 * wake: while it is off every queued email waits, unsent, undropped, its tries as they were). At most MESSAGE_MAIL_BATCH
 * emails that are due, oldest first, each read again before it is sent, with the events as they are then and only those
 * the address's families are for then (a cancel's
 * email of events all passed, or a change's of an event since cancelled or passed, is dropped unsent). Only a refusal of
 * the address counts a try, MESSAGE_MAIL_TRIES in all, then failed with its reason; a failure of the mail itself counts
 * none, ends the batch and puts every queued email off (5, 15, then 60 minutes, outageWaitMinutes()). Audited once per
 * wake that sent or tried something, with counts, never an address. `now` is for tests.
 */
export async function sendCalendarMail(now: Date = new Date()): Promise<{ sent: number; failed: number; retrying: number }> {
  const none = { sent: 0, failed: 0, retrying: 0 };
  if (!(await mailWorking()) || !(await messagesEmailAllowed())) return none;
  return db.transaction(async (lockTx) => {
    const [lock] = (await lockTx.execute(sql`select pg_try_advisory_xact_lock(${SEND_LOCK}) as locked`)) as unknown as { locked: boolean }[];
    if (!lock?.locked) return none;
    const due = await db.select({ id: calendarMail.id }).from(calendarMail)
      .where(and(eq(calendarMail.status, "queued"), or(isNull(calendarMail.nextTryAt), lte(calendarMail.nextTryAt, now))))
      .orderBy(asc(calendarMail.createdAt), asc(calendarMail.id)).limit(MESSAGE_MAIL_BATCH);
    if (!due.length) return none;
    const [brand, club, today] = await Promise.all([currentBrand(), getClubSettings(), clubToday(now)]);
    const c: Ctx = { brand, timeZone: club.timeZone, appUrl: env.APP_URL.replace(/\/+$/, ""), today, now };
    // Who each event is for, read once a wake: the email names an event only to an address its families still are.
    const audiences = new Map<string, Set<string>>();
    const reach = async (eventId: string) => {
      if (!audiences.has(eventId)) audiences.set(eventId, new Set(await recipients([eventId])));
      return audiences.get(eventId)!;
    };
    let sent = 0, failed = 0, retrying = 0, refused = 0;
    for (const { id } of due) {
      const row = await claim(id);
      if (!row) continue;
      const m = await mailFor(row, c, reach);
      if (!m) { await db.delete(calendarMail).where(and(eq(calendarMail.id, id), eq(calendarMail.status, "queued"))); continue; }
      const out = await sendMail(m.build(row.address), { purpose: m.purpose, actor: ACTOR });
      if (out.ok) {
        await db.update(calendarMail).set({ status: "sent", sentAt: new Date(), reason: null, nextTryAt: null }).where(eq(calendarMail.id, id));
        sent++;
        continue;
      }
      const reason = out.error.slice(0, REASON_MAX);
      if (!out.recipientRefused) {
        const until = new Date(now.getTime() + outageWaitMinutes(row, now) * 60_000);
        await db.update(calendarMail).set({ reason }).where(eq(calendarMail.id, id));
        await db.update(calendarMail).set({ nextTryAt: sql`greatest(${calendarMail.nextTryAt}, ${until.toISOString()}::timestamptz)` }).where(eq(calendarMail.status, "queued"));
        retrying++;
        break;
      }
      const [tried] = await db.update(calendarMail).set({ tries: sql`${calendarMail.tries} + 1`, reason })
        .where(eq(calendarMail.id, id)).returning({ tries: calendarMail.tries });
      const last = (tried?.tries ?? MESSAGE_MAIL_TRIES) >= MESSAGE_MAIL_TRIES;
      if (last) await db.update(calendarMail).set({ status: "failed" }).where(eq(calendarMail.id, id));
      if (last) failed++; else retrying++;
      if (++refused >= 2 && sent === 0) break;
    }
    if (sent + failed + retrying > 0) {
      await writeAudit({ actor: ACTOR, action: "calendar.mail.sent", targetType: "calendar_mail", after: { sent, failed, retrying } });
    }
    return { sent, failed, retrying };
  });
}
