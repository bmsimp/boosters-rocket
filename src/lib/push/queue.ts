// Web Push's queue and its sending (docs/agents/push.md). Staff and worker only (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts): it reads every device's subscription. The paths that already send the mail
// queue a push beside it: a club message's post (and an emailed edit), in the post's own transaction; a due-date
// reminder, a shift's day-before reminder and the waitlist's news of a place, once their email has gone to that guardian. A push is about one person's
// own reminder or a club message, so the queue only ever names the subscriptions of the parent the email went to, or of
// the parents a message's email would reach (seenByParent(), src/lib/messages/audience.ts).
import "server-only";
import { and, asc, eq, exists, gt, inArray, isNotNull, lt, lte, sql } from "drizzle-orm";
import { env } from "@/env";
import { db, type Tx } from "@/lib/db/client";
import { clubMessage, guardian, parent, parentAuthSession, pushSend, pushSubscription } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { mayStillSee, seenByParent } from "@/lib/messages/audience";
import { guardianRowCounts, studentsRuleInForce } from "@/lib/parents/sessions";
import { getClubSettings } from "@/lib/settings/club";
import { pushKeys } from "./keys";
import { deliverPush } from "./sender";
import { KIND_CHOICE, PUSH_PATH, PUSH_STALE_MS, PUSH_WAITS, pushWords, type PushKind } from "./rules";

export const PUSH_JOB = "push.send";
/** How many pushes go at one wake (the worker wakes every minute). */
export const PUSH_BATCH = 50;
/** How long one wake may spend sending: what is left waits for the next wake, so a slow push service holds nothing up for long. */
export const PUSH_WAKE_MS = 30_000;
/** Only one wake sends at a time: a second finds the lock taken and sends nothing, so a push never goes twice at once. Its own number: the mail queues have 7461057 to 7461060, 7461062 and 7461063. */
const SEND_LOCK = 7461061;
const ACTOR: Actor = { door: "system", id: null, label: "web push" };

const choiceColumn = (kind: PushKind) => {
  const c = KIND_CHOICE[kind];
  return c === "messages" ? pushSubscription.messages : c === "dueDates" ? pushSubscription.dueDates : pushSubscription.shifts;
};
/** A subscription whose session is still signed in at `now`. */
const sessionLive = (now: Date) => exists(db.select({ one: sql`1` }).from(parentAuthSession)
  .where(and(eq(parentAuthSession.id, pushSubscription.sessionId), gt(parentAuthSession.expiresAt, now))));

/**
 * Queues a club message's push, in the post's or emailed edit's own transaction: to every device whose parent the
 * message's email would reach (not blocked, with a guardian row that counts at the gate, who may see the message: mail.ts's recipients()),
 * whose session is signed in and which chose messages. Returns how many.
 */
export async function queueMessagePush(tx: Tx, messageId: string, update: boolean, now: Date = new Date()): Promise<number> {
  const rule = await studentsRuleInForce(tx);
  const kind: PushKind = update ? "message_update" : "message";
  const subs = await tx.select({ id: pushSubscription.id }).from(pushSubscription).innerJoin(parent, eq(parent.id, pushSubscription.parentId))
    .innerJoin(clubMessage, eq(clubMessage.id, messageId))
    .where(and(eq(pushSubscription.messages, true), eq(parent.blocked, false), sessionLive(now), await seenByParent(parent.id, tx),
      exists(tx.select({ id: guardian.id }).from(guardian).where(and(eq(guardian.parentId, parent.id), guardianRowCounts(rule))))))
    // Held until the post commits: a sign-out under way waits, rather than taking a row this insert names.
    .for("key share", { of: pushSubscription });
  // An emailed edit's push replaces the one of the same message still waiting: a device is told once.
  if (subs.length) await tx.delete(pushSend).where(and(eq(pushSend.messageId, messageId), inArray(pushSend.subscriptionId, subs.map((s) => s.id))));
  for (let i = 0; i < subs.length; i += 1000) {
    await tx.insert(pushSend).values(subs.slice(i, i + 1000).map((s) => ({ subscriptionId: s.id, kind, path: `/messages/${messageId}`, messageId })));
  }
  return subs.length;
}

/**
 * Queues a reminder's push to one parent's devices that chose its kind, once that parent's reminder email has gone:
 * the reminder paths have already judged the parent (their guardian row counts, they aren't blocked) and the family.
 * Called by a reminder's sender only, never with an id from a browser. It never throws: a push must never stop the
 * reminder emails, so a failure here queues nothing and is told only by the count.
 */
export async function queueParentPush(parentId: string, kind: "due" | "shift" | "waitlist_place" | "waitlist_opened", path: string, now: Date = new Date()): Promise<number> {
  if (!PUSH_PATH.test(path)) return 0;
  try {
    return await db.transaction(async (tx) => {
      const subs = await tx.select({ id: pushSubscription.id }).from(pushSubscription)
        .where(and(eq(pushSubscription.parentId, parentId), eq(choiceColumn(kind), true), sessionLive(now))).for("key share");
      if (!subs.length) return 0;
      await tx.insert(pushSend).values(subs.map((s) => ({ subscriptionId: s.id, kind, path })));
      return subs.length;
    });
  } catch {
    return 0;
  }
}

/** The waits between tries, then dropped: PUSH_WAITS minutes after the first, second, … failure. */
export function nextTryAfter(tries: number, now: Date): Date | null {
  const wait = PUSH_WAITS[tries - 1];
  return wait === undefined ? null : new Date(now.getTime() + wait * 60_000);
}

/**
 * One wake's pushes: at most PUSH_BATCH that are due, oldest first. Before each, the device is read again: a push whose
 * session has ended is never read (signed out or revoked, the session's row and its subscription are gone; expired,
 * it waits for the clean-up and is dropped after a day), and one whose parent is blocked, who no longer has a guardian row that counts, whose kind the device
 * no longer chose or whose message was deleted, or is no longer theirs to see (their student left its group: asked just before it goes), is dropped unsent. A wake sends for at most PUSH_WAKE_MS. A push older than a day is dropped too. A push service that says the
 * device is gone removes the device's subscription; any other failure is tried again after 1, 5, 30 and 120 minutes,
 * then dropped. Audited once per wake that sent or tried something, with counts, never a device. `now` is for tests.
 */
export async function sendPushes(now: Date = new Date()): Promise<{ sent: number; failed: number; retrying: number }> {
  const none = { sent: 0, failed: 0, retrying: 0 };
  return db.transaction(async (lockTx) => {
    const [lock] = (await lockTx.execute(sql`select pg_try_advisory_xact_lock(${SEND_LOCK}) as locked`)) as unknown as { locked: boolean }[];
    if (!lock?.locked) return none;
    const started = Date.now();
    const rule = await studentsRuleInForce();
    const stale = await db.delete(pushSend).where(lt(pushSend.createdAt, new Date(now.getTime() - PUSH_STALE_MS))).returning({ id: pushSend.id });
    const due = await db.select({ id: pushSend.id, kind: pushSend.kind, path: pushSend.path, messageId: pushSend.messageId, tries: pushSend.tries,
      subscriptionId: pushSubscription.id, endpoint: pushSubscription.endpoint, p256dh: pushSubscription.p256dh, auth: pushSubscription.auth,
      messages: pushSubscription.messages, dueDates: pushSubscription.dueDates, shifts: pushSubscription.shifts,
      parentId: parent.id, blocked: parent.blocked,
      // Still a guardian whose row counts at the gate: a parent who has lost every family is told nothing more.
      counts: sql<boolean>`${exists(db.select({ id: guardian.id }).from(guardian).where(and(eq(guardian.parentId, parent.id), guardianRowCounts(rule))))}` })
      .from(pushSend).innerJoin(pushSubscription, eq(pushSubscription.id, pushSend.subscriptionId))
      .innerJoin(parentAuthSession, eq(parentAuthSession.id, pushSubscription.sessionId))
      .innerJoin(parent, eq(parent.id, pushSubscription.parentId))
      .where(and(lte(pushSend.nextTryAt, now), gt(parentAuthSession.expiresAt, now))).orderBy(asc(pushSend.createdAt), asc(pushSend.id)).limit(PUSH_BATCH);
    if (!due.length) {
      if (stale.length) await writeAudit({ actor: ACTOR, action: "push.sent", targetType: "push_send", after: { sent: 0, failed: 0, retrying: 0, dropped: stale.length, gone: 0 } });
      return none;
    }
    const messageIds = [...new Set(due.flatMap((d) => (d.messageId ? [d.messageId] : [])))];
    const deleted = new Set(messageIds.length === 0 ? [] : (await db.select({ id: clubMessage.id }).from(clubMessage)
      .where(and(inArray(clubMessage.id, messageIds), isNotNull(clubMessage.deletedAt)))).map((m) => m.id));
    const clubName = (await getClubSettings()).name;
    const keys = await pushKeys();
    const subject = (() => { const u = new URL(env.APP_URL); u.protocol = "https:"; return u.origin; })();
    // `gone` counts the devices a push service said no longer exist (404, 410), whose subscriptions were removed: they
    // are in `failed` too, and the Health page's line tells them apart (src/lib/health/push-line.ts).
    let sent = 0, failed = 0, retrying = 0, dropped = stale.length, gone = 0;
    const goneSubs = new Set<string>();
    for (const d of due) {
      if (Date.now() - started > PUSH_WAKE_MS) break;
      if (goneSubs.has(d.subscriptionId)) continue;
      const chose = KIND_CHOICE[d.kind] === "messages" ? d.messages : KIND_CHOICE[d.kind] === "dueDates" ? d.dueDates : d.shifts;
      if (d.blocked || !d.counts || !chose || (d.messageId && deleted.has(d.messageId)) || !PUSH_PATH.test(d.path)
        || (d.messageId && !(await mayStillSee(d.parentId, d.messageId)))) {
        await db.delete(pushSend).where(eq(pushSend.id, d.id));
        dropped++;
        continue;
      }
      const payload = JSON.stringify({ ...pushWords(d.kind, clubName), url: d.path, tag: d.messageId ? `message-${d.messageId}` : d.kind });
      const out = await deliverPush({ endpoint: d.endpoint, p256dh: d.p256dh, auth: d.auth }, payload, { subject, ...keys });
      if (out.ok) {
        await db.delete(pushSend).where(eq(pushSend.id, d.id));
        sent++;
      } else if (out.gone) {
        await db.delete(pushSubscription).where(eq(pushSubscription.id, d.subscriptionId)); // its queued pushes go with it
        goneSubs.add(d.subscriptionId);
        failed++;
        gone++;
      } else {
        const tries = d.tries + 1;
        const next = nextTryAfter(tries, now);
        if (next) {
          await db.update(pushSend).set({ tries, nextTryAt: next }).where(eq(pushSend.id, d.id));
          retrying++;
        } else {
          await db.delete(pushSend).where(eq(pushSend.id, d.id));
          failed++;
        }
      }
    }
    if (sent + failed + retrying + dropped > 0) {
      await writeAudit({ actor: ACTOR, action: "push.sent", targetType: "push_send", after: { sent, failed, retrying, dropped, gone } });
    }
    return { sent, failed, retrying };
  });
}
