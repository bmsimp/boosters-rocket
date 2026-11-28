// A line of the Health page for a worker job that keeps no job_run row of its own: the daily check of the buy-out
// invoices (./daily-check.ts). It says when the check last ran and what it did or that it failed, from what the worker
// marked (src/lib/jobs/marks.ts). One of QuickBooks' Health lines (../health-lines.ts).
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { buyout, jobRun, setting, writeQueue } from "@/lib/db/schema";
import { BUYOUT_CHECK_MARK, failedLast, readMark } from "@/lib/jobs/marks";
import type { HealthLine } from "@/lib/health/report";
import { MONEY_JOB } from "../money/run-keys";

/** The buy-out check follows a read of every family in the same wake. This long after one finished without it, it is behind. */
export const BUYOUT_CHECK_LATE_MS = 15 * 60_000;
/** The setting the buy-out check keeps of the run it last followed (CHECKED_KEY in src/plugins/quickbooks/buyouts/daily-check.ts). */
const BUYOUTS_CHECKED_KEY = "buyouts.checked";

const DID_WORDS: [key: string, one: string, many: string][] = [
  ["paid", "1 marked paid", "{n} marked paid"], ["voided", "1 ended as voided in QuickBooks", "{n} ended as voided in QuickBooks"],
  // Read only from a mark written before stage 3's slice 9c, when the check still voided for a move made in QuickBooks.
  ["voiding", "1 set to be voided (its student moved)", "{n} set to be voided (their students moved)"],
  ["flagged", "1 flagged for the club", "{n} flagged for the club"], ["unflagged", "1 flag taken off", "{n} flags taken off"],
];

/** The daily check of the buy-out invoices against what the read of every family stored. */
export async function buyoutCheckLine(o: { connected: boolean; needsAdmin: boolean }, now: Date): Promise<HealthLine> {
  const [mark, [lastRun], [checked], [flags]] = await Promise.all([
    readMark(BUYOUT_CHECK_MARK),
    db.select().from(jobRun).where(and(eq(jobRun.job, MONEY_JOB), eq(jobRun.outcome, "ok"))).orderBy(desc(jobRun.id)).limit(1),
    db.select().from(setting).where(eq(setting.key, BUYOUTS_CHECKED_KEY)),
    // The check's own flags (an invoice QuickBooks no longer shows, or shows on another customer, and a student it no
    // longer holds under the family with no void tried: movedAwayByTheCheck(), src/plugins/quickbooks/buyouts/closing.ts), waiting for the treasurer.
    db.select({ n: sql<number>`count(*)::int` }).from(buyout).where(and(eq(buyout.state, "invoiced"), or(inArray(buyout.flag, ["missing", "other_customer"]),
      and(eq(buyout.flag, "student_moved"), isNull(buyout.lastCode), sql`not exists (select 1 from ${writeQueue} where ${writeQueue.request}->>'op' = 'invoice_void' and ${writeQueue.request}->>'buyoutId' = ${buyout.id}::text)`)))),
  ]);
  // Before the worker marked it, the check still kept the run it followed: when that was written is when it last ran.
  const ranAt = mark?.ranAt ?? checked?.updatedAt.toISOString() ?? null;
  const base = { key: "buyout_check" as const, title: "Buy-out invoices", times: [{ label: "Last checked", at: ranAt }, { label: "Last failure", at: mark?.failedAt ?? null }] };
  const flagged = flags?.n ?? 0;
  const flagNote = flagged > 0 ? [`${flagged === 1 ? "1 buy-out invoice is" : `${flagged} buy-out invoices are`} flagged and waiting for the club: QuickBooks no longer shows ${flagged === 1 ? "it" : "them"}, shows ${flagged === 1 ? "it" : "them"} on another customer, or no longer holds the student billed under the family. The Reconciliation page lists ${flagged === 1 ? "it" : "them"}.`] : [];
  const reconciliation = { href: "/staff/reconciliation", label: "Open Reconciliation" };
  const did = mark?.did ? DID_WORDS.filter(([k]) => (mark.did![k] ?? 0) > 0).map(([k, one, many]) => (mark.did![k] === 1 ? one : many.replace("{n}", String(mark.did![k])))) : [];
  const didNote = mark?.didAt ? [`The last time it changed something: ${did.join(", ")}.`] : ranAt ? ["It has found nothing to change so far."] : [];
  if (!o.connected || o.needsAdmin) {
    return { ...base, state: "off", word: "Not running", notes: flagNote, fix: null,
      says: "Checks the buy-out invoices after each daily read of every family's invoices. It waits until QuickBooks is connected again." };
  }
  if (failedLast(mark)) {
    return { ...base, state: "attention", word: "Needs attention", notes: [...flagNote, ...didNote], fix: flagged > 0 ? reconciliation : null,
      says: "The last check of the buy-out invoices stopped with an error. The worker tries again at its next wake, a minute later." };
  }
  const followed = lastRun && (checked?.value as { runId?: unknown } | undefined)?.runId === lastRun.id;
  if (lastRun?.finishedAt && !followed && now.getTime() - lastRun.finishedAt.getTime() > BUYOUT_CHECK_LATE_MS) {
    return { ...base, state: "attention", word: "Needs attention", notes: [...flagNote, ...didNote], fix: flagged > 0 ? reconciliation : null,
      says: "The last read of every family's invoices finished, but the buy-out invoices haven't been checked against it. Check the worker line." };
  }
  if (!ranAt) {
    return { ...base, state: "off", word: "Not yet run", notes: flagNote, fix: null,
      says: "Hasn't run yet. After each daily read of every family's invoices, it checks each buy-out invoice against what QuickBooks showed." };
  }
  return { ...base, state: flagged > 0 ? "attention" : "ok", word: flagged > 0 ? "Needs attention" : "Working", notes: [...flagNote, ...didNote], fix: flagged > 0 ? reconciliation : null,
    says: "After each daily read of every family's invoices, checks each buy-out invoice against what QuickBooks showed: a paid one is marked paid, and one QuickBooks no longer shows, or whose student it no longer holds under the family, is flagged for the club." };
}
