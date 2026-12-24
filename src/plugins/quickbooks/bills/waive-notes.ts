// Staff only: what waiving a payment leaves in QuickBooks (the billing spec, section 7), for the progress page's Drawer
// (the slot `seasons.waiveNotes`): the invoice the portal made for them, or one on its way, which a waiver never voids.
import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { qboBill } from "@/lib/db/schema";

export async function waiveNotes(requirementId: string): Promise<ReadonlyMap<string, string>> {
  const rows = await db.select({ familyId: qboBill.familyId, studentId: qboBill.studentId, state: qboBill.state, number: qboBill.invoiceNumber }).from(qboBill)
    .where(and(eq(qboBill.requirementId, requirementId), inArray(qboBill.state, ["being_made", "made", "being_voided", "stuck"])));
  return new Map(rows.map((b) => [String(b.studentId ?? b.familyId), b.state === "made" ? `${b.number === null ? "Their invoice" : `Invoice ${b.number}`} stays in QuickBooks until you void it.`
    : b.state === "being_made" ? "Their invoice is on its way to QuickBooks. Waived before its turn, it isn't made; if it is made first, it stays there until you void it."
      : "Their invoice may be in QuickBooks. If it is, it stays there until you void it."]));
}
