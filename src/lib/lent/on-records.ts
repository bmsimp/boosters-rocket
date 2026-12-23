// Staff only: what the club lent, on the records' own pages (docs/superpowers/specs/2026-12-22-lent-items-design.md,
// section 2, "On other pages"): a family's Lent items box, and how much a student or a family still has, said before a
// press that makes them inactive. A parent's own reader is slice L4's: parent code never imports this one
// (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { family, lentItem, lentLoan, lentPiece, student } from "@/lib/db/schema";
import { asAppFamilyId, asAppStudentId, type AppFamilyId } from "@/lib/families/ids";
import { recordNameWords } from "@/lib/families/words";
import { isUuid } from "@/lib/seasons/ids";
import { clubToday } from "@/lib/settings/club";
import { byNumber } from "./rules";

export type FamilyLentRow = { pieceId: string; student: string; item: string; number: string; size: string | null; backBy: string | null; late: boolean };

/** What a family's active students have now, by student, item and number. The page has recorded the read of the family first. */
export async function lentToFamily(familyId: AppFamilyId): Promise<FamilyLentRow[]> {
  const today = await clubToday();
  const rows = await db.select({ pieceId: lentPiece.id, name: student.name, item: lentItem.name, number: lentPiece.number, size: lentPiece.size, backBy: lentLoan.backBy }).from(lentLoan)
    .innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId)).innerJoin(lentItem, eq(lentItem.id, lentPiece.itemId)).innerJoin(student, eq(student.id, lentLoan.studentId))
    .where(and(eq(student.familyId, familyId), eq(student.active, true), isNull(lentLoan.endedOn)));
  return rows.map(({ name, ...r }) => ({ ...r, student: recordNameWords(name, "student"), late: r.backBy !== null && r.backBy < today }))
    .sort((a, b) => a.student.localeCompare(b.student, "en") || a.item.localeCompare(b.item, "en") || byNumber(a, b));
}

/** How many pieces a student, or a family's active students, still have, and of which items; null for none, or an id that is neither. */
export async function stillHas(of: { kind: "family" | "student"; id: string }): Promise<{ name: string | null; pieces: number; items: string[] } | null> {
  if (!isUuid(of.id)) return null;
  const rows = await db.select({ student: student.name, item: lentItem.name }).from(lentLoan)
    .innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId)).innerJoin(lentItem, eq(lentItem.id, lentPiece.itemId))
    .innerJoin(student, eq(student.id, lentLoan.studentId)).innerJoin(family, eq(family.id, student.familyId))
    .where(and(isNull(lentLoan.endedOn), eq(student.active, true), of.kind === "student" ? eq(student.id, asAppStudentId(of.id)) : eq(family.id, asAppFamilyId(of.id))));
  if (rows.length === 0) return null;
  return { name: of.kind === "student" ? rows[0]!.student : null, pieces: rows.length, items: [...new Set(rows.map((r) => r.item))].sort((a, b) => a.localeCompare(b, "en")) };
}
