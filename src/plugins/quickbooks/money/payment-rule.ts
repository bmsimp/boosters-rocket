/**
 * How a payment requirement is met (v1 spec §10.2), as pure functions: it names a QuickBooks product or service, and
 * is met for a family or a student when invoices carrying that item exist for them and none of those has an open
 * balance. With a day to count from (`requirement.count_invoices_from`), an invoice dated before it doesn't count, so
 * last season's invoices for the same product say nothing of this one's. Which invoices are "theirs" is decided before this: for a per-student requirement the invoices raised on
 * that student's own customer, for a per-family one those raised on any of the family's customers
 * (./payment-standings.ts). Nothing here reads the database or the clock.
 */
import type { StoredInvoice } from "@/lib/db/schema";
import type { Standing } from "@/lib/seasons/progress";
import { formatMoney } from "@/lib/cents";
import { NO_INVOICE_YET } from "@/lib/seasons/progress";

export const PAID: Standing = { met: true, words: "Paid" };
// The core's words for a payment the books hold no invoice for yet: the due reminders read them too.
export { NO_INVOICE_YET };

/**
 * The invoices that count toward a payment met by `itemQboId`: those carrying it, and with `countFrom` (YYYY-MM-DD)
 * only those dated that day or later. An invoice with no date counts: nothing says it is an old one. One the portal made
 * for this payment (`made`, by its id: ../bills/made-invoices.ts) always counts, whatever its date or its lines say.
 */
export const countingInvoices = (itemQboId: string, countFrom: string | null, invoices: readonly StoredInvoice[], made?: ReadonlySet<string>): StoredInvoice[] =>
  invoices.filter((i) => made?.has(i.qboId) || (i.itemQboIds?.includes(itemQboId) && (countFrom === null || i.date === null || i.date >= countFrom)));

/**
 * How a payment requirement for `itemQboId` stands, given the invoices that are this family's or this student's.
 * `invoices` is undefined when nothing can be said for them (no figures that may be shown): that, no item chosen yet,
 * and no invoice that counts (countingInvoices()) all read "No invoice yet". An invoice paid by a credit has no balance left, and is
 * paid. A credit the family holds that hasn't been applied pays nothing: the invoice is still open in QuickBooks.
 * With `amount` false the words leave out how much is left to pay.
 */
export function paymentStanding(itemQboId: string | null, invoices: readonly StoredInvoice[] | undefined, { amount = true, countFrom = null, made }: { amount?: boolean; countFrom?: string | null; made?: ReadonlySet<string> } = {}): Standing {
  if (itemQboId === null || invoices === undefined) return NO_INVOICE_YET;
  const carrying = countingInvoices(itemQboId, countFrom, invoices, made);
  if (carrying.length === 0) return NO_INVOICE_YET;
  const open = carrying.filter((i) => i.balanceCents > 0);
  if (open.length === 0) return PAID;
  const currencies = new Set(open.map((i) => i.currency));
  // Invoices in two currencies have no one amount to say; and the amount is said only to whoever may read it, from figures that are current.
  if (currencies.size > 1 || !amount) return { met: false, words: "Not paid yet" };
  return { met: false, words: `Not paid yet (${formatMoney(open.reduce((sum, i) => sum + i.balanceCents, 0), open[0]!.currency)} left to pay)` };
}

/**
 * Whose invoices one payment line is about: the family's, or one student's, given as the customer that student's own
 * record is linked to (./payment-standings.ts finds it through the link, never by guessing from the family's tree).
 */
export type Whose = { appliesTo: "family" } | { appliesTo: "student"; customerQboId: string };

/**
 * The invoices that count for one family or student: all of the family's for the family itself, and only those raised
 * on the student's own customer for a student. `familyInvoices` is what may be shown of the family's figures.
 */
export function invoicesFor(whose: Whose, familyInvoices: readonly StoredInvoice[]): StoredInvoice[] {
  return whose.appliesTo === "family" ? [...familyInvoices] : familyInvoices.filter((i) => i.customerQboId === whose.customerQboId);
}
