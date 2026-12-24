// Privacy: how many pieces students have out, for the season's requirement "Bring back lent items" (src/lib/seasons/kinds.ts).
// Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts): the rule runs on parent pages, asked for
// the session family's own students. It takes the students it is for (null when staff ask about everyone) and answers
// counts by sort and nothing else: never an item, a number, a staff note, or a student it wasn't asked about.
import "server-only";
import { and, count, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { lentItem, lentLoan, lentPiece } from "@/lib/db/schema";
import type { AppStudentId } from "@/lib/families/ids";
import type { OutCounts } from "./return-rules";

/** What each of these students has out now, by the student's id; one with nothing out is left out. */
export async function outCounts(students: readonly AppStudentId[] | null): Promise<Map<string, OutCounts>> {
  if (students !== null && students.length === 0) return new Map();
  const rows = await db.select({ studentId: lentLoan.studentId, sort: lentItem.sort, n: count() }).from(lentLoan)
    .innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId)).innerJoin(lentItem, eq(lentItem.id, lentPiece.itemId))
    .where(and(isNull(lentLoan.endedOn), students === null ? undefined : inArray(lentLoan.studentId, [...students])))
    .groupBy(lentLoan.studentId, lentItem.sort);
  const out = new Map<string, OutCounts>();
  for (const r of rows) {
    const theirs = out.get(String(r.studentId)) ?? { uniform: 0, instrument: 0, other: 0 };
    theirs[r.sort] = r.n;
    out.set(String(r.studentId), theirs);
  }
  return out;
}
