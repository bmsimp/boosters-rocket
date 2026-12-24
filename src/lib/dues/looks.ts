// Staff and worker only: the dues payments that need a person, every family's
// (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 3; docs/agents/dues.md, "Needs a look";
// STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts). The staff page, its count on the staff home, the
// download, the worker's read-back and the server's check of each press all ask here, so they can't disagree. What is
// extra has one rule, extraOn() (src/lib/seasons/by-hand.ts), and what a refund took off the dues one, offTheDues().
import "server-only";
import { and, asc, eq, inArray, isNotNull, or } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { duesPayment, duesPaymentLine, requirement, requirementProgress } from "@/lib/db/schema";
import { creditUsed } from "@/lib/fundraising/standings";
import { stampOf } from "@/lib/fundraising/setting";
import { extraOn } from "@/lib/seasons/by-hand";
import { pairKey } from "@/lib/seasons/kinds";
import { subjectOf } from "@/lib/seasons/season-rows";
import { paymentTracking } from "@/lib/settings/payments";
import { installedPlugin } from "@/plugins/index";
import { offTheDues } from "./rules";
import { paidOnline } from "./standings";

export type PaymentRow = typeof duesPayment.$inferSelect;
export type LineRow = typeof duesPaymentLine.$inferSelect;

/** Why a line has more than was owed: marked paid by hand too, waived before it was paid, or the amounts alone. */
export type ExtraWhy = { kind: "marked"; cents: number | null; on: string | null } | { kind: "waived"; at: string } | { kind: "over" };
/** `owedCents`, `paidCents` and `creditCents`: the line's whole figures, from every payment on it, that `cents` was worked out from. */
export type Extra = { lineId: string; cents: number; owedCents: number; paidCents: number; creditCents: number; /** What staff kept of it before, which `cents` leaves out. */ keptCents: number; why: ExtraWhy };
/** One payment with its lines, and what of it is extra and not kept. `needs`: what a person must settle; null for nothing. */
export type DuesStanding = {
  payment: PaymentRow; lines: LineRow[]; extra: Extra[]; needs: "short" | "refund" | "extra" | null;
  /** What a refund took off the dues, which its lines' refunds add up to once someone has said. */
  offCents: number;
  /** What a page showed of it: a press that sends another is refused. */
  stamp: string;
};

/** The service's own name; one no longer installed has none to give. */
export const serviceNameOf = (plugin: string): string => installedPlugin(plugin)?.name ?? "the payment service";

/** Money that came in below what was asked, or in another currency (none of it dollars, so 0): a person's to settle. A payment nothing was taken on holds null. */
export const cameInShort = (p: Pick<PaymentRow, "state" | "takenCents">): boolean => (p.state === "open" || p.state === "clearing") && p.takenCents !== null;
/** Whether staff say which lines a refund was for: a paid payment for several, with some of its dues given back. */
export const splitsRefund = (s: Pick<DuesStanding, "payment" | "lines" | "offCents">): boolean => s.payment.state === "paid" && s.lines.length > 1 && s.offCents > 0;

const netOf = (l: Pick<LineRow, "cents" | "refundedCents">) => l.cents - l.refundedCents;
/** What of a line staff kept, never more than is still there. */
export const keptOf = (l: Pick<LineRow, "cents" | "refundedCents" | "keptCents">) => Math.min(l.keptCents, netOf(l));

/**
 * What is extra on each paid line, and not kept, by the line's id. None while payments aren't tracked by hand: the
 * portal doesn't decide what is owed then. Where several payments cover one line the newest holds the extra, and an
 * older one only what is more than the newest took, so what each says can be refunded there. `paid`: every paid line of
 * the requirements it names, with its payment.
 */
async function extras(paid: readonly { line: LineRow; payment: PaymentRow }[], tx?: Tx): Promise<Map<string, Extra>> {
  const out = new Map<string, Extra>();
  if (paid.length === 0 || (await paymentTracking(tx)).kind !== "byHand") return out;
  const q = tx ?? db, ids = [...new Set(paid.map((x) => x.line.requirementId))];
  const owed = new Map((await q.select({ id: requirement.id, owedCents: requirement.owedCents }).from(requirement).where(inArray(requirement.id, ids))).map((r) => [r.id, r.owedCents]));
  const online = await paidOnline(ids, null, tx), credit = await creditUsed(ids, null, tx);
  const recorded = new Map((await q.select().from(requirementProgress).where(inArray(requirementProgress.requirementId, ids))).map((r) => [pairKey(r.requirementId, subjectOf(r)), r]));
  const pairs = new Map<string, { line: LineRow; payment: PaymentRow }[]>();
  for (const x of paid) { const key = pairKey(x.line.requirementId, subjectOf(x.line)); pairs.set(key, [...(pairs.get(key) ?? []), x]); }
  for (const [key, theirs] of pairs) {
    const owedCents = owed.get(theirs[0]!.line.requirementId) ?? null, r = recorded.get(key), off = { paid: online.get(key), credit: credit.get(key) };
    const waivedAt = r?.waivedAt ?? null;
    const afterWaiverCents = waivedAt === null ? 0 : theirs.filter((x) => x.payment.paidAt! > waivedAt).reduce((n, x) => n + netOf(x.line), 0);
    // A mark with no amount says the line was settled in full.
    const markedCents = r?.metAt ? r.paidCents ?? owedCents ?? 0 : 0;
    const keptCents = theirs.reduce((n, x) => n + keptOf(x.line), 0);
    let left = extraOn(owedCents, off, { markedCents, afterWaiverCents }) - keptCents;
    const why: ExtraWhy = r?.metAt ? { kind: "marked", cents: r.paidCents, on: r.paidOn } : afterWaiverCents > 0 ? { kind: "waived", at: waivedAt!.toISOString() } : { kind: "over" };
    const figures = { owedCents: owedCents ?? 0, paidCents: off.paid?.cents ?? 0, creditCents: off.credit?.cents ?? 0, keptCents };
    for (const { line } of theirs.sort((x, y) => y.payment.paidAt!.getTime() - x.payment.paidAt!.getTime() || (x.payment.id < y.payment.id ? 1 : -1))) {
      const cents = Math.min(left, netOf(line) - keptOf(line));
      if (cents <= 0) continue;
      out.set(line.id, { lineId: line.id, cents, ...figures, why });
      left -= cents;
    }
  }
  return out;
}

function standing(payment: PaymentRow, lines: LineRow[], extraOf: ReadonlyMap<string, Extra>): DuesStanding {
  const offCents = payment.state === "paid" ? offTheDues(payment) : 0, extra = lines.flatMap((l) => extraOf.get(l.id) ?? []);
  const unsaid = splitsRefund({ payment, lines, offCents }) && lines.reduce((n, l) => n + l.refundedCents, 0) !== offCents;
  return { payment, lines, extra, offCents, needs: cameInShort(payment) ? "short" : unsaid ? "refund" : extra.length > 0 ? "extra" : null,
    stamp: stampOf(["dues", payment.id, payment.state, payment.takenCents, payment.refundedCents, lines.map((l) => [l.id, l.cents, l.refundedCents, l.keptCents]), extra]) };
}

const byPosition = (x: LineRow, y: LineRow) => x.position - y.position;

/** These payments' standings, in the order given. Every other payment of the same requirements is read, since one line may have several. */
async function standingsOf(payments: readonly PaymentRow[], tx?: Tx): Promise<DuesStanding[]> {
  if (payments.length === 0) return [];
  const q = tx ?? db, own = await q.select().from(duesPaymentLine).where(inArray(duesPaymentLine.paymentId, payments.map((p) => p.id)));
  const lines = new Map<string, LineRow[]>();
  for (const l of own) lines.set(l.paymentId, [...(lines.get(l.paymentId) ?? []), l]);
  const paidIds = new Set(payments.filter((p) => p.state === "paid").map((p) => p.id));
  const ids = [...new Set(own.filter((l) => paidIds.has(l.paymentId)).map((l) => l.requirementId))];
  const paid = ids.length === 0 ? [] : await q.select({ line: duesPaymentLine, payment: duesPayment }).from(duesPaymentLine).innerJoin(duesPayment, eq(duesPayment.id, duesPaymentLine.paymentId))
    .where(and(inArray(duesPaymentLine.requirementId, ids), eq(duesPayment.state, "paid"))).orderBy(asc(duesPaymentLine.id));
  const extraOf = await extras(paid, tx);
  return payments.map((p) => standing(p, (lines.get(p.id) ?? []).sort(byPosition), extraOf));
}

/** Every payment that needs a person, the newest first. */
export async function duesToLookAt(): Promise<DuesStanding[]> {
  const rows = await db.select().from(duesPayment).where(or(eq(duesPayment.state, "paid"), and(inArray(duesPayment.state, ["open", "clearing"]), isNotNull(duesPayment.takenCents))));
  return (await standingsOf(rows)).filter((s) => s.needs !== null).sort((x, y) => whenOf(y.payment).getTime() - whenOf(x.payment).getTime());
}

/** The day a payment is listed by: when it came in, or when it was started. */
export const whenOf = (p: Pick<PaymentRow, "paidAt" | "createdAt">): Date => p.paidAt ?? p.createdAt;

/** Payments the worker goes on reading after the 60 days it reads every paid one: a late refund still settles them. */
export const paidToLookAt = async (): Promise<string[]> => (await duesToLookAt()).filter((s) => s.payment.state === "paid").map((s) => s.payment.id);

export async function standingsOfPayments(ids: readonly string[]): Promise<DuesStanding[]> {
  return ids.length === 0 ? [] : standingsOf(await db.select().from(duesPayment).where(inArray(duesPayment.id, [...ids])));
}

/** One payment as it stands now, in the caller's transaction, which holds it (./settle.ts); null for an unknown id. */
export async function duesStanding(paymentId: string, tx: Tx): Promise<DuesStanding | null> {
  return (await standingsOf(await tx.select().from(duesPayment).where(eq(duesPayment.id, paymentId)), tx))[0] ?? null;
}
