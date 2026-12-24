// What a family is told of the pieces its students have (docs/superpowers/specs/2026-12-22-lent-items-design.md,
// sections 3 and 4): what a student is called, the order pieces are listed in, and the calendar's line. Pure, and
// parent code: Family, Calendar and the reminders before a back-by date say the same.
import { firstName } from "@/lib/parents/first-name";

/** Pieces by number as people count them: 9, 10, 101, then T-7. */
export const byNumber = (a: { number: string }, b: { number: string }) =>
  a.number.localeCompare(b.number, "en", { numeric: true, sensitivity: "base" }) || (a.number < b.number ? -1 : 1);

type Student = { id: unknown; name: string };

/** What each of one family's students is called: the first name, or the whole name where two share a first name or it can't be told. By id. */
export function callNames(students: readonly Student[]): Map<string, string> {
  const first = students.map((s) => firstName(s.name)), same = (v: string) => first.filter((f) => f?.toLowerCase() === v.toLowerCase()).length > 1;
  return new Map(students.map((s, i) => [String(s.id), first[i] && !same(first[i]) ? first[i] : s.name]));
}

/** One family's pieces, each with what its student is called: by student as the family lists them, then item, then number. A piece of anyone else's is left out. */
export function piecesOf<P extends { studentId: unknown; item: string; number: string }>(students: readonly Student[], pieces: readonly P[]): (P & { call: string })[] {
  const calls = callNames(students);
  return students.flatMap((s) => pieces.filter((p) => String(p.studentId) === String(s.id)).sort((a, b) => a.item.localeCompare(b.item, "en") || byNumber(a, b))
    .map((p) => ({ ...p, call: calls.get(String(s.id))! })));
}

/** The calendar's line for one student and one day: it names no item and no number. */
export const bringBackWords = (call: string, n: number) => `${call}: ${n} ${n === 1 ? "thing" : "things"} to bring back`;
