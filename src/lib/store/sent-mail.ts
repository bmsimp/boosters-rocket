// Staff and the worker only: the email that a shipped store order is on its way (docs/superpowers/specs/
// 2026-12-22-store-shipping-design.md, sections 2 and 8). Parent code never imports it (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts): it reads the sign-in address and the shipping address of any family's order.
// Mark as sent queues one row in its own transaction (./sending.ts); the worker sends them a batch at each wake, as the
// calendar's mail goes, and reads the order, its address and who may be told again right before each send. The email goes
// to the guardian who placed the order and holds that order alone.
import "server-only";
import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { guardian, parent, storeOrder, storeOrderAddress, storeOrderLine, storeOrderMail } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { env } from "@/env";
import { storeOrderSentMail } from "@/lib/mail/messages";
import { currentBrand, sendMail } from "@/lib/mail/send";
import { mailWorking } from "@/lib/mail/settings";
import { MESSAGE_MAIL_BATCH, MESSAGE_MAIL_TRIES, outageWaitMinutes } from "@/lib/messages/mail";
import { guardianRowCounts, studentsRuleInForce } from "@/lib/parents/sessions";
import { addressLines, CARRIER_NAMES } from "./shipping-rules";

export const STORE_MAIL_JOB = "store.order_mail";
const REASON_MAX = 200;
/** Only one wake sends at a time (the calendar's mail about who can't make an event has 7461059). */
const SEND_LOCK = 7461060;
const ACTOR: Actor = { door: "system", id: null, label: "store mail" };
/** An email queued longer than this hasn't gone: outgoing mail isn't working, and staff are told so. */
const LATE_MS = 15 * 60_000;

/** How an order's email stands: gone, about to go, still tried (or late, with outgoing mail not working), or given up on. */
export type EmailStanding = "sent" | "queued" | "trying" | "failed";

/** How the latest email about each of these orders stands. */
export async function emailsOf(orderIds: readonly string[], now = new Date()): Promise<Map<string, EmailStanding>> {
  const out = new Map<string, EmailStanding>();
  if (orderIds.length === 0) return out;
  const rows = await db.selectDistinctOn([storeOrderMail.orderId]).from(storeOrderMail).where(inArray(storeOrderMail.orderId, [...orderIds]))
    .orderBy(storeOrderMail.orderId, desc(storeOrderMail.createdAt), desc(storeOrderMail.id));
  for (const m of rows) out.set(m.orderId, m.status !== "queued" ? m.status : m.reason !== null || now.getTime() - m.createdAt.getTime() > LATE_MS ? "trying" : "queued");
  return out;
}

/**
 * What one queued email says and to whom, read as things are now: "undone" when the order isn't marked sent any more,
 * and "nobody" when the guardian who placed it is blocked or no longer counts as one of its family.
 */
async function mailFor(row: typeof storeOrderMail.$inferSelect) {
  const [found] = await db.select({ o: storeOrder, a: storeOrderAddress }).from(storeOrder).leftJoin(storeOrderAddress, eq(storeOrderAddress.orderId, storeOrder.id)).where(eq(storeOrder.id, row.orderId));
  if (!found || found.o.sentAt === null) return "undone" as const;
  const { o, a } = found;
  if (o.familyId === null) return "nobody" as const; // a buyer's order is never shipped
  const [to] = await db.select({ email: parent.email }).from(parent).innerJoin(guardian, eq(guardian.parentId, parent.id))
    .where(and(eq(parent.id, row.toParentId), eq(parent.blocked, false), eq(guardian.familyId, o.familyId), guardianRowCounts(await studentsRuleInForce()))).limit(1);
  if (!to) return "nobody" as const;
  const lines = await db.select().from(storeOrderLine).where(eq(storeOrderLine.orderId, o.id)).orderBy(asc(storeOrderLine.createdAt), asc(storeOrderLine.id));
  return { to: to.email, data: {
    items: lines.map((l) => `${l.itemName}, ${l.optionName}, ${l.quantity} for ${l.forName === "The family" ? "the family" : l.forName}`),
    address: a ? addressLines({ name: a.name, line1: a.line1, line2: a.line2 ?? "", city: a.city, state: a.state, zip: a.zip }) : null,
    carrier: (o.carrier && CARRIER_NAMES[o.carrier]) ?? null, tracking: o.tracking, link: `${env.APP_URL.replace(/\/+$/, "")}/store/orders/${o.id}`,
  } };
}

/**
 * One wake's share of this mail, while outgoing mail works: at most MESSAGE_MAIL_BATCH emails that are due, oldest
 * first. Tries, waits and failures are the calendar mail's: only a refusal of the address counts a try, and a failure of
 * the mail itself puts every queued one off. Audited once per wake that sent or tried something, in counts. `now` is for
 * tests.
 */
export async function sendOrderSentMail(now: Date = new Date()): Promise<{ sent: number; failed: number; retrying: number }> {
  const none = { sent: 0, failed: 0, retrying: 0 };
  if (!(await mailWorking())) return none;
  return db.transaction(async (lockTx) => {
    const [lock] = (await lockTx.execute(sql`select pg_try_advisory_xact_lock(${SEND_LOCK}) as locked`)) as unknown as { locked: boolean }[];
    if (!lock?.locked) return none;
    const due = await db.select({ id: storeOrderMail.id }).from(storeOrderMail)
      .where(and(eq(storeOrderMail.status, "queued"), or(isNull(storeOrderMail.nextTryAt), lte(storeOrderMail.nextTryAt, now))))
      .orderBy(asc(storeOrderMail.createdAt), asc(storeOrderMail.id)).limit(MESSAGE_MAIL_BATCH);
    if (!due.length) return none;
    const brand = await currentBrand();
    let sent = 0, failed = 0, retrying = 0, refused = 0;
    for (const { id } of due) {
      const [row] = await db.select().from(storeOrderMail).where(and(eq(storeOrderMail.id, id), eq(storeOrderMail.status, "queued")));
      if (!row) continue;
      const m = await mailFor(row);
      if (m === "undone") { await db.delete(storeOrderMail).where(and(eq(storeOrderMail.id, id), eq(storeOrderMail.status, "queued"))); continue; }
      if (m === "nobody") {
        await db.update(storeOrderMail).set({ status: "failed", reason: "The guardian who placed the order can't sign in for this family now." }).where(eq(storeOrderMail.id, id));
        failed++;
        continue;
      }
      const out = await sendMail(storeOrderSentMail(brand, m.to, m.data), { purpose: "store_order_sent", actor: ACTOR });
      if (out.ok) {
        await db.update(storeOrderMail).set({ status: "sent", sentAt: new Date(), reason: null, nextTryAt: null }).where(eq(storeOrderMail.id, id));
        sent++;
        continue;
      }
      const reason = out.error.slice(0, REASON_MAX);
      if (!out.recipientRefused) {
        const until = new Date(now.getTime() + outageWaitMinutes(row, now) * 60_000);
        await db.update(storeOrderMail).set({ reason }).where(eq(storeOrderMail.id, id));
        await db.update(storeOrderMail).set({ nextTryAt: sql`greatest(${storeOrderMail.nextTryAt}, ${until.toISOString()}::timestamptz)` }).where(eq(storeOrderMail.status, "queued"));
        retrying++;
        break;
      }
      const [tried] = await db.update(storeOrderMail).set({ tries: sql`${storeOrderMail.tries} + 1`, reason }).where(eq(storeOrderMail.id, id)).returning({ tries: storeOrderMail.tries });
      const last = (tried?.tries ?? MESSAGE_MAIL_TRIES) >= MESSAGE_MAIL_TRIES;
      if (last) await db.update(storeOrderMail).set({ status: "failed" }).where(eq(storeOrderMail.id, id));
      if (last) failed++; else retrying++;
      if (++refused >= 2 && sent === 0) break;
    }
    if (sent + failed + retrying > 0) await writeAudit({ actor: ACTOR, action: "store.order.mail.sent", targetType: "store_order_mail", after: { sent, failed, retrying } });
    return { sent, failed, retrying };
  });
}
