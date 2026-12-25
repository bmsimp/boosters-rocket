// Dues paid online: the plain rules and words (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md,
// docs/agents/dues.md). Pure: no database, no family, nothing of the server's, so the client form checks an amount by
// the rule the server checks it by again. Parent code may import it (PARENT_CODE_ELSEWHERE in
// tests/integration/page-guards.test.ts).
import { formatMoney } from "@/lib/cents";

/** Where a dues payment stands: its page open, a bank payment on its way, in, given back, or closed with nothing paid. */
export const DUES_PAYMENT_STATES = ["open", "clearing", "paid", "refunded", "closed"] as const;
export type DuesPaymentState = (typeof DUES_PAYMENT_STATES)[number];

/** Which payment service takes dues: `{ service: "none" }` or an installed plugin's key (./service.ts). */
export const DUES_SERVICE_KEY = "dues.service";
/** The club's flat fee on each online payment, `{ cents }`, 0 for none (./stored.ts). Written by ./set-service.ts alone. */
export const DUES_FEE_KEY = "dues.fee_cents";
/** The most the online payment fee may be. */
export const MAX_FEE_CENTS = 1000;
/** What the fee is called wherever a family reads it: Pay your dues, the payment's page, the service's page and the email. */
export const FEE_WORDS = "Online payment fee";
/** What an Admin says is so before a fee is charged: the tick's own words, checked again on the server. */
export const FEE_TICK_WORDS = "Families can also pay by check or cash, and we've checked our state allows this fee.";
/** How long a payment's page stays open before the worker closes it at the service. */
export const DUES_OPEN_MS = 24 * 3_600_000;
/** The least a part payment may be, since each card payment has a fixed cost (the owner, 2026-12-21). */
export const LEAST_PART_CENTS = 1000;
/** The most lines one payment may hold: far more than a season asks one family. */
export const MAX_DUES_LINES = 100;

/** The least that may be paid on a line now: $10.00, or all that is left when that is less. */
export const leastOf = (leftCents: number): number => Math.min(LEAST_PART_CENTS, leftCents);

/** Why an amount can't be paid on a line with this much left, in words; null when it can. */
export function amountWrong(leftCents: number, cents: number | null): string | null {
  if (cents === null) return "Enter an amount in dollars and cents, such as 50.00.";
  if (cents > leftCents) return `${formatMoney(leftCents)} is left. Enter that or less.`;
  return cents < leastOf(leftCents) ? `The least you can pay is ${formatMoney(leastOf(leftCents))}.` : null;
}

/** An amount as a parent types it ("$150.00", "1,200", "50"), in cents; null for anything else. */
export function typedCents(text: string): number | null {
  const m = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d{1,7})(?:\.(\d{1,2}))?$/.exec(text.trim());
  return m ? Number(m[1]!.replaceAll(",", "")) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null;
}

/** The online fee as an Admin types it, in cents: 0 for a field left empty, null for what can't be a fee. */
export function typedFee(text: string): number | null {
  const cents = text.trim() === "" ? 0 : typedCents(text);
  return cents !== null && cents <= MAX_FEE_CENTS ? cents : null;
}

/**
 * What a payment given back in part took off its dues: what was paid over the dues, such as a fee, goes back first and
 * comes off no line.
 */
export const offTheDues = (p: { duesCents: number; takenCents: number | null; refundedCents: number }): number =>
  p.refundedCents === 0 ? 0 : Math.min(Math.max(p.duesCents - ((p.takenCents ?? 0) - p.refundedCents), 0), p.duesCents);

/** What a line is for: "Band camp fee, for Maya", or the title alone for one the family owes. */
export const lineWords = (title: string, forName: string | null): string => (forName === null ? title : `${title}, for ${forName}`);
