// Staff and worker only: when a store plugin's catalog is read again, for one that says how often
// (`store.catalog`'s `pace`: QuickBooks', whose reads are metered for every club together; the store spec's section
// 9.8). A plugin with none is read at each store job, every 15 minutes, as before (./job.ts). Each try, the worker's or
// a staff member's, is claimed under a lock before anything is asked, so two wakes never make the same read, the worker
// never repeats staff's, and one cut off counts as failed. A read that fails waits longer each time and changes nothing
// in the store (./sync.ts). Keeps times and counts only. It reads no family. No parent code may import it
// (STAFF_ONLY_IMPORTS).
import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/lib/db/client";
import { setting, storeItem } from "@/lib/db/schema";
import type { Actor } from "@/lib/audit/log";
import type { Plugin } from "@/plugins/types";
import { syncCatalog, type SyncResult } from "./sync";

const kept = z.object({
  /** What was read (QuickBooks: its company while it can be read): another one is read at once. */
  scope: z.string().nullable(),
  triedAt: z.string(),
  /** Tries in a row that didn't work, one under way among them: how long to wait. */
  failures: z.number().int().min(0),
  /** Whether the last try that ended didn't work: what Health says. */
  failed: z.boolean(),
  okAt: z.string().nullable(),
});
export type PaceState = z.infer<typeof kept>;

/**
 * A wake's own time is when it began, so staff's try may be a little after it. A time further ahead than this is a
 * clock that has been put back, which would otherwise hold reads off until it came round again.
 */
const AHEAD_MS = 3_600_000;
/** How long since `then`: 0 for a time just ahead, null for one that can't be right. */
export function elapsed(then: string, now: Date): number | null {
  const since = now.getTime() - Date.parse(then);
  return Number.isNaN(since) || since < -AHEAD_MS ? null : Math.max(0, since);
}

const keyOf = (plugin: Plugin) => `store.catalog.pace.${plugin.key}`;

/** When a paced plugin's catalog was last tried and read, or null when it never was. */
export async function paceState(plugin: Plugin, tx?: Tx): Promise<PaceState | null> {
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, keyOf(plugin)));
  const v = kept.safeParse(row?.value);
  return v.success ? v.data : null;
}

async function change(plugin: Plugin, next: (had: PaceState | null, tx: Tx) => Promise<PaceState | null>): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`booster.${keyOf(plugin)}`}))`);
    const value = await next(await paceState(plugin, tx), tx);
    if (value === null) return false;
    await tx.insert(setting).values({ key: keyOf(plugin), value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
    return true;
  });
}

/** How long after its last try a catalog is read again: its own time, doubled for each failure in a row after the first, up to `failedMaxMs`. */
export function waitAfter(baseMs: number, failures: number, failedMaxMs: number): number {
  return failures <= 1 ? baseMs : Math.max(baseMs, Math.min(failedMaxMs, baseMs * 2 ** (failures - 1)));
}

/** The later of a kept time and this one: a try that began earlier never moves a kept time back. */
const later = (had: string | null | undefined, now: Date): string => (had && (elapsed(had, now) ?? 1) === 0 ? had : now.toISOString());

/**
 * The worker's read of a paced plugin's catalog, when it is due; null when it isn't. `showing`: an item is about to be
 * shown to families, so it is due as if one were.
 */
export async function readCatalogWhenDue(plugin: Plugin, now: Date, o: { showing?: boolean } = {}): Promise<SyncResult | null> {
  const pace = plugin.slots["store.catalog"]?.pace;
  if (!pace) return null;
  const scope = await pace.scope();
  return claimed(plugin, scope, await change(plugin, async (had, tx) => {
    const same = had !== null && had.scope === scope;
    if (same) {
      const [shown] = o.showing ? [{}] : await tx.select({ id: storeItem.id }).from(storeItem)
        .where(and(eq(storeItem.source, plugin.key), eq(storeItem.shown, true), isNull(storeItem.goneAt))).limit(1);
      const since = elapsed(had.triedAt, now);
      if (since !== null && since < waitAfter(shown ? pace.shownMs : pace.hiddenMs, had.failures, pace.failedMaxMs)) return null;
    }
    return { scope, triedAt: now.toISOString(), failures: (same ? had.failures : 0) + 1, failed: same ? had.failed : false, okAt: same ? had.okAt : null };
  }), now, () => syncCatalog(plugin, undefined, { asked: false, now }));
}

/** Staff's own read, at once whatever the pace: it counts as the last try, and one that works ends any wait after failures. */
export async function readCatalogNow(plugin: Plugin, actor: Actor): Promise<SyncResult> {
  const pace = plugin.slots["store.catalog"]?.pace;
  if (!pace) return syncCatalog(plugin, actor, { asked: true });
  const scope = await pace.scope(), now = new Date();
  await change(plugin, async (had) => {
    const same = had !== null && had.scope === scope;
    return { scope, triedAt: same ? later(had.triedAt, now) : now.toISOString(), failures: Math.max(1, same ? had.failures : 0), failed: same ? had.failed : false, okAt: same ? had.okAt : null };
  });
  return (await claimed(plugin, scope, true, now, () => syncCatalog(plugin, actor, { asked: true, now })))!;
}

/** Makes a claimed read and keeps how it went, for what was asked: never for a company connected since. */
async function claimed(plugin: Plugin, scope: string | null, mine: boolean, now: Date, read: () => Promise<SyncResult>): Promise<SyncResult | null> {
  if (!mine) return null;
  let r: SyncResult;
  try { r = await read(); } catch { r = { ok: false, why: "threw" }; }
  await change(plugin, async (had) => {
    if (!had || had.scope !== scope) return null;
    // One that began before a read that has worked since says nothing new by failing.
    if (!r.ok && had.okAt && Date.parse(had.okAt) > now.getTime() && elapsed(had.okAt, now) !== null) return null;
    return r.ok ? { ...had, failures: 0, failed: false, okAt: later(had.okAt, now) } : { ...had, failed: true };
  });
  return r;
}
