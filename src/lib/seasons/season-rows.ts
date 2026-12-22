// Who the season's requirements are asked of, and the ticks, read for the families and students asked about and nothing else, by the app's
// own ids (stage 2 of the app-owned families spec). It imports no rule (./kinds.ts) at run time, so the areas whose
// own records the kind rules read (volunteering: src/lib/volunteer/credit.ts) can read a season through it too. The
// same reads for everyone, for staff, are in ./everyone.ts (STAFF_ONLY_IMPORTS). Parent code may import it.
import "server-only";
import { and, inArray, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { requirementCover, requirementProgress } from "@/lib/db/schema";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import { membersAsked } from "@/lib/groups/rule";
import type { Recorded } from "./kinds";
import type { RequirementFields, SubjectId, SubjectsAsked } from "./progress";

/** A season row's family or student: the database holds exactly one of the two (requirement_cover_one_subject, requirement_progress_one_subject). */
export const subjectOf = (row: { familyId: AppFamilyId | null; studentId: AppStudentId | null }): SubjectId => (row.familyId ?? row.studentId)!;

/** Only the rows of these families and students. */
export const rowsOf = (t: { familyId: AnyColumn; studentId: AnyColumn }, asked: SubjectsAsked): SQL | undefined => or(
  ...(asked.families.length ? [inArray(t.familyId, [...asked.families])] : []),
  ...(asked.students.length ? [inArray(t.studentId, [...asked.students])] : []));
export const asksNobody = (asked: SubjectsAsked) => asked.families.length === 0 && asked.students.length === 0;

declare const LOADED: unique symbol;
/**
 * Who each requirement is asked of, by its id: an entry for every requirement the loader was given, empty for one asked
 * of everyone. Made only here (coversFrom()), so toRequirement() can't be handed a list nobody read.
 */
export type Covers = ReadonlyMap<string, readonly SubjectId[]> & { readonly [LOADED]: true };
/** What a loader needs of a requirement: its row, so it can tell a chosen list from groups. */
export type CoverRow = { id: string; covers: RequirementFields["covers"]; appliesTo: RequirementFields["appliesTo"] };

/**
 * Who these requirements are asked of: a chosen list's entries, and the students (or their families) in the groups of
 * one asked of groups. `only` limits both reads to the families and students the caller may be told about; null reads
 * everyone, and is for staff alone (./everyone.ts).
 */
export async function coversFrom(rows: readonly CoverRow[], only: SubjectsAsked | null, tx?: Tx): Promise<Covers> {
  const covers = new Map<string, SubjectId[]>(rows.map((r) => [r.id, []]));
  const chosen = rows.filter((r) => r.covers === "chosen").map((r) => r.id), grouped = rows.filter((r) => r.covers === "groups");
  if (only === null || !asksNobody(only)) {
    const listed = chosen.length === 0 ? [] : await (tx ?? db).select({ requirementId: requirementCover.requirementId, familyId: requirementCover.familyId, studentId: requirementCover.studentId })
      .from(requirementCover).where(and(inArray(requirementCover.requirementId, chosen), only ? rowsOf(requirementCover, only) : sql`true`));
    for (const r of listed) covers.get(r.requirementId)!.push(subjectOf(r));
    for (const r of await membersAsked(grouped, only, tx)) covers.get(r.requirementId)!.push(r.subjectId);
  }
  return covers as unknown as Covers;
}
/** The columns of requirement_progress the rules read, with the row's family or student. */
export const RECORDED_COLUMNS = {
  requirementId: requirementProgress.requirementId, familyId: requirementProgress.familyId, studentId: requirementProgress.studentId, metAt: requirementProgress.metAt,
  metBy: requirementProgress.metBy, waivedAt: requirementProgress.waivedAt, waivedBy: requirementProgress.waivedBy, waivedReason: requirementProgress.waivedReason,
};
/** Rows read with RECORDED_COLUMNS, each with its family or student as one id. */
export const recordedFrom = (rows: readonly ({ familyId: AppFamilyId | null; studentId: AppStudentId | null } & Omit<Recorded, "subjectId">)[]): Recorded[] =>
  rows.map(({ familyId, studentId, ...r }) => ({ ...r, subjectId: subjectOf({ familyId, studentId }) }));

/**
 * Which of these families and students each requirement is asked of. A parent's query passes its own family and
 * students, and so never loads who else is on a list or in a group.
 */
export const loadCovers = (rows: readonly CoverRow[], asked: SubjectsAsked, tx?: Tx): Promise<Covers> => coversFrom(rows, asked, tx);

/** What requirement_progress holds for these requirements and only these families or students. */
export async function loadRecorded(requirementIds: readonly string[], asked: SubjectsAsked, tx?: Tx): Promise<Recorded[]> {
  if (requirementIds.length === 0 || asksNobody(asked)) return [];
  return recordedFrom(await (tx ?? db).select(RECORDED_COLUMNS).from(requirementProgress)
    .where(and(inArray(requirementProgress.requirementId, [...requirementIds]), rowsOf(requirementProgress, asked))));
}
