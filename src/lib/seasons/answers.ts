// Families' answers to a season's questions, read for the families and students asked about and nothing else, by the
// app's own ids. Parent code may import it (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts). The same
// read for everyone, for staff, is everyAnswer() in ./everyone.ts (STAFF_ONLY_IMPORTS). Only function declarations, as
// ./kinds.ts imports this file and it imports pairKey() back.
import "server-only";
import { and, inArray } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { requirementAnswer } from "@/lib/db/schema";
import { pairKey } from "./kinds";
import type { Standing, SubjectsAsked } from "./progress";
import { ANSWERED } from "./question";
import { asksNobody, rowsOf, subjectOf } from "./season-rows";

export type AnswerRow = typeof requirementAnswer.$inferSelect;

/** What these families and students answered to these questions, by pairKey(). */
export async function loadAnswers(requirementIds: readonly string[], asked: SubjectsAsked, tx?: Tx): Promise<Map<string, AnswerRow>> {
  if (requirementIds.length === 0 || asksNobody(asked)) return new Map();
  const rows = await (tx ?? db).select().from(requirementAnswer).where(and(inArray(requirementAnswer.requirementId, [...requirementIds]), rowsOf(requirementAnswer, asked)));
  return new Map(rows.map((r) => [pairKey(r.requirementId, subjectOf(r)), r]));
}

/**
 * Which of these questions are answered, for the question's rule (./kinds.ts): "Done" for each pair with an answer.
 * `asked` is null when staff ask about everyone. Whose they are is all that leaves here, never what was chosen.
 */
export async function answeredStandings(requirementIds: readonly string[], asked: SubjectsAsked | null): Promise<Map<string, Standing>> {
  if (requirementIds.length === 0 || (asked && asksNobody(asked))) return new Map();
  const rows = await db.select({ requirementId: requirementAnswer.requirementId, familyId: requirementAnswer.familyId, studentId: requirementAnswer.studentId })
    .from(requirementAnswer).where(and(inArray(requirementAnswer.requirementId, [...requirementIds]), asked ? rowsOf(requirementAnswer, asked) : undefined));
  return new Map(rows.map((r) => [pairKey(r.requirementId, subjectOf(r)), ANSWERED]));
}
