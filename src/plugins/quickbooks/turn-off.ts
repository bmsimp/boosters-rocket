// QuickBooks' part in being turned off (stage 5's slice P9, docs/superpowers/specs/2026-11-28-accounting-plugin-design.md,
// section 5): what is half done, what the books last showed as paid, and its disconnect. Staff only: it reads every
// family's figures and the whole queue (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts). The core's
// turn-off (src/lib/settings/turn-off.ts) reaches it through the manifest's `on`.
import "server-only";
import { and, count, eq, inArray } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { buyout, qboBill, requirement, storeOrder, writeQueue } from "@/lib/db/schema";
import type { RequirementFields } from "@/lib/seasons/progress";
import type { PaidAsRead, TurnOff, TurnOffBlocker } from "@/plugins/types";
import { getSwitchRecord, ofRosterCompany } from "@/plugins/quickbooks/books/source";
import { HALF_DONE_BILLS } from "@/plugins/quickbooks/bills/rules";
import { madeInvoices } from "@/plugins/quickbooks/bills/made-invoices";
import { figuresBySubject } from "@/plugins/quickbooks/money/payment-standings";
import { countingInvoices, invoicesFor, paymentStanding } from "@/plugins/quickbooks/money/payment-rule";
import { DISCONNECT_ACK_NEEDED, DISCONNECT_PAGE_STALE, forgetForTurnOff, revokeAfterTurnOff } from "@/plugins/quickbooks/connection/connection";

const RECONCILIATION = { href: "/staff/reconciliation", label: "Open Reconciliation" };
const SETUP = { href: "/staff/settings/quickbooks/setup", label: "Open QuickBooks setup" };
const changes = (n: number) => (n === 1 ? "1 change is" : `${n} changes are`);
const buyouts = (n: number) => (n === 1 ? "1 volunteer buy-out is" : `${n} volunteer buy-outs are`);
const bills = (n: number) => (n === 1 ? "1 bill is" : `${n} bills are`);
const them = (n: number) => (n === 1 ? "it" : "them");
const storeOrders = (n: number) => (n === 1 ? "1 store order is" : `${n} store orders are`);

/**
 * What is half done (section 5, "Decide before"): changes waiting to be sent to QuickBooks or stuck on the way (the
 * roster company's: an item a change of company left open is the worker's to give up, and holds nothing), a buy-out
 * being invoiced or cancelled, or waiting for the club, a bill being made or stuck, and a change of company under way (an Admin's ask not yet
 * expired, or a switch stored and not yet cleared). Each in words, with where to settle it. A change QuickBooks refused
 * blocks nothing: the portal keeps its value.
 */
export async function canTurnOff(tx?: Tx): Promise<TurnOffBlocker[]> {
  const q = tx ?? db;
  const [[writes], [halfBuyouts], [halfBills], [storeWaiting], switching] = await Promise.all([
    q.select({ n: count() }).from(writeQueue).where(and(inArray(writeQueue.state, ["waiting", "stuck"]), ofRosterCompany)),
    q.select({ n: count() }).from(buyout).where(inArray(buyout.state, ["being_invoiced", "being_voided", "stuck"])),
    q.select({ n: count() }).from(qboBill).where(inArray(qboBill.state, [...HALF_DONE_BILLS])),
    // A store order waiting for its QuickBooks invoice to be paid (the store spec, slice P3): with QuickBooks off nothing reads it again.
    q.select({ n: count() }).from(storeOrder).where(and(eq(storeOrder.payPlugin, "quickbooks"), eq(storeOrder.state, "waiting"))),
    getSwitchRecord(tx),
  ]);
  const out: TurnOffBlocker[] = [];
  const w = writes?.n ?? 0, b = halfBuyouts?.n ?? 0;
  if (w > 0) out.push({ key: "writes", words: `${changes(w)} still being sent to QuickBooks. Wait for ${them(w)}, or give ${them(w)} up on Reconciliation, then try again.`, fix: RECONCILIATION });
  const s = storeWaiting?.n ?? 0;
  if (s > 0) out.push({ key: "store", words: `${storeOrders(s)} waiting to be paid through QuickBooks. Wait until ${s === 1 ? "it's" : "they're"} paid, or for ${s === 1 ? "it" : "them"} to be cancelled after 7 days unpaid, then try again.`, fix: { href: "/staff/store/orders", label: "Open Store orders" } });
  if (b > 0) out.push({ key: "buyouts", words: `${buyouts(b)} still being invoiced or cancelled in QuickBooks. Wait for ${them(b)}, or settle ${them(b)} on Reconciliation, then try again.`, fix: RECONCILIATION });
  const m = halfBills?.n ?? 0;
  if (m > 0) out.push({ key: "bills", words: `${bills(m)} still being made in QuickBooks. Wait for ${them(m)}, or give ${them(m)} up on Reconciliation, then try again.`, fix: RECONCILIATION });
  const underWay = switching !== null && ("stored" in switching || new Date(switching.asked.expiresAt).getTime() > Date.now());
  if (underWay) out.push({ key: "switch", words: "A change to a different QuickBooks company is under way. Finish connecting it in QuickBooks setup, then try again.", fix: SETUP });
  return out;
}

/**
 * Each payment the books showed as paid, as last read (section 5's carry-over): for each of these payment requirements
 * with a product chosen, every family or student record whose figures may be shown and whose invoices carrying the
 * product are all paid (paymentStanding(), the rule the season reads), with the amount those invoices came to when they
 * bill that product alone, in one currency (null otherwise), and when the figures were read. Nothing is asked of QuickBooks.
 */
export async function paidAsLastRead(requirements: readonly RequirementFields[]): Promise<PaidAsRead[]> {
  const payments = requirements.filter((r) => r.kind === "payment");
  if (payments.length === 0) return [];
  const [items, subjects, made] = await Promise.all([
    db.select({ id: requirement.id, itemQboId: requirement.itemQboId, countFrom: requirement.countInvoicesFrom }).from(requirement).where(inArray(requirement.id, payments.map((r) => r.id))),
    figuresBySubject(null),
    madeInvoices(payments.map((r) => r.id), null),
  ]);
  const paidBy = new Map(items.map((r) => [r.id, r]));
  const out: PaidAsRead[] = [];
  for (const r of payments) {
    const { itemQboId: item, countFrom } = paidBy.get(r.id) ?? { itemQboId: null, countFrom: null };
    if (item === null) continue;
    for (const s of subjects) {
      if (s.whose.appliesTo !== r.appliesTo) continue;
      const theirs = invoicesFor(s.whose, s.invoices);
      if (!paymentStanding(item, theirs, { countFrom, made: made.get(r.id) }).met) continue;
      // The amount only when it is the product's alone: invoices that bill nothing else, in one currency. The figures
      // keep no line amounts, so an invoice that bills other things too gives no amount.
      const carrying = countingInvoices(item, countFrom, theirs, made.get(r.id));
      const alone = carrying.every((i) => i.itemQboIds?.length === 1) && new Set(carrying.map((i) => i.currency)).size === 1;
      out.push({ requirementId: r.id, subjectId: s.subjectId, cents: alone ? carrying.reduce((sum, i) => sum + i.totalCents, 0) : null, readAt: s.readAt });
    }
  }
  return out;
}

/** QuickBooks' disconnect, in the core's turn-off transaction (forgetForTurnOff()), with its revoke left for after the commit. */
export const turnOff: TurnOff["turnOff"] = async (tx, ask, o) => {
  const r = await forgetForTurnOff(tx, { ...o, acknowledged: ask.acknowledged, drawnFor: ask.drawnFor });
  if (!r.ok) return { ok: false, errors: [r.reason === "stale_page" ? DISCONNECT_PAGE_STALE : DISCONNECT_ACK_NEEDED] };
  const grant = r.grant;
  return { ok: true, company: r.company, after: async () => { if (grant) await revokeAfterTurnOff(grant, o); } };
};
