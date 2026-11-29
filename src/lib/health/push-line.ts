// The Health page's Web Push line (docs/agents/push.md, docs/runbooks/health-warnings.md, "Notifications"): whether the
// portal's push keys are kept and still open, how many pushes wait, and, from the worker's `push.sent` audit rows of the
// last day, how many went, how many tries failed and how many devices the push services said no longer exist, whose
// subscriptions were removed. Counts and times only: never a device, a parent or an address. It calls nothing outside.
import { and, count, desc, eq, gte, min, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, pushSend, pushSubscription } from "@/lib/db/schema";
import { pushKeysState } from "@/lib/push/keys";
import type { HealthLine } from "./report";

/** How far back the line counts what the worker sent and what failed. */
export const PUSH_LOOKBACK_MS = 24 * 3_600_000;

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

export async function readPushHealth(now: Date): Promise<PushHealth> {
  const since = new Date(now.getTime() - PUSH_LOOKBACK_MS);
  // The last day's rows: the first id written since then, so the action's index (action, id) reads only the day's rows.
  const [first] = await db.select({ id: min(auditLog.id) }).from(auditLog).where(gte(auditLog.at, since));
  const firstId = first?.id ?? null;
  const field = (k: string) => sql<number>`coalesce(sum(coalesce((${auditLog.after}->>${k})::int, 0)), 0)::int`;
  const [keys, [devices], [waiting], [day], [last]] = await Promise.all([
    pushKeysState(),
    db.select({ n: count() }).from(pushSubscription),
    db.select({ n: count() }).from(pushSend),
    firstId === null ? Promise.resolve([{ sent: 0, failed: 0, retrying: 0, gone: 0 }])
      : db.select({ sent: field("sent"), failed: field("failed"), retrying: field("retrying"), gone: field("gone") }).from(auditLog)
        .where(and(eq(auditLog.action, "push.sent"), gte(auditLog.id, firstId), gte(auditLog.at, since))),
    db.select({ at: auditLog.at }).from(auditLog)
      .where(and(eq(auditLog.action, "push.sent"), sql`coalesce((${auditLog.after}->>'sent')::int, 0) > 0`)).orderBy(desc(auditLog.id)).limit(1),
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
  if (failedTries > 0 && h.day.sent === 0) return { ...base, state: "attention", word: "Needs attention", notes,
    says: "Notifications have failed in the last day and none went through. The server may not reach the push services on the internet; each is tried again after 1, 5, 30 and 120 minutes." };
  return { ...base, state: "ok", word: "Ready", notes,
    says: "Ready. Parents who turn notifications on are told of club messages, due dates and shifts." };
}
