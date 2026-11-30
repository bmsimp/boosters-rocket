// How many calls the portal makes to the QuickBooks data API (docs/agents/quickbooks-writes.md, "The count of calls"):
// the count of each call as its answer arrives, and the saves of those counts. A count is a UTC day, the environment the
// call used, and three values of the closed lists in src/lib/db/schema.ts; nothing else of a call is kept or logged.
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { QBO_CALL_KINDS, QBO_CALL_REASONS, qboCallCount, type QboCallKind, type QboCallOutcome, type QboCallReason, type QboEnvironment } from "@/lib/db/schema";

export type QboCall = { environment: QboEnvironment; kind: QboCallKind; reason: QboCallReason };

/** What kind of read a GET is, by its path under the company; the path itself is never kept. One this doesn't know is still counted. */
export function readKind(path: string): Exclude<QboCallKind, "write" | "batch"> {
  if (path === "query" || path === "preferences" || path === "cdc") return path;
  if (path.startsWith("companyinfo/")) return "company_info";
  return /^[a-z]+\/[^/]+$/.test(path) ? "record" : "other_read";
}

/** How long counts wait in memory before they are saved, so how much a crash can lose while the database answers. */
export const SAVE_EVERY_MS = 5_000;
/** How long after a save that failed the next one is tried: the counts wait in memory, merged. */
export const SAVE_AGAIN_MS = 30_000;
/** How many different counts wait at most. The lists make fewer than 500 a day; past this a new one is dropped, and one already waiting still grows. */
export const MAX_WAITING = 2_000;

type Row = typeof qboCallCount.$inferInsert;
type Waiting = { counts: Map<string, Row>; timer: ReturnType<typeof setTimeout> | null; saving: Promise<boolean> | null; watchingStop: boolean };
/** One for the process: the server's bundles each load this module, and they share it, so one save at a time holds one connection. */
const shared = globalThis as unknown as Record<symbol, Waiting | undefined>;
const waiting = (shared[Symbol.for("boosters-rocket.qbo-call-counts")] ??= { counts: new Map(), timer: null, saving: null, watchingStop: false });

/** The outcome of one request: nothing but whether its status was a 2xx. The body is never looked at. */
const outcomeOf = (res: Response): QboCallOutcome => (res.status >= 200 && res.status < 300 ? "2xx" : "other");

/**
 * Sends one request to the QuickBooks data API and counts it: as its answer's headers arrive, before anything reads the
 * body or judges the status, so a 200 that holds a Fault or can't be read counts as the 2xx it is. One with no answer (a
 * timeout, a lost connection, a redirect, which the portal refuses) is counted apart, since Intuit may have counted it.
 * Every request to the API goes through here, and none to Intuit's sign-in or to Boosters Rocket does. The request, its
 * answer and its error are the caller's, untouched: counting is a step in memory that can't throw or wait.
 */
export async function counted(call: QboCall, send: () => Promise<Response>): Promise<Response> {
  let res: Response;
  try {
    res = await send();
  } catch (e) {
    count(call, "no_answer");
    throw e;
  }
  count(call, outcomeOf(res));
  return res;
}

/** Adds one call to the counts in memory and sees that a save is coming. It never waits, and never throws. */
function count(call: QboCall, outcome: QboCallOutcome): void {
  try {
    const { environment, kind, reason } = call;
    // The types hold the lists; this holds a value that got past them, which the table would refuse with every other count beside it.
    if (!QBO_CALL_KINDS.includes(kind) || !QBO_CALL_REASONS.includes(reason) || (kind === "write" && reason === "parent")) return;
    add({ day: new Date().toISOString().slice(0, 10), environment, kind, reason, outcome, count: 1 });
    saveIn(SAVE_EVERY_MS);
    // Next's own server ends the process on this signal once its requests are answered; a save starts beside that, and
    // isn't waited for. Only where something already listens: a listener of ours alone would keep the process running.
    if (!waiting.watchingStop && process.listenerCount("SIGTERM") > 0) {
      waiting.watchingStop = true;
      process.once("SIGTERM", () => { void saveCallCounts(); });
    }
  } catch { /* a count is never worth a call */ }
}

const keyOf = (r: Row) => [r.day, r.environment, r.kind, r.reason, r.outcome].join(" ");
function add(row: Row): void {
  const key = keyOf(row), held = waiting.counts.get(key);
  if (held) held.count += row.count;
  else if (waiting.counts.size < MAX_WAITING) waiting.counts.set(key, row);
}

function saveIn(ms: number): void {
  if (waiting.timer || waiting.saving) return; // the save under way sees to the next one when it ends
  waiting.timer = setTimeout(() => { void saveCallCounts(); }, ms);
  waiting.timer.unref(); // a script that has nothing else to do may end
}

/**
 * Saves the counts waiting in memory, one save at a time in this process; a second caller waits for the one under way.
 * It never throws: whether it saved them. After a save that failed the counts are put back, merged with the newer ones,
 * and tried again later. One whose commit's answer was lost is counted twice: rare, and the other way would lose counts.
 */
export function saveCallCounts(): Promise<boolean> {
  return (waiting.saving ??= saveOnce().then((ok) => {
    waiting.saving = null;
    if (waiting.counts.size > 0) saveIn(ok ? SAVE_EVERY_MS : SAVE_AGAIN_MS);
    return ok;
  }));
}

async function saveOnce(): Promise<boolean> {
  if (waiting.timer) clearTimeout(waiting.timer);
  waiting.timer = null;
  if (waiting.counts.size === 0) return true;
  // Always in the same order, so two processes saving the same counts wait for each other's rows and never deadlock.
  const rows = [...waiting.counts.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row);
  waiting.counts = new Map();
  try {
    await writeCallCounts(rows);
    return true;
  } catch {
    rows.forEach(add);
    return false;
  }
}

/**
 * Adds these counts to the table's. A transaction of its own, on a connection of its own and never the caller's, whose
 * rollback would take the counts with it; it gives up on a lock after a second and on anything after three, so a slow
 * database keeps one connection that long at most. Adding in the update is what keeps every process's counts.
 */
async function writeCallCounts(rows: Row[]): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('lock_timeout', '1s', true), set_config('statement_timeout', '3s', true)`);
    await tx.insert(qboCallCount).values(rows).onConflictDoUpdate({
      target: [qboCallCount.day, qboCallCount.environment, qboCallCount.kind, qboCallCount.reason, qboCallCount.outcome],
      set: { count: sql`${qboCallCount.count} + excluded.count` },
    });
  });
}
