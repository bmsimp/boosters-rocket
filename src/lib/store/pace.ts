// Staff and worker only: when a store plugin's catalog is read again, for one that says how often
// (`store.catalog`'s `pace`: QuickBooks', whose reads are metered for every club together; the store spec's section
// 9.8). A plugin with none is read at each store job, every 15 minutes, as before (./job.ts). Each try, the worker's or
// a staff member's, is claimed under a lock before anything is asked, so two wakes never make the same read, the worker
// never repeats staff's, and one cut off counts as failed. A read that fails waits longer each time and changes nothing
// in the store (./sync.ts). Keeps times and counts only. It reads no family. No parent code may import it
// (STAFF_ONLY_IMPORTS).
import "server-only";
import { randomUUID } from "node:crypto";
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
  /** The read under way, whoever's, until it ends or `until` (READ_MAX_MS and a little more), by the database's clock. */
  reading: z.object({ id: z.string(), until: z.string() }).nullable().default(null),
  /** When staff's last read began, by the database's clock. */
  staffAt: z.string().nullable().default(null),
});
export type PaceState = z.infer<typeof kept>;

/**
 * A wake's own time is when it began, so staff's try may be a little after it. A time further ahead than this is a
 * clock that has been put back, which would otherwise hold reads off until it came round again.
 */
const AHEAD_MS = 3_600_000;
/** A read is cut off after this, so its claim can end by itself a little later: a process that stops never holds reads off for longer. */
const READ_MAX_MS = 4 * 60_000;
const LEASE_MS = 5 * 60_000;
/** The least time from the start of one of staff's reads to the next, however it ended. */
export const STAFF_EVERY_MS = 60_000;

/** How long until a kept time, or 0 when it has passed or is further ahead than `most`: one kept before the clock was put back. */
const ahead = (then: string | null | undefined, now: Date, most: number): number => {
  const ms = then ? Date.parse(then) - now.getTime() : 0;
  return ms > 0 && ms <= most ? ms : 0;
};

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

async function change(plugin: Plugin, next: (had: PaceState | null, tx: Tx, clock: Date) => Promise<PaceState | null>): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`booster.${keyOf(plugin)}`}))`);
    const [{ at }] = await tx.execute<{ at: string }>(sql`select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`) as unknown as [{ at: string }];
    const value = await next(await paceState(plugin, tx), tx, new Date(at));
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
 * The worker's read of a paced plugin's catalog, when it is due and no other is under way; null otherwise. `showing`:
 * an item is about to be shown to families, so it is due as if one were. `move`: the portal's store is to move into
 * these books (./books-move.ts), so after a read that failed it is due as soon as one that families' items wait on.
 */
export async function readCatalogWhenDue(plugin: Plugin, now: Date, o: { showing?: boolean; move?: boolean } = {}): Promise<SyncResult | null> {
  const pace = plugin.slots["store.catalog"]?.pace;
  if (!pace) return null;
  const scope = await pace.scope(), id = randomUUID();
  const mine = await change(plugin, async (had, tx, clock) => {
    if (ahead(had?.reading?.until, clock, LEASE_MS) > 0) return null;
    const same = had !== null && had.scope === scope;
    if (same) {
      const [shown] = o.showing || (o.move && had.failures > 0) ? [{}] : await tx.select({ id: storeItem.id }).from(storeItem)
        .where(and(eq(storeItem.source, plugin.key), eq(storeItem.shown, true), isNull(storeItem.goneAt))).limit(1);
      const since = elapsed(had.triedAt, now);
      if (since !== null && since < waitAfter(shown ? pace.shownMs : pace.hiddenMs, had.failures, pace.failedMaxMs)) return null;
    }
    return { ...begun(had, same, scope, clock, id), triedAt: now.toISOString(), failures: (same ? had.failures : 0) + 1 };
  });
  return mine ? claimed(plugin, scope, id, now, (signal) => syncCatalog(plugin, undefined, { asked: false, now, signal, move: o.move })) : null;
}

/** Staff's read that wasn't made: one is under way, or their last began less than a minute ago (`seconds` until the next may). */
export type ReadRefused = { ok: false; why: "reading" } | { ok: false; why: "too_soon"; seconds: number };

/**
 * Staff's own read, at once whatever the pace, but for its limits, checked and claimed under the same lock before
 * anything is asked: never while any read is under way, the worker's among them, and at most once a minute, however the
 * last one ended. It counts as the last try, and one that works ends any wait after failures.
 */
export async function readCatalogNow(plugin: Plugin, actor: Actor, o: { move?: boolean } = {}): Promise<SyncResult | ReadRefused> {
  const pace = plugin.slots["store.catalog"]?.pace;
  if (!pace) return { ok: false, why: "no_catalog" };
  const scope = await pace.scope(), now = new Date(), id = randomUUID();
  const refused: { by: ReadRefused | null } = { by: null };
  const mine = await change(plugin, async (had, _tx, clock) => {
    const soon = had?.staffAt ? ahead(new Date(Date.parse(had.staffAt) + STAFF_EVERY_MS).toISOString(), clock, STAFF_EVERY_MS) : 0;
    if (ahead(had?.reading?.until, clock, LEASE_MS) > 0) refused.by = { ok: false, why: "reading" };
    else if (soon > 0) refused.by = { ok: false, why: "too_soon", seconds: Math.ceil(soon / 1000) };
    if (refused.by) return null;
    const same = had !== null && had.scope === scope;
    return { ...begun(had, same, scope, clock, id), triedAt: same ? later(had.triedAt, now) : now.toISOString(), failures: Math.max(1, same ? had.failures : 0), staffAt: clock.toISOString() };
  });
  return mine ? claimed(plugin, scope, id, now, (signal) => syncCatalog(plugin, actor, { asked: true, now, signal, move: o.move })) : refused.by!;
}

/** What a read that is beginning keeps: that it is under way, and what is known of this scope's reads. */
const begun = (had: PaceState | null, same: boolean, scope: string | null, clock: Date, id: string) => ({
  scope, failed: same ? had!.failed : false, okAt: same ? had!.okAt : null, staffAt: had?.staffAt ?? null,
  reading: { id, until: new Date(clock.getTime() + LEASE_MS).toISOString() },
});

/** Makes a claimed read, cut off in time, and keeps how it went and that it ended: never how for a company connected since, nor over another read's claim. */
async function claimed(plugin: Plugin, scope: string | null, id: string, now: Date, read: (signal: AbortSignal) => Promise<SyncResult>): Promise<SyncResult> {
  let r: SyncResult;
  try { r = await read(AbortSignal.timeout(READ_MAX_MS)); } catch { r = { ok: false, why: "threw" }; }
  await change(plugin, async (had) => {
    if (!had) return null;
    const ended = had.reading?.id === id ? { ...had, reading: null } : had;
    if (had.scope !== scope) return ended;
    // One that began before a read that has worked since says nothing new by failing.
    if (!r.ok && had.okAt && Date.parse(had.okAt) > now.getTime() && elapsed(had.okAt, now) !== null) return ended;
    return r.ok ? { ...ended, failures: 0, failed: false, okAt: later(had.okAt, now) } : { ...ended, failed: true };
  });
  return r;
}
