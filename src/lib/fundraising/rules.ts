/**
 * Fundraising credit as pure rules (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md; docs/agents/fundraising.md):
 * the even split, and what comes off a payment. Nothing here reads the database, so the pages and the server do the same sums.
 */

/** Which way a fundraiser's money is given. Only equal shares are built (slice F1); `family` is F2's. */
export const FUNDRAISER_WAYS = ["equal", "family"] as const;
/** What the club chose under Settings, Fundraising credit. */
export const CREDIT_SETTINGS = ["off", ...FUNDRAISER_WAYS] as const;
export type CreditSetting = (typeof CREDIT_SETTINGS)[number];
/** The states of a use. F1 writes `used` and `put_back`; `waiting` and `stuck` are for QuickBooks (F3). */
export const USE_STATES = ["waiting", "used", "put_back", "stuck"] as const;

/** Who a share is given to: each family, or each student. */
export const SHARE_KINDS = ["student", "family"] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];
export const isShareKind = (v: unknown): v is ShareKind => typeof v === "string" && (SHARE_KINDS as readonly string[]).includes(v);

export const FUNDRAISER_NAME_MAX = 60;
/** The most one fundraiser may have raised: $1,000,000.00. */
export const MAX_RAISED_CENTS = 100_000_000;

/** An even split in whole cents: what is over stays with the club. 0 when there is nobody, or less than a cent each. */
export const evenSplit = (raisedCents: number, count: number): number => (count > 0 ? Math.floor(raisedCents / count) : 0);

/** "1 student", "42 students". */
export const counted = (n: number, kind: ShareKind): string => (kind === "family" ? `${n} ${n === 1 ? "family" : "families"}` : `${n} ${n === 1 ? "student" : "students"}`);

/** One line credit could come off: whose balance it is, what is owed on it, and whether a parent is paying it online now. */
export type OwingLine = { id: string; familyId: string; owesCents: number; balanceCents: number; busy: boolean };
/** What comes off a line: its family's balance when its turn comes, and the smaller of that and what is owed. */
export type ComesOff = { balanceCents: number; offCents: number };

/**
 * What comes off each line, in the order given: a family's balance is one sum, so its first ticked line takes from it
 * first. A line that isn't ticked, or is being paid online, takes nothing.
 */
export function comesOff(lines: readonly OwingLine[], ticked: ReadonlySet<string>): Map<string, ComesOff> {
  const left = new Map(lines.map((l) => [l.familyId, l.balanceCents]));
  return new Map(lines.map((l) => {
    const balanceCents = left.get(l.familyId)!;
    const offCents = ticked.has(l.id) && !l.busy ? Math.min(l.owesCents, balanceCents) : 0;
    left.set(l.familyId, balanceCents - offCents);
    return [l.id, { balanceCents, offCents }];
  }));
}
