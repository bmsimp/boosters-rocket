// Staff only: orders paid at the booster table (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3,
// slice C2), the portal's own store's way to pay while no accounting system takes payment: Mark paid (the amount
// received, the club's date and a note for staff, as payments by hand are), Undo this payment, and Cancel this order,
// which gives its stock back; one family's orders for its staff page; and every order as CSV lines for the pickup table. It reads every
// family's orders and their staff notes, so no parent code may import it (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts). Every write is one transaction with its audit row.
import "server-only";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { family, storeBuyer, storeOrder, storeOrderLine } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { csvLine } from "@/lib/audit/csv";
import type { AppFamilyId } from "@/lib/families/ids";
import { recordNameWords } from "@/lib/families/words";
import { formatMoney } from "@/lib/cents";
import { isCalendarDate } from "@/lib/seasons/progress";
import { typedCents } from "@/lib/seasons/setup";
import { clubToday } from "@/lib/settings/club";
import { familyOf, holdAgain, moveStock } from "./apply";
import { orderWords, shipOf, sourceText, STORE_NOTE_MAX, taxOf, type OrderShip, type OrderState } from "./rules";
import { removeAddressOf } from "./shipping";
import { buyerWords, ORDERS_SHOWN_MAX, ordersWhere, type Done, type OrdersShown, type SoldTo, type StaffOp } from "./staff";
import { holdStoreWhere, sourceOf, storeWhere } from "./where";

/** Mark paid's three fields, as the Drawer sends them (the same as payments by hand: src/app/staff/(app)/seasons/paid-forms.tsx). */
export type PaidInput = { amount: string; paidOn: string; note: string };

const NOT_AT_TABLE = "That order isn't waiting to be paid at the booster table any more. Reload the page.";

/** Mark paid's fields, checked: the amount in dollars and cents, at least the order's total; a date not after today; a short note. */
async function checkPaid(input: PaidInput): Promise<{ ok: true; cents: number; paidOn: string; note: string | null } | { ok: false; errors: string[] }> {
  const cents = typedCents(input.amount);
  if (cents === null || cents > 10_000_000) return { ok: false, errors: ["Enter the amount received in dollars and cents, such as 58 or 58.00."] };
  if (!isCalendarDate(input.paidOn)) return { ok: false, errors: ["Enter the date it was paid as a day on the calendar."] };
  if (input.paidOn > (await clubToday())) return { ok: false, errors: ["The date it was paid can't be in the future."] };
  if (input.note.trim().length > STORE_NOTE_MAX) return { ok: false, errors: [`The note is too long (${STORE_NOTE_MAX} characters at most).`] };
  const note = sourceText(input.note, STORE_NOTE_MAX);
  return { ok: true, cents, paidOn: input.paidOn, note: note || null };
}

/**
 * Marks an order paid at the booster table: only one waiting there (`table`), never one a store service or the books
 * take payment for. Its pieces come out of stock and its hold, as a paid order's do (moveStock()); the amount, date,
 * note and who marked it are kept on the order. An amount below its total is refused: an order is paid in full or not
 * at all. `store.order.paid_by_hand`, in the same transaction.
 */
export async function markPaidAtTable(orderId: string, input: PaidInput, staffUserId: string, op: StaffOp): Promise<Done> {
  const checked = await checkPaid(input);
  if (!checked.ok) return checked;
  return db.transaction(async (tx) => {
    const [o] = await tx.select().from(storeOrder).where(and(eq(storeOrder.id, orderId), eq(storeOrder.state, "table"))).for("update");
    if (!o) return { ok: false as const, errors: [NOT_AT_TABLE] };
    if (checked.paidOn < (await clubToday(o.createdAt))) return { ok: false as const, errors: ["The date it was paid can't be before the order was placed."] };
    if (checked.cents < o.totalCents) return { ok: false as const, errors: [`That's less than the order's total of ${formatMoney(o.totalCents)}. Mark it paid once it's paid in full.`] };
    const now = new Date();
    await moveStock(tx, o.id, true);
    await tx.update(storeOrder).set({ state: "paid", paidAt: now, paidBy: staffUserId, paidCents: checked.cents, paidOn: checked.paidOn, staffNote: checked.note, updatedAt: now })
      .where(eq(storeOrder.id, o.id));
    await writeAudit({ actor: op.actor, action: "store.order.paid_by_hand", permission: op.permission, targetType: "store_order", targetId: o.id,
      before: { state: o.state }, after: { state: "paid", ...familyOf(o), amountCents: checked.cents, paidOn: checked.paidOn, ...(checked.note ? { note: checked.note } : {}) }, ip: op.ip }, tx);
    return { ok: true as const, message: "Marked paid. The family sees it as ready to pick up." };
  });
}

const NOT_BY_HAND = "Only an order marked paid by hand can be undone here. Reload the page.";

/**
 * Undoes Mark paid (issue #339): only an order marked paid by hand and not picked up, of the store the club has now. It
 * goes back to `table`, its pieces to stock and its hold (holdAgain()), with the mark and its note taken off the order;
 * `store.order.unmarked_paid` keeps them in its `before`. Where the store is, is held as checkout holds it, and before
 * the order, so no order opens again while the store moves.
 */
export async function undoPaidAtTable(orderId: string, op: StaffOp): Promise<Done> {
  return db.transaction(async (tx) => {
    await holdStoreWhere(tx);
    const source = sourceOf(await storeWhere(tx));
    const [o] = await tx.select().from(storeOrder).where(eq(storeOrder.id, orderId)).for("update");
    if (!o || o.state !== "paid" || o.paidBy === null || o.payPlugin !== null) return { ok: false as const, errors: [NOT_BY_HAND] };
    if (o.pickedUpAt !== null) return { ok: false as const, errors: ["That order is picked up. Undo picked up first, then undo the payment."] };
    if (o.source !== source) return { ok: false as const, errors: ["The club's store has moved since this order was placed, so its payment can't be undone."] };
    await holdAgain(tx, o.id);
    await tx.update(storeOrder).set({ state: "table", paidAt: null, paidBy: null, paidCents: null, paidOn: null, staffNote: null, updatedAt: new Date() }).where(eq(storeOrder.id, o.id));
    await writeAudit({ actor: op.actor, action: "store.order.unmarked_paid", permission: op.permission, targetType: "store_order", targetId: o.id,
      before: { state: o.state, amountCents: o.paidCents, paidOn: o.paidOn, markedAt: o.paidAt?.toISOString(), markedBy: o.paidBy, ...(o.staffNote ? { note: o.staffNote } : {}) },
      after: { state: "table", ...familyOf(o) }, ip: op.ip }, tx);
    return { ok: true as const, message: "Payment undone. The order is waiting to be paid at the booster table again." };
  });
}

/** Cancels an order waiting to be paid at the booster table: its stock goes back to the store. `store.order.cancelled`. */
export async function cancelAtTable(orderId: string, staffUserId: string, op: StaffOp): Promise<Done> {
  return db.transaction(async (tx) => {
    const [o] = await tx.select().from(storeOrder).where(and(eq(storeOrder.id, orderId), eq(storeOrder.state, "table"))).for("update");
    if (!o) return { ok: false as const, errors: [NOT_AT_TABLE] };
    return cancelIn(tx, o, staffUserId, op);
  });
}

/**
 * The cancelling itself, in the caller's transaction, of an order it has locked FOR UPDATE and checked may be cancelled:
 * cancelAtTable() above, and staff's close of an order whose books hold no invoice for it (the slot `store.stuckOrders`,
 * src/plugins/quickbooks/store/close.ts, whose `extra` says why in the audit row).
 */
export async function cancelIn(tx: Tx, o: Pick<typeof storeOrder.$inferSelect, "id" | "state" | "familyId">, staffUserId: string, op: StaffOp, extra: Record<string, unknown> = {}): Promise<Done> {
  const now = new Date();
  await moveStock(tx, o.id, false);
  await tx.update(storeOrder).set({ state: "cancelled", closedAt: now, cancelledBy: staffUserId, updatedAt: now }).where(eq(storeOrder.id, o.id));
  await writeAudit({ actor: op.actor, action: "store.order.cancelled", permission: op.permission, targetType: "store_order", targetId: o.id,
    before: { state: o.state }, after: { state: "cancelled", why: "by_staff", ...familyOf(o), ...extra }, ip: op.ip }, tx);
  await removeAddressOf(tx, o.id, op.actor);
  return { ok: true, message: "Cancelled. Its items are back in the store." };
}

/** One order on a family's staff page: what, for whom, where it stands, and how it was paid at the table. */
export type FamilyOrder = { id: string; state: OrderState; pickedUp: boolean; ship: OrderShip; totalCents: number; tax: ReturnType<typeof taxOf>; placedAt: Date; items: string; forNames: string; paidOn: string | null; staffNote: string | null };

/** One family's orders, newest first, for its staff page (the store spec, section 3). The caller audits the read. */
export async function familyOrdersForStaff(familyId: AppFamilyId): Promise<FamilyOrder[]> {
  const orders = await db.select().from(storeOrder).where(eq(storeOrder.familyId, familyId)).orderBy(desc(storeOrder.createdAt), desc(storeOrder.id)).limit(100);
  if (orders.length === 0) return [];
  const lines = await db.select().from(storeOrderLine).where(inArray(storeOrderLine.orderId, orders.map((o) => o.id))).orderBy(asc(storeOrderLine.id));
  return orders.map((o) => {
    const mine = lines.filter((l) => l.orderId === o.id);
    return { id: o.id, state: o.state, pickedUp: o.pickedUpAt !== null, ship: shipOf(o), totalCents: o.totalCents, tax: taxOf(o), placedAt: o.createdAt, paidOn: o.paidOn, staffNote: o.staffNote,
      items: mine.map((l) => `${l.itemName} ${l.optionName} ×${l.quantity}`).join(", "), forNames: [...new Set(mine.map((l) => l.forName))].join(", ") };
  });
}

/** The CSV's columns: one line for each order's line, so the pickup table can bag each piece for whom it is for. */
export const ORDERS_CSV_HEADER = ["Order", "Placed", "Family", "For", "Item", "Size", "Quantity", "Price", "Order total", "State", "Paid on", "Staff note", "Code", "Discount", "Sales tax", "Amount taken", "Shipping", "Sent on", "Email", "Sold in"];

/**
 * Every order Store orders shows for `show` (at most ORDERS_SHOWN_MAX), oldest first, as CSV lines: a line for each
 * order line, the family by its record's name. Cells are made safe for a spreadsheet by csvLine() (a cell that would run
 * as a formula starts with an apostrophe). Sales tax and Amount taken, as the store service gave them, are on an order's
 * first line only, so a column adds up; empty when they aren't known. So are Shipping and the club's date it was sent on,
 * for an order to ship. Email is a public shop buyer's, as they typed it, and Sold in says which orders are theirs; an order's address is never here (addressesCsv(), ./sending.ts). The caller audits the download.
 */
export async function ordersCsv(show: OrdersShown, to: SoldTo = "everyone"): Promise<{ lines: string[]; orders: number }> {
  const orders = await db.select({ o: storeOrder, familyName: family.name, b: storeBuyer }).from(storeOrder).leftJoin(family, eq(family.id, storeOrder.familyId)).leftJoin(storeBuyer, eq(storeBuyer.orderId, storeOrder.id))
    .where(ordersWhere(show, to)).orderBy(asc(storeOrder.createdAt), asc(storeOrder.id)).limit(ORDERS_SHOWN_MAX);
  const lines = orders.length ? await db.select().from(storeOrderLine).where(inArray(storeOrderLine.orderId, orders.map((r) => r.o.id))).orderBy(asc(storeOrderLine.id)) : [];
  const out: string[] = [];
  for (const { o, familyName, b } of orders) {
    const bought = o.familyId === null, name = bought ? buyerWords(b?.name ?? null) : recordNameWords(familyName ?? "", "family");
    const state = orderWords(o.state, o.pickedUpAt !== null, shipOf(o)).words;
    const placed = await clubToday(o.createdAt);
    const sentOn = o.sentAt ? await clubToday(o.sentAt) : "";
    // The code, its discount, the tax, what was taken, the shipping and the day it was sent are the order's, so on its first line only: a column of them adds up.
    for (const [i, l] of lines.filter((x) => x.orderId === o.id).entries()) {
      const once = (cents: number | null) => (i === 0 && cents !== null ? formatMoney(cents) : "");
      out.push(csvLine([o.id.slice(0, 8), placed, name, bought ? (b?.pickupName ?? "") : l.forName, l.itemName, l.optionName, l.quantity, formatMoney(l.priceCents), formatMoney(o.totalCents), state, o.paidOn ?? "", o.staffNote ?? "",
        i === 0 ? o.codeWords ?? "" : "", once(o.discountCents), once(o.taxCents), once(o.takenCents), once(o.shipCents), i === 0 ? sentOn : "", b?.email ?? "", bought ? "Public shop" : "Store"]));
    }
  }
  return { lines: out, orders: orders.length };
}
