// Staff only: what the groups of students mean for requirements (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md,
// sections 3 to 6): which requirements each group is on, for the Groups pages, and what a student joining or leaving
// one changes. It reads every member of a group, so parent code never imports it (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts); who a requirement asks is ./rule.ts's alone.
import "server-only";
import { and, asc, count, desc, eq, exists, gt, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, type Tx } from "@/lib/db/client";
import { clubGroup, clubGroupMember, family, requirement, requirementCoverGroup, season, seasonStep, student } from "@/lib/db/schema";
import { memberIsAsked } from "./rule";
import { ASKS_NOTHING, type OnlyThrough } from "./words";

/**
 * The seasons whose requirements the Groups pages count and speak of: the current one (or the newest, when none is
 * current) and any made after it. A past season follows its groups too, but nobody is asked for anything in it.
 */
export const seasonCounts = (q: Tx | typeof db) => {
  const current = alias(season, "current_season");
  const isCurrent = q.select({ one: sql`1` }).from(current).where(eq(current.isCurrent, true));
  const madeBefore = q.select({ one: sql`1` }).from(current).where(and(eq(current.isCurrent, true), gt(season.createdAt, current.createdAt)));
  const newest = q.select({ id: current.id }).from(current).orderBy(desc(current.createdAt), desc(current.id)).limit(1);
  return or(eq(season.isCurrent, true), exists(madeBefore), and(sql`not ${exists(isCurrent)}`, inArray(season.id, newest)))!;
};

/** One requirement a group is on, as its page lists it. */
export type GroupRequirement = { id: string; title: string; seasonId: string; seasonName: string; dueOn: string | null };

/** The requirements a group is on, in the season's order, the current season's first. */
export async function requirementsOn(groupId: string, tx?: Tx): Promise<GroupRequirement[]> {
  const q = tx ?? db;
  return q.select({ id: requirement.id, title: requirement.title, seasonId: season.id, seasonName: season.name, dueOn: requirement.dueOn }).from(requirementCoverGroup)
    .innerJoin(requirement, eq(requirement.id, requirementCoverGroup.requirementId)).innerJoin(seasonStep, eq(seasonStep.id, requirement.stepId)).innerJoin(season, eq(season.id, seasonStep.seasonId))
    .where(and(eq(requirementCoverGroup.groupId, groupId), seasonCounts(q)))
    .orderBy(desc(season.isCurrent), desc(season.createdAt), asc(seasonStep.position), asc(requirement.position), asc(requirement.createdAt));
}

/** How many requirements each group is on, by the group's id; a group on none is left out. */
export async function requirementCounts(): Promise<Map<string, number>> {
  const rows = await db.select({ groupId: requirementCoverGroup.groupId, n: count() }).from(requirementCoverGroup)
    .innerJoin(requirement, eq(requirement.id, requirementCoverGroup.requirementId)).innerJoin(seasonStep, eq(seasonStep.id, requirement.stepId)).innerJoin(season, eq(season.id, seasonStep.seasonId))
    .where(seasonCounts(db)).groupBy(requirementCoverGroup.groupId);
  return new Map(rows.map((r) => [r.groupId, r.n]));
}

export { ASKS_NOTHING, nowAskedWords, requirementsWords, stopsWords, type OnlyThrough } from "./words";

/**
 * For each student of a group, the requirements that ask them, or their family, through this group and nothing else:
 * what they stop being asked for on leaving it, and what they were first asked for on joining. One they are still asked
 * for through another of its groups, or that a brother or sister in one of its groups keeps asking the family, isn't
 * counted.
 */
export async function onlyThrough(groupId: string, tx?: Tx): Promise<Map<string, OnlyThrough>> {
  const on = (await requirementsOn(groupId, tx)).map((r) => r.id);
  if (on.length === 0) return new Map();
  const rows = await (tx ?? db).select({ requirementId: requirement.id, appliesTo: requirement.appliesTo, groupId: requirementCoverGroup.groupId, studentId: student.id, familyId: family.id })
    .from(requirementCoverGroup).innerJoin(requirement, eq(requirement.id, requirementCoverGroup.requirementId))
    .innerJoin(clubGroupMember, eq(clubGroupMember.groupId, requirementCoverGroup.groupId))
    .innerJoin(student, eq(student.id, clubGroupMember.studentId)).innerJoin(family, eq(family.id, student.familyId))
    .where(and(inArray(requirementCoverGroup.requirementId, on), memberIsAsked()));
  // Each requirement and whoever it asks, with every membership that makes it ask them: one alone is the only way.
  const ways = new Map<string, number>();
  const keyOf = (r: (typeof rows)[number]) => `${r.requirementId}|${r.appliesTo === "student" ? r.studentId : r.familyId}`;
  for (const r of rows) ways.set(keyOf(r), (ways.get(keyOf(r)) ?? 0) + 1);
  const out = new Map<string, OnlyThrough>();
  for (const r of rows) {
    if (r.groupId !== groupId || ways.get(keyOf(r)) !== 1) continue;
    const had = out.get(String(r.studentId)) ?? ASKS_NOTHING;
    out.set(String(r.studentId), { ...had, [r.appliesTo]: had[r.appliesTo] + 1 });
  }
  return out;
}

/** The groups each of these requirements is asked of, by name, active or not, by the requirement's id. */
export async function groupsOfRequirements(requirementIds: readonly string[], tx?: Tx): Promise<Map<string, { id: string; name: string; active: boolean }[]>> {
  const out = new Map<string, { id: string; name: string; active: boolean }[]>();
  if (requirementIds.length === 0) return out;
  const rows = await (tx ?? db).select({ requirementId: requirementCoverGroup.requirementId, id: clubGroup.id, name: clubGroup.name, active: clubGroup.active }).from(requirementCoverGroup)
    .innerJoin(clubGroup, eq(clubGroup.id, requirementCoverGroup.groupId)).where(inArray(requirementCoverGroup.requirementId, [...requirementIds]))
    .orderBy(asc(sql`lower(${clubGroup.name})`), asc(clubGroup.id));
  for (const { requirementId, ...g } of rows) out.set(requirementId, [...(out.get(requirementId) ?? []), g]);
  return out;
}
