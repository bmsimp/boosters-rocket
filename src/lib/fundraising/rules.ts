import { typedCents } from "@/lib/dues/rules";

/**
 * Fundraising credit as pure rules (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md; docs/agents/fundraising.md):
 * the even split, and what comes off a payment. Nothing here reads the database, so the pages and the server do the same sums.
 */

/** Which way a fundraiser's money is given: the same share for everyone, or an amount typed for each family. */
export const FUNDRAISER_WAYS = ["equal", "family"] as const;
export type FundraiserWay = (typeof FUNDRAISER_WAYS)[number];
/** What the club chose under Settings, Fundraising credit. */
export const CREDIT_SETTINGS = ["off", ...FUNDRAISER_WAYS] as const;
export type CreditSetting = (typeof CREDIT_SETTINGS)[number];
/** What an Admin reads and ticks before choosing By family, word for word from the spec's section 1. */
export const TAX_WARNING = "If your club is a 501(c)(3), crediting a family for what it raised can cost the club its tax-exempt status. Ask a tax professional first.";
export const TAX_TICK = "We've asked, or our club isn't a 501(c)(3)";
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

/** A credit as staff typed it, in cents: an empty box gives nothing, and null is one that can't be read. Never below zero. */
export const typedCredit = (text: string): number | null => (text.trim() === "" ? 0 : typedCents(text));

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
