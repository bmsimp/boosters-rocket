// Staff and worker only: the invoices the portal makes for payments (the billing spec, slice B2), sent by the write queue's
// job alone (../writes/queue.ts), never while a staff member waits. The one module that may name the client's bill write
// (tests/unit/quickbooks-writes.test.ts), after the buy-outs' (../buyouts/writes.ts), whose care it copies: an item is
// marked as maybe sent before it goes, a create that got no clear answer is looked for in QuickBooks, by the bill's id in
// its private note, before anything is sent again, and when that look fails nothing is sent. Every finish takes the
// roster lock shared, then the item, then the bill, then the family's figures, the order Give up takes them in.
import "server-only";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboBill, requirement, writeQueue, type BillWrite, type QueuedWrite } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { clubToday } from "@/lib/settings/club";
import { pluginOn } from "@/plugins";
import { ROSTER_LOCK } from "@/plugins/quickbooks/books/shape";
import { markBuyoutMoneyStale } from "@/plugins/quickbooks/buyouts/writes";
import { qboCreateBillInvoice, qboInvoices, WORKER_ACTOR } from "@/plugins/quickbooks/connection/client";
import { QboError } from "@/plugins/quickbooks/connection/endpoints";
import { requestIdOf } from "@/plugins/quickbooks/connection/request-id";
import { afterFailedTry, classify } from "@/plugins/quickbooks/writes/write-rules";
import { BILL_CODES, billNote, LATE_MS, LIVE_BILLS, rawInvoiceOf, stopping, type RawInvoice } from "./rules";
import { customersOf, everyoneAsked, type Asked } from "./who";

const SEND_TIMEOUT_MS = 10_000;
const READ_TIMEOUT_MS = 8_000;
type Item = typeof writeQueue.$inferSelect;
export type Bill = typeof qboBill.$inferSelect;
/** How one try of a bill ended. `refused`: QuickBooks said no, or it no longer fitted, and nothing was made. */
export type BillStep = "done" | "waiting" | "stuck" | "refused";

export const isBillWrite = (w: QueuedWrite): w is BillWrite => w.op === "bill_create";
const short = (code: string) => code.slice(0, 40);
const codeOf = (e: unknown): unknown => (typeof e === "object" && e !== null ? (e as { code?: unknown }).code ?? codeOf((e as { cause?: unknown }).cause) : undefined);

/** The first statements of every finish, as the buy-outs' (lockForFinish()): the roster lock shared, then the item. Whether it still waits: one given up meanwhile stays given up. */
async function lockForFinish(tx: Tx, item: Item, wait: "10s" | "4min" = "10s"): Promise<boolean> {
  await tx.execute(wait === "10s" ? sql`set local lock_timeout = '10s'` : sql`set local lock_timeout = '4min'`);
  await tx.execute(sql`select pg_advisory_xact_lock_shared(${ROSTER_LOCK})`);
  await tx.execute(sql`set local lock_timeout to default`);
  const [now] = await tx.select({ state: writeQueue.state }).from(writeQueue).where(eq(writeQueue.id, item.id)).for("update");
  return now?.state === "waiting";
}

/** A try that may go through later: the item waits, or is stuck once it is old or tried often, and its bill with it. */
async function tryFailed(item: Item, b: Bill, code: string, sent: boolean, now: Date, tid: string | null = null): Promise<BillStep> {
  const next = afterFailedTry(item.tries + 1, item.createdAt, now);
  return db.transaction(async (tx): Promise<BillStep> => {
    if (!(await lockForFinish(tx, item))) return "stuck";
    await tx.update(writeQueue).set({ state: next.state, lastCode: short(code), lastIntuitTid: tid, sent, tries: item.tries + 1, lastTriedAt: now,
      nextTryAt: next.state === "waiting" ? next.nextTryAt : null, updatedAt: new Date() }).where(eq(writeQueue.id, item.id));
    await writeAudit({ actor: WORKER_ACTOR, action: next.state === "stuck" ? "roster.write.stuck" : "roster.write.retry", targetType: "write_queue", targetId: item.id,
      before: { state: item.state, tries: item.tries, code: item.lastCode }, after: { state: next.state, tries: item.tries + 1, code: short(code), sent, op: item.request.op } }, tx);
    const [marked] = await tx.update(qboBill).set({ lastCode: short(code), ...(next.state === "stuck" ? { state: "stuck" as const } : {}), updatedAt: new Date() })
      .where(and(eq(qboBill.id, b.id), inArray(qboBill.state, ["being_made", "stuck"]))).returning({ id: qboBill.id });
    if (marked && next.state === "stuck") {
      await writeAudit({ actor: WORKER_ACTOR, action: "bill.stuck", targetType: "qbo_bill", targetId: b.id, before: { state: b.state }, after: { state: "stuck", code: short(code), queueId: item.id } }, tx);
    }
    return next.state;
  });
}

/** The bill ends with nothing made: QuickBooks refused it, or it no longer fitted when its turn came. The item is closed only while it waits. */
async function refused(item: Item, b: Bill, code: string): Promise<BillStep> {
  await db.transaction(async (tx) => {
    if (await lockForFinish(tx, item)) {
      await tx.update(writeQueue).set({ state: "given_up", lastCode: short(code), tries: item.tries + 1, lastTriedAt: new Date(), nextTryAt: null, finishedAt: new Date(), updatedAt: new Date() }).where(eq(writeQueue.id, item.id));
    }
    const [ended] = await tx.update(qboBill).set({ state: "refused", lastCode: short(code), updatedAt: new Date() })
      .where(and(eq(qboBill.id, b.id), inArray(qboBill.state, ["being_made", "stuck"]))).returning({ id: qboBill.id });
    if (ended) await writeAudit({ actor: WORKER_ACTOR, action: "bill.refused", targetType: "qbo_bill", targetId: b.id, before: { state: b.state }, after: { state: "refused", code: short(code), queueId: item.id } }, tx);
  });
  return "refused";
}

/** What is kept of an invoice on its bill. */
export const invoiceColumns = (inv: RawInvoice) => ({ invoiceQboId: inv.qboId, invoiceNumber: inv.number, invoiceSyncToken: inv.syncToken });
/** Kept on a bill that is made when QuickBooks' total isn't the amount confirmed (sales tax, say): its row says so. */
export const totalCode = (b: Bill, inv: RawInvoice): string | null => (inv.totalCents === b.amountCents ? null : BILL_CODES.otherTotal);
/** What an audit row says of an invoice made: never the address it carries. */
export const invoiceFacts = (inv: RawInvoice) => ({ invoiceQboId: inv.qboId, number: inv.number, customerQboId: inv.customerQboId, totalCents: inv.totalCents });

/**
 * The invoice is made. Its id is kept on the item first, in a statement of its own that waits for nothing but that row, so
 * a finish cut off by a long roster read or a change of company still leaves the item saying what was made; the finish then
 * waits up to 4 minutes for the roster lock, inside its claim's 5-minute hold (the buy-outs' created(), for its reasons).
 */
async function created(item: Item, b: Bill, inv: RawInvoice, how: "sent" | "found"): Promise<BillStep> {
  await db.update(writeQueue).set({ resultQboId: inv.qboId, updatedAt: new Date() })
    .where(and(eq(writeQueue.id, item.id), inArray(writeQueue.state, ["waiting", "given_up"]), isNull(writeQueue.resultQboId)));
  try { return await finishCreated(item, b, inv, how, "10s"); } catch (e) {
    if (codeOf(e) !== "55P03") throw e;
    return finishCreated(item, b, inv, how, "4min");
  }
}
async function finishCreated(item: Item, b: Bill, inv: RawInvoice, how: "sent" | "found", wait: "10s" | "4min"): Promise<BillStep> {
  return db.transaction(async (tx): Promise<BillStep> => {
    const live = await lockForFinish(tx, item, wait);
    if (live) {
      await tx.update(writeQueue).set({ state: "done", lastIntuitTid: null, resultQboId: inv.qboId, tries: item.tries + 1, lastTriedAt: new Date(), nextTryAt: null, finishedAt: new Date(), updatedAt: new Date() }).where(eq(writeQueue.id, item.id));
      await writeAudit({ actor: WORKER_ACTOR, action: "roster.write.done", targetType: "write_queue", targetId: item.id,
        before: { state: item.state, tries: item.tries }, after: { state: "done", how, tries: item.tries + 1, op: item.request.op, resultQboId: inv.qboId } }, tx);
    }
    const [now] = await tx.select().from(qboBill).where(eq(qboBill.id, b.id)).for("update");
    // The next check who to bill found it first: nothing more to say.
    if (now!.state === "made" && now!.invoiceQboId === inv.qboId) return live ? "done" : "stuck";
    // Given up while it was on its way, the bill is made all the same, unless the family has been billed again since: it
    // then stays given up, naming its invoice. One a change of company ended stays ended, naming it too.
    const again = now!.state === "refused" && now!.lastCode === BILL_CODES.givenUp && !(await anotherLive(tx, now!));
    const stands = now!.state === "being_made" || now!.state === "stuck" || again;
    await tx.update(qboBill).set({ ...invoiceColumns(inv), ...(stands ? { state: "made" as const, lastCode: totalCode(b, inv) } : {}), updatedAt: new Date() }).where(eq(qboBill.id, b.id));
    if (stands) await markBuyoutMoneyStale(tx, b);
    await writeAudit({ actor: WORKER_ACTOR, action: stands ? "bill.made" : "bill.made_after_ending", targetType: "qbo_bill", targetId: b.id, before: { state: now!.state },
      after: { state: stands ? "made" : now!.state, ...invoiceFacts(inv), amountCents: b.amountCents, how, queueId: item.id, ...(live ? {} : { queue: "given_up" }) } }, tx);
    return live ? "done" : "stuck";
  });
}

/** Whether another live bill stands for this one's payment and family or student. */
export async function anotherLive(tx: Tx, b: Bill): Promise<boolean> {
  const [other] = await tx.select({ id: qboBill.id }).from(qboBill).where(and(b.requirementId === null ? isNull(qboBill.requirementId) : eq(qboBill.requirementId, b.requirementId),
    b.studentId === null ? and(eq(qboBill.familyId, b.familyId), isNull(qboBill.studentId)) : eq(qboBill.studentId, b.studentId), inArray(qboBill.state, [...LIVE_BILLS]))).limit(1);
  return other !== undefined;
}

/** Whether a bill still fits as its turn comes: its payment still asked of them and not waived, and the invoice still theirs to have on that customer; else the code its row reads. */
async function whyNotNow(tx: Tx, b: Bill, now: Date): Promise<{ code: string } | { code: null; who: Asked }> {
  const [r] = b.requirementId === null ? [] : await tx.select().from(requirement).where(eq(requirement.id, b.requirementId));
  if (!r) return { code: BILL_CODES.notAsked };
  const [who] = await everyoneAsked(r, tx, { familyId: b.familyId, studentId: b.studentId });
  if (!who) return { code: (await stillInFamily(tx, b)) ?? BILL_CODES.notAsked };
  if (who.waived) return { code: BILL_CODES.waived };
  if (who.cant !== null) return { code: BILL_CODES[who.cant] };
  // Linked to another customer since: the invoice confirmed was for the one it was linked to then.
  if (who.customerQboId !== b.customerQboId) return { code: BILL_CODES.unlinked };
  return b.dueOn < (await clubToday(now, tx)) ? { code: BILL_CODES.duePast } : { code: null, who };
}

/**
 * For a bill that waited over an hour (QuickBooks was disconnected, or down): whether they have an invoice that counts by
 * now, by the check's own rule. For a student ticked though their family had an invoice (`onFamily`), their own customer
 * alone is read: staff looked at the family's.
 */
async function invoicedSince(b: Bill, realmId: string, onFamily: boolean): Promise<boolean> {
  const [r] = b.requirementId === null ? [] : await db.select().from(requirement).where(eq(requirement.id, b.requirementId));
  const [who] = r ? await everyoneAsked(r, undefined, { familyId: b.familyId, studentId: b.studentId }) : [];
  if (!r || !who || who.customerQboId === null) return false; // whyNotNow() says why it isn't sent
  const raw = await qboInvoices(onFamily ? [b.customerQboId] : customersOf(who), { reason: "write_queue", realmId, retry: true, timeoutMs: READ_TIMEOUT_MS, signal: AbortSignal.timeout(READ_TIMEOUT_MS * 2) });
  const read = raw.map(rawInvoiceOf);
  if (read.includes(null)) throw new QboError("An invoice couldn't be read.", "bad_answer");
  return stopping(read as RawInvoice[], { itemQboId: b.itemQboId, countFrom: r.countInvoicesFrom ?? "", ours: { ids: new Set(), billIds: [b.id] } }).length > 0;
}
/** Of someone no longer asked: the student is in another family now, or they (or their family) aren't active; null for neither. */
async function stillInFamily(tx: Tx, b: Bill): Promise<string | null> {
  const [f] = (await tx.execute<{ active: boolean; moved: boolean }>(sql`select f.active and coalesce(s.active, true) as active, s.id is not null and s.active and s.family_id is distinct from f.id as moved
    from family f left join student s on s.id = ${b.studentId} where f.id = ${b.familyId}`));
  return !f ? BILL_CODES.inactive : f.moved ? BILL_CODES.moved : f.active ? null : BILL_CODES.inactive;
}

/** One try of a queued bill, by the queue's job: look first when one may already have been made, check it still fits, mark it as maybe sent, send. */
export async function sendBill(item: Item, now: Date): Promise<BillStep> {
  const w = item.request;
  if (!isBillWrite(w)) throw new Error("sendBill: not a bill");
  const [b] = await db.select().from(qboBill).where(eq(qboBill.id, w.billId));
  if (!b) throw new Error("sendBill: no such bill"); // none is ever deleted
  if (item.sent) {
    let found: RawInvoice | undefined;
    try {
      const raw = await qboInvoices([w.customerQboId], { reason: "write_queue", realmId: item.realmId, retry: true, timeoutMs: READ_TIMEOUT_MS, signal: AbortSignal.timeout(READ_TIMEOUT_MS * 2) });
      found = raw.map(rawInvoiceOf).find((i): i is RawInvoice => i !== null && i.note.includes(billNote(b.id)));
      // One whose note is the bill's but can't be read otherwise was made: sending again would make a second.
      if (!found && raw.some((r) => typeof r.PrivateNote === "string" && r.PrivateNote.includes(billNote(b.id)))) return tryFailed(item, b, "check_bad_answer", true, now);
    } catch (e) {
      if (!(e instanceof QboError)) throw e;
      return tryFailed(item, b, `check_${e.code}`, true, now, e.tid);
    }
    if (found) return created(item, b, found, "found");
  }
  if (now.getTime() - b.createdAt.getTime() > LATE_MS) {
    try {
      if (await invoicedSince(b, item.realmId, w.onFamily === true)) return refused(item, b, BILL_CODES.invoicedSince);
    } catch (e) {
      if (!(e instanceof QboError)) throw e;
      return tryFailed(item, b, `check_${e.code}`, item.sent, now, e.tid);
    }
  }
  // Under the roster lock, held shared: still on, still waiting, and still theirs. Marked as maybe sent before it goes, so
  // a try cut off mid-send is looked for by its id first.
  const ready = await db.transaction(async (tx): Promise<{ go: true; billEmail: string | undefined } | { go: false; code: string | null }> => {
    if (!(await lockForFinish(tx, item)) || !(await pluginOn("quickbooks", tx))) return { go: false, code: null };
    const fit = await whyNotNow(tx, b, now);
    if (fit.code !== null) return { go: false, code: fit.code };
    // Never sent yet, it carries the address that is theirs now: a guardian removed since it was asked for isn't named on
    // it. One that may have gone keeps its own, so the request ID stays the same request's.
    const billEmail = item.sent ? w.billEmail : fit.who.email ?? undefined;
    await tx.update(writeQueue).set({ sent: true, request: { ...w, billEmail }, updatedAt: new Date() }).where(eq(writeQueue.id, item.id));
    return { go: true, billEmail };
  });
  if (!ready.go) return ready.code === null ? "stuck" : refused(item, b, ready.code);
  let answer: Record<string, unknown>;
  try {
    const ask = { customerQboId: w.customerQboId, itemQboId: w.itemQboId, amountCents: w.amountCents, dueOn: w.dueOn, billedOn: w.billedOn, billId: b.id, billEmail: ready.billEmail };
    answer = await qboCreateBillInvoice(ask, { realmId: item.realmId, reason: "write_queue", mayWait: true, timeoutMs: SEND_TIMEOUT_MS, signal: AbortSignal.timeout(SEND_TIMEOUT_MS * 1.5),
      requestId: requestIdOf(item.requestKey, "invoice.bill", ask) });
  } catch (e) {
    if (!(e instanceof QboError)) throw e;
    const f = classify(e.code);
    if (f.kind === "retry") return tryFailed(item, b, e.code, item.sent || f.sent, now, e.tid);
    // The connection's own trouble is nobody's bill's: nothing was sent, and it waits as every other change does.
    if (f.kind === "not_connected" || f.kind === "needs_admin" || f.kind === "other_company") return tryFailed(item, b, e.code, item.sent, now, e.tid);
    return refused(item, b, e.code);
  }
  const inv = rawInvoiceOf(answer);
  // An answer the portal can't read may still be an invoice made: it is looked for before anything is sent again.
  return inv === null ? tryFailed(item, b, "bad_answer", true, now) : created(item, b, inv, "sent");
}

/** Give up on a bill's queue item (giveUpIn(), ../writes/queue.ts), in its transaction: the bill isn't live any more, and can be asked for again after the next check. */
export async function giveUpBill(tx: Tx, billId: string, o: { actor: Parameters<typeof writeAudit>[0]["actor"]; ip: string | null; permission: string; queueId: string }): Promise<void> {
  const [b] = await tx.select().from(qboBill).where(eq(qboBill.id, billId)).for("update");
  if (!b || (b.state !== "being_made" && b.state !== "stuck")) return;
  await tx.update(qboBill).set({ state: "refused", lastCode: BILL_CODES.givenUp, updatedAt: new Date() }).where(eq(qboBill.id, b.id));
  await writeAudit({ actor: o.actor, action: "bill.given_up", permission: o.permission, ip: o.ip, targetType: "qbo_bill", targetId: b.id,
    before: { state: b.state, code: b.lastCode }, after: { state: "refused", code: BILL_CODES.givenUp, queueId: o.queueId } }, tx);
}

/** Try again now on a stuck bill's item: it is on its way again. */
export const billWaitsAgain = (tx: Tx, billId: string) => tx.update(qboBill).set({ state: "being_made", updatedAt: new Date() }).where(and(eq(qboBill.id, billId), or(eq(qboBill.state, "stuck"), eq(qboBill.state, "being_made"))));
