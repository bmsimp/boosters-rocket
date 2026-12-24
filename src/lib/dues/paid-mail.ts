// Staff and the worker only: the email that a dues payment is in (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md,
// section 2; docs/agents/dues.md, "The email"). Parent code never imports it (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts): it reads the sign-in address of any family's guardian. The move to paid queues
// one row in its own transaction (./apply.ts); the worker sends them a batch at each wake, as the store's mail goes, and
// reads the payment, what is still left and who may be told again right before each send. It goes to the guardian who
// paid alone, and holds that payment alone.
import "server-only";
import { and, asc, eq, isNull, lte, or, sql } from "drizzle-orm";
import { env } from "@/env";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { formatMoney } from "@/lib/cents";
import { db } from "@/lib/db/client";
import { duesPayment, duesPaymentMail, family, guardian, parent } from "@/lib/db/schema";
import { duesPaymentPaidMail } from "@/lib/mail/messages";
import { currentBrand, sendMail } from "@/lib/mail/send";
import { mailWorking } from "@/lib/mail/settings";
import { MESSAGE_MAIL_BATCH, MESSAGE_MAIL_TRIES, outageWaitMinutes } from "@/lib/messages/mail";
import { guardianRowCounts, studentsRuleInForce } from "@/lib/parents/sessions";
import { myDuesPayment } from "./my-dues";
import { lineWords } from "./rules";

export const DUES_MAIL_JOB = "dues.paid_mail";
const REASON_MAX = 200;
/** Only one wake sends at a time (the store's mail has 7461060). */
const SEND_LOCK = 7461061;
const ACTOR: Actor = { door: "system", id: null, label: "dues mail" };

/** What one queued email says and to whom, read as things are now; or why it isn't sent, in a sentence. */
async function mailFor(row: typeof duesPaymentMail.$inferSelect) {
  const [p] = await db.select({ familyId: duesPayment.familyId, name: family.name }).from(duesPayment).innerJoin(family, eq(family.id, duesPayment.familyId)).where(eq(duesPayment.id, row.paymentId));
  const [to] = p ? await db.select({ email: parent.email }).from(parent).innerJoin(guardian, eq(guardian.parentId, parent.id))
    .where(and(eq(parent.id, row.toParentId), eq(parent.blocked, false), eq(guardian.familyId, p.familyId), guardianRowCounts(await studentsRuleInForce()))).limit(1) : [];
  // The family's own reader, as its page has it: what is left on a line that isn't theirs any more is never said.
  const paid = p && to ? await myDuesPayment(p.familyId, row.paymentId) : null;
  if (!p || !to || !paid) return "The guardian who paid can't sign in for this family now.";
  if (paid.state !== "paid") return "The payment was refunded before the email went.";
  return { to: to.email, data: {
    familyName: p.name, lines: paid.lines.map((l) => ({ what: lineWords(l.title, l.forName), amount: formatMoney(l.cents), left: l.leftCents === null ? null : formatMoney(l.leftCents) })),
    fee: paid.feeCents > 0 ? formatMoney(paid.feeCents) : null, total: formatMoney(paid.totalCents), link: `${env.APP_URL.replace(/\/+$/, "")}/season/pay/${row.paymentId}`,
  } };
}

/**
 * One wake's share of this mail, while outgoing mail works: at most MESSAGE_MAIL_BATCH emails that are due, oldest
 * first. Tries, waits and failures are the store mail's: only a refusal of the address counts a try, and a failure of
 * the mail itself puts every queued one off. Audited once per wake that sent or tried something, in counts. `now` is for
 * tests.
 */
export async function sendDuesPaidMail(now: Date = new Date()): Promise<{ sent: number; failed: number; retrying: number }> {
  const none = { sent: 0, failed: 0, retrying: 0 };
  if (!(await mailWorking())) return none;
  return db.transaction(async (lockTx) => {
    const [lock] = (await lockTx.execute(sql`select pg_try_advisory_xact_lock(${SEND_LOCK}) as locked`)) as unknown as { locked: boolean }[];
    if (!lock?.locked) return none;
    const due = await db.select().from(duesPaymentMail)
      .where(and(eq(duesPaymentMail.status, "queued"), or(isNull(duesPaymentMail.nextTryAt), lte(duesPaymentMail.nextTryAt, now))))
      .orderBy(asc(duesPaymentMail.createdAt), asc(duesPaymentMail.paymentId)).limit(MESSAGE_MAIL_BATCH);
    if (!due.length) return none;
    const brand = await currentBrand();
    let sent = 0, failed = 0, retrying = 0, refused = 0;
    for (const row of due) {
      const mine = eq(duesPaymentMail.paymentId, row.paymentId), m = await mailFor(row);
      if (typeof m === "string") {
        await db.update(duesPaymentMail).set({ status: "failed", reason: m }).where(mine);
        failed++;
        continue;
      }
      const out = await sendMail(duesPaymentPaidMail(brand, m.to, m.data), { purpose: "dues_payment_paid", actor: ACTOR });
      if (out.ok) {
        await db.update(duesPaymentMail).set({ status: "sent", sentAt: new Date(), reason: null, nextTryAt: null }).where(mine);
        sent++;
        continue;
      }
      const reason = out.error.slice(0, REASON_MAX);
      if (!out.recipientRefused) {
        const until = new Date(now.getTime() + outageWaitMinutes(row, now) * 60_000);
        await db.update(duesPaymentMail).set({ reason }).where(mine);
        await db.update(duesPaymentMail).set({ nextTryAt: sql`greatest(${duesPaymentMail.nextTryAt}, ${until.toISOString()}::timestamptz)` }).where(eq(duesPaymentMail.status, "queued"));
        retrying++;
        break;
      }
      const tries = row.tries + 1, last = tries >= MESSAGE_MAIL_TRIES;
      await db.update(duesPaymentMail).set({ tries, reason, ...(last ? { status: "failed" as const } : {}) }).where(mine);
      if (last) failed++; else retrying++;
      if (++refused >= 2 && sent === 0) break;
    }
    if (sent + failed + retrying > 0) await writeAudit({ actor: ACTOR, action: "dues.mail.sent", targetType: "dues_payment_mail", after: { sent, failed, retrying } });
    return { sent, failed, retrying };
  });
}
