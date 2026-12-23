// Staff and worker only: the season's reads for every family at once (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts). Every chosen list's entries, every group's students and every tick and waiver with its reason, and every answer: never
// imported by parent code, whose reads (./recorded.ts, ./season-rows.ts) each take the families and students they are for.
import "server-only";
import { inArray } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { requirementAnswer, requirementProgress } from "@/lib/db/schema";
import type { AnswerRow } from "./answers";
import type { Recorded, Viewing } from "./kinds";
import type { Facts, Requirement } from "./progress";
import { factsFrom } from "./recorded";
import { RECORDED_COLUMNS, coversFrom, recordedFrom, type CoverRow, type Covers } from "./season-rows";

/** Everyone on each requirement's chosen list or in its groups, by requirement id. */
export const everyCover = (rows: readonly CoverRow[], tx?: Tx): Promise<Covers> => coversFrom(rows, null, tx);

/** How these requirements stand for everyone they are asked of, with every tick and waiver (the reasons are staff's). */
export async function everyonesFacts(requirements: readonly Requirement[], viewing: Viewing): Promise<{ facts: Facts; recorded: Recorded[] }> {
  if (requirements.length === 0) return factsFrom(requirements, null, [], viewing);
  return factsFrom(requirements, null, await everyRecorded(requirements.map((r) => r.id)), viewing);
}

/** Every tick and waiver of these requirements, by the app's own ids, with the waivers' reasons (staff's). */
export async function everyRecorded(requirementIds: readonly string[], tx?: Tx): Promise<Recorded[]> {
  if (requirementIds.length === 0) return [];
  return recordedFrom(await (tx ?? db).select(RECORDED_COLUMNS).from(requirementProgress).where(inArray(requirementProgress.requirementId, [...requirementIds])));
}

/** Every family's or student's answer to these questions. */
export async function everyAnswer(requirementIds: readonly string[], tx?: Tx): Promise<AnswerRow[]> {
  if (requirementIds.length === 0) return [];
  return (tx ?? db).select().from(requirementAnswer).where(inArray(requirementAnswer.requirementId, [...requirementIds]));
}
