// Writing what a plugin said of one order (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 4): an
// order moves only forward, waiting to paid, refunded or expired, and paid to refunded, one order at a time, each change
// with its audit row in the same transaction. The plugin's word was read back from it just now, never taken from a
// notice. Answers nothing about the order. Used by "Check again" on a family's own order (./states.ts) and by the
// webhook and the worker (./read-back.ts), so it is parent code (PARENT_CODE_ELSEWHERE in
// tests/integration/page-guards.test.ts): it reads no family's data to return.
import "server-only";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { storeBuyer, storeOption, storeOrder, storeOrderLine, storeReceiptMail } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { removeAddressOf } from "./shipping";
import { installedPlugin } from "@/plugins/index";
import type { AppFamilyId } from "@/lib/families/ids";
import type { StoreOrderStanding } from "@/plugins/types";

const SYSTEM = { door: "system" as const, id: null, label: "store" };

/**
 * What one order's change does to its sizes, in the sizes' id order (the order checkout locks them in): paid takes the
 * pieces out of stock; closed unpaid gives the hold back. Given the caller's transaction, which has the order locked:
 * also what staff's Mark paid and Cancel this order do at the booster table (src/lib/store/table.ts).
 */
export async function moveStock(tx: Tx, orderId: string, paid: boolean): Promise<void> {
  const lines = await tx.select({ optionId: storeOrderLine.optionId, quantity: storeOrderLine.quantity }).from(storeOrderLine)
    .where(eq(storeOrderLine.orderId, orderId)).orderBy(asc(storeOrderLine.optionId));
  for (const l of lines) {
    await tx.update(storeOption).set({
      held: sql`greatest(0, ${storeOption.held} - ${l.quantity})`,
      ...(paid ? { stock: sql`case when ${storeOption.stock} is null then null else greatest(0, ${storeOption.stock} - ${l.quantity}) end` } : {}),
      updatedAt: new Date(),
    }).where(eq(storeOption.id, l.optionId));
  }
}

/**
 * The other way, for a payment marked by hand that staff undo (undoPaidAtTable(), src/lib/store/table.ts): the pieces go
 * back to stock, where it is counted, and are held for the order again. In the sizes' id order, as moveStock().
 */
export async function holdAgain(tx: Tx, orderId: string): Promise<void> {
  const lines = await tx.select({ optionId: storeOrderLine.optionId, quantity: storeOrderLine.quantity }).from(storeOrderLine)
    .where(eq(storeOrderLine.orderId, orderId)).orderBy(asc(storeOrderLine.optionId));
  for (const l of lines) {
    // A size with no count has a null stock, and null plus the pieces stays null.
    await tx.update(storeOption).set({ held: sql`${storeOption.held} + ${l.quantity}`, stock: sql`${storeOption.stock} + ${l.quantity}`, updatedAt: new Date() })
      .where(eq(storeOption.id, l.optionId));
  }
}

/**
 * What the plugin took and the sales tax in it, as the order keeps them: each only as a whole number of cents that can
 * be so (the tax never more than what was taken, nor known without it), else null, not known. Never worked out.
 */
export function takenOf(said: StoreOrderStanding): { takenCents: number | null; taxCents: number | null } {
  const cents = (n: number | null | undefined) => (typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 2_147_483_647 ? n : null);
  const takenCents = cents(said.paidCents), tax = cents(said.taxCents);
  return { takenCents, taxCents: takenCents !== null && tax !== null && tax <= takenCents ? tax : null };
}

/**
 * An order with a code that is over: its plugin tidies away what it made for the discount (Stripe's coupon). Called once
 * the change is saved, never inside its transaction. A failure changes nothing, is told to no one and isn't tried again:
 * what is left can be used by no other order.
 */
export async function discountOver(pluginKey: string, orderId: string): Promise<void> {
  try { await installedPlugin(pluginKey)?.slots["store.orders"]?.discountOver?.(orderId); } catch { /* left there */ }
}

/** An order's family for its audit row; a buyer's order in the public shop has none, and says nothing. */
export const familyOf = (o: { familyId: AppFamilyId | null }): { family?: string } => (o.familyId === null ? {} : { family: String(o.familyId) });

/** Queues the one receipt of a buyer's order (./receipt-mail.ts sends it), in the transaction that marks it paid or staff's Send again. Nothing for one whose details are removed, or already queued. */
export async function queueReceipt(tx: Tx, orderId: string, now: Date): Promise<boolean> {
  const [kept] = await tx.select({ id: storeBuyer.orderId }).from(storeBuyer).where(and(eq(storeBuyer.orderId, orderId), isNull(storeBuyer.removedAt))).for("update");
  if (!kept) return false;
  const again = { status: "queued" as const, tries: 0, reason: null, sentAt: null, nextTryAt: null, lastTriedAt: null, tryUncounted: false, createdAt: now };
  const rows = await tx.insert(storeReceiptMail).values({ orderId, createdAt: now })
    .onConflictDoUpdate({ target: storeReceiptMail.orderId, set: again, setWhere: ne(storeReceiptMail.status, "queued") }).returning({ id: storeReceiptMail.id });
  return rows.length > 0;
}

/** Writes what the plugin said of one order, if it moves the order forward. Answers whether anything changed. */
export async function applyOne(orderId: string, said: StoreOrderStanding, now: Date): Promise<boolean> {
  const over: { plugin?: string } = {};
  const changed = await writeOne(orderId, said, now, over);
  if (over.plugin) await discountOver(over.plugin, orderId);
  return changed;
}

/** The writing itself, in one transaction. `over` is given the plugin of an order with a code that stopped waiting. */
async function writeOne(orderId: string, said: StoreOrderStanding, now: Date, over: { plugin?: string }): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [o] = await tx.select().from(storeOrder).where(eq(storeOrder.id, orderId)).for("update");
    if (!o) return false;
    const took = said.state === "paid" || said.state === "refunded";
    if (o.state === "waiting" && took && said.paidCents !== null && said.paidCents < o.totalCents) {
      // Less than the order's total: never marked paid. It stays waiting, and the treasurer sees why in the audit log.
      await writeAudit({ actor: SYSTEM, action: "store.order.paid_short", targetType: "store_order", targetId: o.id,
        after: { plugin: o.payPlugin, paidCents: said.paidCents, totalCents: o.totalCents } }, tx);
      return false;
    }
    if (o.state === "waiting" && o.codeId !== null && o.payPlugin !== null && (took || said.state === "expired")) over.plugin = o.payPlugin;
    if (o.state === "waiting" && took) {
      const next = said.state === "refunded" ? "refunded" : "paid", taken = takenOf(said);
      await moveStock(tx, o.id, true);
      await tx.update(storeOrder).set({ state: next, ...taken, paidAt: now, closedAt: next === "refunded" ? now : null, updatedAt: now }).where(eq(storeOrder.id, o.id));
      await writeAudit({ actor: SYSTEM, action: said.state === "paid" ? "store.order.paid" : "store.order.refunded", targetType: "store_order", targetId: o.id,
        before: { state: o.state }, after: { state: said.state, plugin: o.payPlugin, ...familyOf(o), paidCents: said.paidCents, taxCents: taken.taxCents } }, tx);
      if (next === "paid" && o.familyId === null) await queueReceipt(tx, o.id, now);
      return true;
    }
    if (o.state === "waiting" && said.state === "expired") {
      await moveStock(tx, o.id, false);
      await tx.update(storeOrder).set({ state: "expired", closedAt: now, updatedAt: now }).where(eq(storeOrder.id, o.id));
      await writeAudit({ actor: SYSTEM, action: "store.order.expired", targetType: "store_order", targetId: o.id, before: { state: o.state }, after: { state: "expired", plugin: o.payPlugin } }, tx);
      await removeAddressOf(tx, o.id, SYSTEM);
      return true;
    }
    if (o.state === "paid" && said.state === "refunded") {
      // What was charged stays as it was kept when the order was paid, and not known for one paid before it was kept.
      await tx.update(storeOrder).set({ state: "refunded", closedAt: now, updatedAt: now }).where(eq(storeOrder.id, o.id));
      await writeAudit({ actor: SYSTEM, action: "store.order.refunded", targetType: "store_order", targetId: o.id,
        before: { state: o.state, pickedUp: o.pickedUpAt !== null }, after: { state: "refunded", plugin: o.payPlugin, paidCents: o.takenCents, taxCents: o.taxCents } }, tx);
      // Paid and refunded before its receipt went: none is sent.
      if (o.familyId === null) await tx.delete(storeReceiptMail).where(and(eq(storeReceiptMail.orderId, o.id), eq(storeReceiptMail.status, "queued")));
      return true;
    }
    return false;
  });
}
