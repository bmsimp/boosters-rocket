// Payments by hand (stage 5's slice P5b, docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 2a):
// how a payment requirement reads from the marks staff make, as pure functions. A mark is the season's own tick
// (`requirement_progress.met_at`) with an amount and a date, and a note for staff that nothing here reads: a parent's
// pages read only "Paid" or what is still owed. The writes are staff-only (markPaid() and unmarkPaid() in ./staff-progress.ts).
import { formatMoney } from "@/lib/cents";
import { pairKey, type Recorded } from "./kinds";
import type { RequirementFields, Standing } from "./progress";

/** What a parent and staff read of a payment marked paid. */
export const PAID: Standing = { met: true, words: "Paid" };

/** How a payment tracked by hand reads before it is marked: "$150.00 owed" with an amount set on it, "Not paid yet" without. */
export const owedStanding = (r: Pick<RequirementFields, "owedCents">): Standing =>
  ({ met: false, words: r.owedCents ? `${formatMoney(r.owedCents)} owed` : "Not paid yet" });

/**
 * How a payment tracked by hand reads with a part of it paid online (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md,
 * section 4): "Paid" once what was paid reaches the amount owed, "$90.00 left of $150.00" before that, never met. With no
 * amount on it any more, nobody has said how much is enough. `byOthers`: how much of it another family paid, before the
 * student moved to this one, when a parent reads this: it counts, and the words say only what is owed now, never that
 * anyone paid (the owner, 2026-12-23).
 */
export function onlineStanding(r: Pick<RequirementFields, "owedCents">, paidCents: number, byOthers = 0): Standing {
  if (!r.owedCents && byOthers > 0) return paidCents > byOthers ? onlineStanding(r, paidCents - byOthers) : owedStanding(r);
  if (!r.owedCents) return { met: false, words: `${formatMoney(paidCents)} paid so far` };
  if (paidCents < r.owedCents && byOthers > 0) return owedStanding({ owedCents: r.owedCents - paidCents });
  return paidCents >= r.owedCents ? PAID : { met: false, words: `${formatMoney(r.owedCents - paidCents)} left of ${formatMoney(r.owedCents)}` };
}

/** The payments marked paid among these records, keyed by pairKey(): each is "Paid", whatever amount was received. */
export function markedStandings(recorded: readonly Recorded[]): Map<string, Standing> {
  return new Map(recorded.filter((r) => r.metAt !== null).map((r) => [pairKey(r.requirementId, r.subjectId), PAID]));
}

/** The most one mark may record: $100,000.00. */
export const MAX_PAID_CENTS = 10_000_000;
/** The most a payment requirement may ask of each family or student: $100,000.00. */
export const MAX_OWED_CENTS = 10_000_000;
export const PAID_NOTE_MAX = 500;
