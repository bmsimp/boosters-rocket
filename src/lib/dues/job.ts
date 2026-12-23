// The worker's dues job (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 4): every 15 minutes,
// while any dues payment is open, clearing or lately paid, each is read back from its service, whether or not the club
// has a store or still takes dues online. Its mark keeps counts and times, never a family, a name or an id. Worker only
// (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import "server-only";
import { markJob, readMark } from "@/lib/jobs/marks";
import { anyDuesToRead, readBackDues } from "./read-back";

export const DUES_JOB = "dues.read";
export const DUES_MARK = "worker.mark.dues";
const EVERY_MS = 15 * 60_000;

/** One wake's dues job; null when nothing was due. */
export async function runDuesJob(now: Date): Promise<{ ok: boolean } | null> {
  const last = await readMark(DUES_MARK);
  if ((last?.ranAt && now.getTime() - Date.parse(last.ranAt) < EVERY_MS) || !(await anyDuesToRead(now))) return null;
  try {
    const back = await readBackDues(now);
    await markJob(DUES_MARK, { counts: { changed: back.changed }, failed: back.failed }, now);
    return { ok: back.failed === 0 };
  } catch {
    await markJob(DUES_MARK, "threw", now);
    return { ok: false };
  }
}
