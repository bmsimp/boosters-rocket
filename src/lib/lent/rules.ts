// What the lent items' pages, forms and writes share: the closed lists, the limits, and the numbers typed in Add pieces
// (docs/superpowers/specs/2026-12-22-lent-items-design.md, sections 2 and 6). Pure, so a form can say what a press will
// do in the same words the server answers with.

/** What an item is. */
export const LENT_SORTS = ["uniform", "instrument", "other"] as const;
export type LentSort = (typeof LENT_SORTS)[number];
/** Whom an item belongs to. */
export const LENT_OWNERS = ["club", "school"] as const;
export type LentOwner = (typeof LENT_OWNERS)[number];
/** Whether a piece may be lent. "Lent" is none of them: it is read from the piece's open loan. */
export const LENT_STATES = ["ready", "set_aside", "lost", "retired"] as const;
export type LentState = (typeof LENT_STATES)[number];

export const SORT_WORDS: Record<LentSort, string> = { uniform: "Uniform", instrument: "Instrument", other: "Something else" };
export const OWNER_WORDS: Record<LentOwner, string> = { club: "The club", school: "The school" };

export const ITEM_NAME_MAX = 60;
export const NUMBER_MAX = 20;
export const SIZE_MAX = 30;
export const SERIAL_MAX = 60;
export const NOTE_MAX = 500;
/** The most one can cost to replace: $100,000. */
export const COST_MAX_CENTS = 10_000_000;
/** The most pieces one press adds. */
export const ADD_MAX = 200;

/** "1 piece", "80 pieces". */
export const piecesWords = (n: number) => `${n} ${n === 1 ? "piece" : "pieces"}`;

/** Why an item with pieces out can't be retired: said where its button would be, and by the server. */
export const itemStillLentWords = (n: number) => `${piecesWords(n)} of it ${n === 1 ? "is" : "are"} still lent, so it can't be retired yet.`;

/** One line as typed: its spaces made one, its ends trimmed, and characters nobody can see left out, so no two numbers look alike. */
export const oneLine = (raw: string) => raw.replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim();

export type Numbers = { ok: true; numbers: string[] } | { ok: false; error: string };

/**
 * The numbers From and To ask for. With To empty, the one piece typed, letters allowed ("T-7"). With both, every whole
 * number from one to the other, ADD_MAX at the most; the zeros a club writes in front are kept ("001" to "080").
 */
export function numbersFrom(rawFrom: string, rawTo: string): Numbers {
  const from = oneLine(rawFrom), to = oneLine(rawTo);
  if (!from) return { ok: false, error: "Enter the first number." };
  if (from.length > NUMBER_MAX || to.length > NUMBER_MAX) return { ok: false, error: `Make each number ${NUMBER_MAX} characters or fewer.` };
  if (!to) return { ok: true, numbers: [from] };
  // Past 15 digits a JavaScript number no longer counts by ones.
  if (!/^\d{1,15}$/.test(from) || !/^\d{1,15}$/.test(to)) return { ok: false, error: "To add several at once, use whole numbers, such as 101 to 180." };
  const first = Number(from), last = Number(to), n = last - first + 1;
  if (n < 1) return { ok: false, error: "To number has to be the same as From number, or higher." };
  if (n > ADD_MAX) return { ok: false, error: `That's ${n.toLocaleString("en-US")} pieces. Add up to ${ADD_MAX} at a time.` };
  return { ok: true, numbers: Array.from({ length: n }, (_, i) => String(first + i).padStart(from.length, "0")) };
}

/** Pieces by number as people count them: 9, 10, 101, then T-7. */
export const byNumber = (a: { number: string }, b: { number: string }) =>
  a.number.localeCompare(b.number, "en", { numeric: true, sensitivity: "base" }) || (a.number < b.number ? -1 : 1);

/** How many pieces an item has, by where they are. `pieces` leaves the retired out, so the rest add up to it; `late` are among the lent. */
export type LentCounts = { pieces: number; lent: number; late: number; ready: number; setAside: number; lost: number; retired: number };

/** "80 pieces: 46 lent, 33 ready to lend, 1 lost." The zeros are left out; `none` is said of an item with no pieces. */
export function countsWords(c: LentCounts, none = "No pieces yet."): string {
  const parts = ([[c.lent, "lent"], [c.ready, "ready to lend"], [c.setAside, "set aside"], [c.lost, "lost"]] as const).filter(([n]) => n > 0).map(([n, w]) => `${n} ${w}`);
  const all = c.pieces === 0 ? none : `${piecesWords(c.pieces)}: ${parts.join(", ")}.`;
  if (c.retired === 0) return all;
  return c.pieces === 0 ? `${c.retired} retired.` : `${all} ${c.retired} more retired.`;
}

/** A list a person reads: "101", "101 and 102", "101, 102 and 103", or the first few and how many more. */
export function numbersWords(numbers: readonly string[], most = 5): string {
  const shown = numbers.length > most ? [...numbers.slice(0, most), `${numbers.length - most} more`] : [...numbers];
  return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}
