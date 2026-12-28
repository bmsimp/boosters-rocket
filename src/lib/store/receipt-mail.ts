// Staff and the worker only: a buyer's one receipt (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 6).
// Parent code never imports it (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts): it reads the address and names of any buyer. A receipt is queued in
// store_receipt_mail in the transaction that marks it paid (queueReceipt(), ./apply.ts), so a notice, Check again
// and the store job together send one; the worker sends them a batch at each wake, reading the order again right
// before. It goes to the address the buyer typed, says nothing of whether the portal knows it, and neither the address nor
// a name is ever audited.
import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { storeBuyer, storeOrder, storeOrderLine, storeReceiptMail } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { env } from "@/env";
import { formatMoney } from "@/lib/cents";
import { shopReceiptMail } from "@/lib/mail/messages";
import { startMailRun } from "@/lib/mail/queue";
import { currentBrand, sendMail } from "@/lib/mail/send";
import { mailWorking } from "@/lib/mail/settings";
import { queueReceipt } from "./apply";
import { shopPickUp } from "./public-shop";
import { orderNumber, taxOf } from "./rules";
import { shopOrderPath } from "./shop-link";
import type { Done, StaffOp } from "./staff";

export const RECEIPT_MAIL_JOB = "store.receipt_mail";
/** Only one wake sends at a time (push has 7461061, the dues payments' mail 7461062). */
const SEND_LOCK = 7461063;
const ACTOR: Actor = { door: "system", id: null, label: "store mail" };
/** A receipt queued longer than this hasn't gone: outgoing mail isn't working, and staff are told so. */
const LATE_MS = 15 * 60_000;

/** How a buyer's receipt stands: none owed, about to go, gone, still tried, or given up on. */
export type ReceiptStanding = "none" | "queued" | "sent" | "trying" | "failed";
export const receiptStanding = (r: Pick<typeof storeReceiptMail.$inferSelect, "status" | "reason" | "createdAt"> | null, now = new Date()): ReceiptStanding =>
  r === null ? "none" : r.status !== "queued" ? r.status : r.reason !== null || now.getTime() - r.createdAt.getTime() > LATE_MS ? "trying" : "queued";

/** What one receipt says and to whom, as things are now; null when none is owed any more (refunded, or its buyer's details removed). */
async function receiptFor(orderId: string) {
  const [row] = await db.select({ o: storeOrder, email: storeBuyer.email }).from(storeBuyer).innerJoin(storeOrder, eq(storeOrder.id, storeBuyer.orderId))
    .where(and(eq(storeOrder.id, orderId), eq(storeOrder.state, "paid")));
  if (!row?.email) return null;
  const { o } = row, tax = taxOf(o);
  const lines = await db.select().from(storeOrderLine).where(eq(storeOrderLine.orderId, o.id)).orderBy(asc(storeOrderLine.createdAt), asc(storeOrderLine.id));
  return { to: row.email, data: {
    number: orderNumber(o.id), pickUp: await shopPickUp(), link: `${env.APP_URL.replace(/\/+$/, "")}${shopOrderPath(o.id)}`,
    items: lines.map((l) => `${l.itemName}, ${l.optionName}: ${l.quantity} at ${formatMoney(l.priceCents)}`),
    tax: tax && tax.taxCents > 0 ? { amount: formatMoney(tax.taxCents), added: tax.added } : null, total: formatMoney(tax ? tax.takenCents : o.totalCents),
  } };
}

/** One wake's share of the receipts, while outgoing mail works. The order, the batch, the tries and the waits are every queue's (startMailRun(), src/lib/mail/queue.ts), so one buyer's bad address never holds up another's receipt. Audited once per wake that sent or tried something, in counts. `now` is for tests. */
export async function sendReceipts(now: Date = new Date()): Promise<{ sent: number; failed: number; retrying: number }> {
  const none = { sent: 0, failed: 0, retrying: 0 };
  if (!(await mailWorking())) return none;
  return db.transaction(async (lockTx) => {
    const [lock] = (await lockTx.execute(sql`select pg_try_advisory_xact_lock(${SEND_LOCK}) as locked`)) as unknown as { locked: boolean }[];
    if (!lock?.locked) return none;
    const run = await startMailRun(storeReceiptMail, now);
    if (run.idle) return none;
    const brand = await currentBrand();
    for (const id of run.due) {
      const [row] = await db.select().from(storeReceiptMail).where(and(eq(storeReceiptMail.id, id), eq(storeReceiptMail.status, "queued")));
      if (!row) continue;
      const m = await receiptFor(row.orderId);
      if (!m) { await run.drop(id); continue; }
      const out = await sendMail(shopReceiptMail(brand, m.to, m.data), { purpose: "shop_receipt", actor: ACTOR });
      if (out.ok) await run.went(id);
      else if (await run.didntGo(row, out)) break;
    }
    const { sent, failed, retrying } = await run.end();
    if (sent + failed + retrying > 0) await writeAudit({ actor: ACTOR, action: "store.receipt.mail.sent", targetType: "store_order", after: { sent, failed, retrying } });
    return { sent, failed, retrying };
  });
}

/** Send the receipt again: queues it once more, for a buyer's paid order whose details are kept. Two presses at once find one already queued, so one goes. `store.receipt.sent_again`. */
export async function sendReceiptAgain(orderId: string, op: StaffOp): Promise<Done> {
  return db.transaction(async (tx) => {
    const [o] = await tx.select({ state: storeOrder.state, familyId: storeOrder.familyId }).from(storeOrder).where(eq(storeOrder.id, orderId)).for("update");
    const [b] = o && o.familyId === null ? await tx.select().from(storeBuyer).where(eq(storeBuyer.orderId, orderId)).for("update") : [];
    if (!o || !b || o.state !== "paid") return { ok: false as const, errors: ["Only a paid order from the public shop has a receipt to send. Reload the page."] };
    if (b.removedAt !== null) return { ok: false as const, errors: ["The buyer's email address has been removed, so there's nowhere to send it."] };
    if (!(await queueReceipt(tx, orderId, new Date()))) return { ok: false as const, errors: ["The receipt is already waiting to go. The portal keeps trying."] };
    await writeAudit({ actor: op.actor, action: "store.receipt.sent_again", permission: op.permission, targetType: "store_order", targetId: orderId, ip: op.ip }, tx);
    return { ok: true as const, message: "The receipt is on its way again." };
  });
}
