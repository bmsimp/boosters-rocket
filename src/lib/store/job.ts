// The worker's store job (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 4): every 15 minutes, while
// the club's store is a plugin's (Square, Stripe; QuickBooks' own less often, at its pace: ./pace.ts, after the orders),
// the catalog is read again into the core's tables, and orders waiting
// for payment (and recently paid ones, for refunds) are read back from the plugin each was paid through. For the portal's
// own store only the read-back runs, for orders paid through the books. Its mark keeps counts and times, for the Health
// page's store line; never a family, a name or an id.
import "server-only";
import { eq, or } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { storeOrder } from "@/lib/db/schema";
import type { Plugin } from "@/plugins/types";
import { failedLast, markJob, readMark, type JobMark } from "@/lib/jobs/marks";
import { readCatalogWhenDue } from "./pace";
import { syncCatalog } from "./sync";
import { booksToMoveInto } from "./books-move";
import { copyPhotos } from "./photo-copy";
import { readBackOrders } from "./read-back";
import { toShip } from "./staff";
import { storeWhere } from "./where";

export const STORE_JOB = "store.read";
export const STORE_MARK = "worker.mark.store";
const EVERY_MS = 15 * 60_000;

/** Whether the store's read is due: never run, or last run 15 minutes ago or more. */
async function due(now: Date): Promise<boolean> {
  const m = await readMark(STORE_MARK);
  return !m?.ranAt || now.getTime() - Date.parse(m.ranAt) >= EVERY_MS;
}

/** Whether any order still waits on a plugin's payment page, or to be sent: read back even after the store moved or was turned off. */
async function anyWaiting(): Promise<boolean> {
  const [r] = await db.select({ id: storeOrder.id }).from(storeOrder).where(or(eq(storeOrder.state, "waiting"), toShip())).limit(1);
  return Boolean(r);
}

/**
 * One wake's store job. Answers null when nothing was due: read less than 15 minutes ago, or no store and no order
 * still waiting for payment or to be sent (an order waiting when the store moved is read back and closed all the same).
 */
export async function runStoreJob(now: Date): Promise<{ ok: boolean } | null> {
  if (!(await due(now))) return null;
  const w = await storeWhere();
  if (w.kind === "none" && !(await anyWaiting())) return null;
  try {
    let failed = 0;
    let photosOf: Plugin | null = null;
    const counts: Record<string, number> = {};
    // The portal's store that staff may move into the books (./books-move.ts): their items are read, at their pace, for
    // staff to look at. No read of this job moves it.
    const into = w.kind === "portal" ? await booksToMoveInto() : null;
    const paced = w.kind === "provider" && w.plugin.slots["store.catalog"]?.pace ? w.plugin : into;
    if (w.kind === "provider" && !paced && (await w.plugin.slots["store.connect"]?.status())?.connected !== false) {
      const read = await syncCatalog(w.plugin);
      if (read.ok) {
        Object.assign(counts, { items: read.items, added: read.added, gone: read.gone });
        photosOf = w.plugin;
      } else if (read.why !== "no_catalog") failed += 1;
    }
    const back = await readBackOrders(now);
    counts.ordersChanged = back.changed;
    failed += back.failed;
    if (paced) {
      // The mark is the orders' alone, and a check that works clears it, whatever it found. The items are read when
      // their own pace says, after the orders, so nothing they do holds an order up, and keep how it went themselves.
      await markJob(STORE_MARK, { counts: { ...counts, checked: 1 }, failed }, now);
      // Still the portal's, after the orders' check: a choice made meanwhile is never read for as if it hadn't been.
      if (into && (await booksToMoveInto())?.key !== into.key) return { ok: failed === 0 };
      const read = await readCatalogWhenDue(paced, now, { review: into !== null }).catch(() => ({ ok: false as const, why: "threw" }));
      return { ok: failed === 0 && read?.ok !== false };
    }
    await markJob(STORE_MARK, { counts, failed }, now);
    // Last, so a slow photo holds up neither the items nor an order; one that fails is tried again later and fails nothing.
    if (photosOf) await copyPhotos(photosOf, now).catch(() => undefined);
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
