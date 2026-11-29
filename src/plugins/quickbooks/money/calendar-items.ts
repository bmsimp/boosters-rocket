// Parent-facing: QuickBooks' part of a family's calendar (the manifest's slot `calendar.items`, the calendar spec's slice
// C6), each of the family's own invoices on the day it is due. The family is the one the core hands over, from the
// session or a calendar link's own row; whose invoices they are is decided by storedFigures() (./family-money.ts), by
// the rules every parent money page goes by: the customer the family's own link names, in the roster's company, and only
// the invoices of customers the cache still puts in that family. Words only, never an amount, and nothing asked of
// QuickBooks: a calendar service fetches a family's link every few minutes.
import type { StoredInvoice } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import type { PluginCalendarItem } from "@/plugins/types";
import { storedFigures } from "./family-money";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Words that look like an amount: a currency sign by a figure, a figure with cents, or a currency named. */
export const HOLDS_AMOUNT = /[$€£¥¢]\s?\d|\d\s?[$€£¥¢]|\d[.,]\d{2}(?!\d)|\b(?:usd|cad|eur|gbp|aud|dollars?|cents?)\b/i;

/**
 * "Payment due: Spring trip deposit (Invoice 1042)": what the invoice is for in the club's words to the family (its
 * stored title, never its PrivateNote: StoredInvoice.title), and its number. "Payment due: Invoice 1042" with no title
 * (or for a row stored before titles were), "Payment due: Spring trip deposit" with no number, and "Payment due" with
 * neither. A title that carries an amount is left off for the number (HOLDS_AMOUNT): no amount, ever. No name: the
 * customer an invoice was raised on may be a parent's, and the calendar names only the family's own students (the
 * owner's answer 4), which QuickBooks' names are not. QuickBooks text (the title, the
 * number) is only ever text: the Agenda draws it as a text node and the feed writes it through its library's escaping.
 */
export const dueTitle = (i: Pick<StoredInvoice, "number" | "title">): string => {
  const number = i.number ? `Invoice ${i.number}` : null;
  // A title is the club's free text: one that carries an amount ("Trip deposit $250") is left off, never an amount here.
  const title = i.title && !HOLDS_AMOUNT.test(i.title) ? i.title : null;
  const what = title ? (number ? `${title} (${number})` : title) : number;
  return what ? `Payment due: ${what}` : "Payment due";
};

/**
 * The family's invoices due on the days from `from` to `to` (both included), open ones "To pay" and paid ones "Paid",
 * each keyed by the invoice's own id, the same at every read (the feed's UID).
 */
export async function invoiceDueDates(ask: { familyId: AppFamilyId; from: string; to: string }): Promise<PluginCalendarItem[]> {
  const figures = await storedFigures(ask.familyId);
  if (!figures) return [];
  const all = [...figures.open.map((i) => ({ i, open: true })), ...figures.paid.map((i) => ({ i, open: false }))];
  return all.flatMap(({ i, open }) => {
    const on = i.dueDate;
    if (!on || !DAY.test(on) || on < ask.from || on > ask.to) return [];
    return [{ key: `invoice-${i.qboId}`, on, title: dueTitle(i), kind: "payment" as const, state: open ? "todo" as const : "done" as const,
      stateWords: open ? "To pay" : "Paid", href: "/payments" }];
  });
}
