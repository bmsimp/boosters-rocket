"use client";
import { startTransition, useActionState, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome } from "@/app/components/notice";
import { Button, Card } from "@/app/components/ui";

type Student = { id: string; name: string; out: boolean; came: boolean | null };
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };

/** How a student starts: as they were marked, or here unless their family said they can't make it. */
const drawn = (s: Student): boolean => s.came ?? !s.out;

/**
 * Every student with a tick, and Save who came kept at the foot of the screen. Only what this person changes is held here,
 * over what the server last gave, so a second person's saved marks show once this one saves; each row is sent with how it
 * was drawn, and the server writes over only the ones changed.
 */
export function WhoCameForm({ students, save }: { students: Student[]; save: (rows: { id: string; came: boolean; was: boolean }[]) => Promise<Done> }) {
  const [edits, setEdits] = useState<Record<string, boolean>>({});
  const ticked = (s: Student) => edits[s.id] ?? drawn(s);
  const [state, run, pending] = useActionState(async () => {
    const sent = edits;
    const r = await safely(() => save(students.map((s) => ({ id: s.id, came: sent[s.id] ?? drawn(s), was: drawn(s) }))), failed);
    // What was sent is the server's now; a tick changed while it was being saved stays.
    if (r.ok) setEdits((now) => Object.fromEntries(Object.entries(now).filter(([id, came]) => sent[id] !== came)));
    return r;
  }, null);
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <Card title="Students" titleId="students-h">
        <fieldset className="checks">
          <legend>Tick who is here</legend>
          {students.map((s) => (
            <label key={s.id} htmlFor={`came-${s.id}`}>
              <input type="checkbox" id={`came-${s.id}`} checked={ticked(s)} onChange={(e) => { const came = e.target.checked; setEdits((now) => ({ ...now, [s.id]: came })); }} />
              <span>{s.name}{s.out && <span className="who-came-note"> (said they can&apos;t make it)</span>}</span>
            </label>
          ))}
        </fieldset>
      </Card>
      <div className="who-came-foot">
        {state && !pending && <ActionOutcome state={state} />}
        <Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save who came"}</Button>
      </div>
    </form>
  );
}
