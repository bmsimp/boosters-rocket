// The worker's side of the six mail queues (club messages', the calendar's, who can't make an event, a store order
// sent, a dues payment that is in, and a buyer's receipt): which emails are due and in what order, and the one rule for what a failed send does. Each queue keeps its own
// lock, what its emails say and who they go to; a wake of it goes through startMailRun() here. Worker only: it writes
// to every family's queued mail, and hands back ids and counts, never an address.
import "server-only";
import { and, asc, eq, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { absenceMail, calendarMail, duesPaymentMail, messageMail, storeOrderMail, storeReceiptMail } from "@/lib/db/schema";
import type { SendOutcome } from "./send";

/** How many emails of one queue go at one wake (the worker wakes every minute): a club's worth goes out over some minutes, not in one burst. */
export const MESSAGE_MAIL_BATCH = 20;
/** How many counted tries an email has before it is failed, with its reason: a refusal of its address, or a failure proved to be its own (startMailRun()). */
export const MESSAGE_MAIL_TRIES = 3;
/** How long the queue waits after a failure of the mail itself, in minutes: 5, then 15, then every 60. */
export const MESSAGE_MAIL_WAITS = [5, 15, 60] as const;
const REASON_MAX = 200;

export type MailQueue = typeof messageMail | typeof calendarMail | typeof absenceMail | typeof storeOrderMail | typeof duesPaymentMail | typeof storeReceiptMail;

/**
 * How long the queue waits after the mail itself failed on this email: 5 minutes when it had not been put off before,
 * then 15 while it is under 20 minutes old (it was queued with the outage), then 60, every hour until the mail works.
 */
export function outageWaitMinutes(row: { nextTryAt: Date | null; createdAt: Date }, now: Date): number {
  const [first, second, last] = MESSAGE_MAIL_WAITS;
  if (row.nextTryAt === null) return first;
  return now.getTime() - row.createdAt.getTime() < 20 * 60_000 ? second : last;
}

/** When any queue last had an email go: the proof that the mail works. */
const lastSent = sql`greatest((select max(sent_at) from message_mail), (select max(sent_at) from calendar_mail), (select max(sent_at) from absence_mail), (select max(sent_at) from store_order_mail), (select max(sent_at) from dues_payment_mail), (select max(sent_at) from store_receipt_mail))`;

/**
 * Starts one wake of a queue, under that queue's lock: its due emails, at most MESSAGE_MAIL_BATCH, those that never met
 * a failure of the mail first, then by when they last did, then by age. `turn` says it in place of the row's own last
 * failure: a queue whose emails say the same to many addresses puts them all behind when one is rejected, since what they
 * say may be why. The caller sends each outside any transaction and says how it went:
 *
 * - `went(id)`: it is marked sent. False when the row was taken away while it was being sent.
 * - `didntGo(row, out)`: true when the wake's batch ends there. A refusal of the address counts a try, and the email is
 *   failed at the third (MESSAGE_MAIL_TRIES); two refused and nothing sent end the batch, which may be a server refusing
 *   to relay. Any other failure may be an outage or this one email's own, and nothing in it tells which: no try is
 *   counted yet, the email goes behind the others, and the whole queue is put off (outageWaitMinutes()) and the batch
 *   ends. When an email went just before it, the mail was working, so it alone is put off and the next is tried.
 * - `end()`: the wake's counts.
 *
 * Such a failure counts its try once an email of any queue has gone after it, which shows the mail works: looked for as
 * a wake starts, before the next failure is kept and as the wake ends, once for each failure. So an outage spends no try while it lasts, an email that is always
 * rejected ends failed while other mail goes, and one with no other mail to compare it with waits.
 *
 * Every write is one statement of its own, so a wake cut off anywhere is picked up by the next.
 */
export async function startMailRun(queue: MailQueue, now: Date, turn?: SQL[]) {
  // The five tables have the same columns for all that is read and written here; the queries take one type for them.
  const q = queue as typeof messageMail;
  const counts = { sent: 0, failed: 0 };
  const retrying = new Set<string>();
  let refused = 0, failedJustNow = false;

  async function countProvedTries(): Promise<void> {
    const counted = await db.update(q).set({ tries: sql`${q.tries} + 1`, tryUncounted: false,
      status: sql`case when ${q.tries} + 1 >= ${MESSAGE_MAIL_TRIES} then 'failed' else 'queued' end` })
      .where(and(eq(q.status, "queued"), eq(q.tryUncounted, true), sql`${q.lastTriedAt} < ${lastSent}`)).returning({ id: q.id, status: q.status });
    for (const r of counted) if (r.status === "failed") { counts.failed++; retrying.delete(r.id); }
  }

  await countProvedTries();
  const due = (await db.select({ id: q.id }).from(q)
    .where(and(eq(q.status, "queued"), or(isNull(q.nextTryAt), lte(q.nextTryAt, now))))
    .orderBy(...(turn ?? [sql`${q.lastTriedAt}`]).map((t) => sql`${t} asc nulls first`), asc(q.createdAt), asc(q.id)).limit(MESSAGE_MAIL_BATCH)).map((r) => r.id);

  return {
    due, counts,
    /** Nothing is due and nothing changed: the wake has nothing to do or to audit. */
    idle: due.length === 0 && counts.failed === 0,

    async went(id: string): Promise<boolean> {
      const marked = await db.update(q).set({ status: "sent", sentAt: sql`clock_timestamp()`, reason: null, nextTryAt: null, tryUncounted: false }).where(eq(q.id, id)).returning({ id: q.id });
      counts.sent++;
      failedJustNow = false;
      return marked.length > 0;
    },

    async didntGo(row: { id: string; nextTryAt: Date | null; createdAt: Date }, out: Extract<SendOutcome, { ok: false }>): Promise<boolean> {
      const reason = out.error.slice(0, REASON_MAX);
      if (out.recipientRefused) {
        const [tried] = await db.update(q).set({ tries: sql`${q.tries} + 1`, reason, tryUncounted: false,
          status: sql`case when ${q.tries} + 1 >= ${MESSAGE_MAIL_TRIES} then 'failed' else 'queued' end` }).where(eq(q.id, row.id)).returning({ status: q.status });
        if (tried?.status === "queued") retrying.add(row.id); else counts.failed++;
        return ++refused >= 2 && counts.sent === 0;
      }
      const putOff = { nextTryAt: sql`greatest(${q.nextTryAt}, ${new Date(now.getTime() + outageWaitMinutes(row, now) * 60_000).toISOString()}::timestamptz)` };
      const alone = counts.sent > 0 && !failedJustNow;
      failedJustNow = true;
      retrying.add(row.id);
      await countProvedTries(); // its failure before this one, if an email has gone since: this one takes its place
      await db.update(q).set({ reason, lastTriedAt: sql`clock_timestamp()`, tryUncounted: true, ...putOff }).where(and(eq(q.id, row.id), eq(q.status, "queued")));
      if (!alone) await db.update(q).set(putOff).where(eq(q.status, "queued"));
      return !alone;
    },

    /** Takes a queued email away unsent: it has nothing left to say, or no one to say it to. */
    async drop(id: string): Promise<void> {
      await db.delete(q).where(and(eq(q.id, id), eq(q.status, "queued")));
    },

    async end(): Promise<{ sent: number; failed: number; retrying: number }> {
      await countProvedTries();
      return { ...counts, retrying: retrying.size };
    },
  };
}
