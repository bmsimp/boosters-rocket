// The one rule of who a requirement asked of groups is asked of (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md,
// section 3): each active student in one of its groups, or, for a per-family one, each active family with such a
// student, once. The groups are read as they are now, so it follows them as students join and leave; an inactive
// group's requirements still ask its students. The calendar has its own rule beside it, with dates
// (src/lib/calendar/audience.ts). Parent code: a parent's read passes its own family and students and is told nothing of
// anyone else, not even that a group it isn't in exists.
import "server-only";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { clubGroup, clubGroupMember, family, requirement, requirementCoverGroup, student } from "@/lib/db/schema";
import type { SubjectId, SubjectsAsked } from "@/lib/seasons/progress";

/** A member who is asked now: an active student of an active family. */
export const memberIsAsked = () => and(eq(student.active, true), eq(family.active, true));

/**
 * Holds a requirement's groups as they are until the transaction ends: a student is added or removed under the group's
 * own row lock, so who the requirement asks, read after this in the same transaction, stays true until it commits.
 */
export async function holdGroupsOf(tx: Tx, requirementId: string): Promise<void> {
  await tx.select({ id: clubGroup.id }).from(clubGroup)
    .where(inArray(clubGroup.id, tx.select({ id: requirementCoverGroup.groupId }).from(requirementCoverGroup).where(eq(requirementCoverGroup.requirementId, requirementId))))
    .orderBy(asc(clubGroup.id)).for("share");
}

/**
 * The families and students these requirements ask through their groups, each once. `only` limits the read to these
 * families and students; null reads every one, and is for staff alone (src/lib/seasons/everyone.ts).
 */
export async function membersAsked(rows: readonly { id: string }[], only: SubjectsAsked | null, tx?: Tx): Promise<{ requirementId: string; subjectId: SubjectId }[]> {
  if (rows.length === 0) return [];
  const mine = only && or(
    and(eq(requirement.appliesTo, "student"), inArray(student.id, [...only.students])),
    and(eq(requirement.appliesTo, "family"), inArray(student.familyId, [...only.families])));
  const found = await (tx ?? db).select({ requirementId: requirement.id, appliesTo: requirement.appliesTo, studentId: student.id, familyId: family.id })
    .from(requirementCoverGroup)
    .innerJoin(requirement, eq(requirement.id, requirementCoverGroup.requirementId))
    .innerJoin(clubGroupMember, eq(clubGroupMember.groupId, requirementCoverGroup.groupId))
    .innerJoin(student, eq(student.id, clubGroupMember.studentId))
    .innerJoin(family, eq(family.id, student.familyId))
    .where(and(inArray(requirementCoverGroup.requirementId, rows.map((r) => r.id)), memberIsAsked(), mine ?? undefined));
  const once = new Map<string, { requirementId: string; subjectId: SubjectId }>();
  for (const f of found) {
    const subjectId = f.appliesTo === "student" ? f.studentId : f.familyId;
    once.set(`${f.requirementId}|${subjectId}`, { requirementId: f.requirementId, subjectId });
  }
  return [...once.values()];
}
