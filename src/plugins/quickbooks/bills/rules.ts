/**
 * The rules of a bill (docs/superpowers/specs/2026-12-21-bill-families-design.md, slice B2), as pure functions: which of
 * its states are live, which invoices QuickBooks holds stop another one, and why one wasn't made, in words. Nothing here
 * reads the database or the clock: ./check.ts, ./press.ts, ./writes.ts and ./view.ts read what these are given.
 */
import type { BillFound, BillState } from "@/lib/db/schema";
import { currencyOf, toCents } from "@/lib/cents";
import { itemsOf } from "@/plugins/quickbooks/money/invoices";

/** A bill that still stands: at most one a payment and family or student (`qbo_bill_family_live_uq`, `qbo_bill_student_live_uq`). */
export const LIVE_BILLS: readonly BillState[] = ["being_made", "made", "being_voided", "stuck"];
/** A bill whose outcome in QuickBooks isn't known yet: nothing it hangs on may be taken away. */
export const HALF_DONE_BILLS: readonly BillState[] = ["being_made", "being_voided", "stuck"];
/** A check who to bill is good for this long; after it, Bill reads QuickBooks again first. */
export const CHECK_MINUTES = 15;

/** A bill whose turn comes this long after it was asked for has QuickBooks read again for them first: staff may have made the invoice by hand meanwhile. */
export const LATE_MS = 60 * 60_000;

/** A send under way when its bill is given up has landed, or never will, by this long after. */
const SEND_ENDS_MS = 60_000;
/** Whether a check says nothing of a bill that ended without an invoice: it ended since the check began, or was given up too shortly before it for a send under way to have shown. */
export const endedSince = (b: { state: BillState; lastCode: string | null; updatedAt: Date }, readAt: Date): boolean =>
  b.state === "refused" && b.updatedAt.getTime() + (b.lastCode === BILL_CODES.givenUp ? SEND_ENDS_MS : 0) > readAt.getTime();

/** The codes the portal gives a bill itself, beside QuickBooks' own (`fault_...`). */
export const BILL_CODES = {
  givenUp: "given_up", unlinked: "unlinked", moved: "moved", inactive: "inactive", waived: "waived", notAsked: "not_asked",
  invoicedSince: "invoiced_since", duePast: "due_past", otherTotal: "other_total",
  voidedThere: "voided_in_quickbooks", goneThere: "gone_from_quickbooks", earlierCompany: "earlier_company",
} as const;

/** Why a bill wasn't made, a sentence under its row's "Couldn't be made". QuickBooks' own code is in the bill's audit row. */
export function whyNotMade(code: string | null): string {
  switch (code) {
    case BILL_CODES.givenUp: return "It was given up.";
    case BILL_CODES.unlinked: return "The link to QuickBooks had changed.";
    case BILL_CODES.moved: return "The student had moved to another family.";
    case BILL_CODES.inactive: return "They were no longer active.";
    case BILL_CODES.waived: return "It was waived first.";
    case BILL_CODES.notAsked: return "They were no longer asked for it.";
    case BILL_CODES.invoicedSince: return "They had an invoice for it by the time its turn came.";
    case BILL_CODES.duePast: return "Its due date had passed by the time its turn came.";
    case "fault_2500": return "The customer or the product is inactive in QuickBooks.";
    case "fault_610": return "QuickBooks no longer has the customer or the product.";
    default: return "QuickBooks didn't accept it.";
  }
}

/** The write queue makes this many a minute at most, so a long list says how long it takes. */
const A_MINUTE = 10, FEW = 30;
/** How the bills asked for together are getting on: `left` still on their way, `refused` with nothing made, and `stuck` whose invoice may be there. Null when none is left, or nothing has come of any yet (the press has just said so, and each row does). */
export function gettingOn(of: number, { left, refused, stuck }: { left: number; refused: number; stuck: number }): string | null {
  if (left === 0 || left === of) return null;
  const when = left > FEW ? `in about ${Math.ceil(left / A_MINUTE)} minutes` : "in the next few minutes";
  const so = [`${of - left - refused - stuck} of ${of} made`, ...(refused ? [`${refused} couldn't be`] : []), ...(stuck ? [`${stuck} ${stuck === 1 ? "is" : "are"} stuck`] : [])];
  if (so.length === 1) return `${so[0]}. The rest follow ${when}.`;
  return `${so.slice(0, -1).join(", ")}, and ${so.at(-1)}. ${left} more ${left === 1 ? "follows" : "follow"} ${when}.`;
}

/** An invoice as QuickBooks answers with it, before the portal decides what a family is shown: a paid one of any age, and a voided one (a total of 0), are here too. */
export type RawInvoice = {
  qboId: string; number: string | null; syncToken: string | null; customerQboId: string; itemQboIds: string[]; date: string | null;
  totalCents: number; balanceCents: number; currency: string; note: string;
};
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
/** One invoice read strictly: null for one the portal can't be sure of, which fails the whole read rather than being passed over. */
export function rawInvoiceOf(raw: unknown): RawInvoice | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const qboId = typeof r.Id === "string" && /^\d{1,19}$/.test(r.Id) ? r.Id : null;
  const customerQboId = (r.CustomerRef as { value?: unknown } | null | undefined)?.value;
  const totalCents = toCents(r.TotalAmt), balanceCents = toCents(r.Balance), itemQboIds = itemsOf(r.Line);
  if (qboId === null || typeof customerQboId !== "string" || totalCents === null || balanceCents === null || itemQboIds === null) return null;
  const day = typeof r.TxnDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(r.TxnDate) ? r.TxnDate.slice(0, 10) : null;
  return { qboId, number: text(r.DocNumber, 50), syncToken: typeof r.SyncToken === "string" && /^\d{1,20}$/.test(r.SyncToken) ? r.SyncToken : null, customerQboId, itemQboIds, date: day,
    totalCents, balanceCents: Math.max(balanceCents, 0), currency: currencyOf((r.CurrencyRef as { value?: unknown } | null | undefined)?.value), note: typeof r.PrivateNote === "string" ? r.PrivateNote : "" };
}

/** What a bill's invoice carries in its private note, with the bill's id (INVOICE_WRITES.billCreate). */
export const billNote = (billId: string) => `Boosters Rocket bill ${billId}`;

/**
 * The invoices that stop another: not voided, and either the portal's own for this payment (`ours`, by its id or its
 * note) or carrying the product and dated on or after the day staff count from. One with no date counts. Judged from
 * QuickBooks' whole answer, never from what a family is shown, which leaves out one paid over 12 months ago.
 */
export const stopping = (invoices: readonly RawInvoice[], p: { itemQboId: string; countFrom: string; ours: { ids: ReadonlySet<string>; billIds: readonly string[] } }): RawInvoice[] =>
  invoices.filter((i) => i.totalCents > 0 && (p.ours.ids.has(i.qboId) || p.ours.billIds.some((id) => i.note.includes(billNote(id)))
    || (i.itemQboIds.includes(p.itemQboId) && (i.date === null || i.date >= p.countFrom))));

/** What the check keeps of the invoices that stop another: how many, one's number (an open one's first) and what is left on them all. */
export const foundOf = (as: "invoiced" | "on_family", invoices: readonly RawInvoice[]): BillFound => ({
  as, invoices: invoices.length, number: (invoices.find((i) => i.balanceCents > 0) ?? invoices[0])?.number ?? null, balanceCents: invoices.reduce((n, i) => n + i.balanceCents, 0),
});
