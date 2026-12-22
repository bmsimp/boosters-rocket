/**
 * A question's rules (docs/superpowers/specs/2026-12-22-questions-for-families-design.md), as pure functions: what
 * staff may write, when it is closed to parents, and the words both sides read. Nothing here reads the database or the
 * clock. The reads and a parent's save are in ./answers.ts and ./my-questions.ts, staff's in ./staff-progress.ts.
 */
import type { QuestionSetting } from "@/lib/db/schema";
import type { Standing } from "./progress";

export const CHOICES_MIN = 2, CHOICES_MAX = 30, CHOICE_MAX = 60, HELP_MAX = 200;
/** More choices than this are a dropdown; this many or fewer are tiles. */
export const TILES_MAX = 6;

/** A question as staff send it: each choice with the id it has, or null for a new one; `shown` is the choices the page showed, needed to change a question. */
export type QuestionInput = { help: string | null; choices: { id: string | null; label: string }[]; shown?: { id: string; label: string }[] };

/** A due date closes a question to parents, answered or not, once that day is over by the club's date (`today`). */
export const isClosed = (dueOn: string | null, today: string): boolean => dueOn !== null && dueOn < today;

export const CLOSED_ANSWERED = "The due date has passed. Ask the club if this needs to change.";
export const CLOSED_UNANSWERED = "The due date has passed. Ask the club to answer this for you.";
export const ANSWERED_SINCE = "Someone answered this since you opened the page. Reload it to see.";

/** How a question with an answer reads, and one without: closed, it is no longer waiting for the parent. */
export const ANSWERED: Standing = { met: true, words: "Done" };
export const unanswered = (dueOn: string | null, today: string): Standing => ({ met: false, words: isClosed(dueOn, today) ? "Not answered" : "Not answered yet" });

/** A choice's words by its id; null for one the question doesn't have. */
export const choiceLabel = (q: QuestionSetting | null, choiceId: string): string | null => q?.choices.find((c) => c.id === choiceId)?.label ?? null;

const CHOICES_MOVED = "The choices have changed since this page was opened. Reload the page.";

const clean = (raw: string) => raw.trim().replace(/\s+/g, " ");

/**
 * What staff wrote, checked: 2 to 30 choices, each with words of its own, empty lines left out. A choice keeps its id
 * when its words are fixed; a new one with the words of a choice the question has already (taken out and typed again)
 * is that choice; an id the question doesn't have is refused. `before` is the question as it stands, null for a new one:
 * a change made from a page that showed other choices is refused, so it never takes out or renames back what someone
 * else has just saved.
 */
export function checkQuestion(input: QuestionInput, before: QuestionSetting | null): { ok: true; value: QuestionSetting } | { ok: false; errors: string[] } {
  const refuse = (error: string) => ({ ok: false as const, errors: [error] });
  const help = clean(input.help ?? "") || null;
  if (help !== null && help.length > HELP_MAX) return refuse(`The line of help is too long (${HELP_MAX} characters at most).`);
  const typed = input.choices.map((c) => ({ id: c.id, label: clean(c.label) })).filter((c) => c.label !== "");
  if (typed.length < CHOICES_MIN || typed.length > CHOICES_MAX) return refuse(`Give the question ${CHOICES_MIN} to ${CHOICES_MAX} choices.`);
  if (typed.some((c) => c.label.length > CHOICE_MAX)) return refuse(`A choice is too long (${CHOICE_MAX} characters at most).`);
  const words = typed.map((c) => c.label.toLowerCase());
  const twice = typed.find((c, i) => words.indexOf(c.label.toLowerCase()) !== i);
  if (twice) return refuse(`"${twice.label}" is there twice. Each choice is listed once.`);
  const same = (a: { id: string; label: string }[], b: { id: string; label: string }[]) => a.length === b.length && a.every((c, i) => c.id === b[i]!.id && c.label === b[i]!.label);
  if (before && !same(input.shown ?? [], before.choices)) return refuse(CHOICES_MOVED);
  const had = before?.choices ?? [], kept = typed.flatMap((c) => (c.id === null ? [] : [c.id]));
  if (new Set(kept).size !== kept.length || kept.some((id) => !had.some((c) => c.id === id))) return refuse(CHOICES_MOVED);
  return { ok: true, value: { help, choices: typed.map((c) => ({ id: c.id ?? had.find((x) => x.label === c.label && !kept.includes(x.id))?.id ?? crypto.randomUUID(), label: c.label })) } };
}
