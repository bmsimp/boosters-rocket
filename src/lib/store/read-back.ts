// Staff only: reading orders back from the plugins they were paid through (docs/superpowers/specs/2026-11-29-store-plugin-design.md,
// section 4), for the webhook route (src/app/api/store/webhook/[key]/route.ts), which only names orders, and the worker's
// store job (./job.ts). Each order is asked of its own plugin (`pay_plugin`, found among the installed ones whether or
// not it is the club's store now), so an order waiting when the store moved is still read back and closed. It reads
// every family's orders, so no parent code may import it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import "server-only";
import { and, eq, gt, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { storeOrder } from "@/lib/db/schema";
import { installedPlugin } from "@/plugins/index";
import { applyOne } from "./apply";
import { BUYER_WAITING_MS, WAITING_MS } from "./rules";
import { toShip } from "./staff";

/** At most this many ids are asked of a plugin at once. */
const ASK_AT_ONCE = 50;

/**
 * Reads again, from the plugin `pluginKey`, the orders it holds under these ids of its own, and writes what moved. Ids
 * of orders paid through another plugin, or of none, are passed over. Answers how many orders changed.
 */
export async function readOrdersAgain(pluginKey: string, providerRefs: readonly string[], now = new Date()): Promise<number> {
  const orders = installedPlugin(pluginKey)?.slots["store.orders"];
  if (!orders || providerRefs.length === 0) return 0;
  const refs = [...new Set(providerRefs.filter((r) => typeof r === "string" && r.length > 0 && r.length <= 200))].slice(0, ASK_AT_ONCE);
  if (refs.length === 0) return 0;
  const mine = await db.select({ id: storeOrder.id, ref: storeOrder.providerRef }).from(storeOrder)
    .where(and(eq(storeOrder.payPlugin, pluginKey), inArray(storeOrder.providerRef, refs), inArray(storeOrder.state, ["waiting", "paid"])));
  if (mine.length === 0) return 0;
  const said = await orders.states(mine.map((m) => m.ref!));
  let changed = 0;
  for (const m of mine) {
    const s = said.get(m.ref!);
    if (s && s.state !== "open" && (await applyOne(m.id, s, now))) changed += 1;
  }
  return changed;
}

/**
 * The worker's read-back (every 15 minutes, ./job.ts): every waiting order, and paid ones of the last 60 days (for
 * refunds) or still to be sent, however old (one refunded late leaves To ship, and its address goes in time), asked of the plugin each was paid through, one plugin at a time, so one that fails stops no other. A waiting
 * order older than WAITING_MS (BUYER_WAITING_MS for one from the public shop) is closed only once its plugin says its page can no longer be paid (`cancel`). Answers how
 * many were asked and changed, and how many plugins failed.
 */
export async function readBackOrders(now = new Date()): Promise<{ asked: number; changed: number; failed: number }> {
  const since = new Date(now.getTime() - 60 * 86_400_000);
  const rows = await db.select({ plugin: storeOrder.payPlugin, ref: storeOrder.providerRef }).from(storeOrder)
    .where(and(inArray(storeOrder.state, ["waiting", "paid"]), isNotNull(storeOrder.providerRef), or(eq(storeOrder.state, "waiting"), gt(storeOrder.paidAt, since), toShip())));
  let asked = 0, changed = 0, failed = 0;
  const byPlugin = new Map<string, string[]>();
  for (const r of rows) byPlugin.set(r.plugin!, [...(byPlugin.get(r.plugin!) ?? []), r.ref!]);
  for (const [key, refs] of byPlugin) {
    try {
      for (let i = 0; i < refs.length; i += ASK_AT_ONCE) {
        const part = refs.slice(i, i + ASK_AT_ONCE);
        asked += part.length;
        changed += await readOrdersAgain(key, part, now);
      }
      changed += await expireOld(key, now);
    } catch {
      failed += 1;
    }
  }
  changed += await expireWithoutPage(now);
  return { asked, changed, failed };
}

/** Orders placed longer ago than they may wait: `ms` for a family's, BUYER_WAITING_MS for one from the public shop (no family). */
const pastItsWait = (now: Date, ms: number) => or(lt(storeOrder.createdAt, new Date(now.getTime() - ms)),
  and(isNull(storeOrder.familyId), lt(storeOrder.createdAt, new Date(now.getTime() - BUYER_WAITING_MS))));

/** Waiting orders of this plugin past its wait (`waitingMs`, or WAITING_MS): cancelled at the plugin first, then closed here. */
async function expireOld(pluginKey: string, now: Date): Promise<number> {
  const orders = installedPlugin(pluginKey)?.slots["store.orders"];
  const old = await db.select({ id: storeOrder.id, ref: storeOrder.providerRef }).from(storeOrder)
    .where(and(eq(storeOrder.payPlugin, pluginKey), eq(storeOrder.state, "waiting"), pastItsWait(now, orders?.waitingMs ?? WAITING_MS)));
  let n = 0;
  for (const o of old) {
    // Never closed here while it could still be paid there: only once the plugin says it cancelled the page.
    if (!o.ref || !orders || !(await orders.cancel(o.ref).catch(() => false))) continue;
    if (await applyOne(o.id, { state: "expired", paidCents: null }, now)) n += 1;
  }
  return n;
}

/**
 * A waiting order that never got its payment page (its plugin made none, or the server stopped between): closed after
 * its wait, its stock given back. No page was ever sent to the family for it.
 */
async function expireWithoutPage(now: Date): Promise<number> {
  const old = await db.select({ id: storeOrder.id }).from(storeOrder)
    .where(and(eq(storeOrder.state, "waiting"), isNull(storeOrder.providerRef), pastItsWait(now, WAITING_MS)));
  let n = 0;
  for (const o of old) if (await applyOne(o.id, { state: "expired", paidCents: null }, now)) n += 1;
  return n;
}
