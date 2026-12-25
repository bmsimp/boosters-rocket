// Staff only: Check who to bill (the billing spec, section 4): every invoice of everyone a payment is asked of, read from
// QuickBooks then, several customers a request, and who already has one that counts. It judges QuickBooks' own answer,
// never the stored figures, which leave out an invoice paid over 12 months ago. If any part of the read fails, nothing
// is kept and nobody can be billed from it. No lock and no transaction is held while QuickBooks is asked.
import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboBill, qboBillCheck, qboItem, requirement, type BillFound } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { formatMoney } from "@/lib/cents";
import { isCalendarDate } from "@/lib/seasons/progress";
import { typedCents } from "@/lib/seasons/setup";
import { rosterTagOf } from "@/lib/seasons/roster-lock";
import { clubToday } from "@/lib/settings/club";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import { ROSTER_LOCK, shapeHolds } from "@/plugins/quickbooks/books/shape";
import { markBuyoutMoneyStale, writable } from "@/plugins/quickbooks/buyouts/writes";
import { BILL_MAX_CENTS, qboInvoices } from "@/plugins/quickbooks/connection/client";
import { QboError } from "@/plugins/quickbooks/connection/endpoints";
import { chooseItem } from "@/plugins/quickbooks/money/items";
import { BILL_CODES, billNote, foundOf, rawInvoiceOf, stopping, type RawInvoice } from "./rules";
import { customersOf, everyoneAsked, type Asked } from "./who";
import { anotherLive, invoiceColumns, invoiceFacts, totalCode } from "./writes";

export type BillOp = { actor: Actor; staffUserId: string; ip: string | null; permission: string };
export type Refused = { ok: false; errors: string[] };
export const refuse = (...errors: string[]): Refused => ({ ok: false, errors });
export type Check = typeof qboBillCheck.$inferSelect;

/** What staff are told when a check or a press can't go on. */
export const BILL_COPY = {
  notFromPage: "That didn't go through. Reload the page and try again.",
  noProduct: "Choose the QuickBooks product this payment is billed as first, on its settings page.",
  gone: "That product isn't in the list read from QuickBooks. Read the list again on the payment's settings page, and choose from it.",
  inactive: "That product is inactive in QuickBooks. Make it active there, or choose another on the payment's settings page.",
  taxable: "QuickBooks charges sales tax on that product, so invoices would come to more than the amount here. Turn off its sales tax in QuickBooks, or choose another product.",
  amount: "Enter an amount, such as 150.00.",
  tooMuch: `One bill can be at most ${formatMoney(BILL_MAX_CENTS)}. Check the amount.`,
  dueOn: "Enter the due date as a day on the calendar.",
  duePast: "That due date has passed. Choose today or a later day.",
  countFrom: "Enter the day to count invoices from.",
  countFromSet: "This payment has no day to count invoices from yet. Someone who can change the season sets it.",
  countFromLater: "Count invoices from today or an earlier day, so the invoices made here count.",
  notConnected: "QuickBooks isn't ready just now, so nobody can be billed. See QuickBooks under Settings.",
  unread: "QuickBooks couldn't be read just now, so nobody can be billed yet. Try again in a few minutes.",
  nobody: "This payment is asked of nobody right now.",
} as const;

/** Customers named in one read: several to a request, as Intuit meters each one (the billing spec, section 5). */
const PER_REQUEST = 40;
const READ_TIMEOUT_MS = 15_000;

/** The payment as billing goes by it: a payment with a product that is in the list, active and not taxed. */
export async function billable(r: typeof requirement.$inferSelect, realmId: string, tx?: Tx): Promise<{ ok: true; itemQboId: string } | Refused> {
  if (r.kind !== "payment") return refuse(BILL_COPY.notFromPage);
  if (r.itemQboId === null) return refuse(BILL_COPY.noProduct);
  const [item] = await (tx ?? db).select().from(qboItem).where(and(eq(qboItem.qboId, r.itemQboId), eq(qboItem.realmId, realmId)));
  if (!item) return refuse(BILL_COPY.gone);
  if (!item.active) return refuse(BILL_COPY.inactive);
  return item.taxable === true ? refuse(BILL_COPY.taxable) : { ok: true, itemQboId: r.itemQboId };
}

/** Every invoice of these customers, whole or not at all: null when any request failed or any invoice couldn't be read. */
async function readInvoices(customerIds: readonly string[], realmId: string): Promise<RawInvoice[] | null> {
  const out: RawInvoice[] = [], asked = new Set(customerIds);
  try {
    for (let i = 0; i < customerIds.length; i += PER_REQUEST) {
      const raw = await qboInvoices(customerIds.slice(i, i + PER_REQUEST), { reason: "staff", realmId, retry: true, failFast: true, timeoutMs: READ_TIMEOUT_MS, signal: AbortSignal.timeout(READ_TIMEOUT_MS * 3) });
      for (const r of raw) {
        const inv = rawInvoiceOf(r);
        if (inv === null || !asked.has(inv.customerQboId)) return null;
        out.push(inv);
      }
    }
  } catch (e) {
    if (e instanceof QboError) return null;
    throw e;
  }
  return out;
}

/** What QuickBooks holds for one of them. A student's payment is judged by their own customer's invoices, and then by the family's, which staff look at. */
function foundFor(a: Asked, byCustomer: ReadonlyMap<string, RawInvoice[]>, p: Parameters<typeof stopping>[1]): BillFound {
  const on = (ids: readonly string[]) => stopping(ids.flatMap((id) => byCustomer.get(id) ?? []), p);
  const own = on(a.studentId === null ? a.familyCustomers : [a.customerQboId!]);
  if (own.length) return foundOf("invoiced", own);
  const family = a.studentId === null ? [] : on(a.familyCustomers.slice(0, 1));
  return family.length ? foundOf("on_family", family) : { as: "none" };
}

/**
 * The payment's bills brought in line with what was just read: one made whose invoice is voided or gone in QuickBooks
 * ends, so its family can be billed again; one refused or given up whose invoice turns out to be there (its note says
 * so) is made after all, before anyone is billed twice. A bill changed since the read began is left to the next one.
 */
async function settle(tx: Tx, requirementId: string, realmId: string, read: { customers: ReadonlySet<string>; invoices: readonly RawInvoice[]; began: Date }, o: BillOp): Promise<void> {
  const bills = await tx.select().from(qboBill).where(and(eq(qboBill.requirementId, requirementId), eq(qboBill.realmId, realmId), inArray(qboBill.state, ["made", "refused"]), lt(qboBill.updatedAt, read.began)))
    .orderBy(qboBill.createdAt, qboBill.id).for("update");
  const changed: typeof bills = [];
  for (const b of bills) {
    if (!read.customers.has(b.customerQboId)) continue;
    const inv = read.invoices.find((i) => i.qboId === b.invoiceQboId) ?? read.invoices.find((i) => i.totalCents > 0 && i.note.includes(billNote(b.id)));
    if (b.state === "made") {
      if (inv && inv.totalCents > 0) continue;
      const code = inv ? BILL_CODES.voidedThere : BILL_CODES.goneThere;
      await tx.update(qboBill).set({ state: "voided", lastCode: code, updatedAt: new Date() }).where(eq(qboBill.id, b.id));
      await writeAudit({ actor: o.actor, action: "bill.voided", permission: o.permission, ip: o.ip, targetType: "qbo_bill", targetId: b.id,
        before: { state: "made", invoiceQboId: b.invoiceQboId, number: b.invoiceNumber, amountCents: b.amountCents }, after: { state: "voided", code } }, tx);
      changed.push(b);
    } else if (inv && inv.totalCents > 0 && !(await anotherLive(tx, b))) {
      await tx.update(qboBill).set({ state: "made", lastCode: totalCode(b, inv), ...invoiceColumns(inv), updatedAt: new Date() }).where(eq(qboBill.id, b.id));
      await writeAudit({ actor: o.actor, action: "bill.made", permission: o.permission, ip: o.ip, targetType: "qbo_bill", targetId: b.id,
        before: { state: "refused", code: b.lastCode }, after: { state: "made", ...invoiceFacts(inv), amountCents: b.amountCents, how: "found" } }, tx);
      changed.push(b);
    }
  }
  // In one order whatever the payment, so two checks at once can't each hold a family's figures the other waits for.
  for (const b of changed.sort((x, y) => (String(x.familyId) < String(y.familyId) ? -1 : 1))) await markBuyoutMoneyStale(tx, b);
}

/** The read and what is kept of it, for a payment and terms already checked. */
export async function readAndKeep(r: typeof requirement.$inferSelect, terms: { realmId: string; itemQboId: string; amountCents: number; dueOn: string; countFrom: string }, o: BillOp): Promise<{ ok: true; check: Check } | Refused> {
  const everyone = await everyoneAsked(r), began = new Date();
  const linked = everyone.filter((a) => a.customerQboId !== null);
  // Those billed for it before are read too, asked still or not: one whose invoice was voided since can only end here.
  const billed = await db.selectDistinct({ customer: qboBill.customerQboId }).from(qboBill).where(and(eq(qboBill.requirementId, r.id), eq(qboBill.realmId, terms.realmId), inArray(qboBill.state, ["made", "refused"])));
  if (everyone.length === 0 && billed.length === 0) return refuse(BILL_COPY.nobody);
  const customers = [...new Set([...linked.flatMap(customersOf), ...billed.map((b) => b.customer)])];
  const invoices = customers.length ? await readInvoices(customers, terms.realmId) : [];
  if (invoices === null) {
    // An older check says nothing of now: with this read failed, nobody is billed from either.
    await db.delete(qboBillCheck).where(and(eq(qboBillCheck.staffUserId, o.staffUserId), eq(qboBillCheck.requirementId, r.id)));
    return refuse(BILL_COPY.unread);
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${ROSTER_LOCK})`);
    if ((await getRosterSource(tx)) !== terms.realmId) return refuse(BILL_COPY.notConnected);
    const [now] = await tx.select().from(requirement).where(eq(requirement.id, r.id)).for("update");
    if (!now || now.itemQboId !== terms.itemQboId || now.countInvoicesFrom !== terms.countFrom) return refuse(CHANGED);
    await settle(tx, r.id, terms.realmId, { customers: new Set(customers), invoices, began }, o);
    if (everyone.length === 0) return refuse(BILL_COPY.nobody);
    // This company's alone: an earlier company's invoice numbers are other invoices here.
    const bills = await tx.select({ id: qboBill.id, invoiceQboId: qboBill.invoiceQboId }).from(qboBill).where(and(eq(qboBill.requirementId, r.id), eq(qboBill.realmId, terms.realmId)));
    const p = { itemQboId: terms.itemQboId, countFrom: terms.countFrom, ours: { ids: new Set(bills.flatMap((b) => (b.invoiceQboId ? [b.invoiceQboId] : []))), billIds: bills.map((b) => b.id) } };
    const byCustomer = new Map<string, RawInvoice[]>();
    for (const i of invoices) byCustomer.set(i.customerQboId, [...(byCustomer.get(i.customerQboId) ?? []), i]);
    const values = { id: randomUUID(), ...terms, paymentDueOn: now.dueOn, readAt: began, found: Object.fromEntries(linked.map((a) => [a.id, { ...foundFor(a, byCustomer, p), read: customersOf(a) }])), createdAt: new Date() };
    const [check] = await tx.insert(qboBillCheck).values({ staffUserId: o.staffUserId, requirementId: r.id, ...values })
      .onConflictDoUpdate({ target: [qboBillCheck.staffUserId, qboBillCheck.requirementId], set: values }).returning();
    return { ok: true as const, check: check! };
  });
}
/** Said when what a check was made from has changed since: nothing is billed from it. */
export const CHANGED = "The payment's product, due date or day to count from has changed since you checked, so nothing was billed. Check who to bill again.";

/**
 * Check who to bill: what staff typed is checked first, then a new Count invoices from is saved on the payment (only for
 * someone who may change the season: `maySetCountFrom`), then QuickBooks is read. Nothing is billed.
 */
export async function checkWho(requirementId: string, ask: { amount: string; dueOn: string; countFrom: string | null }, o: BillOp & { maySetCountFrom: boolean }): Promise<{ ok: true } | Refused> {
  const amountCents = typedCents(ask.amount), today = await clubToday();
  if (amountCents === null) return refuse(BILL_COPY.amount);
  if (amountCents > BILL_MAX_CENTS) return refuse(BILL_COPY.tooMuch);
  if (!isCalendarDate(ask.dueOn)) return refuse(BILL_COPY.dueOn);
  if (ask.dueOn < today) return refuse(BILL_COPY.duePast);
  const realmId = await getRosterSource();
  if (realmId === null || !(await shapeHolds()) || !(await db.transaction((tx) => writable(tx, realmId)))) return refuse(BILL_COPY.notConnected);
  const [r] = await db.select().from(requirement).where(eq(requirement.id, requirementId));
  if (!r) return refuse(BILL_COPY.notFromPage);
  const product = await billable(r, realmId);
  if (!product.ok) return product;
  // Without the permission what the browser sent is passed over: the payment's own day stands.
  const countFrom = o.maySetCountFrom ? ask.countFrom : r.countInvoicesFrom;
  if (countFrom === null || !isCalendarDate(countFrom)) return refuse(o.maySetCountFrom ? BILL_COPY.countFrom : BILL_COPY.countFromSet);
  if (countFrom > today) return refuse(BILL_COPY.countFromLater);
  if (countFrom !== r.countInvoicesFrom) {
    const saved = await chooseItem(r.id, rosterTagOf(realmId), { countFrom }, { actor: o.actor, ip: o.ip, permission: "Season.Steps.ReadWrite" });
    if (!saved.ok) return saved;
  }
  const kept = await readAndKeep(r, { realmId, itemQboId: product.itemQboId, amountCents, dueOn: ask.dueOn, countFrom }, o);
  return kept.ok ? { ok: true } : kept;
}
