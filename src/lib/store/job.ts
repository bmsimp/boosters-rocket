// The worker's store job (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 4): every 15 minutes, while
// the club's store is a plugin's (Square, Stripe), the catalog is read again into the core's tables, and orders waiting
// for payment (and recently paid ones, for refunds) are read back from the plugin each was paid through. For the portal's
// own store only the read-back runs, for orders paid through the books. Its mark keeps counts and times, for the Health
// page's store line; never a family, a name or an id.
import "server-only";
import { failedLast, markJob, readMark, type JobMark } from "@/lib/jobs/marks";
import { syncCatalog } from "./sync";
import { readBackOrders } from "./states";
import { storeWhere } from "./where";

export const STORE_JOB = "store.read";
export const STORE_MARK = "worker.mark.store";
const EVERY_MS = 15 * 60_000;

/** Whether the store's read is due: never run, or last run 15 minutes ago or more. */
async function due(now: Date): Promise<boolean> {
  const m = await readMark(STORE_MARK);
  return !m?.ranAt || now.getTime() - Date.parse(m.ranAt) >= EVERY_MS;
}

/** One wake's store job. Answers null when nothing was due (no store, or read less than 15 minutes ago). */
export async function runStoreJob(now: Date): Promise<{ ok: boolean } | null> {
  const w = await storeWhere();
  if (w.kind === "none" || !(await due(now))) return null;
  try {
    let failed = 0;
    const counts: Record<string, number> = {};
    if (w.kind === "provider" && (await w.plugin.slots["store.connect"]?.status())?.connected !== false) {
      const read = await syncCatalog(w.plugin);
      if (read.ok) Object.assign(counts, { items: read.items, added: read.added, gone: read.gone });
      else if (read.why !== "no_catalog") failed += 1;
    }
    const back = await readBackOrders(now);
    counts.ordersChanged = back.changed;
    await markJob(STORE_MARK, { counts, failed }, now);
    return { ok: failed === 0 };
  } catch {
    await markJob(STORE_MARK, "threw", now);
    return { ok: false };
  }
}

/** The store job's mark, for the Health page, and whether its latest word is a failure. */
export async function storeJobMark(): Promise<{ mark: JobMark | null; failing: boolean }> {
  const mark = await readMark(STORE_MARK);
  return { mark, failing: failedLast(mark) };
}
