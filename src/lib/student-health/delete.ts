// Deleting students' health details. Every write that makes a student inactive or moves one to another family calls
// deleteHealthOf(), or deleteHealthOfFamily(), in its own transaction, after its update (tests/unit/health-forgotten.test.ts finds one that
// doesn't). It returns nothing of what was there and is given to no page.
import "server-only";
import { eq, inArray } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { studentHealth } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";

/** For a change that follows the books: the press or the read behind it has its own audit row. */
export const ROSTER_ACTOR: Actor = { door: "system", id: null, label: "roster" };

export type DeleteReason = "inactive" | "moved" | "guardian" | "no_longer_in_family";

/** Deletes these students' details, with an audit row for each that had some. */
export async function deleteHealthOf(tx: Tx, studentIds: readonly AppStudentId[], o: { reason: DeleteReason; actor: Actor; ip?: string | null }): Promise<number> {
  if (studentIds.length === 0) return 0;
  const gone = await tx.delete(studentHealth).where(inArray(studentHealth.studentId, [...studentIds])).returning({ id: studentHealth.studentId });
  for (const g of gone) {
    await writeAudit({ actor: o.actor, action: "health.delete", targetType: "student", targetId: String(g.id), after: { reason: o.reason }, ip: o.ip ?? null }, tx);
  }
  return gone.length;
}

/** Deletes every student's details: the switch turned off, or the club's date. One audit row, with whose they were. */
export async function deleteAllHealth(tx: Tx, o: { reason: "turned_off" | "date"; actor: Actor; permission?: string; ip?: string | null }): Promise<number> {
  const gone = await tx.delete(studentHealth).returning({ id: studentHealth.studentId });
  if (gone.length > 0) {
    await writeAudit({ actor: o.actor, action: "health.delete", permission: o.permission, targetType: "setting", targetId: "student_health",
      after: { reason: o.reason, students: gone.length, studentIds: gone.map((g) => String(g.id)) }, ip: o.ip ?? null }, tx);
  }
  return gone.length;
}

/** The same for every student of a family that is made inactive, those still active in it included. */
export async function deleteHealthOfFamily(tx: Tx, familyId: AppFamilyId, o: { actor: Actor; ip?: string | null }): Promise<number> {
  const rows = await tx.select({ id: studentHealth.studentId }).from(studentHealth).where(eq(studentHealth.familyId, familyId));
  return deleteHealthOf(tx, rows.map((r) => r.id), { ...o, reason: "inactive" });
}
