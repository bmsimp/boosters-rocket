// Staff only: the groups of students staff keep for the calendar (docs/superpowers/specs/2026-11-29-calendar-design.md,
// sections 3 and 6). A group lists students of every family, with their families' names, as the roster does: parent
// code never imports it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts), and a parent reads of a group only
// its name, through ./audience.ts. A group is a list of the app's own students, so a student who moves takes their
// groups with them. Every write is one transaction with its audit row; a group is never deleted, only made inactive
// (offered for no new event, its events still to come no longer reaching its families, its past ones keeping it) and
// active again.
import "server-only";
import { and, asc, eq, exists, gte, inArray, isNull, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, type Tx } from "@/lib/db/client";
import { clubEvent, clubEventGroup, clubGroup, clubGroupMember, family, student } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { asAppStudentId, type AppFamilyId } from "@/lib/families/ids";
import { recordNameWords } from "@/lib/families/words";
import { isUuid } from "@/lib/seasons/ids";
import { clubToday } from "@/lib/settings/club";
import type { CalendarOp } from "./staff";

type Done<T = object> = ({ ok: true; message: string } & T) | { ok: false; errors: string[] };
const refuse = (...errors: string[]): { ok: false; errors: string[] } => ({ ok: false, errors });

/** A group's name is one line of at most this many characters (`club_group_name_length`). */
export const GROUP_NAME_MAX = 60;
export const GROUP_GONE = "That group isn't there any more. Reload the page.";
const STUDENT_GONE = "That student isn't active in the club any more, so they can't be added.";
// Two staff naming groups at once never make two of one name: the check and the write wait for each other.
const NAME_LOCK = sql`SELECT pg_advisory_xact_lock(hashtext('booster.club_group_name'))`;

/** A name as typed, on one line: refused in words when empty, too long or taken by another group. */
async function checkName(tx: Tx, raw: string, not?: string): Promise<{ ok: true; name: string } | { ok: false; errors: string[] }> {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name) return refuse("Give the group a name, such as Drumline.");
  if (name.length > GROUP_NAME_MAX) return refuse(`Make the name ${GROUP_NAME_MAX} characters or fewer.`);
  await tx.execute(NAME_LOCK);
  const taken = await tx.select({ id: clubGroup.id }).from(clubGroup).where(sql`lower(${clubGroup.name}) = lower(${name})`);
  if (taken.some((g) => g.id !== not)) return refuse(`There's already a group called ${name}. Choose another name.`);
  return { ok: true, name };
}

/** One group of the list: its name and how many active students are in it. */
export type GroupRow = { id: string; name: string; students: number };
/** An inactive group of the list: also the club's date it was made inactive. */
export type InactiveGroupRow = GroupRow & { inactiveSince: string };

const counted = () => db.select({ id: clubGroup.id, name: clubGroup.name, inactiveSince: clubGroup.inactiveSince, students: sql<number>`count(${family.id})::int` }).from(clubGroup)
  .leftJoin(clubGroupMember, eq(clubGroupMember.groupId, clubGroup.id))
  .leftJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true)))
  .leftJoin(family, and(eq(family.id, student.familyId), eq(family.active, true)));

/** The club's active groups, by name, each with its count of active students in active families. Not audited: it names no student. */
export async function listGroups(): Promise<GroupRow[]> {
  const rows = await counted().where(eq(clubGroup.active, true)).groupBy(clubGroup.id).orderBy(asc(sql`lower(${clubGroup.name})`), asc(clubGroup.id));
  return rows.map(({ id, name, students }) => ({ id, name, students }));
}

/** The club's inactive groups, by name, with their counts and the day each was made inactive. Never offered for an event. */
export async function listInactiveGroups(): Promise<InactiveGroupRow[]> {
  const rows = await counted().where(eq(clubGroup.active, false)).groupBy(clubGroup.id).orderBy(asc(sql`lower(${clubGroup.name})`), asc(clubGroup.id));
  return rows.map(({ id, name, students, inactiveSince }) => ({ id, name, students, inactiveSince: inactiveSince ?? "" }));
}

/**
 * The groups an event can be for, as the Add an event form offers them: each one's name, its count of active students,
 * and which families it reaches, as numbers that stand for nothing outside this answer (the same number for the same
 * family in every group of it), so the form can say how many families the groups ticked reach without being sent a
 * family's id or name.
 */
export type GroupChoice = GroupRow & { reaches: number[] };
export async function groupChoices(): Promise<GroupChoice[]> {
  const [groups, reach] = await Promise.all([listGroups(), db.selectDistinct({ groupId: clubGroupMember.groupId, familyId: student.familyId }).from(clubGroupMember)
    .innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true)))
    .innerJoin(family, and(eq(family.id, student.familyId), eq(family.active, true)))
    .orderBy(asc(student.familyId))]);
  const number = new Map<string, number>();
  const of = new Map<string, number[]>();
  for (const r of reach) {
    const key = String(r.familyId);
    if (!number.has(key)) number.set(key, number.size);
    of.set(r.groupId, [...(of.get(r.groupId) ?? []), number.get(key)!]);
  }
  return groups.map((g) => ({ ...g, reaches: of.get(g.id) ?? [] }));
}

/** A student as a group's page lists them: the app's record, its name and its family's, in words. */
export type GroupStudent = { id: string; name: string; familyName: string };
const studentWords = (s: { id: unknown; name: string | null; familyName: string | null }): GroupStudent =>
  ({ id: String(s.id), name: recordNameWords(s.name, "student"), familyName: recordNameWords(s.familyName, "family") });
const byName = (a: GroupStudent, b: GroupStudent) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.familyName.localeCompare(b.familyName, "en") || (a.id < b.id ? -1 : 1);

/**
 * A group's events still to come (not cancelled, their last day today or later), as stored for it: for an active
 * group, `upcoming` of them would stop reaching its families if it were made inactive, and `alone` of those would then
 * be for no group at all, reaching no one until they are changed; for an inactive one, `upcoming` of them reach its
 * families again if it is made active again (an event changed while it was inactive was saved without it).
 */
export type GroupUpcoming = { upcoming: number; alone: number };

/** One group as staff keep it: its name, whether it is active, its active students with their families, and every other active student, who may be added. */
export type StaffGroup = {
  id: string; name: string; active: boolean; inactiveSince: string | null;
  members: GroupStudent[];
  /** The other active students, who may be added (none for an inactive group), those matching `find` when it was given. */
  others: GroupStudent[];
  /** How many other active students there are, whatever `find` keeps. */
  othersInAll: number;
  upcoming: GroupUpcoming;
};

/** The longest search a page sends: a name, or part of one. */
export const FIND_MAX = 100;
const folded = (v: string) => v.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** Its events still to come, as GroupUpcoming says, read in `tx` when given (the make-inactive's own transaction). */
async function upcomingOf(groupId: string, today: string, tx?: Tx): Promise<GroupUpcoming> {
  const q = tx ?? db;
  const other = alias(clubEventGroup, "other_event_group");
  const otherGroup = alias(clubGroup, "other_group");
  const anotherActive = q.select({ one: sql`1` }).from(other).innerJoin(otherGroup, and(eq(otherGroup.id, other.groupId), eq(otherGroup.active, true)))
    .where(and(eq(other.eventId, clubEvent.id), sql`${other.groupId} <> ${groupId}`));
  const [r] = await q.select({ upcoming: sql<number>`count(*)::int`, alone: sql<number>`(count(*) filter (where not ${exists(anotherActive)}))::int` })
    .from(clubEvent).innerJoin(clubEventGroup, and(eq(clubEventGroup.eventId, clubEvent.id), eq(clubEventGroup.groupId, groupId)))
    .where(and(eq(clubEvent.audience, "groups"), isNull(clubEvent.cancelledAt), gte(clubEvent.endsOn, today)));
  return { upcoming: r?.upcoming ?? 0, alone: r?.alone ?? 0 };
}

/**
 * One group, active or not, or null for any other id. Its students are the active ones, read in their families now; a
 * student made inactive stays in the group, unlisted, and is back in it if made active again. `find` keeps the other
 * students whose name or family's name holds it, any case and accent, for a club with hundreds. Not audited: like the
 * roster, it is every family's students, not one family's data.
 */
export async function staffGroup(id: unknown, o: { find?: string } = {}): Promise<StaffGroup | null> {
  if (!isUuid(id)) return null;
  const [g] = await db.select().from(clubGroup).where(eq(clubGroup.id, id));
  if (!g) return null;
  const inThis = db.select({ one: sql`1` }).from(clubGroupMember).where(and(eq(clubGroupMember.groupId, g.id), eq(clubGroupMember.studentId, student.id)));
  const pick = { id: student.id, name: student.name, familyName: family.name };
  const [members, others] = await Promise.all([
    db.select(pick).from(clubGroupMember).innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true)))
      .leftJoin(family, eq(family.id, student.familyId)).where(eq(clubGroupMember.groupId, g.id)),
    g.active ? db.select(pick).from(student).leftJoin(family, eq(family.id, student.familyId)).where(and(eq(student.active, true), notExists(inThis))) : Promise.resolve([]),
  ]);
  const all = others.map(studentWords).sort(byName);
  const find = folded((o.find ?? "").slice(0, FIND_MAX).trim().replace(/\s+/g, " "));
  const kept = find ? all.filter((s) => folded(s.name).includes(find) || folded(s.familyName).includes(find)) : all;
  return {
    id: g.id, name: g.name, active: g.active, inactiveSince: g.inactiveSince,
    members: members.map(studentWords).sort(byName), others: kept, othersInAll: all.length,
    upcoming: await upcomingOf(g.id, await clubToday()),
  };
}

/**
 * A group's active students with the family record each is in, as staffGroup() lists them, for Download this list
 * (src/lib/families/download.ts); null for any other id. The family's id never goes to a page.
 */
export async function groupStudents(id: unknown): Promise<(GroupStudent & { familyId: AppFamilyId | null })[] | null> {
  if (!isUuid(id)) return null;
  const [g] = await db.select({ id: clubGroup.id }).from(clubGroup).where(eq(clubGroup.id, id));
  if (!g) return null;
  const rows = await db.select({ id: student.id, name: student.name, familyName: family.name, familyId: student.familyId }).from(clubGroupMember)
    .innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true)))
    .leftJoin(family, eq(family.id, student.familyId)).where(eq(clubGroupMember.groupId, g.id));
  return rows.map((r) => ({ ...studentWords(r), familyId: r.familyId })).sort(byName);
}

const audited = (g: typeof clubGroup.$inferSelect) => ({ name: g.name, active: g.active, ...(g.inactiveSince ? { inactiveSince: g.inactiveSince } : {}) });

/** Makes a group, with no students yet. Answers with its id, for its page. */
export async function createGroup(raw: string, o: CalendarOp): Promise<Done<{ groupId: string }>> {
  return db.transaction(async (tx) => {
    const checked = await checkName(tx, raw);
    if (!checked.ok) return checked;
    const [g] = await tx.insert(clubGroup).values({ name: checked.name }).returning();
    await writeAudit({ actor: o.actor, action: "calendar.group.create", permission: o.permission, targetType: "club_group", targetId: g!.id, ip: o.ip, after: audited(g!) }, tx);
    return { ok: true as const, groupId: g!.id, message: `${g!.name} made. Add its students next.` };
  });
}

/** Renames a group. Families see the new name on its events at once. */
export async function renameGroup(id: string, raw: string, o: CalendarOp): Promise<Done> {
  if (!isUuid(id)) return refuse(GROUP_GONE);
  return db.transaction(async (tx) => {
    const [g] = await tx.select().from(clubGroup).where(and(eq(clubGroup.id, id), eq(clubGroup.active, true))).for("update");
    if (!g) return refuse(GROUP_GONE);
    const checked = await checkName(tx, raw, g.id);
    if (!checked.ok) return checked;
    if (checked.name === g.name) return { ok: true as const, message: "That's its name already, so nothing changed." };
    const [after] = await tx.update(clubGroup).set({ name: checked.name, updatedAt: new Date() }).where(eq(clubGroup.id, g.id)).returning();
    await writeAudit({ actor: o.actor, action: "calendar.group.rename", permission: o.permission, targetType: "club_group", targetId: g.id, ip: o.ip, before: audited(g), after: audited(after!) }, tx);
    return { ok: true as const, message: `Renamed to ${after!.name}. Families see the new name on its events.` };
  });
}

/**
 * Makes a group inactive: offered for no new event, its events still to come no longer reaching its families (counted
 * in the audit row), its past events keeping it. Its students stay in it, for if it is made active again.
 */
export async function makeGroupInactive(id: string, o: CalendarOp): Promise<Done> {
  if (!isUuid(id)) return refuse(GROUP_GONE);
  const today = await clubToday();
  return db.transaction(async (tx) => {
    const [g] = await tx.select().from(clubGroup).where(eq(clubGroup.id, id)).for("update");
    if (!g) return refuse(GROUP_GONE);
    if (!g.active) return { ok: true as const, message: `${g.name} is inactive already, so nothing changed.` };
    const upcoming = await upcomingOf(g.id, today, tx);
    const [after] = await tx.update(clubGroup).set({ active: false, inactiveSince: today, updatedAt: new Date() }).where(eq(clubGroup.id, g.id)).returning();
    await writeAudit({ actor: o.actor, action: "calendar.group.deactivate", permission: o.permission, targetType: "club_group", targetId: g.id, ip: o.ip,
      before: audited(g), after: { ...audited(after!), upcomingEvents: upcoming.upcoming, leftForNoGroup: upcoming.alone } }, tx);
    const n = upcoming.upcoming;
    const events = n === 0 ? "" : n === 1 ? " Its upcoming event no longer goes to its families." : ` Its ${n} upcoming events no longer go to its families.`;
    return { ok: true as const, message: `${g.name} is inactive.${events}` };
  });
}

/** Makes an inactive group active again: offered for new events, and its events still to come reach its families again. */
export async function makeGroupActive(id: string, o: CalendarOp): Promise<Done> {
  if (!isUuid(id)) return refuse(GROUP_GONE);
  const today = await clubToday();
  return db.transaction(async (tx) => {
    const [g] = await tx.select().from(clubGroup).where(eq(clubGroup.id, id)).for("update");
    if (!g) return refuse(GROUP_GONE);
    if (g.active) return { ok: true as const, message: `${g.name} is active already, so nothing changed.` };
    const [after] = await tx.update(clubGroup).set({ active: true, inactiveSince: null, updatedAt: new Date() }).where(eq(clubGroup.id, g.id)).returning();
    const upcoming = await upcomingOf(g.id, today, tx);
    await writeAudit({ actor: o.actor, action: "calendar.group.reactivate", permission: o.permission, targetType: "club_group", targetId: g.id, ip: o.ip,
      before: audited(g), after: { ...audited(after!), upcomingEvents: upcoming.upcoming } }, tx);
    const n = upcoming.upcoming;
    const events = n === 0 ? "" : n === 1 ? " Its upcoming event goes to its families again." : ` Its ${n} upcoming events go to its families again.`;
    return { ok: true as const, message: `${g.name} is active again.${events}` };
  });
}

/** A group locked for a change to its students, or null when it isn't there (or not active). */
async function lockedGroup(tx: Tx, groupId: string) {
  const [g] = await tx.select().from(clubGroup).where(and(eq(clubGroup.id, groupId), eq(clubGroup.active, true))).for("update");
  return g ?? null;
}

/**
 * Adds one active student to a group, any family's: the press of one row, which Add students does for each ticked.
 * Their family sees the group's events at once.
 */
export async function addGroupStudent(groupId: string, studentId: string, o: CalendarOp): Promise<Done> {
  if (!isUuid(groupId) || !isUuid(studentId)) return refuse(GROUP_GONE);
  return db.transaction(async (tx) => {
    const g = await lockedGroup(tx, groupId);
    if (!g) return refuse(GROUP_GONE);
    const [s] = await tx.select({ id: student.id, name: student.name }).from(student).where(and(eq(student.id, asAppStudentId(studentId)), eq(student.active, true))).for("share");
    if (!s) return refuse(STUDENT_GONE);
    const [made] = await tx.insert(clubGroupMember).values({ groupId: g.id, studentId: s.id, addedBy: o.actor.id }).onConflictDoNothing().returning();
    if (!made) return refuse("Already in this group.");
    await writeAudit({ actor: o.actor, action: "calendar.group.member.add", permission: o.permission, targetType: "club_group", targetId: g.id, ip: o.ip,
      after: { group: g.name, studentId: s.id, student: s.name } }, tx);
    return { ok: true as const, message: `${recordNameWords(s.name, "student")} added to ${g.name}.` };
  });
}

/** Takes one student out of a group. Their family stops seeing the group's events at once. */
export async function removeGroupStudent(groupId: string, studentId: string, o: CalendarOp): Promise<Done> {
  if (!isUuid(groupId) || !isUuid(studentId)) return refuse(GROUP_GONE);
  return db.transaction(async (tx) => {
    const g = await lockedGroup(tx, groupId);
    if (!g) return refuse(GROUP_GONE);
    const [gone] = await tx.delete(clubGroupMember).where(and(eq(clubGroupMember.groupId, g.id), eq(clubGroupMember.studentId, asAppStudentId(studentId)))).returning();
    if (!gone) return refuse("That student isn't in this group any more. Reload the page.");
    const [s] = await tx.select({ name: student.name }).from(student).where(eq(student.id, gone.studentId));
    await writeAudit({ actor: o.actor, action: "calendar.group.member.remove", permission: o.permission, targetType: "club_group", targetId: g.id, ip: o.ip,
      before: { group: g.name, studentId: gone.studentId, student: s?.name ?? null, addedBy: gone.addedBy } }, tx);
    return { ok: true as const, message: `${recordNameWords(s?.name ?? null, "student")} removed from ${g.name}.` };
  });
}

/**
 * The groups an event is to be for, checked again in the event's write: every id one of the club's active groups.
 * Locked so a group can't change under the write. False when one isn't there.
 */
export async function groupsStand(tx: Tx, ids: readonly string[]): Promise<boolean> {
  if (ids.length === 0) return false;
  const rows = await tx.select({ id: clubGroup.id }).from(clubGroup).where(and(inArray(clubGroup.id, [...ids]), eq(clubGroup.active, true))).for("share");
  return rows.length === new Set(ids).size;
}

/**
 * The groups each of these events is for, as stored, active or not (what an audit row keeps), or only the active ones
 * (`activeOnly`: what a change form starts from, since it offers only those).
 */
export async function groupsOf(eventIds: readonly string[], tx?: Tx, o: { activeOnly?: boolean } = {}): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (eventIds.length === 0) return out;
  const rows = await (tx ?? db).select({ eventId: clubEventGroup.eventId, groupId: clubEventGroup.groupId }).from(clubEventGroup)
    .innerJoin(clubGroup, eq(clubGroup.id, clubEventGroup.groupId))
    .where(and(inArray(clubEventGroup.eventId, [...eventIds]), o.activeOnly ? eq(clubGroup.active, true) : undefined)).orderBy(asc(clubEventGroup.groupId));
  for (const r of rows) out.set(r.eventId, [...(out.get(r.eventId) ?? []), r.groupId]);
  return out;
}

