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

// ---- Hand out (section 2) ----

/** The most items one hand-out has a number box for. */
export const HAND_OUT_MAX = 6;

/** Names that keep their capital mid-sentence though the rest is small: "French horn", "Yamaha trumpet". */
const KEEPS_CAPITAL = /^(French|English|American|Scottish|Irish|Yamaha)\b/;
/**
 * An item's name inside a sentence: "Marching jacket" as "marching jacket". One with a capital or a figure further on
 * ("Marching Jacket", "Shako 2024"), or a short first word ("Bb clarinet"), stays as its club wrote it.
 */
export function itemMidWords(name: string): string {
  if (/\p{Lu}|\d/u.test(name.slice(1)) || !/^\p{Lu}\p{Ll}{2,}/u.test(name) || KEEPS_CAPITAL.test(name)) return name;
  return name.slice(0, 1).toLowerCase() + name.slice(1);
}
/** "marching jacket 114": a piece inside a sentence. At the start of one: `${item} ${number}`. */
export const pieceMidWords = (item: string, number: string) => `${itemMidWords(item)} ${number}`;
/** "A", "A and b", "A, b and c": pieces in a row, the first as a sentence starts it when `start`. */
export function piecesListed(pieces: readonly { item: string; number: string }[], start = false): string {
  return numbersWords(pieces.map((p, i) => (start && i === 0 ? `${p.item} ${p.number}` : pieceMidWords(p.item, p.number))), Infinity);
}

/** Why a piece that nobody has can't be lent: "Marching jacket 118 is set aside, so it can't be lent." */
export const STATE_WORDS: Record<Exclude<LentState, "ready">, string> = { set_aside: "set aside", lost: "lost", retired: "retired" };

/** "14 students still have no marching jacket." */
export function stillNoneWords(item: string, without: number): string {
  if (without === 0) return `Every student has their ${itemMidWords(item)}.`;
  return `${without} ${without === 1 ? "student still has" : "students still have"} no ${itemMidWords(item)}.`;
}

/** The swap's question: a student who has 114 is about to get 123 of the same item. */
export type SwapAsked = { item: string; from: string; to: string; who: string; rest: boolean };
/** The dialog in words. `rest`: other pieces were typed, which either answer lends too. */
export const swapWords = (s: SwapAsked) => ({
  title: `Swap ${pieceMidWords(s.item, s.from)} for ${s.to}?`,
  body: `Number ${s.from} is taken back, and ${s.who} gets ${s.to}.`,
  swap: `Swap for ${s.to}`,
  keep: s.rest ? `Keep ${s.from} and lend the rest` : `Keep ${s.from}`,
});

/** Said before a press that makes a student, or a family's students, inactive while they have lent pieces. */
export function stillLentWords(who: string, n: number, items: readonly string[], several = false): string {
  const which = numbersWords(items.map(itemMidWords), 6);
  return `${who} still ${several ? "have" : "has"} ${n} lent ${n === 1 ? "piece" : "pieces"} (${which}), which ${n === 1 ? "stays" : "stay"} on the list until you take ${n === 1 ? "it" : "them"} back.`;
}

/** A name or a search as it is compared: any case, any accent. */
export const foldedName = (v: string) => v.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
/** A name's words, a mark inside one both splitting it and left out: O'Brien is found by "o'b", "brien" and "obrien". */
const nameWords = (v: string) => foldedName(v).split(/[\s,]+/).flatMap((w) => [...new Set([w.replace(/[^\p{L}\p{N}]/gu, ""), ...w.split(/[^\p{L}\p{N}]+/u)])]).filter(Boolean);
/** The students a typed part of a name finds: every word typed starts a word of the name, a first name that does first. */
export function studentsMatching<S extends { name: string; family?: string }>(students: readonly S[], typed: string): S[] {
  const wanted = foldedName(typed).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (wanted.length === 0) return [];
  const scored = students.flatMap((s) => {
    const words = nameWords(`${s.name} ${s.family ?? ""}`);
    return wanted.length > 0 && wanted.every((w) => words.some((x) => x.startsWith(w))) ? [{ s, first: words[0]!.startsWith(wanted[0]!) }] : [];
  });
  return [...scored.filter((x) => x.first), ...scored.filter((x) => !x.first)].map((x) => x.s);
}

// ---- Take back (section 2) ----

/** A piece that is out, as Take back lists it. `family` only when another student has the same name, to tell them apart by. */
export type PieceOut = { loanId: string; item: string; number: string; studentId: string; student: string; family?: string; active: boolean; backBy: string | null; late: boolean };
export type FoundStudent = { id: string; name: string; family?: string; pieces: PieceOut[] };
/** What was typed in Take back's box finds: the pieces with that whole number, any case, and the students with that part of a name, each with all they have. */
export function piecesFound(out: readonly PieceOut[], typed: string): { numbered: PieceOut[]; students: FoundStudent[] } {
  const number = oneLine(typed).toLowerCase(), students = new Map<string, FoundStudent>();
  if (!number) return { numbered: [], students: [] };
  for (const p of out) {
    const s = students.get(p.studentId) ?? { id: p.studentId, name: p.student, ...(p.family ? { family: p.family } : {}), pieces: [] };
    s.pieces.push(p);
    students.set(p.studentId, s);
  }
  return { numbered: out.filter((p) => p.number.toLowerCase() === number), students: studentsMatching([...students.values()], typed) };
}
/** Said when nothing out matches: a figure typed is a number, anything else a name. */
export const nothingFoundWords = (typed: string) => (/\d/.test(typed) ? `Nothing with number ${oneLine(typed)} is out.` : "No student by that name has anything out.");

/** The staff home's line. */
export const pastDateWords = (n: number) => (n === 1 ? "1 lent piece is past its back-by date." : `${n} lent pieces are past their back-by date.`);
