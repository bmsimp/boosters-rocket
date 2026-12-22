// Staff only: who may read students' health details. A list of people an Admin named, never a permission: being an
// Admin isn't enough (docs/superpowers/specs/2026-12-21-health-details-design.md, section 4).
import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { healthReader, staffUser } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";

/** Named, and still active staff. */
export async function isHealthReader(staffUserId: string): Promise<boolean> {
  const [r] = await db.select({ id: healthReader.staffUserId }).from(healthReader)
    .innerJoin(staffUser, and(eq(staffUser.id, healthReader.staffUserId), eq(staffUser.status, "active"))).where(eq(healthReader.staffUserId, staffUserId));
  return r !== undefined;
}

export type ReaderChoice = { id: string; name: string; reader: boolean };
/** Every active staff member, and whether each is a reader. */
export async function readerChoices(tx?: Tx): Promise<ReaderChoice[]> {
  const rows = await (tx ?? db).select({ id: staffUser.id, name: staffUser.name, email: staffUser.email, reader: healthReader.staffUserId }).from(staffUser)
    .leftJoin(healthReader, eq(healthReader.staffUserId, staffUser.id)).where(eq(staffUser.status, "active")).orderBy(asc(staffUser.name), asc(staffUser.id));
  return rows.map((r) => ({ id: r.id, name: r.name || r.email, reader: r.reader !== null }));
}

/** Takes someone off the list as their staff sign-in is turned off, in that write's transaction. */
export async function dropHealthReader(tx: Tx, staffUserId: string, o: { actor: Actor; ip: string | null }): Promise<void> {
  const [was] = await tx.delete(healthReader).where(eq(healthReader.staffUserId, staffUserId)).returning({ id: healthReader.staffUserId });
  if (was) await writeAudit({ actor: o.actor, action: "health.reader.remove", targetType: "staff_user", targetId: staffUserId, after: { reason: "not_active" }, ip: o.ip }, tx);
}
