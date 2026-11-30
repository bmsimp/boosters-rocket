// QuickBooks' share of each wake of the worker (the manifest's `runJobs`, stage 5's slice P3), after the core's jobs
// (src/lib/jobs/runner.ts), only while QuickBooks is on: the take-in of guardians' contact details, then, while it is
// connected, the token refresh, the roster read, the write queue, the read of every family's invoices and the buy-out
// check, in that order, as before the slice. Each is guarded, so one failing never stops the next.
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { jobRun } from "@/lib/db/schema";
import { jobDue as due } from "@/lib/jobs/due";
import { BUYOUT_CHECK_MARK, markJob } from "@/lib/jobs/marks";
import { runMoneyAndItems } from "@/plugins/quickbooks/money-job";
import { rosterReadMayGo, rosterRefreshAsked } from "@/plugins/quickbooks/books/refresh-ask";
import { TAKE_IN_JOB, takeInAsksForARead, takeInContactDetails } from "@/plugins/quickbooks/books/contact-take-in";
import { MONEY_JOB } from "@/plugins/quickbooks/money/sweep";
import { refreshRoster, ROSTER_JOB } from "@/plugins/quickbooks/books/refresh";
import { WRITE_QUEUE_JOB, runWriteQueue } from "@/plugins/quickbooks/writes/queue";
import { BUYOUT_CHECK_JOB, checkBuyoutInvoices } from "@/plugins/quickbooks/buyouts/daily-check";
import type { JobRan } from "@/plugins/types";
import { accessToken, WORKER_ACTOR } from "./connection/client";
import { connectionView } from "./connection/connection";
import { failureWords, QboError } from "./connection/endpoints";

export const TOKEN_JOB = "quickbooks.token_refresh";

/** One wake's share of QuickBooks' jobs. `now` is only for deciding what is due. */
export async function runQuickBooksJobs(now: Date): Promise<JobRan[]> {
  const ran: JobRan[] = [];
  // A guardian's phone and mailing address taken into the portal, once, after the first successful roster read by this
  // build since migration 0044 (src/plugins/quickbooks/books/contact-take-in.ts). It reads the roster cache and asks QuickBooks nothing, so it
  // goes before the connection check, at the wake after that read. Guarded like the steps above; in this wake's answer
  // only on the wake it ran.
  try {
    if ((await takeInContactDetails()).ran) ran.push({ job: TAKE_IN_JOB, ok: true });
  } catch {
    ran.push({ job: TAKE_IN_JOB, ok: false });
  }
  const conn = await connectionView();
  // Not connected, or connected but only an Admin connecting again can fix it: nothing to run, nothing to record,
  // except that a read of every family under way is ended, saying how far it got.
  if (!conn.connected || conn.needsAdmin) return [...ran, ...(await moneyJob(now))];
  if (await due(TOKEN_JOB, now)) {
    const [run] = await db.insert(jobRun).values({ job: TOKEN_JOB, startedBy: "worker", startedAt: now }).returning();
    try {
      await accessToken({ force: true }); // spends the refresh token so a quiet summer can't let it lapse; failures are audited there
      await db.update(jobRun).set({ finishedAt: new Date(), outcome: "ok" }).where(eq(jobRun.id, run!.id));
      ran.push({ job: TOKEN_JOB, ok: true });
    } catch (e) {
      // A QboError's message is a fixed sentence and its code a short code; anything else is recorded without its text.
      const detail = e instanceof QboError ? failureWords(e) : "The connection couldn't be refreshed. (unexpected)";
      await db.update(jobRun).set({ finishedAt: new Date(), outcome: "failed", detail }).where(eq(jobRun.id, run!.id));
      ran.push({ job: TOKEN_JOB, ok: false });
    }
  }
  // Daily, or sooner when a staff roster write asked for one (refresh-ask.ts),
  // or while the take-in of contact details waits for a read that keeps the billing addresses: at the first wake of this
  // build, whatever the build before it answered, then at most once an hour (takeInAsksForARead(), asked first so that
  // every read made while it waits counts toward its hour). Whatever it is for, none is made within 15 minutes of one
  // that failed (rosterReadMayGo(), refresh-ask.ts): that is asked before the take-in claims its hour, so the wait never
  // spends a claim. Guarded, so a read that throws never stops the queue.
  try {
    if ((await rosterReadMayGo(now)) && ((await takeInAsksForARead(now)) || (await due(ROSTER_JOB, now)) || (await rosterRefreshAsked(now)))) {
      const r = await refreshRoster({ startedBy: "worker", actor: WORKER_ACTOR, ip: null, automatic: now });
      if (r.ok || r.reason === "failed") ran.push({ job: ROSTER_JOB, ok: r.ok });
    }
  } catch { ran.push({ job: ROSTER_JOB, ok: false }); }
  // Staff roster writes waiting to reach QuickBooks (src/plugins/quickbooks/writes/queue.ts), after the roster: a write that may already
  // have been made is looked for in a roster read since its last try. Guarded, so a failure never stops the money job.
  try { const q = await runWriteQueue(now); if (q.ran) ran.push({ job: WRITE_QUEUE_JOB, ok: q.ok }); } catch { ran.push({ job: WRITE_QUEUE_JOB, ok: false }); }
  // Every family's invoices, once a day or when staff ask (src/plugins/quickbooks/money/sweep.ts): after the roster, so it reads the
  // families as QuickBooks lists them now. A run too long for one wake carries on at the next; it is in this wake's
  // answer only when it ended.
  ran.push(...(await moneyJob(now)));
  // Buy-out invoices (src/plugins/quickbooks/buyouts/daily-check.ts), once after each run that read every family: compared with the
  // figures it stored. Guarded like the steps above; in this wake's answer only when it marked or flagged something.
  // The Health page reads when it last followed a run, and what it did or that it failed (./marks.ts).
  try {
    const b = await checkBuyoutInvoices();
    if (b.ran) await markJob(BUYOUT_CHECK_MARK, { counts: { paid: b.paid, flagged: b.flagged, voided: b.voided, unflagged: b.unflagged }, failed: 0 });
    if (b.paid + b.flagged + b.voided + b.unflagged > 0) ran.push({ job: BUYOUT_CHECK_JOB, ok: true });
  } catch { await markJob(BUYOUT_CHECK_MARK, "threw"); ran.push({ job: BUYOUT_CHECK_JOB, ok: false }); }
  return ran;
}

/** The money job's share of a wake: in its answer only when a run ended. A throw is recorded as a failure, with none of its text. */
async function moneyJob(now: Date): Promise<JobRan[]> {
  try {
    const r = await runMoneyAndItems({ now }); // with the products and services once a run has read every family
    return r.ran && r.finished ? [{ job: MONEY_JOB, ok: r.ok }] : [];
  } catch {
    return [{ job: MONEY_JOB, ok: false }];
  }
}
