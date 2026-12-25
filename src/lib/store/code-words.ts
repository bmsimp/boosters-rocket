// A discount code's words and what staff type for one (docs/superpowers/specs/2026-12-22-store-discount-codes-design.md,
// sections 2 and 3). Pure, with nothing of the server's, so the forms use it as the server does.
import { formatMoney, toCents } from "@/lib/cents";
import type { StoreCodeKind } from "./rules";

/** The one answer for a code that doesn't work for a family's bag, whatever the reason. */
export const NO_CODE = "That code doesn't work for what's in your bag. Check it, or ask the club.";

/** Said when the store service won't let the club's key make discounts (`key_cannot_make_discounts`): trying again won't help. */
export const CODE_CANT_BE_USED = "This code can't be used right now. Remove it to pay, or ask the club.";

/** Said for sizes a code can't make free, each as "Band hoodie, Medium": in the bag before it is pressed, and by the checkout. */
export function cantBeFreeWords(sizes: readonly string[]): string {
  const each = [...new Set(sizes)];
  const what = each.length <= 2 ? each.join(" and ") : `${each.length} sizes in your bag`;
  return `${what} can't be free. Remove the code to pay for ${each.length === 1 ? "it" : "them"}, or ask the club.`;
}

/** The most an amount off may be: $1,000.00 (the table's check says the same). */
const MAX_AMOUNT_CENTS = 100_000;
/** The most orders a code may be limited to. */
export const MAX_USES = 100_000;

/** What staff typed for the money off: cents for an amount, a whole number for a percentage; null for anything else. */
export function typedOff(kind: StoreCodeKind, raw: string): number | null {
  if (kind === "percent") {
    const m = /^(\d{1,3})\s*%?$/.exec(raw.trim());
    const n = m ? Number(m[1]) : 0;
    return n >= 1 && n <= 100 ? n : null;
  }
  const plain = raw.trim().replace(/^\$/, "").replace(/,(?=\d{3}(\D|$))/g, "");
  const cents = /^\d{1,6}(\.\d{0,2})?$/.test(plain) ? toCents(plain) : null;
  return cents !== null && cents >= 1 && cents <= MAX_AMOUNT_CENTS ? cents : null;
}

/** "$5.00" or "10%". */
export const offOf = (kind: StoreCodeKind, off: number): string => (kind === "amount" ? formatMoney(off) : `${off}%`);

/** The most items the sentence names; more are counted. */
const MOST_NAMED = 3;
const listed = (names: readonly string[], word: "and" | "or") => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} ${word} ${names.at(-1)}`);

/**
 * What a code will do, in the words by its form's button: "Takes $5.00 off an order with a Band hoodie. Each family can
 * use it once." Null while there isn't enough typed to say. `items`: the chosen items' names, null for the whole bag.
 */
export function codeSentence(c: { kind: StoreCodeKind; off: string; items: readonly string[] | null; onceEach: boolean }): string | null {
  const off = typedOff(c.kind, c.off);
  if (off === null || c.items?.length === 0) return null;
  const amount = offOf(c.kind, off);
  const first = c.items?.[0] ?? "";
  const many = (c.items?.length ?? 0) > MOST_NAMED ? `the ${c.items!.length} items ticked` : null;
  const what = c.items === null ? (c.kind === "amount" ? "an order" : "the whole bag")
    : c.kind === "percent" ? (many ?? `every ${listed(c.items, "and")} in an order`)
      : many ? `an order with any of ${many}` : `an order with ${/^[aeiou]/i.test(first) ? "an" : "a"} ${listed(c.items, "or")}`;
  return `Takes ${amount} off ${what}. Each family can use it ${c.onceEach ? "once" : "more than once"}.`;
}
