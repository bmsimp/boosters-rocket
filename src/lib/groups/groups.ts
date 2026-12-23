// Staff only: the groups of students staff keep, for calendar events, requirements, club messages and club files
// (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md; first the calendar's alone, 2026-11-29-calendar-design.md,
// sections 3 and 6). What a group means for requirements is in ./requirements.ts and ./rule.ts. A group lists students of every family, with their families' names, as the roster does: parent
// code never imports it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts), and a parent reads of a group only
// its name, through src/lib/calendar/audience.ts. A group is a list of the app's own students, so a student who moves takes their
// groups with them. Every write is one transaction with its audit row; a group is never deleted, only made inactive
// (offered for nothing new, its events still to come no longer reaching its families, its past ones keeping it, the
// requirements it is on still asking its students) and active again.
import "server-only";
import { randomInt } from "node:crypto";
import { and, asc, eq, exists, gte, inArray, isNull, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, type Tx } from "@/lib/db/client";
import { clubEvent, clubEventGroup, clubGroup, clubGroupMember, family, requirementCoverGroup, student } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { asAppStudentId, type AppFamilyId } from "@/lib/families/ids";
import { recordNameWords } from "@/lib/families/words";
import { isUuid } from "@/lib/seasons/ids";
import { clubToday } from "@/lib/settings/club";
import type { Permission } from "@/lib/permissions/registry";
import { ASKS_NOTHING, nowAskedWords, onlyThrough, requirementCounts, requirementsOn, stopsWords, type GroupRequirement, type OnlyThrough } from "./requirements";

export type GroupOp = { actor: Actor; ip: string | null; permission: Permission };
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

/** The club's inactive groups, by name, with their counts and the day each was made inactive. Never offered for anything new. */
export async function listInactiveGroups(): Promise<InactiveGroupRow[]> {
  const rows = await counted().where(eq(clubGroup.active, false)).groupBy(clubGroup.id).orderBy(asc(sql`lower(${clubGroup.name})`), asc(clubGroup.id));
  return rows.map(({ id, name, students, inactiveSince }) => ({ id, name, students, inactiveSince: inactiveSince ?? "" }));
}

/** What uses each active group: its events still to come and the requirements it is on, by the group's id. */
export type GroupUse = { events: number; requirements: number };
export async function groupUses(): Promise<(groupId: string) => GroupUse> {
  const today = await clubToday();
  const [events, requirements] = await Promise.all([
    db.select({ groupId: clubEventGroup.groupId, n: sql<number>`count(*)::int` }).from(clubEventGroup).innerJoin(clubEvent, eq(clubEvent.id, clubEventGroup.eventId))
      .where(and(eq(clubEvent.audience, "groups"), isNull(clubEvent.cancelledAt), gte(clubEvent.endsOn, today))).groupBy(clubEventGroup.groupId),
    requirementCounts(),
  ]);
  const byGroup = new Map(events.map((e) => [e.groupId, e.n]));
  return (id) => ({ events: byGroup.get(id) ?? 0, requirements: requirements.get(id) ?? 0 });
}

/**
 * A number for each of these (families, students, addresses), dealt out at random at each call: a form can count them
 * without being sent what they stand for, and their order says nothing.
 */
export function dealtOut(all: readonly string[]): Map<string, number> {
  const dealt = [...new Set(all)];
  for (let i = dealt.length - 1; i > 0; i--) { const j = randomInt(i + 1); [dealt[i], dealt[j]] = [dealt[j]!, dealt[i]!]; }
  return new Map(dealt.map((one, i) => [one, i]));
}

/**
 * The groups an event, a requirement, a message or a club file can be for, as their forms offer them: each one's name, its count of active
 * students, and whom it reaches (its families, or its students for a requirement asked of each student), as numbers
 * that stand for nothing outside this answer (the same number for the same family or student in every group of it), so
 * the form can say how many the groups ticked reach without being sent an id or a name. They are dealt out at random
 * each time and listed by number: in the ids' order, a form that lists every student too would tell who is in a group
 * to someone who may not see that (Roster.Read). `alsoOn`: a requirement whose
 * own groups are offered even while inactive, since it still asks their students; no other inactive group is.
 */
export type GroupChoice = GroupRow & { reaches: number[]; active: boolean };
export async function groupChoices(o: { reach?: "family" | "student"; alsoOn?: string } = {}): Promise<GroupChoice[]> {
  const whom = o.reach === "student" ? student.id : student.familyId;
  const kept = o.alsoOn === undefined ? undefined
    : inArray(clubGroup.id, db.select({ id: requirementCoverGroup.groupId }).from(requirementCoverGroup).where(eq(requirementCoverGroup.requirementId, o.alsoOn)));
  const [groups, reach] = await Promise.all([
    counted().where(or(eq(clubGroup.active, true), kept)).groupBy(clubGroup.id).orderBy(asc(sql`lower(${clubGroup.name})`), asc(clubGroup.id)),
    db.selectDistinct({ groupId: clubGroupMember.groupId, whom: sql<string>`${whom}`.as("whom") }).from(clubGroupMember)
      .innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true)))
      .innerJoin(family, and(eq(family.id, student.familyId), eq(family.active, true)))]);
  const number = dealtOut(reach.map((r) => String(r.whom)));
  const of = new Map<string, number[]>();
  for (const r of reach) {
    of.set(r.groupId, [...(of.get(r.groupId) ?? []), number.get(String(r.whom))!]);
  }
  return groups.map(({ id, name, students, inactiveSince }) => ({ id, name, students, active: inactiveSince === null, reaches: (of.get(id) ?? []).sort((a, b) => a - b) }));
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
  /** The requirements it is on, active or not (./requirements.ts). */
  requirements: GroupRequirement[];
  /** What each of its students stops being asked for on leaving it: the words said first, or null for nothing. */
  stops: Map<string, string | null>;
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
  const [members, others, requirements, only] = await Promise.all([
    db.select(pick).from(clubGroupMember).innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true)))
      .leftJoin(family, eq(family.id, student.familyId)).where(eq(clubGroupMember.groupId, g.id)),
    g.active ? db.select(pick).from(student).leftJoin(family, eq(family.id, student.familyId)).where(and(eq(student.active, true), notExists(inThis))) : Promise.resolve([]),
    requirementsOn(g.id), onlyThrough(g.id),
  ]);
  const listed = members.map(studentWords).sort(byName);
  const all = others.map(studentWords).sort(byName);
  const find = folded((o.find ?? "").slice(0, FIND_MAX).trim().replace(/\s+/g, " "));
  const kept = find ? all.filter((s) => folded(s.name).includes(find) || folded(s.familyName).includes(find)) : all;
  return {
    id: g.id, name: g.name, active: g.active, inactiveSince: g.inactiveSince,
    members: listed, others: kept, othersInAll: all.length,
    upcoming: await upcomingOf(g.id, await clubToday()), requirements,
    stops: new Map(listed.map((s) => [s.id, stopsWords(s.name, only.get(s.id) ?? ASKS_NOTHING)])),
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
export async function createGroup(raw: string, o: GroupOp): Promise<Done<{ groupId: string }>> {
  return db.transaction(async (tx) => {
    const checked = await checkName(tx, raw);
    if (!checked.ok) return checked;
    const [g] = await tx.insert(clubGroup).values({ name: checked.name }).returning();
    await writeAudit({ actor: o.actor, action: "calendar.group.create", permission: o.permission, targetType: "club_group", targetId: g!.id, ip: o.ip, after: audited(g!) }, tx);
    return { ok: true as const, groupId: g!.id, message: `${g!.name} made. Add its students next.` };
  });
}

/** Renames a group. Families see the new name on its events, messages and files at once. */
export async function renameGroup(id: string, raw: string, o: GroupOp): Promise<Done> {
  if (!isUuid(id)) return refuse(GROUP_GONE);
  return db.transaction(async (tx) => {
    const [g] = await tx.select().from(clubGroup).where(and(eq(clubGroup.id, id), eq(clubGroup.active, true))).for("update");
    if (!g) return refuse(GROUP_GONE);
    const checked = await checkName(tx, raw, g.id);
    if (!checked.ok) return checked;
    if (checked.name === g.name) return { ok: true as const, message: "That's its name already, so nothing changed." };
    const [after] = await tx.update(clubGroup).set({ name: checked.name, updatedAt: new Date() }).where(eq(clubGroup.id, g.id)).returning();
    await writeAudit({ actor: o.actor, action: "calendar.group.rename", permission: o.permission, targetType: "club_group", targetId: g.id, ip: o.ip, before: audited(g), after: audited(after!) }, tx);
    return { ok: true as const, message: `Renamed to ${after!.name}. Families see the new name on its events, messages and files.` };
  });
}

/** What an inactive group's requirements do, in one sentence: "The 2 requirements it is on still ask its students." */
export const stillAsksWords = (n: number) => (n === 1 ? "The requirement it is on still asks its students." : `The ${n} requirements it is on still ask its students.`);

/**
 * Makes a group inactive: offered for nothing new, its events still to come no longer reaching its families (counted
 * in the audit row, with the requirements it is on, which still ask its students), its past events keeping it. Its
 * students stay in it.
 */
export async function makeGroupInactive(id: string, o: GroupOp): Promise<Done> {
  if (!isUuid(id)) return refuse(GROUP_GONE);
  const today = await clubToday();
  return db.transaction(async (tx) => {
    const [g] = await tx.select().from(clubGroup).where(eq(clubGroup.id, id)).for("update");
    if (!g) return refuse(GROUP_GONE);
    if (!g.active) return { ok: true as const, message: `${g.name} is inactive already, so nothing changed.` };
    const upcoming = await upcomingOf(g.id, today, tx), requirements = (await requirementsOn(g.id, tx)).length;
    const [after] = await tx.update(clubGroup).set({ active: false, inactiveSince: today, updatedAt: new Date() }).where(eq(clubGroup.id, g.id)).returning();
    await writeAudit({ actor: o.actor, action: "calendar.group.deactivate", permission: o.permission, targetType: "club_group", targetId: g.id, ip: o.ip,
      before: audited(g), after: { ...audited(after!), upcomingEvents: upcoming.upcoming, leftForNoGroup: upcoming.alone, requirements } }, tx);
    const n = upcoming.upcoming;
    const events = n === 0 ? "" : n === 1 ? " Its upcoming event no longer goes to its families." : ` Its ${n} upcoming events no longer go to its families.`;
    const still = requirements === 0 ? "" : ` ${stillAsksWords(requirements)}`;
    return { ok: true as const, message: `${g.name} is inactive.${events}${still}` };
  });
}

/** Makes an inactive group active again: offered for new events, requirements, messages and files, and its events still to come reach its families again. */
export async function makeGroupActive(id: string, o: GroupOp): Promise<Done> {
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
 * Their family sees the group's events at once, and its requirements ask them at once: with `tell` (a student added
 * alone), `asks` and the message say how many more; many at once aren't told one by one, so it isn't read for them.
 * No email goes for it.
 */
export async function addGroupStudent(groupId: string, studentId: string, o: GroupOp, tell = true): Promise<Done<{ asks: { name: string } & OnlyThrough }>> {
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
    const name = recordNameWords(s.name, "student"), only = (tell ? (await onlyThrough(g.id, tx)).get(String(s.id)) : undefined) ?? ASKS_NOTHING;
    return { ok: true as const, message: [`${name} added to ${g.name}.`, nowAskedWords(name, only)].filter(Boolean).join(" "), asks: { name, ...only } };
  });
}

/**
 * Takes one student out of a group. Their family stops seeing the group's events, and its requirements stop asking them,
 * at once; every tick, waiver, payment mark and signed form is kept, and counts again if they come back.
 */
export async function removeGroupStudent(groupId: string, studentId: string, o: GroupOp): Promise<Done> {
  if (!isUuid(groupId) || !isUuid(studentId)) return refuse(GROUP_GONE);
  return db.transaction(async (tx) => {
    const g = await lockedGroup(tx, groupId);
    if (!g) return refuse(GROUP_GONE);
    const only = (await onlyThrough(g.id, tx)).get(studentId.toLowerCase()) ?? ASKS_NOTHING;
    const [gone] = await tx.delete(clubGroupMember).where(and(eq(clubGroupMember.groupId, g.id), eq(clubGroupMember.studentId, asAppStudentId(studentId)))).returning();
    if (!gone) return refuse("That student isn't in this group any more. Reload the page.");
    const [s] = await tx.select({ name: student.name }).from(student).where(eq(student.id, gone.studentId));
    await writeAudit({ actor: o.actor, action: "calendar.group.member.remove", permission: o.permission, targetType: "club_group", targetId: g.id, ip: o.ip,
      before: { group: g.name, studentId: gone.studentId, student: s?.name ?? null, addedBy: gone.addedBy } }, tx);
    const name = recordNameWords(s?.name ?? null, "student");
    return { ok: true as const, message: [`${name} removed from ${g.name}.`, stopsWords(name, only)].filter(Boolean).join(" ") };
  });
}

/**
 * The groups an event, a requirement, a message or a club file is to be for, checked again in its own write: every id one of the club's active
 * groups, or one of `had`, the groups a requirement is on already, which it may keep once inactive. Locked so a group
 * can't change under the write. False when one isn't there.
 */
export async function groupsStand(tx: Tx, ids: readonly string[], had: readonly string[] = []): Promise<boolean> {
  if (ids.length === 0) return false;
  const rows = await tx.select({ id: clubGroup.id }).from(clubGroup)
    .where(and(inArray(clubGroup.id, [...ids]), or(eq(clubGroup.active, true), inArray(clubGroup.id, [...had])))).orderBy(asc(clubGroup.id)).for("share");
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

