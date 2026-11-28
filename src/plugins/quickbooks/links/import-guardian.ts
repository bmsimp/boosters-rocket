// The accounting import's guardian link (stage 4's slice M6), the books' half of importGuardian()
// (src/lib/parents/guardians.ts), which reaches it through the slot `records.sends` (slice P7 moved it here). Staff-only.
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { accountingLink, qboCustomer, writeQueue } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { QUICKBOOKS, type AppFamilyId } from "@/lib/families/ids";
import type { StaffOp } from "@/lib/parents/people";
import { getRosterSource, ofRosterCompany } from "../books/source";
import { getShape } from "../books/shape";
import { blocksOthers, guardianCustomerLinked, recordSendingFree } from "../writes/writes";

/** The permission the import's guardian links are audited under: the linking one, as Link this guardian's. */
const LINKING = "Accounting.Link.ReadWrite";

/**
 * The import's guardian link (importGuardian()), in its transaction, which holds the roster lock exclusively: by Link
 * this guardian's rules, made `confirmed` by `linkedBy` with the cache's version and audited `accounting.link.guardian`,
 * or nothing (false) when any fails now.
 */
export async function linkImported(tx: Tx, l: { guardianId: string; familyId: AppFamilyId; familyCustomer: string | null; customerId: string; linkedBy: string; pressId: string }, o: StaffOp): Promise<boolean> {
  const [realmId, shape] = await Promise.all([getRosterSource(tx), getShape(tx)]);
  if (realmId === null || l.familyCustomer === null || shape === null || shape.kind !== "layered" || shape.parentTypeId === null) return false;
  const [c] = await tx.select({ active: qboCustomer.active, typeQboId: qboCustomer.typeQboId, parentQboId: qboCustomer.parentQboId, syncToken: qboCustomer.syncToken })
    .from(qboCustomer).where(eq(qboCustomer.qboId, l.customerId));
  if (!c || !c.active || c.typeQboId !== shape.parentTypeId || c.parentQboId !== l.familyCustomer) return false;
  // No link of the company names it (a guardian row's, open or closed, a student's or a family's: guardianCustomerLinked() and more).
  const named = await tx.select({ id: accountingLink.id }).from(accountingLink)
    .where(and(eq(accountingLink.system, QUICKBOOKS), eq(accountingLink.realmId, realmId), eq(accountingLink.customerId, l.customerId))).limit(1);
  if (named.length > 0 || (await guardianCustomerLinked(tx, realmId, l.customerId, l.guardianId))) return false;
  const open = and(inArray(writeQueue.state, ["waiting", "stuck", "refused"]), ofRosterCompany);
  const waiting = await tx.select({ id: writeQueue.id }).from(writeQueue)
    .where(and(open, or(sql`${writeQueue.request}->>'guardianId' = ${l.guardianId}`, and(blocksOthers, eq(writeQueue.targetQboId, l.customerId))))).limit(1);
  if (waiting.length > 0 || !(await recordSendingFree(tx, l.guardianId))) return false;
  const [link] = await tx.insert(accountingLink).values({ system: QUICKBOOKS, realmId, customerId: l.customerId, guardianId: l.guardianId, origin: "confirmed", linkedBy: l.linkedBy,
    syncedToken: c.syncToken, syncedAt: new Date() }).returning({ id: accountingLink.id });
  await writeAudit({ actor: o.actor, action: "accounting.link.guardian", permission: LINKING, ip: o.ip, targetType: "guardian", targetId: l.guardianId,
    after: { guardianId: l.guardianId, familyId: String(l.familyId), customerQboId: l.customerId, realmId, chosen: "import", linkId: link!.id, import: l.pressId } }, tx);
  return true;
}
