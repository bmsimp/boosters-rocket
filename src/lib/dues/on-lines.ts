// Staff only: a payment requirement's lines paid or being paid online, for its progress page and for Mark paid
// (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 3; docs/agents/dues.md). It reads every
// family's (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts), and never a payment's page or its reference.
import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { duesPayment, duesPaymentLine } from "@/lib/db/schema";
import { formatMoney } from "@/lib/cents";
import type { SubjectId } from "@/lib/seasons/progress";
import { subjectOf } from "@/lib/seasons/season-rows";
import { cameInShort, serviceNameOf } from "./looks";
import { lineWords } from "./rules";

/** One payment of a line that came in: what was paid on this line, what of it was given back, and when. */
export type PaidOnLine = { id: string; service: string; cents: number; refundedCents: number; at: string };
/** The payment under way on a line. `others`: what else it is for, which closes with it. */
export type UnderWay = { id: string; service: string; how: "open" | "clearing" | "short"; takenCents: number; totalCents: number; others: string[]; /** Whose it is: a student may have moved to another family since. */ familyId: string };
export type OnLine = { subjectId: SubjectId; paid: PaidOnLine[]; underWay: UnderWay | null };

/** How a payment under way reads to staff. */
export const beingPaidWords = (u: Pick<UnderWay, "service" | "how" | "takenCents" | "totalCents">): string => (u.how === "clearing" ? "Bank payment on its way"
  : u.how === "short" ? `Only ${formatMoney(u.takenCents)} of ${formatMoney(u.totalCents)} came in on ${u.service}` : `Being paid on ${u.service} now`);

/** What was paid online on a line and not given back. */
export const paidCentsOf = (on: OnLine | null): number => (on?.paid ?? []).reduce((n, p) => n + p.cents - p.refundedCents, 0);

/** By the family's or student's id as text; one with neither is left out. The oldest payment first. */
export async function duesOnRequirement(requirementId: string, tx?: Tx): Promise<Map<string, OnLine>> {
  const q = tx ?? db;
  const rows = await q.select({ line: duesPaymentLine, payment: duesPayment }).from(duesPaymentLine).innerJoin(duesPayment, eq(duesPayment.id, duesPaymentLine.paymentId))
    .where(and(eq(duesPaymentLine.requirementId, requirementId), inArray(duesPayment.state, ["open", "clearing", "paid"]))).orderBy(asc(duesPayment.paidAt), asc(duesPayment.id));
  const underWay = rows.filter((r) => r.payment.state !== "paid").map((r) => r.payment.id);
  const beside = underWay.length === 0 ? [] : await q.select().from(duesPaymentLine).where(inArray(duesPaymentLine.paymentId, underWay)).orderBy(asc(duesPaymentLine.position));
  const out = new Map<string, OnLine>();
  for (const { line, payment: p } of rows) {
    const subjectId = subjectOf(line), key = String(subjectId), on = out.get(key) ?? { subjectId, paid: [], underWay: null }, service = serviceNameOf(p.plugin);
    if (p.state === "paid") on.paid.push({ id: p.id, service, cents: line.cents, refundedCents: line.refundedCents, at: p.paidAt!.toISOString() });
    else on.underWay = { id: p.id, service, how: cameInShort(p) ? "short" : p.state === "clearing" ? "clearing" : "open", takenCents: p.takenCents ?? 0, totalCents: p.totalCents, familyId: String(p.familyId),
      others: beside.filter((l) => l.paymentId === p.id && l.id !== line.id).map((l) => lineWords(l.title, l.forName)) };
    out.set(key, on);
  }
  return out;
}

/** The payment under way for one family or student on one requirement, in the transaction that would mark it; null for none. */
export async function underWayFor(requirementId: string, subject: { kind: "family" | "student"; id: string }, tx: Tx): Promise<{ id: string; service: string } | null> {
  const rows = await tx.select({ id: duesPaymentLine.paymentId, plugin: duesPayment.plugin, familyId: duesPaymentLine.familyId, studentId: duesPaymentLine.studentId }).from(duesPaymentLine).innerJoin(duesPayment, eq(duesPayment.id, duesPaymentLine.paymentId))
    .where(and(eq(duesPaymentLine.requirementId, requirementId), inArray(duesPayment.state, ["open", "clearing"])));
  const row = rows.find((r) => String(subject.kind === "family" ? r.familyId : r.studentId) === subject.id);
  return row ? { id: row.id, service: serviceNameOf(row.plugin) } : null;
}
