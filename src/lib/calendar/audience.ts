// Privacy: who a club event is for (docs/superpowers/specs/2026-11-29-calendar-design.md, section 3), decided here and
// nowhere else, so the parent's calendar, an event's page and a family's calendar link (slice C3) can never disagree.
// An Everyone event is for every family whose record is active; a group event for a family with an active student in
// one of its active groups, the student read in that family now (a student who moves takes their groups with them).
// Callers check the family's record is active first (activeFamilyOf()). It reads only the family it is asked about,
// and of a group only its name, never who else is in it: parent code may import it (PARENT_CODE_ELSEWHERE in
// tests/integration/page-guards.test.ts).
import "server-only";
import { and, asc, eq, exists, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { clubEvent, clubEventGroup, clubGroup, clubGroupMember, student } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";

/** The condition on `club_event` that holds for the events this family may see, cancelled or not. */
export function seenBy(familyId: AppFamilyId): SQL {
  const inAGroup = db.select({ one: sql`1` }).from(clubEventGroup)
    .innerJoin(clubGroup, and(eq(clubGroup.id, clubEventGroup.groupId), eq(clubGroup.active, true)))
    .innerJoin(clubGroupMember, eq(clubGroupMember.groupId, clubGroup.id))
    .innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true), eq(student.familyId, familyId)))
    .where(eq(clubEventGroup.eventId, clubEvent.id));
  return or(eq(clubEvent.audience, "everyone"), and(eq(clubEvent.audience, "groups"), exists(inAGroup)))!;
}

/**
 * Who each of these events is for, in the words a page shows: "Everyone", or its active groups by name ("Drumline,
 * Color guard"). A group event with no active group left reads "No group". Names only: nothing of who is in a group.
 */
export async function forWords(events: readonly { id: string; audience: "everyone" | "groups" }[]): Promise<Map<string, string>> {
  const grouped = events.filter((e) => e.audience === "groups").map((e) => e.id);
  const rows = grouped.length === 0 ? [] : await db.select({ eventId: clubEventGroup.eventId, name: clubGroup.name }).from(clubEventGroup)
    .innerJoin(clubGroup, and(eq(clubGroup.id, clubEventGroup.groupId), eq(clubGroup.active, true)))
    .where(inArray(clubEventGroup.eventId, grouped)).orderBy(asc(clubGroup.name));
  const names = new Map<string, string[]>();
  for (const r of rows) names.set(r.eventId, [...(names.get(r.eventId) ?? []), r.name]);
  return new Map(events.map((e) => [e.id, e.audience === "everyone" ? "Everyone" : (names.get(e.id)?.join(", ") || "No group")]));
}
