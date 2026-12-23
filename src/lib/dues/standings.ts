// What was paid online on payment requirements (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 4,
// "How a line counts"): the cents of each paid line less what was given back, added up for each requirement and family
// or student. Read for the families and students asked about and nothing else; null asks about everyone, for staff
// alone. Whose payment it was never leaves here, only how much of it another family paid (a student who moved since), so a
// parent's words can leave out that anyone did. Parent code may import it (PARENT_CODE_ELSEWHERE in
// tests/integration/page-guards.test.ts).
import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { duesPayment, duesPaymentLine, student } from "@/lib/db/schema";
import { pairKey } from "@/lib/seasons/kinds";
import type { SubjectsAsked } from "@/lib/seasons/progress";
import { asksNobody, rowsOf, subjectOf } from "@/lib/seasons/season-rows";

/** What was paid online and kept: all of it, and how much of that was paid by a family the student is no longer in. */
export type PaidOnline = { cents: number; byOthers: number };

/** By pairKey(); a pair with nothing paid is left out. */
export async function paidOnline(requirementIds: readonly string[], asked: SubjectsAsked | null, tx?: Tx): Promise<Map<string, PaidOnline>> {
  if (requirementIds.length === 0 || (asked && asksNobody(asked))) return new Map();
  const rows = await (tx ?? db).select({
    requirementId: duesPaymentLine.requirementId, familyId: duesPaymentLine.familyId, studentId: duesPaymentLine.studentId,
    cents: sql<number>`sum(${duesPaymentLine.cents} - ${duesPaymentLine.refundedCents})::int`,
    byOthers: sql<number>`coalesce(sum(${duesPaymentLine.cents} - ${duesPaymentLine.refundedCents}) filter (where ${student.familyId} <> ${duesPayment.familyId}), 0)::int`,
  }).from(duesPaymentLine).innerJoin(duesPayment, eq(duesPayment.id, duesPaymentLine.paymentId)).leftJoin(student, eq(student.id, duesPaymentLine.studentId))
    .where(and(inArray(duesPaymentLine.requirementId, [...requirementIds]), inArray(duesPayment.state, ["paid", "refunded"]), asked ? rowsOf(duesPaymentLine, asked) : undefined))
    .groupBy(duesPaymentLine.requirementId, duesPaymentLine.familyId, duesPaymentLine.studentId);
  return new Map(rows.filter((r) => r.cents > 0).map((r) => [pairKey(r.requirementId, subjectOf(r)), { cents: r.cents, byOthers: r.byOthers }]));
}
