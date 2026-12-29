// QuickBooks' checkout for the club's store in QuickBooks (docs/superpowers/specs/2026-11-29-store-plugin-design.md,
// slice P3, and since section 9's slice Q1 the store's items are QuickBooks' own): each order the core makes from a
// family's bag becomes one invoice on that family's own linked customer, a line per order line, each the QuickBooks item
// its size sells (the size's own, for a size grouped from one, or its item's), with the ordering guardian's sign-in address as the
// bill-to, which gives it its Pay online link. The invoice and its void go on the write queue first, as a buy-out's do
// (../buyouts/writes.ts), and are tried once at once, then by the worker's queue job (../writes/queue.ts), through
// sendStoreWrite(). It is the only module that may name the client's store invoice create, and the only one beside the
// buy-outs' that may name its void (tests/unit/quickbooks-writes.test.ts).
//
// Privacy: nothing here takes a family from a page. The order is the one the core made from the session family's own
// bag (`store_order.family_id`), looked up by the order's id the core hands over; the customer billed is that family's
// own link, read again under the roster lock; the bill-to address is the sign-in address of the guardian who placed it.
// Amounts leave the portal only in the invoice's lines. QuickBooks' text is kept as text. It imports no staff-only
// module: the parent's checkout and Check again reach it (tests/integration/page-guards.test.ts scans this file).
//
// An order with a discount code (issue #467) sends one more line, what the code took off; one that ships (issue #469),
// shipping's own line and its address. Either is held to its total (./total.ts, the one check): an invoice that comes to
// anything else before tax is never the family's to pay from here, and is voided unless something was paid on it.
import "server-only";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { familyMoney, parent, qboCustomer, qboItem, qboStoreInvoice, qboStoreItem, storeItem, storeOption, storeOrder, storeOrderLine, writeQueue,
  type StoreInvoiceState, type StoreInvoiceWrite, type QueuedWrite } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import type { AppFamilyId } from "@/lib/families/ids";
import { activeFamilyOf } from "@/lib/families/session-family";
import { isUuid } from "@/lib/seasons/ids";
import { toCents } from "@/lib/cents";
import { pluginOn } from "@/plugins/index";
import type { StoreCheckoutAnswer, StoreCheckoutOrder, StoreOrderStanding } from "@/plugins/types";
import { INVOICE_WRITES, isQboId, qboCreateStoreInvoice, qboInvoices, qboVoidInvoice, WORKER_ACTOR, type StoreShipTo } from "@/plugins/quickbooks/connection/client";
import { requestIdOf } from "@/plugins/quickbooks/connection/request-id";
import { errorNeedsAdmin, QboError } from "@/plugins/quickbooks/connection/endpoints";
import { getConnection } from "@/plugins/quickbooks/connection/connection";
import { afterFailedTry, classify } from "@/plugins/quickbooks/writes/write-rules";
import { ROSTER_LOCK, shapeHolds } from "@/plugins/quickbooks/books/shape";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import { customerOfFamily } from "@/plugins/quickbooks/links/links";
import { sendsShipTo, shippingItem, shipToOf } from "./shipping";
import { askedVoidOfWrongTotal, billsTheOrder, isHeld, taxIn } from "./total";

const SEND_TIMEOUT_MS = 10_000;
const READ_TIMEOUT_MS = 8_000;
/** How long the try made at once holds a new item before the worker may take it: longer than one try takes. */
const LEASE_MS = 5 * 60_000;
/** How long an order waits for its invoice to be paid before it is voided and its stock given back (the spec, section 1). */
export const STORE_INVOICE_WAITING_MS = 7 * 86_400_000;
/** The most characters of one invoice line's words. */
const LINE_WORDS_MAX = 400;

/** What a family reads when its order can't be invoiced. Calm, and the same whatever the cause: never that QuickBooks is down. */
export const STORE_INVOICE_COPY = {
  cantNow: "Paying online isn't available for this order just now.",
  refused: "The club's invoice couldn't be made.",
} as const;

type Item = typeof writeQueue.$inferSelect;
type Row = typeof qboStoreInvoice.$inferSelect;
/** How one try of a queued store invoice write ended. `kept`: a void the portal would not send. */
export type StoreStep = "done" | "waiting" | "stuck" | "refused" | "kept";

export const isStoreWrite = (w: QueuedWrite): w is StoreInvoiceWrite => w.op === "store_invoice_create" || w.op === "store_invoice_void";

/** An invoice as the portal reads one back: its id, version, customer, amounts in cents (`taxCents`: the sales tax in its total, null when it can't be read), private note and Pay online link. */
type Invoice = { qboId: string; syncToken: string | null; customerQboId: string | null; totalCents: number; taxCents: number | null; balanceCents: number; note: string; link: string | null };
function invoiceOf(raw: Record<string, unknown>): Invoice | null {
  const qboId = typeof raw.Id === "string" && isQboId(raw.Id) ? raw.Id : null;
  const syncToken = typeof raw.SyncToken === "string" && /^\d{1,20}$/.test(raw.SyncToken) ? raw.SyncToken : null;
  const totalCents = toCents(raw.TotalAmt), balanceCents = toCents(raw.Balance);
  if (qboId === null || totalCents === null || balanceCents === null) return null;
  const customer = (raw.CustomerRef as { value?: unknown } | null | undefined)?.value;
  return { qboId, syncToken, customerQboId: typeof customer === "string" ? customer : null, totalCents, taxCents: taxIn(raw.TxnTaxDetail), balanceCents,
    note: typeof raw.PrivateNote === "string" ? raw.PrivateNote : "", link: payLinkOf(raw.InvoiceLink) };
}
/** Only an https address is ever kept as a Pay online link, and sent to a browser: never a script, a data address or plain http. */
export function payLinkOf(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 2000) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.username === "" && u.password === "" ? u.toString() : null;
  } catch {
    return null;
  }
}
/** Whether an invoice is this order's: its private note carries the order's id (INVOICE_WRITES.storeCreate). */
const carries = (i: Invoice, orderId: string) => i.note.includes(`${INVOICE_WRITES.storeNotePrefix}${orderId}`);

/** Some customers' invoices, read strictly through the existing reader. A family waiting on a page never waits for the connection row. */
async function invoicesOf(customerQboIds: string[], realmId: string, mayWait: boolean): Promise<Invoice[]> {
  const raw = await qboInvoices(customerQboIds, { reason: "store_orders", realmId, retry: true, timeoutMs: READ_TIMEOUT_MS, signal: AbortSignal.timeout(READ_TIMEOUT_MS * 2), ...(mayWait ? {} : { failFast: true }) });
  return raw.map(invoiceOf).filter((i): i is Invoice => i !== null);
}

/**
 * How an invoice write is sent: with Intuit's request ID made from the item's key (`write_queue.request_key`) and exactly
 * what is sent (src/plugins/quickbooks/connection/request-id.ts), so a try of the same request carries the same ID.
 */
const sendOptions = (item: { realmId: string; requestKey: string }, mayWait: boolean, write: string, args: unknown) =>
  ({ realmId: item.realmId, reason: "store_orders" as const, mayWait, timeoutMs: SEND_TIMEOUT_MS, signal: AbortSignal.timeout(SEND_TIMEOUT_MS * 1.5), requestId: requestIdOf(item.requestKey, write, args) });
const short = (code: string) => code.slice(0, 40);
const SYSTEM: Actor = { door: "system", id: null, label: "store" };

/** The family's stored figures are behind QuickBooks now: its Payments page reads QuickBooks again (the invoice is on it). */
async function markMoneyStale(tx: Tx, familyId: AppFamilyId): Promise<void> {
  await tx.update(familyMoney).set({ staleAt: new Date(), updatedAt: new Date() }).where(eq(familyMoney.familyId, familyId));
}

/** Can a write go now: QuickBooks connected, not waiting for an Admin, and to the company the roster cache came from. */
async function writableCompany(tx?: Tx): Promise<string | null> {
  const [c, source] = await Promise.all([getConnection(tx), getRosterSource(tx)]);
  return c?.realmId && c.refreshTokenCiphertext && !errorNeedsAdmin(c.lastError) && source === c.realmId ? source : null;
}

/** The family's own linked customer, active in the roster cache, or null. */
async function familyCustomer(tx: Tx | undefined, familyId: AppFamilyId): Promise<string | null> {
  const id = await customerOfFamily(familyId, tx);
  if (id === null || !isQboId(id)) return null;
  const [c] = await (tx ?? db).select({ qboId: qboCustomer.qboId }).from(qboCustomer).where(and(eq(qboCustomer.qboId, id), eq(qboCustomer.active, true)));
  return c ? c.qboId : null;
}

/** The kinds of QuickBooks item a store line may be (src/plugins/quickbooks/store/catalog.ts sells only these). */
const SOLD = ["Service", "NonInventory", "Inventory"];
/** What a group's source id starts with (src/lib/store/sync.ts, GROUP_PREFIX): a store item made of several QuickBooks items. */
const GROUP = "group-";

/**
 * The QuickBooks item a size sells: its own id (the source's one size, or a size grouped from an item), else its item's
 * (sizes kept in the portal). A portal item's is the product chosen for it (`linked`, slice P3): the portal's store
 * until it moves into QuickBooks, and after that an order placed just before on an item that stayed.
 */
type SoldAs = { optionSourceId: string | null; itemSourceId: string | null; source: string; linked: string | null };
const itemOfSize = (o: SoldAs): string | null => {
  if (o.source === "portal") return o.linked !== null && isQboId(o.linked) ? o.linked : null;
  if (o.source !== "quickbooks") return null;
  const id = o.optionSourceId ?? (o.itemSourceId?.startsWith(GROUP) ? null : o.itemSourceId);
  return id !== null && isQboId(id) ? id : null;
};

/** Whether every one of these sizes sells an item active in the list last read from the roster's company, of a kind the store sells when the item is QuickBooks' own. */
async function allSold(tx: Tx | undefined, sizes: readonly SoldAs[], realmId: string): Promise<boolean> {
  const ids = [...new Set(sizes.flatMap((s) => itemOfSize(s) ?? []))];
  if (ids.length === 0) return false;
  const active = new Map((await (tx ?? db).select({ qboId: qboItem.qboId, type: qboItem.type }).from(qboItem)
    .where(and(inArray(qboItem.qboId, ids), eq(qboItem.realmId, realmId), eq(qboItem.active, true)))).map((r) => [r.qboId, r.type]));
  return sizes.every((s) => {
    const id = itemOfSize(s);
    return id !== null && active.has(id) && (s.source === "portal" || SOLD.includes(active.get(id) ?? ""));
  });
}

/**
 * Whether this family can pay online for these items (the slot `store.checkout`'s `offers`): QuickBooks on and
 * writable, the membership shape set, the family linked to an active customer, and every size of every item a
 * QuickBooks item still active and sold there. Otherwise the family pays at the booster table (the spec, section 4: a
 * family with no link gets no QuickBooks checkout; an item from before the store moved into QuickBooks has none).
 */
export async function storeOffers(ask: { familyId: AppFamilyId; itemIds: readonly string[] }, tx?: Tx): Promise<boolean> {
  if (!(await pluginOn("quickbooks", tx)) || !(await shapeHolds(tx))) return false;
  const realmId = await writableCompany(tx);
  if (realmId === null || (await familyCustomer(tx, ask.familyId)) === null) return false;
  const ids = [...new Set(ask.itemIds)];
  if (ids.length === 0) return false;
  const sizes = await (tx ?? db).select({ itemId: storeItem.id, source: storeItem.source, itemSourceId: storeItem.sourceId, optionSourceId: storeOption.sourceId, linked: qboStoreItem.itemQboId })
    .from(storeItem).leftJoin(storeOption, and(eq(storeOption.itemId, storeItem.id), isNull(storeOption.goneAt)))
    .leftJoin(qboStoreItem, and(eq(qboStoreItem.itemId, storeItem.id), eq(qboStoreItem.realmId, realmId))).where(inArray(storeItem.id, ids));
  if (new Set(sizes.map((r) => r.itemId)).size !== ids.length) return false;
  return allSold(tx, sizes, realmId);
}

/**
 * The first statements of every transaction that finishes a try, in the buy-outs' lock order: the roster lock shared
 * (a change of company holds it alone), waiting at most `wait`, then the item FOR UPDATE, then the invoice's row.
 * Whether the item is still waiting: one given up meanwhile stays given up, whatever QuickBooks answered.
 */
async function lockForFinish(tx: Tx, item: Item, wait: "10s" | "4min" = "10s"): Promise<boolean> {
  await tx.execute(wait === "10s" ? sql`set local lock_timeout = '10s'` : sql`set local lock_timeout = '4min'`);
  await tx.execute(sql`select pg_advisory_xact_lock_shared(${ROSTER_LOCK})`);
  await tx.execute(sql`set local lock_timeout to default`);
  const [now] = await tx.select({ state: writeQueue.state }).from(writeQueue).where(eq(writeQueue.id, item.id)).for("update");
  return now?.state === "waiting";
}

/** The queue item finished: done, with what QuickBooks made or changed. Only while it is still waiting. */
async function itemDone(tx: Tx, item: Item, how: "sent" | "found", resultQboId: string | null, actor: Actor): Promise<void> {
  const [still] = await tx.update(writeQueue).set({ state: "done", lastIntuitTid: null, resultQboId, tries: item.tries + 1, lastTriedAt: new Date(), nextTryAt: null, finishedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(writeQueue.id, item.id), eq(writeQueue.state, "waiting"))).returning({ id: writeQueue.id });
  if (!still) return;
  await writeAudit({ actor, action: "roster.write.done", targetType: "write_queue", targetId: item.id,
    before: { state: item.state, tries: item.tries }, after: { state: "done", how, tries: item.tries + 1, op: item.request.op, ...(resultQboId ? { resultQboId } : {}) } }, tx);
}
/** The queue item closed without being sent again, with its audit row. Only while it is still waiting. */
async function itemClosed(tx: Tx, item: Item, code: string, actor: Actor): Promise<void> {
  const [closed] = await tx.update(writeQueue).set({ state: "given_up", lastCode: short(code), tries: item.tries + 1, lastTriedAt: new Date(), nextTryAt: null, finishedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(writeQueue.id, item.id), eq(writeQueue.state, "waiting"))).returning({ id: writeQueue.id });
  if (closed) await writeAudit({ actor, action: "roster.write.refused", targetType: "write_queue", targetId: item.id,
    before: { state: item.state, tries: item.tries }, after: { state: "given_up", code: short(code), op: item.request.op } }, tx);
}

/**
 * Whether a code is QuickBooks' own answer, and not a refusal the portal made before sending anything (not connected,
 * waiting for an Admin, another company connected), which may go through once the connection is mended.
 */
const answerFromQuickBooks = (code: string) => !["other_company", "not_connected", "needs_admin"].includes(classify(code).kind);

/**
 * A try that may go through later: the item waits for its next try, or is stuck once it is old or tried often, and so
 * is its invoice's row, for staff to look at on Reconciliation. An item given up meanwhile stays given up.
 */
async function tryFailed(item: Item, r: Row, code: string, sent: boolean, now: Date, actor: Actor, tid: string | null = null): Promise<StoreStep> {
  const next = afterFailedTry(item.tries + 1, item.createdAt, now);
  const went = await db.transaction(async (tx) => {
    if (!(await lockForFinish(tx, item))) return false;
    const [still] = await tx.update(writeQueue).set({ state: next.state, lastCode: short(code), lastIntuitTid: tid, sent, tries: item.tries + 1, lastTriedAt: now,
      nextTryAt: next.state === "waiting" ? next.nextTryAt : null, updatedAt: new Date() }).where(and(eq(writeQueue.id, item.id), eq(writeQueue.state, "waiting"))).returning({ id: writeQueue.id });
    if (!still) return false;
    await writeAudit({ actor, action: next.state === "stuck" ? "roster.write.stuck" : "roster.write.retry", targetType: "write_queue", targetId: item.id,
      before: { state: item.state, tries: item.tries, code: item.lastCode }, after: { state: next.state, tries: item.tries + 1, code: short(code), sent, op: item.request.op } }, tx);
    const [marked] = await tx.update(qboStoreInvoice).set({ lastCode: short(code), ...(next.state === "stuck" ? { state: "stuck" as const } : {}), updatedAt: new Date() })
      .where(and(eq(qboStoreInvoice.orderId, r.orderId), inArray(qboStoreInvoice.state, ["being_invoiced", "being_voided", "stuck"]))).returning({ id: qboStoreInvoice.orderId });
    if (marked && next.state === "stuck") {
      await writeAudit({ actor, action: "quickbooks.store_invoice.stuck", targetType: "store_order", targetId: r.orderId, before: { state: r.state }, after: { state: "stuck", code: short(code), queueId: item.id } }, tx);
    }
    return true;
  });
  return went ? next.state : "stuck";
}

/** What an order held to its total (./total.ts) must still be for its invoice to stand, or null for one taken as QuickBooks made it. */
type Held = { totalCents: number; closed: boolean };
async function heldOrder(orderId: string, tx?: Tx): Promise<Held | null> {
  const [o] = await (tx ?? db).select({ totalCents: storeOrder.totalCents, discountCents: storeOrder.discountCents, shipCents: storeOrder.shipCents, state: storeOrder.state }).from(storeOrder).where(eq(storeOrder.id, orderId));
  // Only a shipped order's invoice falls with its order: nothing is sent for a closed one, and none is left to pay.
  return o && isHeld(o) ? { totalCents: o.totalCents, closed: o.shipCents !== null && o.state !== "waiting" } : null;
}
type VoidWhy = "wrong_total" | "order_closed";
/** Why a held order's invoice can't stand, or null when it can. */
const cantStand = (o: Held | null, inv: Invoice): VoidWhy | null => (o === null ? null : !billsTheOrder(inv, o.totalCents) ? "wrong_total" : o.closed ? "order_closed" : null);

/**
 * Queues the void of an invoice that can't stand, in the caller's transaction, which has just put its row at
 * `being_voided` with no Pay online link: the order loses its link too, and the audit row holds both totals. Whether
 * anything was paid on it is read live as the void is sent (sendStoreWrite()): then it is kept, for the treasurer.
 */
async function askVoid(tx: Tx, r: Row, inv: Invoice, why: VoidWhy, orderCents: number, was: string, actor: Actor, more: Record<string, unknown> = {}): Promise<Item> {
  await dropPayLink(tx, r.orderId);
  await markMoneyStale(tx, r.familyId);
  const item = await queueItem(tx, { op: "store_invoice_void", orderId: r.orderId, invoiceQboId: inv.qboId, customerQboId: inv.customerQboId !== null && isQboId(inv.customerQboId) ? inv.customerQboId : r.customerQboId, why },
    { realmId: r.realmId, familyId: r.familyId, label: why === "wrong_total" ? "store invoice with a wrong total" : "store order closed", nextTryAt: new Date(Date.now() + LEASE_MS) });
  await writeAudit({ actor, action: why === "wrong_total" ? "quickbooks.store_invoice.wrong_total" : "quickbooks.store_invoice.void_asked", targetType: "store_order", targetId: r.orderId,
    before: { state: was }, after: { state: "being_voided", why, invoiceQboId: inv.qboId, orderCents, totalCents: inv.totalCents, taxCents: inv.taxCents, balanceCents: inv.balanceCents, queueId: item.id, ...more } }, tx);
  return item;
}

/** The invoice is made: the item done, the row invoiced, the family's figures marked behind, in one transaction. A held order's that can't stand is voided instead, at once: `refused` once it is, so its bag comes back. */
async function created(item: Item, w: Extract<StoreInvoiceWrite, { op: "store_invoice_create" }>, r: Row, inv: Invoice, how: "sent" | "found", actor: Actor, mayWait: boolean): Promise<StoreStep> {
  // Kept on the item first, in a statement of its own, so an invoice QuickBooks made is named even when the finish below can't take its lock in time.
  await db.update(writeQueue).set({ resultQboId: inv.qboId, updatedAt: new Date() })
    .where(and(eq(writeQueue.id, item.id), inArray(writeQueue.state, ["waiting", "given_up"]), isNull(writeQueue.resultQboId)));
  const finish = (wait: "10s" | "4min") => db.transaction(async (tx): Promise<StoreStep | Item> => {
    const live = await lockForFinish(tx, item, wait);
    if (live) await itemDone(tx, item, how, inv.qboId, actor);
    const elsewhere = inv.customerQboId !== w.customerQboId;
    const order = await heldOrder(r.orderId, tx);
    const wrong = cantStand(order, inv);
    const [made] = await tx.update(qboStoreInvoice).set({ state: wrong ? "being_voided" : "invoiced", invoiceQboId: inv.qboId, invoiceSyncToken: inv.syncToken, payUrl: wrong ? null : inv.link, lastCode: null, updatedAt: new Date(),
      ...(elsewhere ? { flag: "other_customer" as const } : {}) })
      .where(and(eq(qboStoreInvoice.orderId, r.orderId), inArray(qboStoreInvoice.state, ["being_invoiced", "stuck"]))).returning({ id: qboStoreInvoice.orderId });
    if (!made) {
      // Ended meanwhile, by a change of company or by staff cancelling the order (./close.ts): the invoice is named on it, for the treasurer, and nothing else changes.
      const [kept] = await tx.update(qboStoreInvoice).set({ invoiceQboId: inv.qboId, invoiceSyncToken: inv.syncToken, updatedAt: new Date() })
        .where(and(eq(qboStoreInvoice.orderId, r.orderId), eq(qboStoreInvoice.state, "ended"), isNull(qboStoreInvoice.invoiceQboId))).returning({ id: qboStoreInvoice.orderId });
      if (kept) await writeAudit({ actor, action: "quickbooks.store_invoice.found_after_ending", targetType: "store_order", targetId: r.orderId,
        after: { invoiceQboId: inv.qboId, customerQboId: inv.customerQboId, realmId: r.realmId, how, queueId: item.id } }, tx);
      return live ? "done" : "stuck";
    }
    await markMoneyStale(tx, r.familyId);
    if (inv.link && !wrong) await keepPayLink(tx, r.orderId, inv.link);
    await writeAudit({ actor, action: "quickbooks.store_invoice.made", targetType: "store_order", targetId: r.orderId,
      before: { state: r.state }, after: { state: wrong ? "being_voided" : "invoiced", invoiceQboId: inv.qboId, customerQboId: inv.customerQboId, totalCents: inv.totalCents, how, queueId: item.id, payLink: inv.link !== null && !wrong,
        ...(elsewhere ? { flag: "other_customer" } : {}), ...(live ? {} : { queue: "given_up" }) } }, tx);
    return wrong && order ? askVoid(tx, r, inv, wrong, order.totalCents, "invoiced", actor) : "done";
  });
  const ended = await finish("10s").catch((e: unknown) => {
    if (!mayWait || codeOf(e) !== "55P03") throw e;
    return finish("4min");
  });
  if (typeof ended === "string") return ended;
  return (await tryVoidNow(ended, mayWait, actor)) ? "refused" : "done";
}

/** Tries a void just queued, at once. Whether nothing can be paid on the invoice any more; the worker tries again otherwise. */
const tryVoidNow = (item: Item, mayWait: boolean, actor?: Actor): Promise<boolean> =>
  sendStoreWrite(item, new Date(), { mayWait, actor }).then((step) => step === "done", () => false);

/**
 * A held order's invoice read later with a total that isn't the order's: its Pay online link goes, and it is voided,
 * unless its void is under way, the treasurer has it (flagged), or staff gave its void up. One that had a link was right
 * when it was given (or had anything paid on it since), so it goes this way once more: the void's own live read keeps
 * one with anything paid on it. Whether it is voided now.
 */
async function voidWrongTotal(r: Row, inv: Invoice, orderCents: number): Promise<boolean> {
  const item = await db.transaction(async (tx) => {
    const [now] = await tx.select().from(qboStoreInvoice).where(eq(qboStoreInvoice.orderId, r.orderId)).for("update");
    if (!now || now.invoiceQboId !== inv.qboId || !["invoiced", "being_voided", "stuck"].includes(now.state)) return null;
    const had = now.payUrl !== null;
    const open = await tx.select({ id: writeQueue.id }).from(writeQueue)
      .where(and(inArray(writeQueue.state, ["waiting", "stuck"]), sql`${writeQueue.request}->>'op' = 'store_invoice_void'`, sql`${writeQueue.request}->>'orderId' = ${r.orderId}`));
    const asked = await tx.select({ id: writeQueue.id }).from(writeQueue).innerJoin(qboStoreInvoice, eq(qboStoreInvoice.orderId, r.orderId)).where(askedVoidOfWrongTotal(r.orderId)).limit(1);
    if (open.length || now.state === "being_voided" || (!had && (now.flag !== null || asked.length > 0))) {
      if (!had) return null;
      await tx.update(qboStoreInvoice).set({ payUrl: null, updatedAt: new Date() }).where(eq(qboStoreInvoice.orderId, r.orderId));
      await dropPayLink(tx, r.orderId);
      await markMoneyStale(tx, r.familyId);
      await writeAudit({ actor: SYSTEM, action: "quickbooks.store_invoice.wrong_total", targetType: "store_order", targetId: r.orderId, before: { state: now.state, payLink: true },
        after: { state: now.state, payLink: false, invoiceQboId: inv.qboId, orderCents, totalCents: inv.totalCents, taxCents: inv.taxCents, balanceCents: inv.balanceCents } }, tx);
      return null;
    }
    await tx.update(qboStoreInvoice).set({ state: "being_voided", payUrl: null, updatedAt: new Date() }).where(eq(qboStoreInvoice.orderId, r.orderId));
    return askVoid(tx, now, inv, "wrong_total", orderCents, now.state, SYSTEM);
  });
  return item !== null && tryVoidNow(item, false);
}

/** The invoice is voided: the item done, the row voided, the family's figures marked behind. */
async function voided(item: Item, w: Extract<StoreInvoiceWrite, { op: "store_invoice_void" }>, r: Row, how: "sent" | "found", actor: Actor): Promise<StoreStep> {
  return db.transaction(async (tx) => {
    const live = await lockForFinish(tx, item);
    if (live) await itemDone(tx, item, how, w.invoiceQboId, actor);
    const [ended] = await tx.update(qboStoreInvoice).set({ state: "voided", lastCode: null, updatedAt: new Date() })
      .where(and(eq(qboStoreInvoice.orderId, r.orderId), inArray(qboStoreInvoice.state, ["being_voided", "stuck"]))).returning({ id: qboStoreInvoice.orderId });
    if (!ended) return live ? "done" : "stuck";
    await markMoneyStale(tx, r.familyId);
    await writeAudit({ actor, action: "quickbooks.store_invoice.voided", targetType: "store_order", targetId: r.orderId,
      before: { state: r.state, invoiceQboId: w.invoiceQboId }, after: { state: "voided", why: w.why ?? "not_paid_in_time", how, queueId: item.id, ...(live ? {} : { queue: "given_up" }) } }, tx);
    return "done";
  });
}

/** QuickBooks refused the invoice: not queued. The row is refused, and the order closes unpaid at its next read. */
async function createRefused(item: Item, r: Row, code: string, actor: Actor): Promise<StoreStep> {
  await db.transaction(async (tx) => {
    if (await lockForFinish(tx, item)) await itemClosed(tx, item, code, actor);
    const [ended] = await tx.update(qboStoreInvoice).set({ state: "refused", lastCode: short(code), updatedAt: new Date() })
      .where(and(eq(qboStoreInvoice.orderId, r.orderId), inArray(qboStoreInvoice.state, ["being_invoiced", "stuck"]))).returning({ id: qboStoreInvoice.orderId });
    if (ended) await writeAudit({ actor, action: "quickbooks.store_invoice.refused", targetType: "store_order", targetId: r.orderId, before: { state: r.state }, after: { state: "refused", code: short(code), queueId: item.id } }, tx);
  });
  return "refused";
}

/**
 * A void the portal would not send, or QuickBooks refused: something was paid on the invoice, it is gone from the
 * customer's invoices, or QuickBooks said no. The invoice is left as it is, the row goes back to invoiced, flagged for
 * the treasurer; a fully paid one reads paid at the order's next read.
 */
async function voidKept(item: Item, r: Row, flag: NonNullable<Row["flag"]> | null, code: string, actor: Actor): Promise<StoreStep> {
  await db.transaction(async (tx) => {
    if (await lockForFinish(tx, item)) await itemClosed(tx, item, code, actor);
    const [kept] = await tx.update(qboStoreInvoice).set({ state: "invoiced", ...(flag ? { flag } : {}), lastCode: short(code), updatedAt: new Date() })
      .where(and(eq(qboStoreInvoice.orderId, r.orderId), inArray(qboStoreInvoice.state, ["being_voided", "stuck"]))).returning({ id: qboStoreInvoice.orderId });
    if (kept) await writeAudit({ actor, action: "quickbooks.store_invoice.kept", targetType: "store_order", targetId: r.orderId, before: { state: r.state }, after: { state: "invoiced", flag, code: short(code), queueId: item.id } }, tx);
  });
  return "kept";
}

/**
 * One try of a queued store invoice write: the worker's queue job (`mayWait`) and the try made at once.
 *
 * The create: one QuickBooks may already have made (`sent`) is never simply sent again: the customer's invoices are
 * read first, strictly, and one carrying the order's id in its private note is taken as made. What QuickBooks refuses
 * is not queued: the invoice is refused.
 *
 * A shipped order's create (`shipTo`) carries its address, read from the order's own row as it goes. Once the order has
 * closed, or its address is gone, none is made.
 *
 * The void: the invoice is read live before every send and voided only when nothing has been paid on it (its balance is
 * its total), from the version just read. One already voided (a total of 0) is taken as done; one with anything paid,
 * or gone from the customer's invoices, is never voided by the portal: it is flagged for the treasurer. The void of an
 * invoice with another total than its order's (`why`) is tried again when it isn't found or is refused.
 */
export async function sendStoreWrite(item: Item, now: Date, o: { mayWait: boolean; actor?: Actor }): Promise<StoreStep> {
  const w = item.request;
  if (!isStoreWrite(w)) throw new Error("sendStoreWrite: not a store invoice write");
  const actor = o.actor ?? WORKER_ACTOR;
  const [r] = await db.select().from(qboStoreInvoice).where(eq(qboStoreInvoice.orderId, w.orderId));
  if (!r) {
    // No row is ever deleted, so an item naming none names an order the portal never invoiced: nothing is sent for it.
    await db.transaction(async (tx) => { if (await lockForFinish(tx, item)) await itemClosed(tx, item, "gone", actor); });
    return "refused";
  }
  if (w.op === "store_invoice_create") {
    if (item.sent) {
      let found: Invoice | undefined;
      try { found = (await invoicesOf([w.customerQboId], item.realmId, o.mayWait)).find((i) => carries(i, r.orderId) || (item.resultQboId !== null && i.qboId === item.resultQboId)); } catch (e) {
        if (!(e instanceof QboError)) throw e;
        return tryFailed(item, r, `check_${e.code}`, true, now, actor, e.tid);
      }
      if (found) return created(item, w, r, found, "found", actor, o.mayWait);
      // An invoice an earlier try kept on the item, not found on the customer now: never made again. Staff look at it.
      if (item.resultQboId !== null) return tryFailed(item, r, "made_not_found", true, now, actor);
    }
    let shipTo: StoreShipTo | null = null;
    if (w.shipTo !== undefined) {
      const [o] = await db.select({ state: storeOrder.state }).from(storeOrder).where(eq(storeOrder.id, r.orderId));
      shipTo = await shipToOf(r.orderId);
      if (o?.state !== "waiting" || shipTo === null) return createRefused(item, r, "order_closed", actor);
    }
    // Marked as maybe sent before it goes, only while it is still waiting, so whoever takes it next looks for the invoice first.
    const [still] = await db.update(writeQueue).set({ sent: true, updatedAt: new Date() }).where(and(eq(writeQueue.id, item.id), eq(writeQueue.state, "waiting")))
      .returning({ id: writeQueue.id });
    if (!still) return "stuck";
    let answer: Record<string, unknown>;
    try {
      // The bill-to address is the one the queued create carries: the ordering guardian's own, as it was when they ordered.
      // So is the discount, whatever became of the code since. With neither it nor shipping, the request and its ID are as they always were.
      const ask = { customerQboId: w.customerQboId, lines: w.lines, orderId: r.orderId, billEmail: w.billEmail, ...(w.discount ? { discount: w.discount } : {}), ...(w.shipTo && shipTo ? { shipTo } : {}) };
      answer = await qboCreateStoreInvoice(ask, sendOptions(item, o.mayWait, "invoice.storeCreate", ask));
    } catch (e) {
      if (!(e instanceof QboError)) throw e;
      const f = classify(e.code);
      if (f.kind !== "retry") return createRefused(item, r, e.code, actor);
      return tryFailed(item, r, e.code, item.sent || f.sent, now, actor, e.tid);
    }
    const inv = invoiceOf(answer);
    if (!inv) return tryFailed(item, r, "bad_answer", true, now, actor);
    // A create's answer carries no Pay online link: the invoice is read back with it (include=invoiceLink).
    // A held order's that can't stand needs none.
    const withLink = inv.link || cantStand(await heldOrder(r.orderId), inv) !== null ? inv : await invoicesOf([w.customerQboId], item.realmId, o.mayWait).then((all) => all.find((i) => i.qboId === inv.qboId) ?? inv).catch(() => inv);
    return created(item, w, r, withLink, "sent", actor, o.mayWait);
  }
  // One not found or refused is left standing for the treasurer. But an invoice with another total than its order's must go:
  // it is voided seconds after it is made, perhaps before QuickBooks lists it or at an older version, so its void is tried
  // again, and is stuck on Reconciliation, where staff see it, if it never goes through.
  const leave = (flag: "missing" | "void_refused", code: string, tid: string | null = null): Promise<StoreStep> =>
    w.why === "wrong_total" ? tryFailed(item, r, code, item.sent, now, actor, tid) : voidKept(item, r, flag, code, actor);
  let invoices: Invoice[];
  try { invoices = await invoicesOf([w.customerQboId], item.realmId, o.mayWait); } catch (e) {
    if (!(e instanceof QboError)) throw e;
    const f = classify(e.code);
    if (f.kind !== "retry" && answerFromQuickBooks(e.code)) return leave("void_refused", e.code, e.tid);
    return tryFailed(item, r, `check_${e.code}`, item.sent, now, actor, e.tid);
  }
  const inv = invoices.find((i) => i.qboId === w.invoiceQboId);
  if (!inv) return leave("missing", "invoice_gone");
  if (inv.totalCents === 0) return voided(item, w, r, "found", actor);
  // A fully paid one reads paid at the order's next read, but one with a wrong total, or whose order closed, is the treasurer's.
  if (inv.balanceCents < inv.totalCents) return voidKept(item, r, inv.balanceCents > 0 || w.why === "order_closed" ? "part_paid" : w.why ?? null, "paid", actor);
  if (inv.syncToken === null) return tryFailed(item, r, "check_bad_answer", item.sent, now, actor);
  const [current] = await db.select({ state: writeQueue.state }).from(writeQueue).where(eq(writeQueue.id, item.id));
  if (current?.state !== "waiting") return "stuck";
  try {
    await qboVoidInvoice(inv.qboId, inv.syncToken, sendOptions(item, o.mayWait, "invoice.void", [inv.qboId, inv.syncToken]));
  } catch (e) {
    if (!(e instanceof QboError)) throw e;
    const f = classify(e.code);
    if (f.kind !== "retry" && answerFromQuickBooks(e.code)) return leave("void_refused", e.code, e.tid);
    return tryFailed(item, r, e.code, item.sent || (f.kind === "retry" && f.sent), now, actor, e.tid);
  }
  return voided(item, w, r, "sent", actor);
}

/** A queue item for a store invoice write, in the transaction given, filed under the order's own family. */
async function queueItem(tx: Tx, w: StoreInvoiceWrite, o: { realmId: string; familyId: AppFamilyId; label: string | null; nextTryAt: Date }): Promise<Item> {
  const [item] = await tx.insert(writeQueue).values({
    realmId: o.realmId, request: w, targetQboId: null, familyId: o.familyId, studentId: null, sent: false, tries: 0, lastCode: null, nextTryAt: o.nextTryAt,
    askedBy: null, askedByLabel: o.label,
  }).returning();
  return item!;
}

/** Whether a Postgres error is a lock that wasn't free in time; Drizzle wraps the driver's error, so its cause is read too. */
const codeOf = (e: unknown): unknown => (typeof e === "object" && e !== null ? (e as { code?: unknown }).code ?? codeOf((e as { cause?: unknown }).cause) : undefined);

/** One line's words on the invoice: the item, its size, and whom it is for, cut to fit. */
const lineWords = (l: { itemName: string; optionName: string; forName: string }) => `${l.itemName}, ${l.optionName}, for ${l.forName}`.replace(/[\r\n]+/g, " ").slice(0, LINE_WORDS_MAX);

/**
 * The slot `store.checkout`'s `begin`, for the portal's own store paid through QuickBooks. `order.reference` is the id of
 * the order the core has just made from the session family's own bag, in its own committed transaction: the order is
 * read again here by that id alone, waiting for payment through QuickBooks and not yet invoiced, and everything else
 * comes from it, never from `order`'s other fields or a page. In one transaction holding the roster lock shared (no
 * refresh or change of company runs between the checks and the write): QuickBooks on and writable, the shape set, the
 * order's family active and linked to an active customer, every line's item with an active product; then the invoice's
 * row, the order's own id as the plugin's reference for it, the queued create, and its audit row. The create is then
 * tried once at once; the order's page shows the Pay online link once QuickBooks gives it. Nothing after the commit
 * throws: the order must not be given back once an invoice may be on its way.
 */
export async function beginStoreCheckout(order: StoreCheckoutOrder): Promise<StoreCheckoutAnswer> {
  if (!isUuid(order.reference)) return { ok: false, words: STORE_INVOICE_COPY.cantNow };
  const orderId = order.reference;
  let queued: { item: Item; actor: Actor };
  try {
    const made = await db.transaction(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '10s'`);
      await tx.execute(sql`select pg_advisory_xact_lock_shared(${ROSTER_LOCK})`);
      await tx.execute(sql`set local lock_timeout to default`);
      if (!(await pluginOn("quickbooks", tx)) || !(await shapeHolds(tx))) return null;
      const realmId = await writableCompany(tx);
      if (realmId === null) return null;
      const [o] = await tx.select().from(storeOrder).where(and(eq(storeOrder.id, orderId), eq(storeOrder.state, "waiting"), eq(storeOrder.payPlugin, "quickbooks"), isNull(storeOrder.providerRef))).for("update");
      // A buyer's order in the public shop has no family, and none is ever paid through the books.
      if (!o || o.familyId === null || o.placedBy === null || (await activeFamilyOf(o.familyId, tx)) === null) return null;
      const customer = await familyCustomer(tx, o.familyId);
      if (customer === null) return null;
      const lines = (await tx.select({ source: storeItem.source, itemSourceId: storeItem.sourceId, optionSourceId: storeOption.sourceId, linked: qboStoreItem.itemQboId, itemName: storeOrderLine.itemName,
        optionName: storeOrderLine.optionName, forName: storeOrderLine.forName, quantity: storeOrderLine.quantity, priceCents: storeOrderLine.priceCents })
        .from(storeOrderLine).innerJoin(storeOption, eq(storeOption.id, storeOrderLine.optionId)).innerJoin(storeItem, eq(storeItem.id, storeOption.itemId))
        .leftJoin(qboStoreItem, and(eq(qboStoreItem.itemId, storeItem.id), eq(qboStoreItem.realmId, realmId)))
        .where(eq(storeOrderLine.orderId, o.id)).orderBy(asc(storeOrderLine.itemName), asc(storeOrderLine.optionName), asc(storeOrderLine.forName), asc(storeOrderLine.id)))
        .map((l) => ({ ...l, qboId: itemOfSize(l) }));
      if (lines.length === 0 || !(await allSold(tx, lines, realmId))) return null;
      if (lines.reduce((n, l) => n + l.quantity * l.priceCents, 0) - (o.discountCents ?? 0) + (o.shipCents ?? 0) !== o.totalCents) return null;
      // Shipping's own line, after what was ordered, so the invoice is named by that. An order that ships for nothing has none.
      const shipItem = o.shipCents ? await shippingItem(realmId, tx) : null;
      if (o.shipCents && shipItem === null) return null;
      const shipLines = shipItem === null ? [] : [{ itemQboId: shipItem, quantity: 1, unitCents: o.shipCents!, description: "Shipping" }];
      const [who] = await tx.select({ email: parent.email }).from(parent).where(eq(parent.id, o.placedBy));
      if (!who || who.email.length > 100) return null;
      const actor: Actor = { door: "parent", id: o.placedBy, label: who.email };
      await tx.insert(qboStoreInvoice).values({ orderId: o.id, familyId: o.familyId, customerQboId: customer, realmId, state: "being_invoiced" });
      // The plugin's reference for the order is the order's own id, kept in this transaction, so an order whose invoice is on its way always names it.
      await tx.update(storeOrder).set({ providerRef: o.id, updatedAt: new Date() }).where(eq(storeOrder.id, o.id));
      const w: StoreInvoiceWrite = { op: "store_invoice_create", orderId: o.id, customerQboId: customer,
        lines: [...lines.map((l) => ({ itemQboId: l.qboId!, quantity: l.quantity, unitCents: l.priceCents, description: lineWords(l) })), ...shipLines],
        ...(o.discountCents === null ? {} : { discount: { cents: o.discountCents, description: o.codeWords! } }),
        ...(o.shipCents === null ? {} : { shipTo: await sendsShipTo(realmId, tx) }), billEmail: who.email };
      const item = await queueItem(tx, w, { realmId, familyId: o.familyId, label: who.email, nextTryAt: new Date(Date.now() + LEASE_MS) });
      await writeAudit({ actor, action: "quickbooks.store_invoice.asked", targetType: "store_order", targetId: o.id,
        after: { state: "being_invoiced", family: String(o.familyId), customerQboId: customer, totalCents: o.totalCents, ...(o.discountCents === null ? {} : { discountCents: o.discountCents, codeWords: o.codeWords }),
          lines: w.lines.map((l) => ({ itemQboId: l.itemQboId, quantity: l.quantity, unitCents: l.unitCents })), ...(o.shipCents === null ? {} : { shipCents: o.shipCents, shipTo: w.shipTo }), queueId: item.id } }, tx);
      return { item, actor };
    });
    if (!made) return { ok: false, words: STORE_INVOICE_COPY.cantNow };
    queued = made;
  } catch (e) {
    if (codeOf(e) === "55P03" || codeOf(e) === "23505") return { ok: false, words: STORE_INVOICE_COPY.cantNow };
    throw e;
  }
  let step: StoreStep = "waiting";
  try { step = await sendStoreWrite(queued.item, new Date(), { mayWait: false, actor: queued.actor }); } catch { step = "waiting"; }
  // Refused by QuickBooks, or made wrong and voided there and then: nothing stands, so the family's bag goes back to it.
  // One not voided yet leaves the order waiting: a bag is never given back beside an invoice.
  if (step === "refused") return { ok: false, words: STORE_INVOICE_COPY.refused };
  // No page is handed to the browser: QuickBooks' Pay online page never brings the family back, so the order's own page
  // is the step, with its Pay online button once the invoice is made (kept on the order by created()).
  return { ok: true, url: null, providerRef: orderId };
}

/** The order's waiting page learns its invoice's Pay online link: kept on the order, with the core's own audit row. */
async function keepPayLink(tx: Tx, orderId: string, link: string): Promise<void> {
  const [kept] = await tx.update(storeOrder).set({ payUrl: link, updatedAt: new Date() })
    .where(and(eq(storeOrder.id, orderId), eq(storeOrder.state, "waiting"), eq(storeOrder.payPlugin, "quickbooks"), isNull(storeOrder.payUrl))).returning({ id: storeOrder.id });
  if (kept) await writeAudit({ actor: SYSTEM, action: "store.order.payment_page", targetType: "store_order", targetId: orderId, after: { plugin: "quickbooks", providerRef: orderId } }, tx);
}

/** The order has no Pay online link to an invoice that isn't its own to pay. */
async function dropPayLink(tx: Tx, orderId: string): Promise<void> {
  await tx.update(storeOrder).set({ payUrl: null, updatedAt: new Date() }).where(and(eq(storeOrder.id, orderId), eq(storeOrder.state, "waiting"), isNotNull(storeOrder.payUrl)));
}

/** The audit action of each thing a live read may find. */
const READ_ACTIONS = {
  paid: "quickbooks.store_invoice.paid", voided_in_quickbooks: "quickbooks.store_invoice.voided_in_quickbooks",
  missing: "quickbooks.store_invoice.missing", part_paid: "quickbooks.store_invoice.part_paid", link: "quickbooks.store_invoice.link",
  found: "quickbooks.store_invoice.found", wrong_total: "quickbooks.store_invoice.wrong_total",
} as const;
/** One row's change from a live read, with its audit row: paid, voided in QuickBooks, a flag, or the Pay online link. */
async function noteRead(r: Row, to: { state?: StoreInvoiceState; flag?: NonNullable<Row["flag"]>; link?: string | null; why: keyof typeof READ_ACTIONS; inv: Invoice;
  /** The order's total, when it is held to it and the paid invoice doesn't come to it: no link to it is kept, and one there was goes. */
  wrong?: number }): Promise<void> {
  await db.transaction(async (tx) => {
    const [now] = await tx.select().from(qboStoreInvoice).where(eq(qboStoreInvoice.orderId, r.orderId)).for("update");
    if (!now || now.state !== r.state) return;
    const wrong = to.wrong !== undefined;
    if (wrong && now.payUrl !== null) {
      await tx.update(qboStoreInvoice).set({ payUrl: null, updatedAt: new Date() }).where(eq(qboStoreInvoice.orderId, r.orderId));
      await dropPayLink(tx, r.orderId);
    }
    const link = !wrong && to.link && !now.payUrl ? to.link : null;
    // One known to be on another customer is never on this one: it stays named so, and isn't called missing.
    const flag = to.flag && now.flag !== to.flag && !(now.flag === "other_customer" && (to.flag === "missing" || to.flag === "wrong_total")) ? to.flag : null;
    // The order's own page learns the link whenever the row has one and the order doesn't yet (keepPayLink() changes nothing otherwise).
    const known = wrong ? null : link ?? now.payUrl;
    if (known && to.link !== undefined) await keepPayLink(tx, r.orderId, known);
    // On its customer after a check that didn't find it there: no longer missing, so its order can close as any other.
    const found = to.why === "found" && (now.flag === "missing" || now.flag === "other_customer");
    if (!to.state && !flag && !link && !found) return;
    await tx.update(qboStoreInvoice).set({ ...(to.state ? { state: to.state } : {}), ...(flag ? { flag } : found ? { flag: null } : {}), ...(link ? { payUrl: link } : {}), updatedAt: new Date() })
      .where(eq(qboStoreInvoice.orderId, r.orderId));
    if (to.state || flag || found) {
      if (to.state) await markMoneyStale(tx, r.familyId);
      await writeAudit({ actor: SYSTEM, action: READ_ACTIONS[to.why], targetType: "store_order", targetId: r.orderId,
        before: { state: now.state, flag: now.flag }, after: { state: to.state ?? now.state, flag: found ? null : flag ?? now.flag, invoiceQboId: to.inv.qboId, totalCents: to.inv.totalCents, balanceCents: to.inv.balanceCents,
          ...(wrong ? { orderCents: to.wrong, taxCents: to.inv.taxCents } : {}) } }, tx);
    }
  });
}

/**
 * The slot `store.orders`' `states`, by the plugin's own references (the orders' ids): where each order's invoice
 * stands. Paid in full: paid, for its total (with any sales tax QuickBooks added). Voided (a total of 0), refused, or
 * ended by a change of company: closed unpaid. Still being made, or owing anything: open. The invoices are read live,
 * strictly, once for all their customers, and only in the company the roster was read from; while QuickBooks is off
 * nothing is asked and nothing answered. A read QuickBooks fails throws, so the worker's store job counts it.
 *
 * An order held to its total (./total.ts) whose invoice isn't that total is voided while nothing was paid on it, and is
 * the treasurer's once anything was. Fully paid, with a discount code alone, it is judged by what was paid before tax:
 * paid for less is answered as that lesser figure, which the core refuses as short, one whose tax can't be read stays
 * open, and one paid for more reads paid and is flagged. A shipped order's never reads paid until its total is right.
 */
export async function storeInvoiceStates(refs: readonly string[]): Promise<Map<string, StoreOrderStanding>> {
  const out = new Map<string, StoreOrderStanding>();
  const ids = [...new Set(refs.filter(isUuid))];
  if (ids.length === 0 || !(await pluginOn("quickbooks"))) return out;
  const rows = await db.select().from(qboStoreInvoice).where(inArray(qboStoreInvoice.orderId, ids));
  const orders = new Map((await db.select({ id: storeOrder.id, totalCents: storeOrder.totalCents, discountCents: storeOrder.discountCents, shipCents: storeOrder.shipCents }).from(storeOrder).where(inArray(storeOrder.id, ids))).map((o) => [o.id, o]));
  const realmId = await writableCompany();
  const toRead = rows.filter((r) => r.invoiceQboId !== null && ["invoiced", "being_voided", "stuck"].includes(r.state));
  const readable = toRead.filter((r) => r.realmId === realmId && isQboId(r.customerQboId));
  // Never waiting for the connection row: a family pressing Check again is waiting, and the worker reads again in 15 minutes.
  const invoices = readable.length && realmId ? await invoicesOf([...new Set(readable.map((r) => r.customerQboId))], realmId, false) : [];
  for (const r of rows) {
    if (r.state === "paid") { out.set(r.orderId, { state: "paid", paidCents: null }); continue; }
    if (r.state === "voided" || r.state === "refused" || r.state === "ended") { out.set(r.orderId, { state: "expired", paidCents: null }); continue; }
    if (!readable.includes(r)) { out.set(r.orderId, { state: "open", paidCents: null }); continue; }
    const inv = invoices.find((i) => i.qboId === r.invoiceQboId);
    if (!inv) {
      await noteRead(r, { flag: "missing", why: "missing", inv: { qboId: r.invoiceQboId!, syncToken: null, customerQboId: null, totalCents: 0, taxCents: 0, balanceCents: 0, note: "", link: null } });
      out.set(r.orderId, { state: "open", paidCents: null });
      continue;
    }
    const o = orders.get(r.orderId), held = o !== undefined && isHeld(o);
    const wrong = held && inv.totalCents > 0 && !billsTheOrder(inv, o.totalCents);
    if (r.flag === "missing" || r.flag === "other_customer") await noteRead(r, { why: "found", inv });
    if (inv.totalCents === 0 && r.state !== "being_voided") {
      await noteRead(r, { state: "voided", why: "voided_in_quickbooks", inv });
      out.set(r.orderId, { state: "expired", paidCents: null });
    } else if (wrong && (inv.balanceCents > 0 || o.shipCents !== null)) {
      // Never a Pay online link: voided, or the treasurer's once anything is paid on it.
      out.set(r.orderId, { state: (await voidWrongTotal(r, inv, o.totalCents)) ? "expired" : "open", paidCents: null });
    } else if (inv.totalCents > 0 && inv.balanceCents <= 0) {
      // An invoice lowered below the order's total is never read as paid: the core refuses it as short (store.order.paid_short), every time.
      // What was paid towards the order: with a code, all but QuickBooks' own tax, which would else hide what is missing.
      const towards = !held ? inv.totalCents : inv.taxCents === null ? null : inv.totalCents - inv.taxCents;
      if (towards === null) {
        await noteRead(r, { flag: "wrong_total", why: "wrong_total", inv, wrong: o!.totalCents });
        out.set(r.orderId, { state: "open", paidCents: null });
        continue;
      }
      const enough = towards >= (o?.totalCents ?? Number.MAX_SAFE_INTEGER);
      if (enough) await noteRead(r, { state: "paid", ...(wrong ? { flag: "wrong_total" as const, wrong: o!.totalCents } : {}), why: "paid", inv });
      out.set(r.orderId, { state: "paid", paidCents: enough ? inv.totalCents : towards });
    } else {
      // A held order's being voided learns no link, even if its total reads right now: the void is on its way.
      const link = held && r.state === "being_voided" ? null : inv.link;
      if (inv.balanceCents < inv.totalCents) await noteRead(r, { flag: "part_paid", link, why: "part_paid", inv });
      else if (link) await noteRead(r, { link, why: "link", inv });
      out.set(r.orderId, { state: "open", paidCents: null });
    }
  }
  return out;
}

/**
 * The slot `store.orders`' `cancel`, asked by the worker once an order has waited STORE_INVOICE_WAITING_MS: true only
 * when nothing can be paid on it any more. An invoice never made (its create not sent, nothing may exist in QuickBooks)
 * is given up; a made one is voided through the queue, read live first and voided only with nothing paid on it, tried
 * at once; anything paid on it, or a create that may have gone (or that nothing on the queue tells of), keeps the order waiting. While QuickBooks is off, nothing
 * is asked of it, and the order waits.
 */
export async function cancelStoreInvoice(ref: string): Promise<boolean> {
  if (!isUuid(ref) || !(await pluginOn("quickbooks"))) return false;
  const [r] = await db.select().from(qboStoreInvoice).where(eq(qboStoreInvoice.orderId, ref));
  if (!r) return true;
  if (r.state === "voided" || r.state === "refused" || r.state === "ended") return true;
  // Nothing is tried while QuickBooks can't take a write (not connected, waiting for an Admin): the order waits for the next run.
  if (r.state === "paid" || r.state === "being_voided" || r.flag !== null || (await writableCompany()) !== r.realmId) return false;
  if (r.invoiceQboId === null) {
    // Not made yet: given up only while its create never went. One that may have gone is left for the worker to find.
    return db.transaction(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '10s'`);
      await tx.execute(sql`select pg_advisory_xact_lock_shared(${ROSTER_LOCK})`);
      const items = await tx.select().from(writeQueue).where(and(sql`${writeQueue.request}->>'op' = 'store_invoice_create'`, sql`${writeQueue.request}->>'orderId' = ${r.orderId}`)).for("update");
      // No create on the queue says nothing of whether one went: never taken as unsent (issue #477). The order waits, and
      // QuickBooks isn't asked here, every 15 minutes: staff's Cancel this order asks it once (./close.ts).
      if (items.length === 0 || items.some((i) => i.sent || i.resultQboId !== null)) return false;
      const [now] = await tx.select().from(qboStoreInvoice).where(eq(qboStoreInvoice.orderId, r.orderId)).for("update");
      if (!now || now.invoiceQboId !== null || !["being_invoiced", "stuck"].includes(now.state)) return false;
      for (const i of items.filter((x) => x.state === "waiting" || x.state === "stuck")) {
        await tx.update(writeQueue).set({ state: "given_up", note: "The store order wasn't paid in time.", nextTryAt: null, finishedAt: new Date(), updatedAt: new Date() }).where(eq(writeQueue.id, i.id));
      }
      await tx.update(qboStoreInvoice).set({ state: "voided", updatedAt: new Date() }).where(eq(qboStoreInvoice.orderId, r.orderId));
      await writeAudit({ actor: SYSTEM, action: "quickbooks.store_invoice.given_up", targetType: "store_order", targetId: r.orderId, before: { state: now.state }, after: { state: "voided", why: "not_paid_in_time", queueIds: items.map((i) => i.id) } }, tx);
      return true;
    }).catch((e: unknown) => { if (codeOf(e) === "55P03") return false; throw e; });
  }
  // A made invoice, or one whose void was given up or stuck with no write still waiting for it: voided through the queue.
  if (r.state !== "invoiced" && r.state !== "stuck") return false;
  const item = await db.transaction(async (tx) => {
    const open = await tx.select({ id: writeQueue.id }).from(writeQueue).where(and(inArray(writeQueue.state, ["waiting", "stuck"]), sql`${writeQueue.request}->>'orderId' = ${r.orderId}`));
    if (open.length) return null;
    const [moving] = await tx.update(qboStoreInvoice).set({ state: "being_voided", updatedAt: new Date() })
      .where(and(eq(qboStoreInvoice.orderId, r.orderId), inArray(qboStoreInvoice.state, ["invoiced", "stuck"]), isNull(qboStoreInvoice.flag))).returning();
    if (!moving?.invoiceQboId) return null;
    const queued = await queueItem(tx, { op: "store_invoice_void", orderId: r.orderId, invoiceQboId: moving.invoiceQboId, customerQboId: moving.customerQboId },
      { realmId: moving.realmId, familyId: moving.familyId, label: "store order not paid in time", nextTryAt: new Date(Date.now() + LEASE_MS) });
    await writeAudit({ actor: SYSTEM, action: "quickbooks.store_invoice.void_asked", targetType: "store_order", targetId: r.orderId,
      before: { state: r.state, invoiceQboId: moving.invoiceQboId }, after: { state: "being_voided", why: "not_paid_in_time", queueId: queued.id } }, tx);
    return queued;
  });
  if (!item) return false;
  const step = await sendStoreWrite(item, new Date(), { mayWait: true }).catch(() => "waiting" as const);
  return step === "done";
}

/**
 * Whether QuickBooks holds an invoice for this order now, read live from the customer it was billed to: staff's close
 * of an order that can't close itself (./close.ts) asks before it cancels anything. An invoice is the order's by its id
 * (the row's, or the one a try kept on its queue item) or by the order's id in its note. `gone`: none, or only voided
 * ones. `stands`: one that isn't voided; when the portal never kept it (its create was given up after it had gone), or
 * it took the place of one that is gone (a copy with the order's note), it is kept now, so the order carries on by it. `unconnected`: nothing can be asked until
 * an Admin reconnects the order's company. `unreadable`: QuickBooks didn't answer, or answered an invoice of this order
 * the portal can't read. It never sees one moved to another customer.
 */
export async function lookForStoreInvoice(orderId: string, actor: Actor): Promise<"gone" | "stands" | "unreadable" | "unconnected"> {
  const [r] = await db.select().from(qboStoreInvoice).where(eq(qboStoreInvoice.orderId, orderId));
  if (!r || !isQboId(r.customerQboId)) return "unreadable";
  if ((await writableCompany()) !== r.realmId) return "unconnected";
  const items = await db.select().from(writeQueue).where(and(sql`${writeQueue.request}->>'op' = 'store_invoice_create'`, sql`${writeQueue.request}->>'orderId' = ${orderId}`));
  const known = new Set([r.invoiceQboId, ...items.map((i) => i.resultQboId)].filter((id): id is string => id !== null));
  let raw: Record<string, unknown>[];
  try {
    raw = await qboInvoices([r.customerQboId], { reason: "store_orders", realmId: r.realmId, retry: true, failFast: true, timeoutMs: READ_TIMEOUT_MS, signal: AbortSignal.timeout(READ_TIMEOUT_MS * 2) });
  } catch (e) {
    // A read's own token failures carry no NO_TOKEN mark: a connection that ended on this very read is an Admin's too.
    if (e instanceof QboError) return answerFromQuickBooks(e.code) && !["invalid_grant", "unreadable"].includes(e.code) ? "unreadable" : "unconnected";
    throw e;
  }
  const ours = raw.filter((i) => known.has(String(i.Id)) || (typeof i.PrivateNote === "string" && i.PrivateNote.includes(`${INVOICE_WRITES.storeNotePrefix}${orderId}`))).map(invoiceOf);
  if (ours.includes(null)) return "unreadable";
  const live = ours.filter((i): i is Invoice => i !== null && i.totalCents !== 0);
  const standing = live.find((i) => i.qboId === r.invoiceQboId) ?? live[0];
  if (!standing) return "gone";
  const item = items[0];
  if (r.invoiceQboId === null && r.state === "stuck" && item && isStoreWrite(item.request) && item.request.op === "store_invoice_create") {
    try { await created(item, item.request, r, standing, "found", actor, false); } catch (e) { if (codeOf(e) !== "55P03") throw e; }
  } else if (r.invoiceQboId !== standing.qboId) {
    try { await keepFound(r, standing, actor); } catch (e) { if (codeOf(e) !== "55P03") throw e; }
  }
  return "stands";
}

/**
 * An invoice found for the order is the order's from now on, its Pay online link too: read, paid and voided as any other,
 * and voided at once when it is a held order's that can't stand (cantStand()). It took a missing one's place, or was made
 * by a create the queue no longer holds.
 */
async function keepFound(r: Row, inv: Invoice, actor: Actor): Promise<void> {
  const wrongOne = await db.transaction(async (tx): Promise<Item | null> => {
    await tx.execute(sql`set local lock_timeout = '10s'`);
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${ROSTER_LOCK})`);
    const order = await heldOrder(r.orderId, tx), wrong = cantStand(order, inv);
    const [kept] = await tx.update(qboStoreInvoice).set({ state: wrong ? "being_voided" : "invoiced", invoiceQboId: inv.qboId, invoiceSyncToken: inv.syncToken, payUrl: wrong ? null : inv.link, flag: null, lastCode: null, updatedAt: new Date() })
      .where(and(eq(qboStoreInvoice.orderId, r.orderId), ...(r.invoiceQboId === null ? [isNull(qboStoreInvoice.invoiceQboId), eq(qboStoreInvoice.state, "stuck")]
        : [eq(qboStoreInvoice.flag, "missing"), eq(qboStoreInvoice.invoiceQboId, r.invoiceQboId), inArray(qboStoreInvoice.state, ["invoiced", "stuck"])]))).returning({ id: qboStoreInvoice.orderId });
    if (!kept) return null;
    if (wrong && order) return askVoid(tx, r, inv, wrong, order.totalCents, r.state, actor, { how: "found", replaces: r.invoiceQboId });
    // The order's old link pays nothing any more: the new one takes its place, or none does until a read brings it.
    await tx.update(storeOrder).set({ payUrl: inv.link, updatedAt: new Date() }).where(and(eq(storeOrder.id, r.orderId), eq(storeOrder.state, "waiting")));
    await markMoneyStale(tx, r.familyId);
    await writeAudit({ actor, action: "quickbooks.store_invoice.found", targetType: "store_order", targetId: r.orderId, before: { state: r.state, flag: r.flag, invoiceQboId: r.invoiceQboId },
      after: { state: "invoiced", flag: null, invoiceQboId: inv.qboId, totalCents: inv.totalCents, balanceCents: inv.balanceCents } }, tx);
    return null;
  });
  if (wrongOne) await tryVoidNow(wrongOne, false, actor);
}
