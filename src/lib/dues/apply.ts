// Writing what a payment service said of one dues payment (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md,
// sections 4 and 5): a payment moves only forward, one at a time, each change with its audit row in the same transaction.
// The service's word was read back from it just now, never taken from a notice or a return address. Used by a family's
// Check again and Cancel (./mine.ts), by the webhook and the worker (./read-back.ts) and by Mark paid (./close-for-mark.ts), so it is parent code
// (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts): it answers nothing about the payment.
import "server-only";
import { eq } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { duesPayment, duesPaymentLine, duesPaymentMail } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import type { DuesPaymentStanding } from "@/plugins/types";
import { offTheDues } from "./rules";

const SYSTEM: Actor = { door: "system", id: null, label: "dues" };
type Row = typeof duesPayment.$inferSelect;
/** Who closed it and why, when a person did or its page was never made. */
export type ClosedBy = { actor?: Actor; ip?: string | null; /** The permission staff closed it under. */ permission?: string; why: "cancelled" | "no_payment_page" | "not_paid" | "marked_paid"; /** Only while no page was kept for it: one kept since can be paid, so its service is asked instead. */ noPage?: true };

const whole = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 2_147_483_647;

/** Writes what the service said of one payment, if it moves the payment forward. Answers whether anything changed. */
export async function applyDues(paymentId: string, said: DuesPaymentStanding, now: Date, by?: ClosedBy): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [p] = await tx.select().from(duesPayment).where(eq(duesPayment.id, paymentId)).for("update");
    if (!p) return false;
    const live = p.state === "open" || p.state === "clearing";
    const target = { targetType: "dues_payment", targetId: p.id };
    if (said.state === "open") return false;
    if (said.state === "clearing") {
      if (p.state !== "open") return false;
      await tx.update(duesPayment).set({ state: "clearing", updatedAt: now }).where(eq(duesPayment.id, p.id));
      await writeAudit({ actor: SYSTEM, action: "dues.payment.clearing", ...target, before: { state: p.state }, after: { state: "clearing", plugin: p.plugin } }, tx);
      return true;
    }
    if (said.state === "expired") {
      // Money taken on it is a person's to settle: never closed as if nothing was charged.
      if (!live || (p.takenCents ?? 0) > 0 || (by?.noPage && p.providerRef !== null)) return false;
      await tx.update(duesPayment).set({ state: "closed", closedAt: now, updatedAt: now }).where(eq(duesPayment.id, p.id));
      await notUnderway(tx, p.id);
      await writeAudit({ actor: by?.actor ?? SYSTEM, action: "dues.payment.closed", ...(by?.permission ? { permission: by.permission } : {}), ...target, ip: by?.ip ?? null, before: { state: p.state }, after: { state: "closed", plugin: p.plugin, why: by?.why ?? "not_paid" } }, tx);
      return true;
    }
    const taken = said.takenCents, refunded = said.refundedCents;
    // An amount the service can't give is nothing to believe: read again later.
    if (!whole(taken) || !whole(refunded)) return false;
    const allBack = said.state === "refunded" || (taken > 0 && refunded >= taken);
    if (live && !allBack && taken < p.totalCents) {
      // Less than the total: never paid. It stays as it is, and the audit log says so once for each amount.
      if (p.takenCents === taken) return false;
      await tx.update(duesPayment).set({ takenCents: taken, updatedAt: now }).where(eq(duesPayment.id, p.id));
      await writeAudit({ actor: SYSTEM, action: "dues.payment.paid_short", ...target, after: { plugin: p.plugin, takenCents: taken, totalCents: p.totalCents } }, tx);
      return false;
    }
    if (live && !allBack) {
      // The moment it is written, not `now`, which a caller took before it asked the service: a waiver made meanwhile came first.
      await tx.update(duesPayment).set({ state: "paid", takenCents: taken, paidAt: new Date(), updatedAt: now }).where(eq(duesPayment.id, p.id));
      await notUnderway(tx, p.id);
      // One email, to the guardian who paid (./paid-mail.ts sends it). A payment moves to paid once, so there is never a second.
      await tx.insert(duesPaymentMail).values({ paymentId: p.id, toParentId: p.startedBy });
      await writeAudit({ actor: SYSTEM, action: "dues.payment.paid", ...target, before: { state: p.state }, after: { state: "paid", plugin: p.plugin, family: String(p.familyId), takenCents: taken } }, tx);
      await partBack(tx, p, taken, refunded, now);
      return true;
    }
    if (allBack && (live || p.state === "paid")) {
      await tx.update(duesPayment).set({ state: "refunded", takenCents: taken, refundedCents: refunded, paidAt: p.paidAt ?? now, closedAt: now, updatedAt: now }).where(eq(duesPayment.id, p.id));
      await tx.update(duesPaymentLine).set({ underway: false, refundedCents: duesPaymentLine.cents }).where(eq(duesPaymentLine.paymentId, p.id));
      await writeAudit({ actor: SYSTEM, action: "dues.payment.refunded", ...target, before: { state: p.state, refundedCents: p.refundedCents }, after: { state: "refunded", plugin: p.plugin, takenCents: taken, refundedCents: refunded } }, tx);
      return true;
    }
    return p.state === "paid" ? partBack(tx, p, taken, refunded, now) : false;
  });
}

const notUnderway = (tx: Tx, paymentId: string) => tx.update(duesPaymentLine).set({ underway: false }).where(eq(duesPaymentLine.paymentId, paymentId));

/**
 * A part of a paid payment given back. With one line it is that line's; with several, nobody has said whose it was, so
 * the lines stand and only the payment keeps the amount, until staff say (./settle.ts). What was paid over the dues goes
 * back first, and takes nothing off the line.
 */
async function partBack(tx: Tx, p: Row, taken: number, refunded: number, now: Date): Promise<boolean> {
  if (refunded <= p.refundedCents) return false;
  await tx.update(duesPayment).set({ refundedCents: refunded, updatedAt: now }).where(eq(duesPayment.id, p.id));
  const lines = await tx.select({ id: duesPaymentLine.id, cents: duesPaymentLine.cents }).from(duesPaymentLine).where(eq(duesPaymentLine.paymentId, p.id));
  if (lines.length === 1) await tx.update(duesPaymentLine).set({ refundedCents: offTheDues({ duesCents: p.duesCents, takenCents: taken, refundedCents: refunded }) }).where(eq(duesPaymentLine.id, lines[0]!.id));
  await writeAudit({ actor: SYSTEM, action: "dues.payment.refunded", targetType: "dues_payment", targetId: p.id,
    before: { refundedCents: p.refundedCents }, after: { state: "paid", plugin: p.plugin, refundedCents: refunded, lines: lines.length } }, tx);
  return true;
}
