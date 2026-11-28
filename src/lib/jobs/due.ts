// When a daily job of the worker is due (spec §4): the core's (./runner.ts) and the plugins' (QuickBooks' token refresh
// and roster read, src/plugins/quickbooks/worker-jobs.ts) decide it the same way.
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { jobRun } from "@/lib/db/schema";

const DUE_MS = 24 * 3_600_000;
const RETRY_MS = 15 * 60_000;

/** Due when the last successful run is more than 24 hours old, and the last attempt of any kind is at least 15 minutes old (spec §4). */
export async function jobDue(job: string, now: Date): Promise<boolean> {
  const [lastOk] = await db.select().from(jobRun).where(and(eq(jobRun.job, job), eq(jobRun.outcome, "ok"))).orderBy(desc(jobRun.id)).limit(1);
  if (lastOk?.finishedAt && now.getTime() - lastOk.finishedAt.getTime() <= DUE_MS) return false;
  const [last] = await db.select().from(jobRun).where(eq(jobRun.job, job)).orderBy(desc(jobRun.id)).limit(1);
  return !last || now.getTime() - last.startedAt.getTime() >= RETRY_MS;
}

