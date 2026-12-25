// Which invoices the portal made for a payment (the billing spec, section 4): one of those always counts toward it,
// whatever its date. Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts): it is asked about the
// families and students it is for, a parent's page the session's own, and answers invoice ids alone. Who was billed, by
// whom, and what became of it are for staff (./view.ts).
import "server-only";
import { and, eq, inArray, isNotNull, or } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { qboBill } from "@/lib/db/schema";
import type { SubjectsAsked } from "@/lib/seasons/progress";

/** By payment, the QuickBooks ids of the invoices the portal made for these families and students (null: everyone, for staff). */
export async function madeInvoices(requirementIds: readonly string[], asked: SubjectsAsked | null): Promise<Map<string, ReadonlySet<string>>> {
  const out = new Map<string, Set<string>>();
  if (requirementIds.length === 0 || (asked !== null && asked.families.length + asked.students.length === 0)) return out;
  const theirs = asked === null ? undefined : or(asked.families.length ? inArray(qboBill.familyId, [...asked.families]) : undefined, asked.students.length ? inArray(qboBill.studentId, [...asked.students]) : undefined);
  const rows = await db.select({ requirementId: qboBill.requirementId, invoiceQboId: qboBill.invoiceQboId }).from(qboBill)
    .where(and(inArray(qboBill.requirementId, [...requirementIds]), eq(qboBill.state, "made"), isNotNull(qboBill.invoiceQboId), theirs));
  for (const r of rows) {
    const ids = out.get(r.requirementId!) ?? new Set<string>();
    out.set(r.requirementId!, ids.add(r.invoiceQboId!));
  }
  return out;
}
