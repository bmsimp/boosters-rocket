"use client";
import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, CalendarDate, Card, ChoiceGroup, List, ListRow, Notice, Select } from "@/app/components/ui";
import type { MyQuestion, MyQuestions, SaveResult } from "@/lib/seasons/my-questions";
import { CLOSED_ANSWERED, CLOSED_UNANSWERED, TILES_MAX } from "@/lib/seasons/question";
import { dueState } from "@/lib/due";
import { saveAnswersAction } from "./actions";

const keyOf = (q: Pick<MyQuestion, "requirementId" | "studentId">) => `${q.requirementId}|${q.studentId ?? "family"}`;
/** A line as a sentence of its own, before the due date's. */
const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
const titleOf = (q: MyQuestion) => `${q.title}${q.required ? "" : " (optional)"}`;
const chose = (a: NonNullable<MyQuestion["answer"]>) => (a.byClub ? `The club chose ${a.label} for you` : `You chose ${a.label}`);

/** A question the parent can no longer answer: closed by its due date, or waived. */
function ShutRow({ q, today }: { q: MyQuestion; today: string }) {
  if (q.state === "waived") return <ListRow status={{ tone: "done", words: "Waived" }} title={titleOf(q)} />;
  if (q.answer) return <ListRow status={{ tone: "done", words: "Done" }} title={titleOf(q)} meta={chose(q.answer)} detail={<p className="hint">{CLOSED_ANSWERED}</p>} />;
  return <ListRow status={{ tone: "due", words: "Not answered" }} title={titleOf(q)} meta={q.dueOn && <>{dueState(q.dueOn, today).lead} <CalendarDate iso={q.dueOn} /></>}
    detail={<p className="hint">{CLOSED_UNANSWERED}</p>} />;
}

/**
 * The family's questions, a card for each student and one for the family: the open ones as controls (tiles, or a
 * dropdown for more than six choices), the closed ones as rows. One button saves whatever is chosen; a save sends the
 * choice each question showed when the page was opened, so an answer someone else gave meanwhile is never written over.
 * What was shown is kept here, not taken from the page as it is drawn again, for the same reason.
 */
export function QuestionsForm({ groups, today }: { groups: MyQuestions["groups"]; today: string }) {
  const open = groups.flatMap((g) => g.questions).filter((q) => q.state === "open");
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [seen, setSeen] = useState<Record<string, string | null>>(() => Object.fromEntries(open.map((q) => [keyOf(q), q.answer?.choiceId ?? null])));
  const seenOf = (q: MyQuestion) => { const k = keyOf(q); return k in seen ? seen[k]! : q.answer?.choiceId ?? null; };
  const pickOf = (q: MyQuestion) => picks[keyOf(q)] ?? seenOf(q) ?? "";
  const [state, run, pending] = useActionState(async (prev: { result: SaveResult; round: number } | null) => {
    const sent = open.filter((q) => pickOf(q) !== "").map((q) => ({ requirementId: q.requirementId, studentId: q.studentId, choiceId: pickOf(q), seen: seenOf(q) }));
    const result = await safely(() => saveAnswersAction(sent), { ok: false as const, errors: [ACTION_FAILED], saved: [] as string[] });
    const stands = Object.fromEntries(sent.filter((a) => result.saved.includes(keyOf(a))).map((a) => [keyOf(a), a.choiceId]));
    setSeen((old) => ({ ...old, ...stands }));
    return { result, round: (prev?.round ?? 0) + 1 };
  }, null);
  // The answer takes the focus, and is read out: a question it closed is drawn as a row by then.
  const outcome = useRef<HTMLDivElement>(null);
  const round = state?.round ?? 0;
  useEffect(() => { if (round > 0) outcome.current?.focus(); }, [round]);

  const control = (q: MyQuestion) => {
    const k = keyOf(q), pick = pickOf(q);
    // The answer that stands, in words, also while another is picked and not saved yet.
    const hint = (q.help || q.dueOn || q.answer)
      ? <>{q.help && `${sentence(q.help)} `}{q.dueOn && <>Due <CalendarDate iso={q.dueOn} />. </>}{q.answer && `${chose(q.answer)}.`}</> : undefined;
    const label = titleOf(q);
    const set = (v: string) => setPicks((old) => ({ ...old, [k]: v }));
    return q.choices.length <= TILES_MAX
      ? <ChoiceGroup key={k} name={k} legend={label} hint={hint} cols={1} value={pick} onChange={set} options={q.choices.map((c) => ({ value: c.id, label: c.label }))} />
      : (
        <Select key={k} id={`q-${k.replace("|", "-")}`} label={label} hint={hint} value={pick} onChange={(e) => set(e.target.value)}>
          {pick === "" && <option value="">Choose one</option>}
          {q.choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </Select>
      );
  };
  return (
    <form className="questions" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      {groups.map((g) => {
        const shut = g.questions.filter((q) => q.state !== "open"), mine = g.questions.filter((q) => q.state === "open");
        return (
          <Card key={g.key} title={g.who} titleId={`who-${g.key}`}>
            {mine.length > 0 && <div className="stack">{mine.map(control)}</div>}
            {shut.length > 0 && <List label={`Questions no longer open for ${g.who}`}>{shut.map((q) => <ShutRow key={keyOf(q)} q={q} today={today} />)}</List>}
          </Card>
        );
      })}
      {state && !state.result.ok && state.result.savedToo && <Notice tone="done">{state.result.savedToo}</Notice>}
      {state && <ActionOutcome key={round} state={state.result} ref={outcome} />}
      {open.length > 0 && <p><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save answers"}</Button></p>}
    </form>
  );
}
