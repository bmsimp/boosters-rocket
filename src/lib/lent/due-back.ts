// Staff and worker only: the pieces to go back on given days, of students of every family, for the reminders before a due
// date (src/lib/seasons/due-reminders.ts; docs/superpowers/specs/2026-12-22-lent-items-design.md, section 4). Parent code
// never imports it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): a family's own are ./my-lent.ts's.
import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { lentItem, lentLoan, lentPiece } from "@/lib/db/schema";
import type { AppStudentId } from "@/lib/families/ids";
import { partInUse } from "@/lib/settings/parts";
import type { SortLent } from "./return-rules";

export type PieceDue = { studentId: AppStudentId; sort: SortLent; item: string; number: string; dueOn: string };

/** Every piece still out whose back-by date is one of these days; none while lending is off. */
export async function piecesDueBack(days: readonly string[]): Promise<PieceDue[]> {
  if (!(await partInUse("lending"))) return [];
  const rows = await db.select({ studentId: lentLoan.studentId, sort: lentItem.sort, item: lentItem.name, number: lentPiece.number, dueOn: lentLoan.backBy }).from(lentLoan)
    .innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId)).innerJoin(lentItem, eq(lentItem.id, lentPiece.itemId))
    .where(and(isNull(lentLoan.endedOn), inArray(lentLoan.backBy, [...days])));
  return rows.flatMap((r) => (r.dueOn === null ? [] : [{ ...r, dueOn: r.dueOn }]));
}
