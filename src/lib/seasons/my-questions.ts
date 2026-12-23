// Privacy: the one module a parent's Questions page reads and saves through
// (docs/superpowers/specs/2026-12-22-questions-for-families-design.md). The family is the session's (ctx.familyId) and
// nothing else. The questions are those loadMySeason() gives this family, so one that asks none of it isn't there, and
// only this family's and its students' answers are read. Every id a save sends (a question, a student, a choice) comes
// from the browser and is looked up again inside its transaction; how anyone else answered, or how many did, is never
// read here. It imports no staff-only module: tests/integration/page-guards.test.ts scans this file.
import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { requirement, requirementAnswer, season, seasonStep } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { RECORDS_LOCK } from "@/lib/families/records-lock";
import { sessionFamily } from "@/lib/families/session-family";
import type { ParentCtx } from "@/lib/guards";
import { firstName } from "@/lib/parents/first-name";
import { clubToday } from "@/lib/settings/club";
import { ROSTER_BUSY, takePlace } from "@/lib/volunteer/my-volunteer";
import { loadAnswers } from "./answers";
import { isUuid } from "./ids";
import { pairKey } from "./kinds";
import { loadMySeason } from "./my-season";
import { isCovered, type Line, type SubjectId, type SubjectsAsked } from "./progress";
import { ANSWERED_SINCE, CLOSED_ANSWERED, CLOSED_UNANSWERED, choiceLabel, isClosed } from "./question";
import { toRequirement } from "./recorded";
import { loadCovers } from "./season-rows";

/** One question as this family's page draws it: only what it shows. An open one brings its choices, a closed or waived one doesn't. */
export type MyQuestion = {
  requirementId: string;
  /** The student it is asked of, by the app's own id; null when it is asked of the family. */
  studentId: string | null;
  title: string; required: boolean; help: string | null; dueOn: string | null;
  state: "open" | "closed" | "waived";
  choices: { id: string; label: string }[];
  /** The answer that stands: the choice, its words, and whether the club chose it for them. */
  answer: { choiceId: string; label: string; byClub: boolean } | null;
};
export type MyQuestions = {
  /** The club's date (YYYY-MM-DD). */
  today: string;
  /** Each student's questions, then the family's own; whoever is asked none is left out. */
  groups: { key: string; who: string; questions: MyQuestion[] }[];
};

/** The current season's questions as they stand for the signed-in family, with its own answers; null when there is no season to read. */
export async function loadMyQuestions(ctx: Pick<ParentCtx, "familyId" | "parentId">): Promise<MyQuestions | null> {
  const mine = await loadMySeason(ctx);
  if (!mine) return null;
  const students = new Map<string, { id: SubjectId; who: string; lines: Line[] }>();
  const own: Line[] = [];
  for (const step of mine.steps) {
    own.push(...step.family.filter((l) => l.kind === "question"));
    for (const s of step.students) {
      const lines = s.lines.filter((l) => l.kind === "question");
      const had = students.get(String(s.id));
      if (had) had.lines.push(...lines); else students.set(String(s.id), { id: s.id, who: s.name, lines });
    }
  }
  const asked = [...[...students.values()].map((s) => ({ ...s, studentId: String(s.id) as string | null })), { id: ctx.familyId as SubjectId, who: "Your family", studentId: null, lines: own }].filter((a) => a.lines.length > 0);
  if (asked.length === 0) return { today: mine.today, groups: [] };
  const ids = [...new Set(asked.flatMap((a) => a.lines.map((l) => l.requirementId)))];
  const [rows, answers] = await Promise.all([
    db.select({ id: requirement.id, question: requirement.question, dueOn: requirement.dueOn }).from(requirement).where(inArray(requirement.id, ids)),
    loadAnswers(ids, { families: [ctx.familyId], students: [...students.values()].map((s) => s.id) as SubjectsAsked["students"] }),
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return { today: mine.today, groups: asked.map((a) => ({
    key: String(a.id), who: a.who,
    questions: a.lines.flatMap((line): MyQuestion[] => {
      const r = byId.get(line.requirementId);
      if (!r?.question) return [];
      const given = answers.get(pairKey(r.id, a.id));
      const state = !given && line.state === "waived" ? "waived" as const : isClosed(r.dueOn, mine.today) ? "closed" as const : "open" as const;
      return [{ requirementId: r.id, studentId: a.studentId, title: line.title, required: line.required, help: r.question.help, dueOn: r.dueOn, state,
        choices: state === "open" ? r.question.choices : [],
        answer: given ? { choiceId: given.choiceId, label: choiceLabel(r.question, given.choiceId) ?? "", byClub: given.answeredByStaff !== null } : null }];
    }),
  })) };
}

/** One answer as the page sends it: `seen` is the choice the page showed when it was opened, null for none. */
export type AnswerInput = { requirementId: string; studentId: string | null; choiceId: string; seen: string | null };
/** `saved`: the questions whose answer now stands as sent, by answerKey(), also when others were refused; `savedToo` then says so in words. */
export type SaveResult = ({ ok: true; message: string } | { ok: false; errors: string[]; savedToo?: string }) & { saved: string[] };
/** The most answers one save may send: far more than a season asks one family. */
const ANSWERS_MAX = 500;
const NOT_FROM_PAGE = "That didn't go through. Reload the page and try again.";
const refuse = (...errors: string[]): SaveResult => ({ ok: false, errors, saved: [] });
export const answerKey = (a: { requirementId: string; studentId: string | null }) => `${a.requirementId}|${a.studentId ?? "family"}`;

/** What the browser sent as a list of answers, each field checked; null for anything else. */
function answersFrom(raw: unknown): AnswerInput[] | null {
  if (!Array.isArray(raw) || raw.length > ANSWERS_MAX) return null;
  const items: AnswerInput[] = [];
  for (const v of raw as unknown[]) {
    if (typeof v !== "object" || v === null) return null;
    const { requirementId, studentId, choiceId, seen } = v as Record<string, unknown>;
    if (!isUuid(requirementId) || !isUuid(choiceId) || (studentId !== null && !isUuid(studentId)) || (seen !== null && !isUuid(seen))) return null;
    items.push({ requirementId, studentId, choiceId, seen });
  }
  return new Set(items.map(answerKey)).size === items.length ? items : null;
}

/**
 * Saves the session family's answers (`season.answer.save`, each in the same transaction). A question that isn't the
 * current season's, isn't asked of this family or the student named, or doesn't have the choice sent, refuses the lot
 * with the usual words and saves nothing. One closed since the page was opened, or answered by someone else since, is
 * refused by name while the others save. The questions are locked, so staff changing one's choices or an answer to it
 * wait their turn; the roster's writers are held off as for a volunteer sign-up.
 */
export async function saveMyAnswers(ctx: ParentCtx, raw: unknown): Promise<SaveResult> {
  const items = answersFrom(raw);
  if (!items) return refuse(NOT_FROM_PAGE);
  if (items.length === 0) return refuse("Choose an answer first.");
  const today = await clubToday();
  const done = await takePlace(async (tx) => {
    await tx.execute(sql`set local lock_timeout = '10s'`);
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${RECORDS_LOCK})`);
    const mine = await sessionFamily(ctx.familyId, tx);
    if (!mine) return null;
    const ids = [...new Set(items.map((i) => i.requirementId))];
    const rows = await tx.select({ r: requirement }).from(requirement).innerJoin(seasonStep, eq(seasonStep.id, requirement.stepId)).innerJoin(season, eq(season.id, seasonStep.seasonId))
      .where(and(inArray(requirement.id, ids), eq(requirement.kind, "question"), eq(season.isCurrent, true))).orderBy(asc(requirement.id)).for("update", { of: requirement });
    const asked: SubjectsAsked = { families: [mine.familyId], students: mine.students.map((s) => s.id) };
    const [covers, answers] = [await loadCovers(rows.map((x) => x.r), asked, tx), await loadAnswers(ids, asked, tx)];
    const byId = new Map(rows.map((x) => [x.r.id, x.r]));
    const found = items.flatMap((item) => {
      const r = byId.get(item.requirementId);
      const student = item.studentId === null ? null : mine.students.find((s) => String(s.id) === item.studentId);
      if (!r || student === undefined || (r.appliesTo === "student") !== (student !== null)) return [];
      const subject: SubjectId = student ? student.id : mine.familyId;
      if (!isCovered(toRequirement(r, covers), subject) || choiceLabel(r.question, item.choiceId) === null) return [];
      return [{ item, r, student, subject }];
    });
    if (found.length !== items.length) return null;
    const saved: { key: string; name: string }[] = [], refused: string[] = [];
    for (const { item, r, student, subject } of found) {
      const name = student ? `${r.title}, for ${firstName(student.name) ?? student.name}` : r.title;
      const row = answers.get(pairKey(r.id, subject)), stands = row?.choiceId ?? null;
      // Left as the page showed it: nothing to write, but when another answer stands by now the page says so.
      if (item.choiceId === item.seen) { if (stands !== item.seen) refused.push(`${name}: ${ANSWERED_SINCE}`); continue; }
      // Answered the same by the other guardian meanwhile.
      if (item.choiceId === stands) { saved.push({ key: answerKey(item), name }); continue; }
      if (isClosed(r.dueOn, today)) { refused.push(`${name}: ${row ? CLOSED_ANSWERED : CLOSED_UNANSWERED}`); continue; }
      if (stands !== item.seen) { refused.push(`${name}: ${ANSWERED_SINCE}`); continue; }
      const values = { choiceId: item.choiceId, answeredByParent: ctx.parentId, answeredByStaff: null };
      if (row) await tx.update(requirementAnswer).set({ ...values, updatedAt: new Date() }).where(eq(requirementAnswer.id, row.id));
      else await tx.insert(requirementAnswer).values({ requirementId: r.id, ...(student ? { studentId: student.id } : { familyId: mine.familyId }), ...values });
      await writeAudit({ actor: { door: "parent", id: ctx.parentId, label: ctx.email }, action: "season.answer.save", targetType: "requirement_answer", targetId: `${r.id}:${String(subject)}`, ip: ctx.ip,
        before: { choiceId: stands }, after: { choiceId: item.choiceId, requirement: r.title, familyId: String(mine.familyId), ...(student ? { studentId: String(student.id) } : {}) } }, tx);
      saved.push({ key: answerKey(item), name });
    }
    return { saved, refused };
  });
  if (done === "busy") return refuse(ROSTER_BUSY);
  if (!done) return refuse(NOT_FROM_PAGE);
  const saved = done.saved.map((s) => s.key);
  if (done.refused.length > 0) return { ok: false, saved, errors: done.refused, ...(done.saved.length > 0 ? { savedToo: `Saved: ${done.saved.map((s) => s.name).join("; ")}.` } : {}) };
  const left = (await loadMyQuestions(ctx))?.groups.flatMap((g) => g.questions).filter((q) => q.state === "open" && !q.answer).length ?? 0;
  return { ok: true, saved, message: left === 0 ? "Saved." : `Saved. You have ${left} ${left === 1 ? "question" : "questions"} left.` };
}
