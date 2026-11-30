// Staff and worker only: when a store plugin's catalog is read again, for one that says how often
// (`store.catalog`'s `pace`: QuickBooks', whose reads are metered for every club together; the store spec's section
// 9.8). A plugin with none is read at each store job, every 15 minutes, as before (./job.ts). Each try is claimed
// before anything is asked, so two wakes never make the same read and one cut off counts as failed; a read that fails
// waits longer each time, and changes nothing in the store (./sync.ts). Keeps times and counts only. It reads no
// family. No parent code may import it (STAFF_ONLY_IMPORTS).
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
  /** Tries in a row that didn't work, one under way among them. */
  failures: z.number().int().min(0),
  okAt: z.string().nullable(),
  items: z.number().int().min(0),
});
export type PaceState = z.infer<typeof kept>;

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

/** The worker's read of a paced plugin's catalog, when it is due; null when it isn't. */
export async function readCatalogWhenDue(plugin: Plugin, now: Date): Promise<SyncResult | null> {
  const pace = plugin.slots["store.catalog"]?.pace;
  if (!pace) return null;
  const scope = await pace.scope();
  const claimed = await change(plugin, async (had, tx) => {
    const same = had !== null && had.scope === scope;
    if (same) {
      const [shown] = await tx.select({ id: storeItem.id }).from(storeItem)
        .where(and(eq(storeItem.source, plugin.key), eq(storeItem.shown, true), isNull(storeItem.goneAt))).limit(1);
      const since = now.getTime() - Date.parse(had.triedAt);
      // A time still to come is a clock put back since: it would hold the read off until it came round again.
      if (since >= 0 && since < waitAfter(shown ? pace.shownMs : pace.hiddenMs, had.failures, pace.failedMaxMs)) return null;
    }
    return { scope, triedAt: now.toISOString(), failures: (same ? had.failures : 0) + 1, okAt: had?.okAt ?? null, items: same ? had.items : 0 };
  });
  if (!claimed) return null;
  let r: SyncResult;
  try { r = await syncCatalog(plugin, undefined, { asked: false, now }); } catch { r = { ok: false, why: "threw" }; }
  if (r.ok) await worked(plugin, scope, r.items, now);
  return r;
}

/** Staff's own read, at once whatever the pace: it counts as the last try, and one that works ends any wait after failures. */
export async function readCatalogNow(plugin: Plugin, actor: Actor): Promise<SyncResult> {
  const pace = plugin.slots["store.catalog"]?.pace;
  const r = await syncCatalog(plugin, actor, { asked: true });
  if (!pace) return r;
  const now = new Date(), scope = await pace.scope();
  if (r.ok) await worked(plugin, scope, r.items, now);
  else await change(plugin, async (had) => ({ scope, triedAt: now.toISOString(), failures: Math.max(1, had?.scope === scope ? had.failures : 0), okAt: had?.okAt ?? null, items: had?.items ?? 0 }));
  return r;
}

async function worked(plugin: Plugin, scope: string | null, items: number, now: Date): Promise<void> {
  await change(plugin, async () => ({ scope, triedAt: now.toISOString(), failures: 0, okAt: now.toISOString(), items }));
}
