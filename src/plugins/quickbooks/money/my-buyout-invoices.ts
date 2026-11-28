// Parent-facing: which of one family's invoices are its own volunteer buy-outs, so Payments can say so beside the
// invoice's number. It takes the family's id, which the caller takes from the session (ctx.familyId, the app's own
// family record), only while that record is active (activeFamilyOf(): nothing of an inactive one), and reads that
// family's buy-outs alone: nothing the browser sends names an invoice. In the staff-only import scan with the rest of src/plugins/quickbooks/money
// (tests/integration/page-guards.test.ts).
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { buyout, requirement, type StoredInvoice } from "@/lib/db/schema";
import { LIVE_STATES } from "@/plugins/quickbooks/buyouts/rules";
import type { AppFamilyId } from "@/lib/families/ids";
import { activeFamilyOf } from "@/lib/families/session-family";
import { getRosterSource } from "@/plugins/quickbooks/books/source";

/** An invoice the portal made for this family's buy-out: the customer it was raised on, and the requirement it pays instead of. */
type BuyoutInvoice = { customerQboId: string; requirementTitle: string };
/** By the invoice's QuickBooks id. */
export type MyBuyoutInvoices = ReadonlyMap<string, BuyoutInvoice>;

/**
 * The invoices of the family's own buy-outs, in the company the roster came from (one of another company is never
 * read here: a change of company ends the unpaid ones and keeps the paid ones), while each buy-out is live: one that has ended (closed by staff after it was
 * paid and refunded in QuickBooks, or voided) no longer pays instead of volunteering, so its invoice is shown like any
 * other. A buy-out another family chose, for a student who has since moved here, is not this family's either.
 */
export async function loadMyBuyoutInvoices(familyId: AppFamilyId): Promise<MyBuyoutInvoices> {
  const [realmId, active] = await Promise.all([getRosterSource(), activeFamilyOf(familyId)]);
  if (!realmId || active === null) return new Map();
  const rows = await db.select({ invoiceQboId: buyout.invoiceQboId, customerQboId: buyout.customerQboId, requirementTitle: requirement.title })
    .from(buyout).innerJoin(requirement, eq(requirement.id, buyout.requirementId))
    .where(and(eq(buyout.familyId, familyId), eq(buyout.realmId, realmId), isNotNull(buyout.invoiceQboId), inArray(buyout.state, [...LIVE_STATES])));
  return new Map(rows.map((r) => [r.invoiceQboId!, { customerQboId: r.customerQboId, requirementTitle: r.requirementTitle }]));
}

/** The requirement a shown invoice is this family's buy-out for, or null: the same invoice id on the same customer. */
export function buyoutTitleOf(invoices: MyBuyoutInvoices | undefined, invoice: Pick<StoredInvoice, "qboId" | "customerQboId">): string | null {
  const found = invoices?.get(invoice.qboId);
  return found && found.customerQboId === invoice.customerQboId ? found.requirementTitle : null;
}
