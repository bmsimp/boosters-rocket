// Privacy: who a club event is for (docs/superpowers/specs/2026-11-29-calendar-design.md, section 3), decided here and
// nowhere else, so the parent's calendar, an event's page and a family's calendar link (slice C3) can never disagree.
// An Everyone event is for every family whose record is active; a group event for a family with an active student in
// one of its groups that counts for it (groupCounts()), the student read in that family now (a student who moves takes
// their groups with them).
// Callers check the family's record is active first (activeFamilyOf()). It reads only the family it is asked about,
// and of a group only its name, never who else is in it. A parent is told only of the groups the family's own students
// are in (myForWords()); forWords() names them all, for staff. Parent code may import it (PARENT_CODE_ELSEWHERE in
// tests/integration/page-guards.test.ts).
import "server-only";
import { and, asc, eq, exists, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { clubEvent, clubEventGroup, clubGroup, clubGroupMember, family, student } from "@/lib/db/schema";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import { recordNameWords } from "@/lib/families/words";

/**
 * Whether a group counts for an event, joined beside `club_event`: an active group does, and an inactive one only for
 * an event whose last day was before the day it was made inactive, so a group's past events keep it while those still
 * to come stop reaching its families (and come back if it is made active again).
 */
export const groupCounts = (): SQL => or(eq(clubGroup.active, true), lt(clubEvent.endsOn, clubGroup.inactiveSince))!;

/** The condition on `club_event` that holds for the events this family may see, cancelled or not. */
export function seenBy(familyId: AppFamilyId): SQL {
  const inAGroup = db.select({ one: sql`1` }).from(clubEventGroup)
    .innerJoin(clubGroup, and(eq(clubGroup.id, clubEventGroup.groupId), groupCounts()))
    .innerJoin(clubGroupMember, eq(clubGroupMember.groupId, clubGroup.id))
    .innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true), eq(student.familyId, familyId)))
    .where(eq(clubEventGroup.eventId, clubEvent.id));
  return or(eq(clubEvent.audience, "everyone"), and(eq(clubEvent.audience, "groups"), exists(inAGroup)))!;
}

/**
 * The condition that holds while an event is for a student, with `club_event`, `student` and `family` (the student's own)
 * joined: an active student of an active family, each one for an Everyone event, else one in a group that counts for it.
 * What a family is asked about, what staff see of who is out and who came all read students through it.
 */
export function isForStudent(): SQL {
  const inAGroup = db.select({ one: sql`1` }).from(clubEventGroup)
    .innerJoin(clubGroup, and(eq(clubGroup.id, clubEventGroup.groupId), groupCounts()))
    .innerJoin(clubGroupMember, and(eq(clubGroupMember.groupId, clubGroup.id), eq(clubGroupMember.studentId, student.id)))
    .where(eq(clubEventGroup.eventId, clubEvent.id));
  return and(eq(student.active, true), eq(family.active, true), or(eq(clubEvent.audience, "everyone"), exists(inAGroup)))!;
}

/**
 * When a student became one of those an event is for, with `club_event` and `student` joined: when they were added to the
 * portal, and for a group event when they were first added to one of its groups that counts, if that was later. One taken
 * out of a group and put back counts from when they were put back.
 */
export function joinedAt(): SQL<Date> {
  const firstGroup = db.select({ at: sql`min(${clubGroupMember.createdAt})` }).from(clubEventGroup)
    .innerJoin(clubGroup, and(eq(clubGroup.id, clubEventGroup.groupId), groupCounts()))
    .innerJoin(clubGroupMember, and(eq(clubGroupMember.groupId, clubGroup.id), eq(clubGroupMember.studentId, student.id)))
    .where(eq(clubEventGroup.eventId, clubEvent.id));
  return sql`case when ${clubEvent.audience} = 'everyone' then ${student.createdAt} else greatest(${student.createdAt}, (${firstGroup})) end`.mapWith(student.createdAt) as SQL<Date>;
}

/** This family's own students the event is for, by name, and no other family's. */
export async function myStudentsFor(familyId: AppFamilyId, eventId: string, tx?: Tx): Promise<{ id: AppStudentId; name: string }[]> {
  const rows = await (tx ?? db).select({ id: student.id, name: student.name }).from(student)
    .innerJoin(family, eq(family.id, student.familyId)).innerJoin(clubEvent, eq(clubEvent.id, eventId))
    .where(and(eq(student.familyId, familyId), isForStudent()));
  return rows.map((r) => ({ id: r.id, name: recordNameWords(r.name, "student") }))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || String(a.id).localeCompare(String(b.id)));
}

type ForWhom = readonly { id: string; audience: "everyone" | "groups" }[];

/**
 * Who each of these events is for, in the words a staff page shows: "Everyone", or the groups that count for it by name
 * ("Drumline, Color guard"). A group event with none left reads "No group". Names only: nothing of who is in a group.
 * Never for a parent, who isn't told of a group none of their students is in: myForWords().
 */
export const forWords = (events: ForWhom): Promise<Map<string, string>> => wordsOf(events);

/**
 * The same for a parent's pages and a family's calendar link: of an event's groups, only those an active student of
 * these families is in now (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md, section 9).
 */
export const myForWords = (events: ForWhom, familyIds: readonly AppFamilyId[]): Promise<Map<string, string>> =>
  wordsOf(events, exists(db.select({ one: sql`1` }).from(clubGroupMember)
    .innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true), inArray(student.familyId, [...familyIds])))
    .where(eq(clubGroupMember.groupId, clubGroup.id))));

async function wordsOf(events: ForWhom, only?: SQL): Promise<Map<string, string>> {
  const grouped = events.filter((e) => e.audience === "groups").map((e) => e.id);
  const rows = grouped.length === 0 ? [] : await db.select({ eventId: clubEventGroup.eventId, name: clubGroup.name }).from(clubEventGroup)
    .innerJoin(clubEvent, eq(clubEvent.id, clubEventGroup.eventId))
    .innerJoin(clubGroup, and(eq(clubGroup.id, clubEventGroup.groupId), groupCounts()))
    .where(and(inArray(clubEventGroup.eventId, grouped), only)).orderBy(asc(clubGroup.name));
  const names = new Map<string, string[]>();
  for (const r of rows) names.set(r.eventId, [...(names.get(r.eventId) ?? []), r.name]);
  return new Map(events.map((e) => [e.id, e.audience === "everyone" ? "Everyone" : (names.get(e.id)?.join(", ") || "No group")]));
}
