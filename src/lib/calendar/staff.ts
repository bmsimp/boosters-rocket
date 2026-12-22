// Staff only: the club's events as staff keep them (docs/superpowers/specs/2026-11-29-calendar-design.md, section 6),
// with their notes for staff, and how many families each reaches, a count across every family. Parent code never
// imports it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): a parent reads club events through
// ./my-calendar.ts alone. Every write is one transaction with its audit row. Nothing is deleted: a cancelled event stays.
import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, count, countDistinct, desc, eq, gte, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { clubEvent, clubEventGroup, clubGroup, clubGroupMember, family, staffUser, student } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import type { Permission } from "@/lib/permissions/registry";
import { isUuid } from "@/lib/seasons/ids";
import { clubToday } from "@/lib/settings/club";
import { clockOf } from "@/lib/volunteer/clock";
import { clearForNewDay, clearedByNewDay } from "./absence-mail";
import { mayBeTold } from "./absence-told";
import { forWords, groupCounts } from "./audience";
import { groupsOf, groupsStand } from "@/lib/groups/groups";
import { dropChangeMail, queueCancelMail, queueChangeMail } from "./mail";
import { messagesEmailAllowed } from "@/lib/settings/messages";
import { CANCEL_WORDS_MAX, KIND_WORDS, checkEvent, daysBetween, isPast, movedBy, shownChanged, whenOrWhereChanged, type Asks, type Audience, type ClubEventKind, type EventFacts, type EventInput } from "./rules";

export type CalendarOp = { actor: Actor; ip: string | null; permission: Permission };
type Done<T = object> = ({ ok: true; message: string } & T) | { ok: false; errors: string[] };
const refuse = (...errors: string[]): { ok: false; errors: string[] } => ({ ok: false, errors });

const GONE = "That event isn't there any more. Reload the page.";
const PAST = "That event has passed, so it can't be changed or cancelled.";
const CANCELLED = "That event is cancelled, so it can't be changed.";
const CHANGED_SINCE = "Someone changed this event since you opened it. Reload the page to see it, then make your change again.";
const GROUPS_GONE = "One of the groups ticked isn't there any more. Reload the page and tick them again.";
const NOT_TOLD = "The person to email can't see who can't make it any more. Choose someone else, or No one.";

type EventRow = typeof clubEvent.$inferSelect;
/** An event's facts with its times as "HH:MM", as the form and the rules read them. */
const factsOf = (e: EventRow): EventFacts => ({
  title: e.title, kind: e.kind, startsOn: e.startsOn, endsOn: e.endsOn, allDay: e.allDay, startsAt: e.startsAt && clockOf(e.startsAt), endsAt: e.endsAt && clockOf(e.endsAt),
  place: e.place, details: e.details, staffNote: e.staffNote,
});
/** What an audit row keeps of an event: its facts, the staff note among them (the audit log is Admin-only), and the groups it is for. */
const audited = (e: EventRow, groupIds: readonly string[]) => ({ ...factsOf(e), seriesId: e.seriesId, audience: e.audience, groupIds: [...groupIds], asksAbsence: e.asksAbsence, absenceToldTo: e.absenceToldTo, revision: e.revision });

/** Stores who an event is for: its groups, in place of any it had. */
async function setGroups(tx: Tx, eventId: string, a: Audience): Promise<void> {
  await tx.delete(clubEventGroup).where(eq(clubEventGroup.eventId, eventId));
  if (a.groupIds.length) await tx.insert(clubEventGroup).values(a.groupIds.map((groupId) => ({ eventId, groupId })));
}

export type Show = "upcoming" | "past" | "cancelled";
export const SHOWS: readonly Show[] = ["upcoming", "past", "cancelled"];

/** One row of the staff list. */
export type StaffEventRow = {
  id: string; title: string; kind: ClubEventKind; kindWords: string; startsOn: string; endsOn: string; allDay: boolean; startsAt: string | null; endsAt: string | null;
  place: string; forWords: string; cancelled: boolean; today: boolean;
  /** For one of a weekly series: the last one's day. */
  weeklyUntil: string | null;
};

/** The series these events are in that hold more than one, with each one's last day. */
async function seriesLast(seriesIds: string[]): Promise<Map<string, string>> {
  if (seriesIds.length === 0) return new Map();
  const rows = await db.select({ seriesId: clubEvent.seriesId, n: count(), last: sql<string>`max(${clubEvent.startsOn})::text` }).from(clubEvent)
    .where(inArray(clubEvent.seriesId, [...new Set(seriesIds)])).groupBy(clubEvent.seriesId);
  return new Map(rows.filter((r) => r.n > 1).map((r) => [r.seriesId, r.last]));
}

/**
 * The club's events for the staff list: upcoming (on, and not yet over: soonest first), past (on, and over: the latest
 * first) or cancelled (soonest first). Not audited: no one family's data.
 */
export async function listClubEvents(show: Show, today?: string): Promise<StaffEventRow[]> {
  const day = today ?? (await clubToday());
  const where = show === "cancelled" ? isNotNull(clubEvent.cancelledAt)
    : show === "past" ? and(isNull(clubEvent.cancelledAt), lt(clubEvent.endsOn, day)) : and(isNull(clubEvent.cancelledAt), gte(clubEvent.endsOn, day));
  const rows = await db.select().from(clubEvent).where(where)
    .orderBy(...(show === "past" ? [desc(clubEvent.startsOn), desc(clubEvent.startsAt)] : [asc(clubEvent.startsOn), asc(clubEvent.startsAt)]), asc(clubEvent.createdAt), asc(clubEvent.id));
  const [words, series] = await Promise.all([forWords(rows), seriesLast(rows.map((r) => r.seriesId))]);
  return rows.map((e) => ({ id: e.id, title: e.title, kind: e.kind, kindWords: KIND_WORDS[e.kind], startsOn: e.startsOn, endsOn: e.endsOn, allDay: e.allDay,
    startsAt: e.startsAt && clockOf(e.startsAt), endsAt: e.endsAt && clockOf(e.endsAt), place: e.place, forWords: words.get(e.id) ?? "Everyone",
    cancelled: e.cancelledAt !== null, today: e.startsOn <= day && day <= e.endsOn, weeklyUntil: series.get(e.seriesId) ?? null }));
}

/** How many families an event reaches now: every active family for Everyone, else those with an active student in one of the groups that count for it. */
export async function familiesReached(e: Pick<EventRow, "id" | "audience">, tx?: Tx): Promise<number> {
  const q = tx ?? db;
  if (e.audience === "everyone") return (await q.select({ n: count() }).from(family).where(eq(family.active, true)))[0]!.n;
  const [r] = await q.select({ n: countDistinct(student.familyId) }).from(clubEventGroup)
    .innerJoin(clubEvent, eq(clubEvent.id, clubEventGroup.eventId))
    .innerJoin(clubGroup, and(eq(clubGroup.id, clubEventGroup.groupId), groupCounts()))
    .innerJoin(clubGroupMember, eq(clubGroupMember.groupId, clubGroup.id))
    .innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true)))
    .innerJoin(family, and(eq(family.id, student.familyId), eq(family.active, true)))
    .where(eq(clubEventGroup.eventId, e.id));
  return r!.n;
}

/** One event as staff see it: its facts, the staff note, who added and cancelled it, its series, and how many families it reaches. */
export type StaffEvent = StaffEventRow & {
  details: string; staffNote: string; revision: number; past: boolean;
  /** When it was last saved, as the change form must send back: a change saved since is refused, never undone. */
  updatedAt: string;
  addedBy: string; cancelledBy: string | null; cancelledAt: Date | null; cancelWords: string | null;
  /** The events still on in its series from this one on, this one included: more than one offers Cancel this and the later ones. */
  laterInSeries: number;
  /** Their ids, soonest first, for how many addresses the email about cancelling them would go to. */
  laterIds: string[];
  /** Who it is for, as stored, for the change form: Everyone, or its groups' ids. */
  audience: Audience;
  reach: number;
  facts: EventFacts;
  /** Whether it asks families to say if a student can't make it, and whom each answer is emailed to. */
  asks: Asks;
};

const nameOf = (s: { name: string | null; email: string } | undefined) => (s ? s.name || s.email : "A staff member");

export async function staffClubEvent(id: unknown): Promise<StaffEvent | null> {
  if (!isUuid(id)) return null;
  const [e] = await db.select().from(clubEvent).where(eq(clubEvent.id, id));
  if (!e) return null;
  const today = await clubToday();
  const people = await db.select({ id: staffUser.id, name: staffUser.name, email: staffUser.email }).from(staffUser)
    .where(inArray(staffUser.id, [e.createdBy, ...(e.cancelledBy ? [e.cancelledBy] : [])]));
  const [words, series, reach, groups, later] = await Promise.all([forWords([e]), seriesLast([e.seriesId]), familiesReached(e), groupsOf([e.id], undefined, { activeOnly: true }),
    db.select({ id: clubEvent.id }).from(clubEvent).where(and(eq(clubEvent.seriesId, e.seriesId), isNull(clubEvent.cancelledAt), gte(clubEvent.startsOn, e.startsOn), gte(clubEvent.endsOn, today)))
      .orderBy(asc(clubEvent.startsOn), asc(clubEvent.id))]);
  return {
    id: e.id, title: e.title, kind: e.kind, kindWords: KIND_WORDS[e.kind], startsOn: e.startsOn, endsOn: e.endsOn, allDay: e.allDay,
    startsAt: e.startsAt && clockOf(e.startsAt), endsAt: e.endsAt && clockOf(e.endsAt), place: e.place, forWords: words.get(e.id) ?? "Everyone",
    cancelled: e.cancelledAt !== null, today: e.startsOn <= today && today <= e.endsOn, weeklyUntil: series.get(e.seriesId) ?? null,
    details: e.details, staffNote: e.staffNote, revision: e.revision, past: isPast(e, today), updatedAt: e.updatedAt.toISOString(),
    addedBy: nameOf(people.find((p) => p.id === e.createdBy)), cancelledBy: e.cancelledBy ? nameOf(people.find((p) => p.id === e.cancelledBy)) : null,
    cancelledAt: e.cancelledAt, cancelWords: e.cancelWords, laterInSeries: later.length, laterIds: later.map((r) => r.id), reach, facts: factsOf(e), asks: { asksAbsence: e.asksAbsence, absenceToldTo: e.absenceToldTo },
    audience: e.audience === "groups" ? { audience: "groups", groupIds: groups.get(e.id) ?? [] } : { audience: "everyone", groupIds: [] },
  };
}

/**
 * Adds an event for everyone or for the groups ticked (each read again here: one gone since the form was drawn refuses
 * the whole write), and with a weekly repeat one more each week until the day given, all in one series and one
 * transaction, each with its audit row. Families it is for see each at once. Asking who can't make it, and whom to
 * email, apply to every week.
 */
export async function createClubEvent(input: EventInput, o: CalendarOp): Promise<Done<{ eventId: string; made: number }>> {
  const checked = checkEvent(input, await clubToday(), { repeats: true });
  if (!checked.ok) return checked;
  const seriesId = randomUUID();
  const all = [checked.value, ...checked.repeats.map((d) => movedBy(checked.value, daysBetween(checked.value.startsOn, d)))];
  const a = checked.audience;
  if (checked.asks.absenceToldTo !== null && !(await mayBeTold(checked.asks.absenceToldTo))) return refuse(NOT_TOLD);
  return db.transaction(async (tx) => {
    if (a.audience === "groups" && !(await groupsStand(tx, a.groupIds))) return refuse(GROUPS_GONE);
    for (const [n, facts] of all.entries()) {
      // The series is named by its first event's id.
      const [made] = await tx.insert(clubEvent).values({ ...facts, ...checked.asks, ...(n === 0 ? { id: seriesId } : {}), seriesId, audience: a.audience, createdBy: o.actor.id! }).returning();
      await setGroups(tx, made!.id, a);
      await writeAudit({ actor: o.actor, action: "calendar.event.create", permission: o.permission, targetType: "club_event", targetId: made!.id, ip: o.ip, after: audited(made!, a.groupIds) }, tx);
    }
    return { ok: true as const, eventId: seriesId, made: all.length, message: all.length === 1 ? "Event added. Families see it on their calendar now." : `${all.length} events added, one a week. Families see them on their calendar now.` };
  });
}

/** A new day that would clear what was said or marked, asked about before it is saved: how many families, who can't be emailed, and how many marks. */
export type NewDayAsks = { ok: false; errors: string[]; families: number; marks: number; cantEmail: number; cantEmailNames: string[] };

/**
 * Changes one event: never a past one or a cancelled one, and only as it was when the form was opened (`seen`, its
 * `updated_at`). A change of anything a calendar shows of it (shownChanged(): not the note for staff) raises its
 * revision, so a calendar that holds it takes the new copy; only a new day, time or place is emailed about; a new
 * choice of who it's for takes it off the calendars of families it no longer reaches at once. Only this event changes,
 * even in a series.
 *
 * A new first day clears what families said of the old one (docs/superpowers/specs/2026-12-22-cant-make-it-design.md,
 * section 3), and each guardian who said it is emailed to be asked again, whatever `email` and the club's switch say.
 * With any to ask, or marks of who came to clear, the change is refused with the count of families (`families`, `marks`, and those no email reaches, by name for staff who may see the list: `names`)
 * until that count comes back as `clearing`: what the dialog said is what happens.
 */
export async function updateClubEvent(id: string, seen: string, input: EventInput, o: CalendarOp & { email?: boolean; clearing?: number; names?: boolean }): Promise<Done | NewDayAsks> {
  const today = await clubToday();
  const [stored] = await db.select({ startsOn: clubEvent.startsOn }).from(clubEvent).where(eq(clubEvent.id, id));
  const checked = checkEvent(input, today, { repeats: false, startedOn: stored?.startsOn });
  if (!checked.ok) return checked;
  if (checked.asks.absenceToldTo !== null && !(await mayBeTold(checked.asks.absenceToldTo))) return refuse(NOT_TOLD);
  return db.transaction(async (tx) => {
    const [e] = await tx.select().from(clubEvent).where(eq(clubEvent.id, id)).for("update");
    if (!e) return refuse(GONE);
    if (e.cancelledAt) return refuse(CANCELLED);
    if (isPast(e, today)) return refuse(PAST);
    // The form was opened on the event as it was then: a change saved since by someone else is never undone unseen.
    if (e.updatedAt.toISOString() !== seen) return refuse(CHANGED_SINCE);
    // A first day kept from before today is only the stored one, read again under the lock.
    if (checked.value.startsOn < today && checked.value.startsOn !== e.startsOn) return refuse("Choose a day that hasn't passed.");
    const a = checked.audience;
    if (a.audience === "groups" && !(await groupsStand(tx, a.groupIds))) return refuse(GROUPS_GONE);
    const had = (await groupsOf([e.id], tx)).get(e.id) ?? [];
    const moved = whenOrWhereChanged(factsOf(e), checked.value);
    const newDay = e.startsOn !== checked.value.startsOn;
    const clears = newDay ? await clearedByNewDay(tx, e.id) : { families: 0, unreached: [], marks: 0 };
    const families = checked.asks.asksAbsence ? clears.families : 0, unreached = families > 0 ? clears.unreached : [], { marks } = clears;
    if ((families > 0 || marks > 0) && o.clearing !== families) {
      return { ok: false as const, families, marks, cantEmail: unreached.length, cantEmailNames: o.names ? unreached : [], errors: ["Moving the day clears what the club was told about it. Press Save the event again to see it."] };
    }
    const shown = shownChanged({ ...factsOf(e), audience: e.audience, groupIds: had }, { ...checked.value, ...a });
    const [after] = await tx.update(clubEvent).set({ ...checked.value, ...checked.asks, audience: a.audience, revision: shown ? e.revision + 1 : e.revision, updatedAt: new Date() })
      .where(eq(clubEvent.id, e.id)).returning();
    await setGroups(tx, e.id, a);
    const cleared = newDay ? await clearForNewDay(tx, e.id, checked.asks.asksAbsence) : null;
    // Email about it only for a new day, time or place, while the club allows email (read again here) and the box was ticked.
    const emailed = moved && o.email === true && (await messagesEmailAllowed(tx));
    const addresses = emailed ? await queueChangeMail(tx, e, after!) : 0;
    await writeAudit({ actor: o.actor, action: "calendar.event.update", permission: o.permission, targetType: "club_event", targetId: e.id, ip: o.ip,
      before: audited(e, had), after: { ...audited(after!, a.groupIds), emailed, addresses, ...(cleared ?? {}) } }, tx);
    const reached = families - unreached.length;
    const asked = reached > 0 ? ` We're emailing the ${reached === 1 ? "family" : `${reached} families`} who told you, to ask again.` : "";
    return { ok: true as const, message: (emailed ? `Saved. Families see the change on their calendar now, and ${mailedWords(addresses)}.` : "Saved. Families see the change on their calendar now.") + asked };
  });
}

/** How many addresses an email is going to, in a sentence's end: "62 addresses are being emailed". */
const mailedWords = (n: number) => (n === 1 ? "1 address is being emailed" : `${n} addresses are being emailed`);

/**
 * Cancels an event, or it and the later ones of its series that are still on (`later`), with words for families
 * (optional). Each stays, marked Cancelled, on families' calendars until its day has passed. A past event can't be
 * cancelled. With `email`, while the club allows email (read again in the transaction), one email per address in the
 * families they are for is queued (./mail.ts); either way, a change's email still queued for them is dropped. Each
 * audit row says whether it was emailed and to how many addresses.
 */
export async function cancelClubEvent(id: string, a: { words: string; later: boolean; email?: boolean }, o: CalendarOp): Promise<Done<{ cancelled: number }>> {
  const words = a.words.trim().replace(/[ \t]+/g, " ");
  if (words.length > CANCEL_WORDS_MAX) return refuse(`Make the words for families ${CANCEL_WORDS_MAX} characters or fewer.`);
  const today = await clubToday();
  return db.transaction(async (tx) => {
    const [e] = await tx.select().from(clubEvent).where(eq(clubEvent.id, id)).for("update");
    if (!e) return refuse(GONE);
    if (e.cancelledAt) return refuse("That event is already cancelled.");
    if (isPast(e, today)) return refuse(PAST);
    const rows = a.later
      ? await tx.select().from(clubEvent).where(and(eq(clubEvent.seriesId, e.seriesId), isNull(clubEvent.cancelledAt), gte(clubEvent.startsOn, e.startsOn), gte(clubEvent.endsOn, today)))
        .orderBy(asc(clubEvent.startsOn)).for("update")
      : [e];
    const at = new Date();
    const groups = await groupsOf(rows.map((r) => r.id), tx);
    const done: EventRow[] = [];
    for (const r of rows) {
      const [after] = await tx.update(clubEvent).set({ cancelledAt: at, cancelledBy: o.actor.id!, cancelWords: words || null, updatedAt: at }).where(eq(clubEvent.id, r.id)).returning();
      done.push(after!);
    }
    await dropChangeMail(tx, done.map((r) => r.id));
    const emailed = a.email === true && (await messagesEmailAllowed(tx));
    const addresses = emailed ? await queueCancelMail(tx, done) : 0;
    for (const [i, r] of rows.entries()) {
      const had = groups.get(r.id) ?? [];
      await writeAudit({ actor: o.actor, action: "calendar.event.cancel", permission: o.permission, targetType: "club_event", targetId: r.id, ip: o.ip,
        before: audited(r, had), after: { ...audited(done[i]!, had), cancelWords: done[i]!.cancelWords, emailed, addresses } }, tx);
    }
    const said = rows.length === 1 ? "Event cancelled. Families see it marked Cancelled" : `${rows.length} events cancelled. Families see them marked Cancelled`;
    return { ok: true as const, cancelled: rows.length, message: emailed ? `${said}, and ${mailedWords(addresses)}.` : `${said}.` };
  });
}
