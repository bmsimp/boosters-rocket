// The season's requirement "Bring back lent items" (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 4), as
// pure rules: what it asks for, its words, and which pieces it speaks for. Parent code: the season's pages, the reminders
// before a due date and Calendar all read these, so a family is told of a piece once, and the same everywhere.
import type { AppStudentId } from "@/lib/families/ids";

/** What a return requirement asks for (requirement.return_of). */
export const RETURN_OF = ["everything", "uniform", "instrument"] as const;
export type ReturnOf = (typeof RETURN_OF)[number];
export const isReturnOf = (v: unknown): v is ReturnOf => typeof v === "string" && (RETURN_OF as readonly string[]).includes(v);
/** What staff choose from, under "What has to come back?". */
export const RETURN_LABELS: Record<ReturnOf, string> = { everything: "Everything", uniform: "Uniforms", instrument: "Instruments" };

/** The sort of an item, as lent_item.sort holds it. */
export const SORTS_LENT = ["uniform", "instrument", "other"] as const;
export type SortLent = (typeof SORTS_LENT)[number];
/** How many pieces of each sort one student has out. */
export type OutCounts = Record<SortLent, number>;

/** Whether a requirement for this asks for an item of this sort: "other" only when it asks for everything. */
export const asksForSort = (of: ReturnOf, sort: SortLent): boolean => of === "everything" || of === sort;

const NOUNS: Record<ReturnOf, { one: string; many: string; none: string }> = {
  everything: { one: "thing", many: "things", none: "Nothing" },
  uniform: { one: "uniform piece", many: "uniform pieces", none: "No uniform" },
  instrument: { one: "instrument", many: "instruments", none: "No instrument" },
};
/** How it stands for a student with these pieces out: met once nothing it asks for is out. It names no item. */
export function returnStanding(of: ReturnOf, out: OutCounts | undefined): { met: boolean; words: string } {
  const n = out ? SORTS_LENT.reduce((sum, sort) => sum + (asksForSort(of, sort) ? out[sort] : 0), 0) : 0;
  const noun = NOUNS[of];
  return n === 0 ? { met: true, words: `${noun.none} to bring back` } : { met: false, words: `${n} ${n === 1 ? noun.one : noun.many} to bring back` };
}

/** A return requirement of the current season, as it is asked of one student. */
export type ReturnAsked = { studentId: AppStudentId | string; returnOf: ReturnOf; dueOn: string | null; required: boolean; waived: boolean };
/** A lent piece still out, and the day it goes back. */
type PieceBack = { studentId: AppStudentId | string; sort: SortLent; backBy: string | null };

/**
 * The pieces that keep a line of their own: those no return requirement speaks for. One speaks for a piece when it is
 * asked of that student, asks for that sort of item, and is due the very day the piece goes back; waived for the student
 * or not. An optional one is never emailed, so in the email it speaks for a piece only once it is waived: otherwise the
 * family would hear nothing. Calendar shows optional due dates, so there it speaks for them too.
 */
export function ownLines<P extends PieceBack>(pieces: readonly P[], asked: readonly ReturnAsked[], where: "email" | "calendar"): P[] {
  return pieces.filter((p) => !asked.some((r) => String(r.studentId) === String(p.studentId) && r.dueOn !== null && r.dueOn === p.backBy && asksForSort(r.returnOf, p.sort)
    && (where === "calendar" || r.required || r.waived)));
}
