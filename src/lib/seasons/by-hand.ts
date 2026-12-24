// Payments by hand (stage 5's slice P5b, docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 2a):
// how a payment requirement reads from the marks staff make, as pure functions. A mark is the season's own tick
// (`requirement_progress.met_at`) with an amount and a date, and a note for staff that nothing here reads: a parent's
// pages read only "Paid" or what is still owed. The writes are staff-only (markPaid() and unmarkPaid() in ./staff-progress.ts).
import { formatMoney } from "@/lib/cents";
import { pairKey, type Recorded } from "./kinds";
import type { RequirementFields, Standing } from "./progress";

/** What a parent and staff read of a payment marked paid. */
export const PAID: Standing = { met: true, words: "Paid" };
/** The same when fundraising credit alone covered it, and no money was paid online. */
export const PAID_WITH_CREDIT: Standing = { met: true, words: "Paid with fundraising credit" };

/** How a payment tracked by hand reads before it is marked: "$150.00 owed" with an amount set on it, "Not paid yet" without. */
export const owedStanding = (r: Pick<RequirementFields, "owedCents">): Standing =>
  ({ met: false, words: r.owedCents ? `${formatMoney(r.owedCents)} owed` : "Not paid yet" });

/** What came off a payment beside marks: paid online, and fundraising credit used, each with how much of it was another family's. */
export type CameOff = { paid?: { cents: number; byOthers: number }; credit?: { cents: number; byOthers: number } };

/**
 * What is left to pay on a payment: its amount, less fundraising credit used, less what was paid online, never below
 * zero. The one rule (docs/agents/fundraising.md): every page, email and write that says or checks what is left asks here.
 */
export const leftOn = (owedCents: number, { paid, credit }: CameOff): number => Math.max(0, owedCents - (credit?.cents ?? 0) - (paid?.cents ?? 0));

/**
 * How much more than was owed a line has, which leftOn() can't say since it stops at zero: what was marked by hand, the
 * credit used and what was paid online, less the amount, and never more than was paid online. The one rule for it
 * (docs/agents/dues.md, "Needs a look"). On a waived line, what came in after the waiver is extra, and what was paid before
 * isn't. With no amount set, nobody has said how much is too much.
 */
export function extraOn(owedCents: number | null, off: CameOff, by: { markedCents: number; afterWaiverCents: number }): number {
  if (!owedCents) return 0;
  const paid = off.paid?.cents ?? 0;
  return Math.min(paid, Math.max(by.markedCents + (off.credit?.cents ?? 0) + paid - owedCents, by.afterWaiverCents, 0));
}

/**
 * How a payment tracked by hand reads with a part of it paid online (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md,
 * section 4) or taken off by fundraising credit (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, sections 2
 * and 3): met once nothing is left (leftOn()), "$90.00 left of $150.00" before that, with the credit beside it. With no
 * amount on it any more, nobody has said how much is enough. To a parent (`reader`), what another family paid or had
 * taken off before the student moved to this one counts, and the words say only what is owed now, never that anyone
 * paid (the owner, 2026-12-23). To staff, what was paid online is said ("$60.00 of
 * $150.00 paid"), and credit in the line itself.
 */
export function partStanding(r: Pick<RequirementFields, "owedCents">, off: CameOff, reader: "parent" | "staff"): Standing {
  const paid = off.paid ?? { cents: 0, byOthers: 0 }, credit = off.credit ?? { cents: 0, byOthers: 0 };
  const others = reader === "parent" ? paid.byOthers + credit.byOthers : 0;
  if (!r.owedCents) {
    const own = paid.cents - (reader === "parent" ? paid.byOthers : 0);
    return own > 0 ? { met: false, words: `${formatMoney(own)} paid so far` } : owedStanding(r);
  }
  const left = leftOn(r.owedCents, off), mine = credit.cents - (reader === "parent" ? credit.byOthers : 0);
  if (left === 0) return mine >= r.owedCents && paid.cents === 0 ? PAID_WITH_CREDIT : PAID;
  if (reader === "staff" && mine > 0) return { met: false, words: `${formatMoney(mine)} fundraising credit, ${formatMoney(left)} left` };
  if (reader === "staff") return { met: false, words: `${formatMoney(paid.cents)} of ${formatMoney(r.owedCents)} paid` };
  const standing = others > 0 ? owedStanding({ owedCents: left }) : { met: false, words: `${formatMoney(left)} left of ${formatMoney(r.owedCents)}` };
  return reader === "parent" && mine > 0 ? { ...standing, creditCents: mine } : standing;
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
