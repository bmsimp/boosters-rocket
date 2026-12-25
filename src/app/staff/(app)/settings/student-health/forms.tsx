"use client";
import { useState, useTransition, type ReactNode } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, Checkbox, ConfirmDialog, TextInput } from "@/app/components/ui";
import type { ReaderChoice } from "@/lib/student-health/readers";
import { changeHealthDateAction, changeHealthReadersAction, turnOffHealthAction, turnOnHealthAction } from "./actions";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
/** The first and last day that can be picked. */
type Days = { min: string; max: string };

/** One press and its answer. `atHead`: the form goes once it has worked, so the answer is the page's. */
function usePress(atHead = false) {
  const say = usePageAnswer();
  const [answer, setAnswer] = useState<Done | null>(null);
  const [pending, start] = useTransition();
  const press = (act: () => Promise<Done>) => {
    if (pending) return;
    start(async () => { const r = await safely(act, { ok: false as const, errors: [ACTION_FAILED] }); if (r.ok && atHead) say?.(r); setAnswer(r.ok && atHead ? null : r); });
  };
  return { answer, pending, press };
}

/**
 * The ticks, kept for the stored list they were drawn from (`seen`, sent with them): once the page brings another list
 * they start again from it. Only the ticks do, so the answer, and a date already picked, stay.
 */
function useTicks(people: ReaderChoice[]) {
  const seen = people.filter((p) => p.reader).map((p) => p.id), list = [...seen].sort().join();
  const [ticked, setTicked] = useState(seen), [drawnFrom, setDrawnFrom] = useState(list);
  if (drawnFrom !== list) { setDrawnFrom(list); setTicked(seen); }
  return { seen, ticked, setTicked };
}

function Readers({ people, ticked, setTicked }: { people: ReaderChoice[]; ticked: string[]; setTicked: (ids: string[]) => void }) {
  return (
    <div>
      <fieldset className="checks">
        <legend>Who can read them</legend>
        {people.map((p) => <Checkbox key={p.id} id={`reader-${p.id}`} label={p.name} checked={ticked.includes(p.id)}
          onChange={(e) => setTicked(e.target.checked ? [...ticked, p.id] : ticked.filter((x) => x !== p.id))} />)}
      </fieldset>
      <p className="hint">Only the people you tick can read them. Other Admins get an email when you add someone.</p>
    </div>
  );
}

const DateInput = ({ days, value, set }: { days: Days; value: string; set: (v: string) => void }) => (
  <TextInput id="health-deletes" type="date" label="Delete all health details on" hint="Health details also turn off that day, until an Admin picks a new date." min={days.min} max={days.max} value={value} onChange={(e) => set(e.target.value)} />
);

export function TurnOnForm({ people, days, questions }: { people: ReaderChoice[]; days: Days; questions: ReactNode }) {
  const { answer, pending, press } = usePress(true);
  const [lawyer, setLawyer] = useState(false), [day, setDay] = useState("");
  const { seen, ticked, setTicked } = useTicks(people);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); press(() => turnOnHealthAction(lawyer, day, ticked, seen)); }}>
      <div>
        <Checkbox id="health-lawyer" label="A lawyer has answered the club's questions about keeping health details." checked={lawyer} onChange={(e) => setLawyer(e.target.checked)} />
        {questions}
      </div>
      <DateInput days={days} value={day} set={setDay} />
      <Readers people={people} ticked={ticked} setTicked={setTicked} />
      <ActionOutcome state={answer} />
      <div className="row-actions"><Button type="submit" size="lg" busy={pending}>{pending ? "Turning them on…" : "Turn on student health details"}</Button></div>
    </form>
  );
}

export function ReadersForm({ people }: { people: ReaderChoice[] }) {
  const { answer, pending, press } = usePress();
  const { seen, ticked, setTicked } = useTicks(people);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); press(() => changeHealthReadersAction(ticked, seen)); }}>
      <Readers people={people} ticked={ticked} setTicked={setTicked} />
      <ActionOutcome state={answer} />
      <div className="row-actions"><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save who can read them"}</Button></div>
    </form>
  );
}

export function DateForm({ day: now, days }: { day: string; days: Days }) {
  const { answer, pending, press } = usePress();
  const [day, setDay] = useState(now);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); press(() => changeHealthDateAction(day)); }}>
      <DateInput days={days} value={day} set={setDay} />
      <ActionOutcome state={answer} />
      <div className="row-actions"><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save the date"}</Button></div>
    </form>
  );
}

/** The card it is on goes once it has worked, so the answer is the page's. */
export function TurnOffButton() {
  const say = usePageAnswer();
  return <ConfirmDialog label="Turn off student health details" confirmLabel="Turn off and delete them all" cancelLabel="Keep them on" busyLabel="Turning them off…" answerHere={false}
    consequence="This deletes every student's health details now. Families would have to enter them again."
    act={async () => { const r = await turnOffHealthAction(); if (r.ok) say?.(r); return r; }} />;
}
