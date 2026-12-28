import type { StoredInvoice } from "@/lib/db/schema";
import { currencyOf, toCents } from "@/lib/cents";
import { safePayLink } from "./pay-link";

/** How far back a paid invoice is still listed, and how many of them are kept. */
const PAID_MONTHS = 12;
const PAID_KEPT = 100;

type Raw = Record<string, unknown>;
const isRow = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const ref = (v: unknown): string | null => text((v as { value?: unknown } | null | undefined)?.value, 64);
/** A calendar date as QuickBooks writes it (2026-11-22), or null. */
const day = (v: unknown): string | null => {
  const d = typeof v === "string" ? v.trim().slice(0, 10) : "";
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) ? d : null;
};
const byNumber = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
/** Dates in order, with "no date" last. */
const byDay = (a: string | null, b: string | null) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1);

/** A QuickBooks record id as the portal keeps one from an answer: digits only. */
const recordId = (v: unknown): string | null => { const id = text(v, 32); return id !== null && /^\d{1,19}$/.test(id) ? id : null; };

/**
 * The products and services an invoice's lines carry, in id order, each once: what a payment requirement is met by
 * (v1 spec §10.2). QuickBooks puts one on each sales line (`SalesItemLineDetail.ItemRef`) and, for a bundle, on the
 * group line (`GroupLineDetail.GroupItemRef`) and on each line inside it. Lines of other kinds (a subtotal, a discount)
 * carry none. NOT YET TRIED AGAINST A REAL QUICKBOOKS COMPANY: the owner's sandbox check confirms that `select * from
 * Invoice` returns `Line` with the item ids in these places (INVOICE_QUERIES in src/plugins/quickbooks/connection/client.ts). Null
 * when `Line` is there and isn't a list: an answer of a shape the portal doesn't know is refused, not read as "no items".
 */
export function itemsOf(lines: unknown): string[] | null {
  if (lines === undefined || lines === null) return [];
  if (!Array.isArray(lines)) return null;
  const found = new Set<string>();
  const visit = (line: unknown, depth: number) => {
    if (!isRow(line) || depth > 2) return;
    const sales = isRow(line.SalesItemLineDetail) ? recordId((line.SalesItemLineDetail.ItemRef as { value?: unknown } | null | undefined)?.value) : null;
    if (sales) found.add(sales);
    if (isRow(line.GroupLineDetail)) {
      const group = recordId((line.GroupLineDetail.GroupItemRef as { value?: unknown } | null | undefined)?.value);
      if (group) found.add(group);
      if (Array.isArray(line.GroupLineDetail.Line)) for (const inner of line.GroupLineDetail.Line) visit(inner, depth + 1);
    }
  };
  for (const line of lines) visit(line, 0);
  return [...found].sort(byNumber);
}

/** How long an invoice's title may be, in characters: it is said on one line of a calendar and a list. */
export const TITLE_MAX = 60;
/**
 * Control characters, a lone half of a surrogate pair, and the invisible ones that turn text around or hide it (the
 * tag characters among them): never kept in a title. The joiners (U+200C, U+200D) stay: emoji and some scripts need them.
 */
const UNSEEN = /[\p{Cc}\p{Cs}\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu;

/**
 * QuickBooks text as a short title: its first line with any words on it, with no control or invisible characters, its
 * spaces closed up, and cut at a word to TITLE_MAX characters with "…" when longer. Null when nothing is left. Only
 * ever text: it is drawn as a text node, and the feed writes it through its library's escaping.
 */
export function shortTitle(v: unknown): string | null {
  if (typeof v !== "string") return null;
  for (const raw of v.split(/\r\n|[\r\n\u2028\u2029\u0085]/)) {
    const line = raw.replace(UNSEEN, " ").replace(/\s+/g, " ").trim();
    if (!line) continue;
    const chars = Array.from(line); // by code point, so an emoji is never cut in half
    if (chars.length <= TITLE_MAX) return line;
    const cut = chars.slice(0, TITLE_MAX - 1).join("");
    const atWord = cut.lastIndexOf(" ");
    return `${(atWord >= TITLE_MAX / 2 ? cut.slice(0, atWord) : cut).trimEnd()}…`;
  }
  return null;
}

/** A product's name as QuickBooks gives it on a line ("Fees:Spring trip deposit" for one in a category): its own part. */
const itemName = (v: unknown): string | null => {
  const name = typeof v === "string" ? v.split(":").map((p) => p.trim()).filter(Boolean).at(-1) : undefined;
  return shortTitle(name);
};

/**
 * What an invoice is for, said to the family (StoredInvoice.title): its message to the customer (`CustomerMemo`, which
 * QuickBooks prints on the invoice the family is sent), else the first product line's product name or, with none, that
 * line's description, both on the invoice too (a line that says nothing is passed over for the next); a line of words
 * alone (`DescriptionOnly`, often a heading) only when no product line says anything. Lines of other kinds (a subtotal,
 * a discount) are never read. Never the invoice's `PrivateNote`: that is the club's own note (a buy-out's carries the
 * portal's marker), and nothing of it is read here. Null when there is nothing to say.
 *
 * A message that is not about this invoice is passed over for its lines (the owner's decision of 2026-11-29): one in
 * the words QuickBooks' default message is written in ("Thank you for your business", STOCK_MESSAGE), or one in
 * `stock`, the messages shownInvoices() found repeated across the invoices read with it (stockMessages()).
 */
export function titleOf(r: Raw, stock: ReadonlySet<string> = new Set()): string | null {
  const memo = memoOf(r);
  if (memo && !stock.has(memo.toLowerCase()) && !STOCK_MESSAGE.test(memo)) return memo;
  return linesTitleOf(r);
}

/** An invoice's message to the customer as a short title (shortTitle), or null. */
const memoOf = (r: Raw): string | null => shortTitle((r.CustomerMemo as { value?: unknown } | null | undefined)?.value);

/**
 * The words a company's default invoice message is written in, which QuickBooks puts on every invoice made with it: a
 * thank-you, where to send a check, when to pay. Such a message says nothing of what an invoice is for.
 */
export const STOCK_MESSAGE = new RegExp([
  String.raw`\bthank(s| you)\b.*\b(business|support|patronage|order|payment|purchase|prompt)`,
  String.raw`^(thank(s| you)|we (appreciate|value)|it (was|is) a pleasure|have a (great|nice|good|wonderful))\b`,
  String.raw`\b(checks?|cheques?) (payable|made out)\b`, String.raw`\bpayable to\b`, String.raw`^(please )?(remit|pay(ment)? (is )?due|make (all )?(checks?|payments?))\b`,
  String.raw`\b(net ?\d+|due (up)?on receipt)\b`,
].join("|"), "i");

/**
 * The messages shown on more than one invoice of this read that a product says differently, or on three or more of
 * them: a company-wide message (QuickBooks' default one, under words of the club's own), not what any one invoice is for.
 * Lowercased. Two invoices with the same message and the same product (two parts of one trip) keep it.
 */
export function stockMessages(raw: readonly unknown[]): Set<string> {
  const seen = new Map<string, { count: number; lines: Set<string | null> }>();
  for (const r of raw) {
    if (!isRow(r)) continue;
    const memo = memoOf(r)?.toLowerCase();
    if (!memo) continue;
    const s = seen.get(memo) ?? { count: 0, lines: new Set<string | null>() };
    s.count += 1;
    s.lines.add(linesTitleOf(r)?.toLowerCase() ?? null);
    seen.set(memo, s);
  }
  return new Set([...seen].filter(([, s]) => s.count >= 3 || (s.count >= 2 && s.lines.size > 1)).map(([memo]) => memo));
}

/** What an invoice's lines say it is for (titleOf, without its message). */
function linesTitleOf(r: Raw): string | null {
  if (!Array.isArray(r.Line)) return null;
  const lines = r.Line.filter(isRow);
  for (const line of lines) {
    if (!isRow(line.SalesItemLineDetail) && !isRow(line.GroupLineDetail)) continue;
    const ref = isRow(line.SalesItemLineDetail) ? line.SalesItemLineDetail.ItemRef : (line.GroupLineDetail as Raw).GroupItemRef;
    const said = itemName((ref as { name?: unknown } | null | undefined)?.name) ?? shortTitle(line.Description);
    if (said) return said;
  }
  for (const line of lines) {
    const said = line.DetailType === "DescriptionOnly" ? shortTitle(line.Description) : null;
    if (said) return said;
  }
  return null;
}

/** Today as a calendar date, in UTC: only used to decide how far back paid invoices go. */
export const utcDay = (at: Date = new Date()): string => at.toISOString().slice(0, 10);

/** The same day `months` months earlier (a 31st lands on the month's last day or just after: close enough for a window). */
export function monthsBefore(dayText: string, months: number): string {
  const [y, m, d] = dayText.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1 - months, d)).toISOString().slice(0, 10);
}

export type ShownInvoices = {
  /** Open invoices, soonest due first, then the paid ones, newest first. */
  invoices: StoredInvoice[];
  /** The sum of the open invoices: the family's total (v1 spec §8.3). */
  totalCents: number;
  /** The currency of the open invoices; null when they are in more than one, and then there is no single total. */
  currency: string | null;
};

export const openInvoices = (invoices: StoredInvoice[]) => invoices.filter((i) => i.balanceCents > 0);
export const paidInvoices = (invoices: StoredInvoice[]) => invoices.filter((i) => i.balanceCents <= 0);

/**
 * QuickBooks' invoices as a parent sees them. Pure. `forNames` holds the customers that were asked for, each with the
 * name to show beside its invoices (null for the family itself). The answer is refused whole (null) when any row isn't
 * an invoice of one of those customers, or has an amount that can't be read: a figure that might be wrong, or might be
 * another family's, is never shown. An invoice with nothing left to pay is kept only if it was for something (a voided
 * invoice has a total of zero) and is dated in the last 12 months. An invoice whose private note holds one of `unchecked`
 * is one the portal made and hasn't checked yet: it keeps no way to pay (src/plugins/quickbooks/store/shipping.ts).
 */
export function shownInvoices(raw: unknown[], forNames: ReadonlyMap<string, string | null>, today: string = utcDay(), unchecked: readonly string[] = []): ShownInvoices | null {
  const since = monthsBefore(today, PAID_MONTHS);
  const open: StoredInvoice[] = [], paid: StoredInvoice[] = [], seen = new Set<string>();
  const stock = stockMessages(raw);
  for (const r of raw) {
    if (!isRow(r)) return null;
    const qboId = text(r.Id, 32), customer = ref(r.CustomerRef);
    if (qboId === null || !/^\d+$/.test(qboId)) return null;
    if (customer === null || !forNames.has(customer)) return null; // not one of the customers asked for
    if (seen.has(qboId)) continue;
    seen.add(qboId);
    const totalCents = toCents(r.TotalAmt), balanceCents = toCents(r.Balance);
    if (totalCents === null || balanceCents === null) return null;
    const itemQboIds = itemsOf(r.Line);
    if (itemQboIds === null) return null;
    const invoice: StoredInvoice = {
      qboId, number: text(r.DocNumber, 50), customerQboId: customer, forName: forNames.get(customer) ?? null, date: day(r.TxnDate), dueDate: day(r.DueDate),
      totalCents, balanceCents: Math.max(balanceCents, 0), currency: currencyOf((r.CurrencyRef as { value?: unknown } | null | undefined)?.value),
      payLink: balanceCents > 0 && !unchecked.some((n) => typeof r.PrivateNote === "string" && r.PrivateNote.includes(n)) ? safePayLink(r.InvoiceLink) : null, itemQboIds, title: titleOf(r, stock),
    };
    if (balanceCents > 0) open.push(invoice);
    else if (totalCents > 0 && invoice.date !== null && invoice.date >= since) paid.push(invoice);
  }
  open.sort((a, b) => byDay(a.dueDate, b.dueDate) || byDay(a.date, b.date) || byNumber(a.qboId, b.qboId));
  paid.sort((a, b) => byDay(b.date, a.date) || byNumber(b.qboId, a.qboId));
  const currencies = new Set(open.map((i) => i.currency));
  return {
    invoices: [...open, ...paid.slice(0, PAID_KEPT)],
    totalCents: open.reduce((sum, i) => sum + i.balanceCents, 0),
    currency: currencies.size > 1 ? null : open[0]?.currency ?? paid[0]?.currency ?? "USD",
  };
}
