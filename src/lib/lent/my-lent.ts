// Privacy: what the session family's students have from the club and the school, the one reader Family and Calendar share
// (docs/superpowers/specs/2026-12-22-lent-items-design.md, sections 3 and 8). The family is given by the caller from the
// session (or, for the calendar link, from the link's own row), never from an address or a form, and no caller gives a
// piece's or a loan's id. It answers the open loans of that family's active students, nothing for a family that isn't
// active or while lending is off, and never who else had a piece, a staff note, a serial number, what one costs, how many
// there are, or where a piece is but with this family. Parent code (PARENT_CODE_ELSEWHERE in
// tests/integration/page-guards.test.ts): it imports none of the staff modules beside it.
import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { lentItem, lentLoan, lentPiece, student } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { sessionFamily } from "@/lib/families/session-family";
import { partInUse } from "@/lib/settings/parts";
import { piecesOf } from "./family-words";
import type { SortLent } from "./return-rules";

export type MyLentRow = {
  studentId: string;
  /** What the family's pages call the student: a first name, or the whole name where two share one. */
  call: string;
  /** For Calendar's one rule (./return-rules.ts) alone: no page draws it. */
  sort: SortLent;
  item: string; number: string; size: string | null; belongsTo: "club" | "school"; backBy: string | null;
  /**
   * For the calendar file alone (src/lib/calendar/ics.ts): when anything the student was ever lent last changed, and the
   * seconds from their first loan to then. A loan is never deleted, so both only go up as pieces come back.
   */
  modified: Date; sequence: number;
};

export async function myLent(familyId: AppFamilyId): Promise<MyLentRow[]> {
  if (!(await partInUse("lending"))) return [];
  const mine = await sessionFamily(familyId);
  if (!mine || mine.students.length === 0) return [];
  const loans = await db.select({ studentId: lentLoan.studentId, sort: lentItem.sort, item: lentItem.name, number: lentPiece.number, size: lentPiece.size, belongsTo: lentItem.belongsTo,
    backBy: lentLoan.backBy, endedOn: lentLoan.endedOn, createdAt: lentLoan.createdAt, updatedAt: lentLoan.updatedAt }).from(lentLoan)
    .innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId)).innerJoin(lentItem, eq(lentItem.id, lentPiece.itemId)).innerJoin(student, eq(student.id, lentLoan.studentId))
    .where(and(eq(student.familyId, mine.familyId), eq(student.active, true)));
  return piecesOf(mine.students, loans.filter((l) => l.endedOn === null)).map((p) => {
    const theirs = loans.filter((l) => l.studentId === p.studentId);
    const first = Math.min(...theirs.map((l) => l.createdAt.getTime())), last = Math.max(...theirs.map((l) => l.updatedAt.getTime()));
    return { studentId: String(p.studentId), call: p.call, sort: p.sort, item: p.item, number: p.number, size: p.size, belongsTo: p.belongsTo, backBy: p.backBy,
      modified: new Date(last), sequence: Math.max(0, Math.floor((last - first) / 1000)) };
  });
}
