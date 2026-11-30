import { and, desc, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { jobRun, setting } from "@/lib/db/schema";
import { ROSTER_JOB, ROSTER_TRY_KEY } from "@/plugins/quickbooks/books/source";

/**
 * A request that the worker read the roster again at its next wake, rather than at the daily time. Asked by the staff
 * roster writes (src/plugins/quickbooks/writes/writes.ts) when QuickBooks may hold a change the portal's copy doesn't yet: the
 * portal then leaves its copy alone, and the refresh brings the change in with the rest. (Until stage 3's slice 11d a
 * parent's change of sign-in address asked for one too.) Nothing runs a refresh here; the worker does
 * (src/lib/jobs/runner.ts).
 *
 * The ask is only a time. It is answered by a successful refresh that started after it; a refresh that failed is tried
 * again after the one wait every read the worker starts keeps (rosterReadMayGo()), whatever asked for it. A later ask
 * moves the time on, so the refresh that answers it is one that read QuickBooks after the change.
 */
export const ROSTER_ASK_KEY = "roster.refresh_asked";
/** How long the worker waits after a roster read that failed before it tries another, whatever the next one is for. */
export const ROSTER_RETRY_MS = 15 * 60_000;

export async function askForRosterRefresh(tx: Tx, now = new Date()): Promise<void> {
  const value = { at: now.toISOString() };
  await tx.insert(setting).values({ key: ROSTER_ASK_KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: now } });
}

/**
 * Keeps when this roster read starts (by this server's clock, which the wait is measured by), committed on its own before
 * the first request: the run's row is in the read's transaction, so one that rolls back or is cut off leaves no row, and
 * only this says that QuickBooks was asked. Only a good run takes it away, in the transaction that records it
 * (rosterReadWorked()). Called holding the roster lock, so two reads never write it at once.
 */
export async function noteRosterTry(at = new Date()): Promise<void> {
  const value = { at: at.toISOString() };
  await db.insert(setting).values({ key: ROSTER_TRY_KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
}

/** Takes the note away, in the transaction that records a good run: there is nothing to wait for after one. */
export async function rosterReadWorked(tx: Tx): Promise<void> {
  await tx.delete(setting).where(eq(setting.key, ROSTER_TRY_KEY));
}

/**
 * Whether the worker may read the roster now, the one rule of every read it starts (the daily one, an ask, the take-in
 * of contact details, a queued write that needs one): not for ROSTER_RETRY_MS after a try that came to nothing, whoever
 * started it and whatever has been asked for since. A try came to nothing when its note is still there (noteRosterTry():
 * it failed, was cut off or rolled back), or when the last run failed (one whose note couldn't be kept, or an earlier
 * build's, which kept none). After a good read there is no wait at all, so the first try is prompt. Asked again by
 * refreshRoster() under the roster lock, so two processes keep one wait. A staff member's Refresh and a connect keep
 * their own limits, and count here like any other try.
 *
 * A wait always ends: a note dated more than one wait ahead (a clock since put right) is brought back to now, so at
 * most one more wait follows, and a failed run dated so far ahead, by the database's clock, isn't believed.
 */
export async function rosterReadMayGo(now = new Date(), tx: Tx | typeof db = db): Promise<boolean> {
  const tooFarAhead = (at: number) => at - now.getTime() > ROSTER_RETRY_MS;
  const [last] = await tx.select({ startedAt: jobRun.startedAt, outcome: jobRun.outcome }).from(jobRun).where(eq(jobRun.job, ROSTER_JOB)).orderBy(desc(jobRun.id)).limit(1);
  const [row] = await tx.select({ value: setting.value }).from(setting).where(eq(setting.key, ROSTER_TRY_KEY));
  const raw = (row?.value as { at?: unknown } | undefined)?.at;
  const noted = typeof raw === "string" && !Number.isNaN(Date.parse(raw)) ? Date.parse(raw) : -Infinity;
  if (tooFarAhead(noted)) {
    await tx.update(setting).set({ value: { at: now.toISOString() }, updatedAt: new Date() })
      .where(and(eq(setting.key, ROSTER_TRY_KEY), sql`${setting.value}->>'at' = ${String(raw)}`));
    return false;
  }
  const failed = last?.outcome === "failed" && !tooFarAhead(last.startedAt.getTime()) ? last.startedAt.getTime() : -Infinity;
  return now.getTime() - Math.max(failed, noted) >= ROSTER_RETRY_MS;
}

/** True when a refresh was asked for, no successful one has started since, and the worker may read now (rosterReadMayGo()). */
export async function rosterRefreshAsked(now = new Date()): Promise<boolean> {
  const [row] = await db.select({ value: setting.value }).from(setting).where(eq(setting.key, ROSTER_ASK_KEY));
  const raw = (row?.value as { at?: unknown } | undefined)?.at;
  const at = typeof raw === "string" ? Date.parse(raw) : NaN;
  if (Number.isNaN(at)) return false;
  // Strictly after, as the write queue reads the same ask (src/plugins/quickbooks/writes/queue.ts): a refresh that started in the
  // ask's own millisecond may have read QuickBooks before the change, so it doesn't answer the ask.
  const [lastOk] = await db.select({ startedAt: jobRun.startedAt }).from(jobRun).where(and(eq(jobRun.job, ROSTER_JOB), eq(jobRun.outcome, "ok"))).orderBy(desc(jobRun.id)).limit(1);
  if (lastOk && lastOk.startedAt.getTime() > at) return false;
  return rosterReadMayGo(now);
}
