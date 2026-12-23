// Fundraising credit used on payment requirements, and what families have left
// (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, section 4; docs/agents/fundraising.md). Read for the
// families and students asked about and nothing else; null asks about everyone, for staff alone. Whose balance it came
// from never leaves here, only how much of it was another family's (a student who moved since), so a parent's words can
// leave that out. Parent code may import it (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { fundraisingCredit, fundraisingUse, student } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { pairKey } from "@/lib/seasons/kinds";
import type { SubjectsAsked } from "@/lib/seasons/progress";
import { asksNobody, rowsOf, subjectOf } from "@/lib/seasons/season-rows";

/** Credit used and not put back: all of it, and how much of that was a family's the student is no longer in. */
export type CreditUsed = { cents: number; byOthers: number };

/** By pairKey(); a pair with no credit on it is left out. */
export async function creditUsed(requirementIds: readonly string[], asked: SubjectsAsked | null, tx?: Tx): Promise<Map<string, CreditUsed>> {
  if (requirementIds.length === 0 || (asked && asksNobody(asked))) return new Map();
  const cameOff = { familyId: fundraisingUse.forFamilyId, studentId: fundraisingUse.forStudentId };
  const rows = await (tx ?? db).select({
    requirementId: fundraisingUse.requirementId, ...cameOff, cents: sql<number>`sum(${fundraisingUse.cents})::int`,
    byOthers: sql<number>`coalesce(sum(${fundraisingUse.cents}) filter (where ${student.familyId} is distinct from ${fundraisingUse.familyId} and ${fundraisingUse.forStudentId} is not null), 0)::int`,
  }).from(fundraisingUse).leftJoin(student, eq(student.id, fundraisingUse.forStudentId))
    .where(and(inArray(fundraisingUse.requirementId, [...requirementIds]), eq(fundraisingUse.state, "used"), asked ? rowsOf(cameOff, asked) : undefined))
    .groupBy(fundraisingUse.requirementId, fundraisingUse.forFamilyId, fundraisingUse.forStudentId);
  return new Map(rows.map((r) => [pairKey(r.requirementId, subjectOf(r)), { cents: r.cents, byOthers: r.byOthers }]));
}

/**
 * What families were given and haven't used, in cents, by family: their credits less what was taken back and what was
 * used. A family with nothing left is left out. Null asks about every family, for staff alone.
 */
export async function creditBalances(only: readonly AppFamilyId[] | null, tx?: Tx): Promise<Map<AppFamilyId, number>> {
  if (only?.length === 0) return new Map();
  const q = tx ?? db;
  const given = await q.select({ familyId: fundraisingCredit.familyId, cents: sql<number>`sum(${fundraisingCredit.cents} - ${fundraisingCredit.takenBackCents})::int` })
    .from(fundraisingCredit).where(only ? inArray(fundraisingCredit.familyId, [...only]) : undefined).groupBy(fundraisingCredit.familyId);
  const used = await q.select({ familyId: fundraisingUse.familyId, cents: sql<number>`sum(${fundraisingUse.cents})::int` })
    .from(fundraisingUse).where(and(ne(fundraisingUse.state, "put_back"), only ? inArray(fundraisingUse.familyId, [...only]) : undefined)).groupBy(fundraisingUse.familyId);
  const spent = new Map(used.map((u) => [u.familyId, u.cents]));
  return new Map(given.map((g): [AppFamilyId, number] => [g.familyId, g.cents - (spent.get(g.familyId) ?? 0)]).filter(([, cents]) => cents > 0));
}
