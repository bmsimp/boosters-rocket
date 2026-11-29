// The Health page's Web Push line (docs/agents/push.md, docs/runbooks/health-warnings.md, "Notifications"): whether the
// portal's push keys are kept and still open, how many pushes wait, and, from the worker's `push.sent` audit rows of the
// last day, how many went, how many tries failed and how many devices the push services said no longer exist, whose
// subscriptions were removed. Counts and times only: never a device, a parent or an address. It calls nothing outside.
import { and, count, desc, eq, gt, gte, min, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, parentAuthSession, pushSend, pushSubscription } from "@/lib/db/schema";
import { pushKeysState } from "@/lib/push/keys";
import type { HealthLine } from "./report";

/** How far back the line counts what the worker sent and what failed. */
export const PUSH_LOOKBACK_MS = 24 * 3_600_000;
/** How far back "Last sent" looks: older than this, it says never. */
export const PUSH_LAST_SENT_MS = 30 * 24 * 3_600_000;
/**
 * Failed tries in the last day before the line asks for attention, and only when more failed than went: one device
 * that keeps failing on a quiet day is not the portal's fault.
 */
export const PUSH_FAILED_MIN = 5;

export type PushHealth = {
  keys: "missing" | "ready" | "unreadable";
  devices: number;
  waiting: number;
  /** The last day's sums of the worker's push.sent rows. `failed` counts gone devices too, as the rows do. */
  day: { sent: number; failed: number; retrying: number; gone: number };
  lastSentAt: string | null;
};

const n = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0)) || 0;
const plural = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

/** The first audit row written since `since`, so the action's index (action, id) reads only the rows after it. */
async function firstIdSince(since: Date): Promise<number | null> {
  const [first] = await db.select({ id: min(auditLog.id) }).from(auditLog).where(gte(auditLog.at, since));
  return first?.id ?? null;
}

export async function readPushHealth(now: Date): Promise<PushHealth> {
  const since = new Date(now.getTime() - PUSH_LOOKBACK_MS);
  const [dayId, monthId] = await Promise.all([firstIdSince(since), firstIdSince(new Date(now.getTime() - PUSH_LAST_SENT_MS))]);
  const field = (k: string) => sql<number>`coalesce(sum(coalesce((${auditLog.after}->>${k})::int, 0)), 0)::int`;
  // A device counts while its session is signed in: an expired one's row waits for the clean-up and is sent nothing.
  const live = gt(parentAuthSession.expiresAt, now);
  const [keys, [devices], [waiting], [day], [last]] = await Promise.all([
    pushKeysState(),
    db.select({ n: count() }).from(pushSubscription).innerJoin(parentAuthSession, eq(parentAuthSession.id, pushSubscription.sessionId)).where(live),
    db.select({ n: count() }).from(pushSend).innerJoin(pushSubscription, eq(pushSubscription.id, pushSend.subscriptionId))
      .innerJoin(parentAuthSession, eq(parentAuthSession.id, pushSubscription.sessionId)).where(live),
    dayId === null ? Promise.resolve([{ sent: 0, failed: 0, retrying: 0, gone: 0 }])
      // Only rows that count gone devices apart (from this follow-up on): in an older row, a removed device is in
      // `failed` with no way to tell it from a failure.
      : db.select({ sent: field("sent"), failed: field("failed"), retrying: field("retrying"), gone: field("gone") }).from(auditLog)
        .where(and(eq(auditLog.action, "push.sent"), gte(auditLog.id, dayId), gte(auditLog.at, since), sql`jsonb_exists(${auditLog.after}, 'gone')`)),
    monthId === null ? Promise.resolve([])
      : db.select({ at: auditLog.at }).from(auditLog)
        .where(and(eq(auditLog.action, "push.sent"), gte(auditLog.id, monthId), sql`coalesce((${auditLog.after}->>'sent')::int, 0) > 0`))
        .orderBy(desc(auditLog.id)).limit(1),
  ]);
  return {
    keys, devices: n(devices?.n), waiting: n(waiting?.n),
    day: { sent: n(day?.sent), failed: n(day?.failed), retrying: n(day?.retrying), gone: n(day?.gone) },
    lastSentAt: last ? last.at.toISOString() : null,
  };
}

/** The line, from what readPushHealth() read. */
export function pushLine(h: PushHealth): HealthLine {
  const base = { key: "push" as const, title: "Notifications", fix: null, times: [{ label: "Last sent", at: h.lastSentAt }] };
  // A try that failed: given up on, or to be tried again. A device that no longer exists is not the portal's failure.
  const failedTries = Math.max(0, h.day.failed - h.day.gone) + h.day.retrying;
  const day = [plural(h.day.sent, "sent", "sent"), plural(failedTries, "try failed", "tries failed"),
    plural(h.day.gone, "device that no longer exists removed", "devices that no longer exist removed")];
  const notes = [
    `${plural(h.devices, "device has", "devices have")} notifications on. ${plural(h.waiting, "notification is", "notifications are")} waiting to go.`,
    `In the last day: ${day.join(", ")}.`,
  ];
  if (h.keys === "unreadable") return { ...base, state: "attention", word: "Needs attention", notes,
    says: "The portal's notification keys were sealed with a settings key it no longer has, so no notification can be sent. Put the old key back, or make new keys and ask parents to turn notifications on again." };
  if (h.keys === "missing") return { ...base, state: "off", word: "Not ready", notes: [],
    says: "The portal's notification keys aren't made yet. The worker makes them at its next wake; until then no notification can be sent." };
  if (failedTries >= PUSH_FAILED_MIN && failedTries > h.day.sent) return { ...base, state: "attention", word: "Needs attention", notes,
    says: "More notifications failed in the last day than went through. The server may not reach the push services on the internet; each is tried again after 1, 5, 30 and 120 minutes." };
  return { ...base, state: "ok", word: "Ready", notes,
    says: "Ready. Parents who turn notifications on are told of club messages, due dates and shifts." };
}
