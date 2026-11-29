// Where orders stand at the plugin whose payment page they were paid on (docs/superpowers/specs/2026-11-29-store-plugin-design.md,
// section 4): asked of that plugin (`store.orders`) by its own ids, and only then written, one order at a time, each
// change with its audit row in the same transaction. Nothing a webhook says is believed: the route only names which
// orders to read again (src/app/api/store/webhook/[key]/route.ts). An order moves only forward: waiting becomes paid or
// expired, and paid may become refunded. Parent code may call it for one of its own orders ("Check again"), since it
// changes states and returns nothing about any order (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { and, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { storeOption, storeOrder, storeOrderLine } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { installedPlugin } from "@/plugins/index";
import type { StoreOrderState } from "@/plugins/types";
import type { AppFamilyId } from "@/lib/families/ids";
import { WAITING_MS } from "./rules";

const SYSTEM = { door: "system" as const, id: null, label: "store" };
/** At most this many ids are asked of a plugin at once. */
const ASK_AT_ONCE = 50;

/** What one order's change does to its sizes: paid takes the pieces out of stock; closed unpaid gives the hold back. */
async function moveStock(tx: Tx, orderId: string, paid: boolean): Promise<void> {
  const lines = await tx.select({ optionId: storeOrderLine.optionId, quantity: storeOrderLine.quantity }).from(storeOrderLine).where(eq(storeOrderLine.orderId, orderId));
  for (const l of lines) {
    await tx.update(storeOption).set({
      held: sql`greatest(0, ${storeOption.held} - ${l.quantity})`,
      ...(paid ? { stock: sql`case when ${storeOption.stock} is null then null else greatest(0, ${storeOption.stock} - ${l.quantity}) end` } : {}),
      updatedAt: new Date(),
    }).where(eq(storeOption.id, l.optionId));
  }
}

/**
 * Writes what the plugin said of one order, if it moves the order forward. `state` is the plugin's word, read back from
 * it just now. Answers whether anything changed.
 */
async function applyOne(orderId: string, said: StoreOrderState, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [o] = await tx.select().from(storeOrder).where(eq(storeOrder.id, orderId)).for("update");
    if (!o) return false;
    if (o.state === "waiting" && (said === "paid" || said === "refunded")) {
      await moveStock(tx, o.id, true);
      await tx.update(storeOrder).set({ state: said, paidAt: now, closedAt: said === "refunded" ? now : null, updatedAt: now }).where(eq(storeOrder.id, o.id));
      await writeAudit({ actor: SYSTEM, action: said === "paid" ? "store.order.paid" : "store.order.refunded", targetType: "store_order", targetId: o.id,
        before: { state: o.state }, after: { state: said, plugin: o.payPlugin, family: String(o.familyId) } }, tx);
      return true;
    }
    if (o.state === "waiting" && said === "expired") {
      await moveStock(tx, o.id, false);
      await tx.update(storeOrder).set({ state: "expired", closedAt: now, updatedAt: now }).where(eq(storeOrder.id, o.id));
      await writeAudit({ actor: SYSTEM, action: "store.order.expired", targetType: "store_order", targetId: o.id, before: { state: o.state }, after: { state: "expired", plugin: o.payPlugin } }, tx);
      return true;
    }
    if (o.state === "paid" && said === "refunded") {
      await tx.update(storeOrder).set({ state: "refunded", closedAt: now, updatedAt: now }).where(eq(storeOrder.id, o.id));
      await writeAudit({ actor: SYSTEM, action: "store.order.refunded", targetType: "store_order", targetId: o.id, before: { state: o.state }, after: { state: "refunded", plugin: o.payPlugin } }, tx);
      return true;
    }
    return false;
  });
}

/**
 * Reads again, from the plugin `pluginKey`, the orders it holds under these ids of its own, and writes what moved. Ids
 * of orders paid through another plugin, or of none, are passed over. Answers how many orders changed.
 */
export async function readOrdersAgain(pluginKey: string, providerRefs: readonly string[], now = new Date()): Promise<number> {
  const plugin = installedPlugin(pluginKey);
  const orders = plugin?.slots["store.orders"];
  if (!orders || providerRefs.length === 0) return 0;
  const refs = [...new Set(providerRefs.filter((r) => typeof r === "string" && r.length > 0 && r.length <= 200))].slice(0, ASK_AT_ONCE);
  const mine = await db.select({ id: storeOrder.id, ref: storeOrder.providerRef }).from(storeOrder)
    .where(and(eq(storeOrder.payPlugin, pluginKey), inArray(storeOrder.providerRef, refs), inArray(storeOrder.state, ["waiting", "paid"])));
  if (mine.length === 0) return 0;
  const said = await orders.states(mine.map((m) => m.ref!));
  let changed = 0;
  for (const m of mine) {
    const s = said.get(m.ref!);
    if (s && s !== "open" && (await applyOne(m.id, s, now))) changed += 1;
  }
  return changed;
}

/** "Check again" on a family's own waiting order: reads that one order again from its plugin. The family is the session's. */
export async function checkMyOrder(familyId: AppFamilyId, orderId: string): Promise<void> {
  const [o] = await db.select({ ref: storeOrder.providerRef, plugin: storeOrder.payPlugin }).from(storeOrder)
    .where(and(eq(storeOrder.id, orderId), eq(storeOrder.familyId, familyId), eq(storeOrder.state, "waiting")));
  if (o?.ref && o.plugin) await readOrdersAgain(o.plugin, [o.ref]);
}

/**
 * The worker's read-back (every 15 minutes, src/lib/store/job.ts): every waiting order, and paid ones of the last 60 days
 * (for refunds), asked of the plugin each was paid through. A waiting order older than WAITING_MS that its plugin still
 * calls open is cancelled there (`cancel`) and closed here, its stock given back; one the plugin can't cancel stays.
 */
export async function readBackOrders(now = new Date()): Promise<{ asked: number; changed: number }> {
  const since = new Date(now.getTime() - 60 * 86_400_000);
  const rows = await db.select({ id: storeOrder.id, plugin: storeOrder.payPlugin, ref: storeOrder.providerRef, state: storeOrder.state, createdAt: storeOrder.createdAt })
    .from(storeOrder).where(and(inArray(storeOrder.state, ["waiting", "paid"]), isNotNull(storeOrder.providerRef), or(eq(storeOrder.state, "waiting"), gt(storeOrder.paidAt, since))));
  let asked = 0, changed = 0;
  const byPlugin = new Map<string, typeof rows>();
  for (const r of rows) byPlugin.set(r.plugin!, [...(byPlugin.get(r.plugin!) ?? []), r]);
  for (const [key, list] of byPlugin) {
    for (let i = 0; i < list.length; i += ASK_AT_ONCE) {
      const part = list.slice(i, i + ASK_AT_ONCE);
      asked += part.length;
      changed += await readOrdersAgain(key, part.map((p) => p.ref!), now);
    }
    changed += await expireOld(key, now);
  }
  changed += await expireWithoutPage(now);
  return { asked, changed };
}

/** Waiting orders of this plugin past WAITING_MS: cancelled at the plugin first, then closed here. */
async function expireOld(pluginKey: string, now: Date): Promise<number> {
  const orders = installedPlugin(pluginKey)?.slots["store.orders"];
  const old = await db.select({ id: storeOrder.id, ref: storeOrder.providerRef }).from(storeOrder)
    .where(and(eq(storeOrder.payPlugin, pluginKey), eq(storeOrder.state, "waiting"), lt(storeOrder.createdAt, new Date(now.getTime() - WAITING_MS))));
  let n = 0;
  for (const o of old) {
    // Never closed here while it could still be paid there: only once the plugin says it cancelled the page.
    if (!o.ref || !orders || !(await orders.cancel(o.ref).catch(() => false))) continue;
    if (await applyOne(o.id, "expired", now)) n += 1;
  }
  return n;
}

/** A waiting order that never got its payment page (its plugin answered nothing, or the server stopped between): closed after WAITING_MS. */
async function expireWithoutPage(now: Date): Promise<number> {
  const old = await db.select({ id: storeOrder.id }).from(storeOrder)
    .where(and(eq(storeOrder.state, "waiting"), isNull(storeOrder.providerRef), lt(storeOrder.createdAt, new Date(now.getTime() - WAITING_MS))));
  let n = 0;
  for (const o of old) if (await applyOne(o.id, "expired", now)) n += 1;
  return n;
}
