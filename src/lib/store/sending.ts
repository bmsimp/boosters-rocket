// Staff only: sending the store orders to ship (docs/superpowers/specs/2026-12-22-store-shipping-design.md, slice H2):
// where each goes, Mark as sent and its undo, a correction of an address, and the addresses as a CSV for a label
// service. It reads every family's addresses, so no parent code may import it (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts), and whoever shows them audits it first. Every write is one transaction with
// its audit row, which never holds an address or a tracking number. None of it asks whether the club ships now: an
// order placed while it did is still sent after shipping is turned off.
import "server-only";
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { storeOrder, storeOrderAddress, storeOrderMail } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { csvLine } from "@/lib/audit/csv";
import { familyOf } from "./apply";
import { emailsOf } from "./sent-mail";
import { shippingSetting } from "./shipping";
import { ADDRESS_FIELDS, CARRIER_NAMES, checkAddress, checkSent, trackingLink, type AddressErrors, type ShipAddress } from "./shipping-rules";
import { ORDERS_SHOWN_MAX, toShip, type Done, type StaffOp } from "./staff";

const NOT_TO_SEND = "That order isn't waiting to be sent any more. Reload the page.";
type AddressRow = typeof storeOrderAddress.$inferSelect;
const asAddress = (a: AddressRow): ShipAddress => ({ name: a.name, line1: a.line1, line2: a.line2 ?? "", city: a.city, state: a.state, zip: a.zip });

/** Whether Store orders has its To ship view: the club ships, or ever took an order to ship. */
export async function showsToShip(): Promise<boolean> {
  if ((await shippingSetting()).on) return true;
  const [any] = await db.select({ id: storeOrder.id }).from(storeOrder).where(isNotNull(storeOrder.shipCents)).limit(1);
  return any !== undefined;
}

/** Where these orders go, for To ship alone, by order: only those still to be sent. The caller audits the view first. */
export async function addressesToShip(orderIds: readonly string[]): Promise<Map<string, ShipAddress>> {
  if (orderIds.length === 0) return new Map();
  const rows = await db.select({ a: storeOrderAddress }).from(storeOrderAddress).innerJoin(storeOrder, eq(storeOrder.id, storeOrderAddress.orderId))
    .where(and(inArray(storeOrder.id, [...orderIds]), toShip()));
  return new Map(rows.map(({ a }) => [a.orderId, asAddress(a)]));
}

/** How a sent order stands for staff: when, by which carrier, its number, whether the family's email went (`emailed`) or is in trouble (`notEmailed`), and whether the mark can be undone. */
export type SentOrder = { at: Date; carrier: string | null; tracking: string | null; link: string | null; emailed: boolean; notEmailed: "failed" | "trying" | null; canUndo: boolean };

/** Those of these orders that were sent, by order. No address. */
export async function sentOrders(orderIds: readonly string[], now = new Date()): Promise<Map<string, SentOrder>> {
  if (orderIds.length === 0) return new Map();
  const rows = await db.select({ o: storeOrder, addressOf: storeOrderAddress.orderId }).from(storeOrder).leftJoin(storeOrderAddress, eq(storeOrderAddress.orderId, storeOrder.id))
    .where(and(inArray(storeOrder.id, [...orderIds]), isNotNull(storeOrder.sentAt)));
  const emails = await emailsOf(rows.map((r) => r.o.id), now);
  const trouble = (id: string) => { const e = emails.get(id); return e === "failed" || e === "trying" ? e : null; };
  return new Map(rows.map(({ o, addressOf }) => [o.id, { at: o.sentAt!, carrier: o.carrier === "another" ? "another carrier" : (o.carrier && CARRIER_NAMES[o.carrier]) ?? null, tracking: o.tracking,
    link: trackingLink(o.carrier, o.tracking), emailed: emails.get(o.id) === "sent", notEmailed: trouble(o.id), canUndo: o.state === "paid" && addressOf !== null }]));
}

/**
 * Marks one order sent, with the carrier and tracking number when there are any, and queues the one email to the
 * guardian who placed it (./sent-mail.ts), in the same transaction: a second press finds it sent and is refused, so it
 * queues none. `store.order.sent`.
 */
export async function markSent(orderId: string, input: { carrier: string; tracking: string }, staffUserId: string, op: StaffOp): Promise<Done & { field?: "carrier" | "tracking" }> {
  const checked = checkSent(input);
  if (!checked.ok) return { ok: false, field: checked.field, errors: [checked.error] };
  const { carrier, tracking } = checked;
  return db.transaction(async (tx) => {
    const [o] = await tx.select().from(storeOrder).where(and(eq(storeOrder.id, orderId), toShip())).for("update");
    if (!o) return { ok: false as const, errors: [NOT_TO_SEND] };
    const now = new Date();
    await tx.update(storeOrder).set({ sentAt: now, sentBy: staffUserId, carrier, tracking, updatedAt: now }).where(eq(storeOrder.id, o.id));
    if (o.placedBy) await tx.insert(storeOrderMail).values({ orderId: o.id, toParentId: o.placedBy });
    await writeAudit({ actor: op.actor, action: "store.order.sent", permission: op.permission, targetType: "store_order", targetId: o.id,
      after: { ...familyOf(o), carrier, tracked: tracking !== null }, ip: op.ip }, tx);
    return { ok: true as const, message: "Marked sent. The portal is emailing the family." };
  });
}

/**
 * Undoes Mark as sent: the order goes back to To ship, its carrier and number taken off, and an email still queued is
 * dropped; one that went stays gone, and none is sent about the undo. Refused for a refunded order, and once its
 * address is removed, as it couldn't be sent again. `store.order.sent_undone`.
 */
export async function undoSent(orderId: string, op: StaffOp): Promise<Done> {
  return db.transaction(async (tx) => {
    const [o] = await tx.select().from(storeOrder).where(eq(storeOrder.id, orderId)).for("update");
    if (!o || o.sentAt === null) return { ok: false as const, errors: ["That order isn't marked sent. Reload the page."] };
    if (o.state !== "paid") return { ok: false as const, errors: ["That order was refunded, so it stays marked sent."] };
    const [address] = await tx.select({ id: storeOrderAddress.orderId }).from(storeOrderAddress).where(eq(storeOrderAddress.orderId, o.id)).for("update");
    if (!address) return { ok: false as const, errors: ["That order's address has been removed, so it can't go back to To ship."] };
    await tx.update(storeOrder).set({ sentAt: null, sentBy: null, carrier: null, tracking: null, updatedAt: new Date() }).where(eq(storeOrder.id, o.id));
    const dropped = await tx.delete(storeOrderMail).where(and(eq(storeOrderMail.orderId, o.id), eq(storeOrderMail.status, "queued"))).returning({ id: storeOrderMail.id });
    await writeAudit({ actor: op.actor, action: "store.order.sent_undone", permission: op.permission, targetType: "store_order", targetId: o.id,
      before: { sentAt: o.sentAt.toISOString(), sentBy: o.sentBy, carrier: o.carrier, tracked: o.tracking !== null }, after: familyOf(o), ip: op.ip }, tx);
    return { ok: true as const, message: `No longer marked sent. The order is back in To ship.${dropped.length ? " The email hadn't gone, so the family won't get it." : ""}` };
  });
}

/**
 * Corrects where an order goes, before it is sent, by the rules the checkout checked it by (checkAddress()). What
 * shipping cost doesn't change. `store.order.address_changed` says which parts changed, never what they were or are.
 */
export async function changeAddress(orderId: string, typed: ShipAddress, op: StaffOp): Promise<Done & { fields?: AddressErrors }> {
  const checked = checkAddress(typed);
  if (!checked.ok) return { ok: false, fields: checked.errors, errors: Object.values(checked.errors) };
  const to = checked.address;
  return db.transaction(async (tx) => {
    const [o] = await tx.select({ id: storeOrder.id, familyId: storeOrder.familyId }).from(storeOrder).where(and(eq(storeOrder.id, orderId), toShip())).for("update");
    const [row] = o ? await tx.select().from(storeOrderAddress).where(eq(storeOrderAddress.orderId, o.id)).for("update") : [];
    if (!o || !row) return { ok: false as const, errors: [NOT_TO_SEND] };
    const was = asAddress(row), changed = ADDRESS_FIELDS.filter((f) => was[f] !== to[f]);
    if (changed.length === 0) return { ok: true as const, message: "Nothing changed." };
    // A failed query's error names its values, and an error reaches the server's log: an address never does.
    await tx.update(storeOrderAddress).set({ ...to, line2: to.line2 || null, updatedAt: new Date() }).where(eq(storeOrderAddress.orderId, o.id)).catch(() => { throw new Error("A store order's address could not be saved"); });
    await writeAudit({ actor: op.actor, action: "store.order.address_changed", permission: op.permission, targetType: "store_order", targetId: o.id, after: { ...familyOf(o), changed }, ip: op.ip }, tx);
    return { ok: true as const, message: "Address changed. What the family paid for shipping stays the same." };
  });
}

/** The columns of Download addresses: a line an order, as label services take them. */
export const ADDRESSES_CSV_HEADER = ["Order", "Name", "Address", "Apartment or unit", "City", "State", "ZIP code"];

/** Where every order in To ship goes (at most ORDERS_SHOWN_MAX, as the page lists), oldest first, as CSV lines made safe for a spreadsheet. The caller audits the download before it sends a line. */
export async function addressesCsv(): Promise<string[]> {
  const rows = await db.select({ a: storeOrderAddress }).from(storeOrder).innerJoin(storeOrderAddress, eq(storeOrderAddress.orderId, storeOrder.id))
    .where(toShip()).orderBy(asc(storeOrder.createdAt), asc(storeOrder.id)).limit(ORDERS_SHOWN_MAX);
  return rows.map(({ a }) => csvLine([a.orderId.slice(0, 8), a.name, a.line1, a.line2 ?? "", a.city, a.state, a.zip]));
}
