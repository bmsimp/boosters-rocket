// A change of company and the bills (the billing spec, section 5; app-records.md, "A change of company"): run inside the
// clear (clearRosterOfOtherCompanyLocked(), src/plugins/quickbooks/books/source.ts), which holds the roster lock alone.
// Every live bill of the earlier company ends, in the portal alone: nothing is sent to QuickBooks, and its invoice is left
// in the old company's books. Every check who to bill goes with it.
import "server-only";
import { and, count, eq, inArray } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboBill, qboBillCheck } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { BILL_CODES, HALF_DONE_BILLS, LIVE_BILLS } from "./rules";

/** How many bills QuickBooks may still be making: a change of company is refused while there is one (beginSwitchConnect()). */
export async function halfDoneBills(): Promise<number> {
  const [r] = await db.select({ n: count() }).from(qboBill).where(inArray(qboBill.state, [...HALF_DONE_BILLS]));
  return Number(r?.n ?? 0);
}

export async function endBillsOfEarlierCompany(tx: Tx, o: { fromRealmId: string; toRealmId: string; actor: Actor; ip: string | null }): Promise<void> {
  await tx.delete(qboBillCheck);
  const ended = await tx.update(qboBill).set({ state: "voided", lastCode: BILL_CODES.earlierCompany, updatedAt: new Date() })
    .where(and(eq(qboBill.realmId, o.fromRealmId), inArray(qboBill.state, [...LIVE_BILLS]))).returning({ id: qboBill.id, invoiceQboId: qboBill.invoiceQboId });
  if (ended.length === 0) return;
  await writeAudit({ actor: o.actor, action: "bill.company_ended", ip: o.ip,
    after: { fromRealmId: o.fromRealmId, toRealmId: o.toRealmId, ended: ended.length, bills: ended.map((b) => b.id), invoices: ended.flatMap((b) => (b.invoiceQboId ? [b.invoiceQboId] : [])) } }, tx);
}
