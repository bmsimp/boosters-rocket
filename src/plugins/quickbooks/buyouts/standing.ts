// What the volunteer kind's rule (src/lib/seasons/kinds.ts) reads of buy-outs: for these requirements and these
// families or students (the app's own records), each live buy-out's state and whether its invoice is paid in the stored
// figures (paidIn(), ./rules.ts, the rule the change of company's mark reads too: ./company-change.ts). Parent pages
// reach it with the session's family alone: with `asked` only those records' buy-outs and their own families' stored
// figures are read. It imports no staff-only module (tests/integration/page-guards.test.ts scans this file).
import "server-only";
import { and, eq, inArray, isNull, or, type SQL } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { buyout, student } from "@/lib/db/schema";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import type { SubjectId, SubjectsAsked } from "@/lib/seasons/progress";
import { moneyRows } from "@/plugins/quickbooks/money/stored";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import type { OutsideCredit } from "@/plugins/types";
import { buyoutPaid, LIVE_STATES, paidIn, withBuyout, type BuyoutFact } from "./rules";

type Row = typeof buyout.$inferSelect;
/** Whom a buy-out is for: its student for a per-student requirement, its family for a per-family one. */
export const subjectOfBuyout = (b: Pick<Row, "familyId" | "studentId">): SubjectId => b.studentId ?? b.familyId;
/** The app's records a buy-out names, as its audit rows write them (open question 17: older rows keep the QuickBooks ids). */
export const buyoutRecords = (b: Pick<Row, "familyId" | "studentId">): { familyId: string; studentId: string | null } =>
  ({ familyId: String(b.familyId), studentId: b.studentId === null ? null : String(b.studentId) });

/**
 * The live buy-outs for these requirements, by `key(requirementId, subject)` (the season's pairKey, or the credit's
 * slotKey), for these families or students (null: everyone, for staff). A per-family buy-out is asked for by its
 * family, a per-student one by its student. A per-student buy-out counts for its student only while the student's own
 * record is active and in the family it was chosen from: a student who has moved brings nothing of the old family's
 * choice to the new one, and the old family no longer has the student to count it for. Whether its invoice is paid is
 * read from the stored figures of the family that chose it (`family_money`, kept by the app's own family).
 */
export async function buyoutFacts(requirementIds: readonly string[], asked: SubjectsAsked | null,
  key: (requirementId: string, subject: SubjectId) => string, tx?: Tx): Promise<Map<string, BuyoutFact>> {
  const out = new Map<string, BuyoutFact>();
  if (requirementIds.length === 0 || (asked && asked.families.length === 0 && asked.students.length === 0)) return out;
  const q = tx ?? db;
  const whose: SQL | undefined = asked ? or(
    ...(asked.families.length ? [and(isNull(buyout.studentId), inArray(buyout.familyId, [...asked.families]))!] : []),
    ...(asked.students.length ? [inArray(buyout.studentId, [...asked.students])] : []),
  ) : undefined;
  const rows = await q.select({ requirementId: buyout.requirementId, familyId: buyout.familyId, studentId: buyout.studentId, state: buyout.state,
    invoiceQboId: buyout.invoiceQboId, realmId: buyout.realmId }).from(buyout)
    .where(and(inArray(buyout.requirementId, [...requirementIds]), inArray(buyout.state, [...LIVE_STATES]), whose));
  if (rows.length === 0) return out;
  const students = [...new Set(rows.flatMap((r) => (r.studentId === null ? [] : [r.studentId])))];
  const records = students.length === 0 ? [] : await q.select({ id: student.id, familyId: student.familyId }).from(student)
    .where(and(inArray(student.id, students), eq(student.active, true)));
  const inFamily = new Map<AppStudentId, AppFamilyId | null>(records.map((s) => [s.id, s.familyId]));
  const kept = rows.filter((r) => r.studentId === null || inFamily.get(r.studentId) === r.familyId);
  const families = [...new Set(kept.map((r) => r.familyId))];
  const [money, source] = await Promise.all([moneyRows(families, tx), getRosterSource(tx)]);
  for (const r of kept) {
    const row = money.get(r.familyId);
    // Figures from another company than the buy-out's, or than the roster's, say nothing about its invoice.
    const figures = row && row.realmId === r.realmId && row.realmId === source ? row.invoices : null;
    out.set(key(r.requirementId, subjectOfBuyout(r)), { state: r.state, invoicePaid: paidIn(figures, r.invoiceQboId) });
  }
  return out;
}

/**
 * What QuickBooks' buy-outs say of volunteer requirements, as volunteering counts them (the manifest's
 * `volunteer.creditSources`, stage 5's slice P5): each live buy-out's words while credit hasn't met the requirement
 * (withBuyout(), ./rules.ts), and whether it needs no credit. With QuickBooks off (`on` false), only a buy-out already
 * paid, read from the stored figures with no call to QuickBooks (section 5 of the accounting plugin spec): one being
 * set up or invoiced and not paid is shown nowhere then.
 */
export async function buyoutCredit(requirementIds: readonly string[], asked: SubjectsAsked | null, key: (requirementId: string, subject: SubjectId) => string,
  o: { on: boolean; tx?: Tx }): Promise<Map<string, OutsideCredit>> {
  const out = new Map<string, OutsideCredit>();
  for (const [k, fact] of await buyoutFacts(requirementIds, asked, key, o.tx)) {
    if (!o.on && !buyoutPaid(fact)) continue;
    out.set(k, { standing: withBuyout({ met: false, words: "" }, fact), settled: fact.state === "paid" || fact.invoicePaid });
  }
  return out;
}
