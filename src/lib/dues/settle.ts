// Staff only: what a person settles on a dues payment (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md,
// section 3; docs/agents/dues.md, "Needs a look"): keeping what was paid over what is owed, and saying which lines a
// refund was for. It takes any family's payment by its id (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
// Each press sends the stamp of what its page showed; it is worked out again under the locks, and refused if it changed.
import "server-only";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/log";
import { formatMoney } from "@/lib/cents";
import { db, type Tx } from "@/lib/db/client";
import { duesPayment, duesPaymentLine, requirement, setting } from "@/lib/db/schema";
import { CHANGED, lockRecords, refuse, type Done, type Op } from "@/lib/fundraising/setting";
import { PAYMENTS_SETTING } from "@/lib/settings/payments";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { duesStanding, keptOf, splitsRefund, type DuesStanding } from "./looks";
import { lineWords, typedCents } from "./rules";

export const SETTLE_PERMISSION = "Finance.Dues.ReadWrite" as const;

/**
 * Holds a payment and all that says what is extra on it, in the one lock order (docs/agents/fundraising.md): the records,
 * how payments are tracked, its requirements, and then the payments themselves, by id, last. Every payment on the same
 * lines is held, so none is refunded or kept meanwhile. Null when what stands now isn't what the page showed.
 */
async function heldAsShown(tx: Tx, paymentId: string, stamp: string): Promise<DuesStanding | null> {
  await lockRecords(tx);
  for (const key of [PLUGINS_ON_KEY, PAYMENTS_SETTING]) await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, key)).for("share");
  const lines = await tx.select().from(duesPaymentLine).where(eq(duesPaymentLine.paymentId, paymentId));
  if (lines.length === 0) return null;
  await tx.select({ id: requirement.id }).from(requirement).where(inArray(requirement.id, lines.map((l) => l.requirementId))).orderBy(asc(requirement.id)).for("share");
  const beside = await tx.selectDistinct({ id: duesPaymentLine.paymentId }).from(duesPaymentLine)
    .where(or(...lines.map((l) => and(eq(duesPaymentLine.requirementId, l.requirementId), l.studentId ? eq(duesPaymentLine.studentId, l.studentId) : eq(duesPaymentLine.familyId, l.familyId!)))));
  await tx.select({ id: duesPayment.id }).from(duesPayment).where(inArray(duesPayment.id, beside.map((p) => p.id))).orderBy(asc(duesPayment.id)).for("update");
  const now = await duesStanding(paymentId, tx);
  return now?.stamp === stamp ? now : null;
}

const settled = (tx: Tx, paymentId: string, o: Op, at: Date) => tx.update(duesPayment).set({ settledAt: at, settledBy: o.actor.id!, updatedAt: at }).where(eq(duesPayment.id, paymentId));

/** Keep the extra: the club keeps what was paid over what is owed. It changes nothing the family owes or reads, and makes no credit. */
export async function keepTheExtra(paymentId: string, stamp: string, o: Op): Promise<Done<{ cents: number }>> {
  return db.transaction(async (tx) => {
    const s = await heldAsShown(tx, paymentId, stamp);
    if (!s || s.needs !== "extra") return refuse(CHANGED);
    const line = (id: string) => s.lines.find((l) => l.id === id)!;
    for (const e of s.extra) await tx.update(duesPaymentLine).set({ keptCents: keptOf(line(e.lineId)) + e.cents }).where(eq(duesPaymentLine.id, e.lineId));
    await settled(tx, paymentId, o, new Date());
    const cents = s.extra.reduce((n, e) => n + e.cents, 0);
    await writeAudit({ actor: o.actor, action: "dues.payment.settled", permission: SETTLE_PERMISSION, targetType: "dues_payment", targetId: paymentId, ip: o.ip,
      after: { what: "extra_kept", family: String(s.payment.familyId), cents, lines: s.extra.map((e) => ({ requirement: line(e.lineId).requirementId, title: line(e.lineId).title, cents: e.cents })) } }, tx);
    return { ok: true as const, cents };
  });
}

/** One line's amount as the page sends it: an empty one is nothing. */
export type RefundPart = { line: string; amount: string };

/**
 * Says how much of a refund was for each line of a payment for several, or says it again. The amounts add up to what came
 * off the dues, and none is more than was paid on its line; what came off a line is then owed again.
 */
export async function chooseRefund(paymentId: string, parts: readonly RefundPart[], stamp: string, o: Op): Promise<Done> {
  return db.transaction(async (tx) => {
    const s = await heldAsShown(tx, paymentId, stamp);
    if (!s || !splitsRefund(s)) return refuse(CHANGED);
    const given = new Map(parts.map((p) => [p.line, p.amount.trim() === "" ? 0 : typedCents(p.amount)]));
    if (parts.length !== s.lines.length || s.lines.some((l) => !given.has(l.id))) return refuse(CHANGED);
    const errors = s.lines.flatMap((l) => {
      const cents = given.get(l.id)!, what = lineWords(l.title, l.forName);
      return cents === null ? [`${what}: Enter an amount in dollars and cents, such as 50.00.`] : cents > l.cents ? [`${what}: ${formatMoney(l.cents)} was paid on it. Enter that or less.`] : [];
    });
    if (errors.length > 0) return refuse(...errors);
    const sum = s.lines.reduce((n, l) => n + given.get(l.id)!, 0);
    if (sum !== s.offCents) return refuse(`These come to ${formatMoney(sum)}. They need to add up to ${formatMoney(s.offCents)}.`);
    for (const l of s.lines) await tx.update(duesPaymentLine).set({ refundedCents: given.get(l.id)! }).where(eq(duesPaymentLine.id, l.id));
    await settled(tx, paymentId, o, new Date());
    const facts = (centsOf: (l: DuesStanding["lines"][number]) => number) => s.lines.map((l) => ({ requirement: l.requirementId, title: l.title, refundedCents: centsOf(l) }));
    await writeAudit({ actor: o.actor, action: "dues.payment.settled", permission: SETTLE_PERMISSION, targetType: "dues_payment", targetId: paymentId, ip: o.ip,
      before: { lines: facts((l) => l.refundedCents) }, after: { what: "refund_split", family: String(s.payment.familyId), lines: facts((l) => given.get(l.id)!) } }, tx);
    return { ok: true as const };
  });
}
