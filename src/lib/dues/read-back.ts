// Staff and worker only: reading dues payments back from the service each was started on
// (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 4), for the webhook route
// (src/app/api/store/webhook/[key]/route.ts), which only names payments, and the worker (./job.ts). Each is asked of its
// own plugin, on or not, so a payment open when QuickBooks was turned on or the store moved is still read to its end. It
// reads every family's payments, so no parent code may import it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import "server-only";
import { and, eq, gt, inArray, isNotNull, isNull, lt, lte, or } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { duesPayment } from "@/lib/db/schema";
import { installedPlugin } from "@/plugins/index";
import { applyDues } from "./apply";
import { paidToLookAt } from "./looks";
import { DUES_OPEN_MS } from "./rules";

/** At most this many ids are asked of a plugin at once. */
const ASK_AT_ONCE = 50;
/** How long a paid payment is read again, for refunds. */
const REFUNDS_MS = 60 * 86_400_000;

/**
 * Reads again, from the plugin `pluginKey`, the dues payments it holds under these ids of its own, and writes what
 * moved. Ids that are no dues payment of that plugin's (a store order's) are passed over. Answers how many changed.
 */
export async function readDuesAgain(pluginKey: string, providerRefs: readonly string[], now = new Date()): Promise<number> {
  const payments = installedPlugin(pluginKey)?.slots["dues.payments"];
  const refs = [...new Set(providerRefs.filter((r) => typeof r === "string" && r.length > 0 && r.length <= 200))].slice(0, ASK_AT_ONCE);
  if (!payments || refs.length === 0) return 0;
  const mine = await db.select({ id: duesPayment.id, ref: duesPayment.providerRef }).from(duesPayment)
    .where(and(eq(duesPayment.plugin, pluginKey), inArray(duesPayment.providerRef, refs), inArray(duesPayment.state, ["open", "clearing", "paid"])));
  if (mine.length === 0) return 0;
  const said = await payments.states(mine.map((m) => m.ref!));
  let changed = 0;
  for (const m of mine) {
    const s = said.get(m.ref!);
    if (s && (await applyDues(m.id, s, now))) changed += 1;
  }
  return changed;
}

/**
 * The payments the worker still reads: every one open or clearing, paid ones of the last 60 days, and an older paid one
 * while it needs a person, so a late refund still settles it.
 */
async function stillRead(now: Date) {
  const since = new Date(now.getTime() - REFUNDS_MS), old = and(eq(duesPayment.state, "paid"), lte(duesPayment.paidAt, since));
  const anyOld = (await db.select({ id: duesPayment.id }).from(duesPayment).where(old).limit(1)).length > 0, look = anyOld ? await paidToLookAt() : [];
  return or(inArray(duesPayment.state, ["open", "clearing"]), and(eq(duesPayment.state, "paid"), gt(duesPayment.paidAt, since)), look.length > 0 ? inArray(duesPayment.id, look) : undefined);
}

export async function anyDuesToRead(now: Date): Promise<boolean> {
  return (await db.select({ id: duesPayment.id }).from(duesPayment).where(await stillRead(now)).limit(1)).length > 0;
}

/**
 * The worker's read-back, one plugin at a time, so one that fails stops no other. A payment open for longer than a day
 * is closed only once its service says nothing can be paid on it. Paid ones wait while their service is disconnected: it
 * can't be asked, and one open there holds the disconnect back.
 */
export async function readBackDues(now = new Date()): Promise<{ asked: number; changed: number; failed: number }> {
  const rows = await db.select({ plugin: duesPayment.plugin, ref: duesPayment.providerRef, state: duesPayment.state }).from(duesPayment).where(and(isNotNull(duesPayment.providerRef), await stillRead(now)));
  let asked = 0, changed = 0, failed = 0;
  const byPlugin = new Map<string, string[]>(), away = new Set<string>();
  for (const key of new Set(rows.map((r) => r.plugin))) if ((await installedPlugin(key)?.slots["store.connect"]?.status())?.connected === false) away.add(key);
  for (const r of rows) if (r.state !== "paid" || !away.has(r.plugin)) byPlugin.set(r.plugin, [...(byPlugin.get(r.plugin) ?? []), r.ref!]);
  for (const [key, refs] of byPlugin) {
    try {
      for (let i = 0; i < refs.length; i += ASK_AT_ONCE) {
        const part = refs.slice(i, i + ASK_AT_ONCE);
        asked += part.length;
        changed += await readDuesAgain(key, part, now);
      }
      changed += await closeOld(key, now);
    } catch {
      failed += 1;
    }
  }
  // One whose page was never kept (the server stopped between): nobody was ever sent to pay it.
  const noPage = await db.select({ id: duesPayment.id }).from(duesPayment).where(and(eq(duesPayment.state, "open"), isNull(duesPayment.providerRef), lt(duesPayment.createdAt, new Date(now.getTime() - DUES_OPEN_MS))));
  for (const p of noPage) if (await applyDues(p.id, { state: "expired" }, now, { why: "no_payment_page", noPage: true })) changed += 1;
  return { asked, changed, failed };
}

/** Payments of this plugin open for longer than a day, with nothing taken on them: closed at the service first, then here. */
async function closeOld(pluginKey: string, now: Date): Promise<number> {
  const payments = installedPlugin(pluginKey)?.slots["dues.payments"];
  const old = await db.select({ id: duesPayment.id, ref: duesPayment.providerRef }).from(duesPayment)
    .where(and(eq(duesPayment.plugin, pluginKey), eq(duesPayment.state, "open"), isNotNull(duesPayment.providerRef), isNull(duesPayment.takenCents), lt(duesPayment.createdAt, new Date(now.getTime() - DUES_OPEN_MS))));
  let n = 0;
  for (const p of old) {
    if (!payments || !(await payments.cancel(p.ref!).catch(() => false))) continue;
    if (await applyDues(p.id, { state: "expired" }, now)) n += 1;
  }
  return n;
}
