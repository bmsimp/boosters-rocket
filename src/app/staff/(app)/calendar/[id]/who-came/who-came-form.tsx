"use client";
import { startTransition, useActionState, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome } from "@/app/components/notice";
import { Button, Card } from "@/app/components/ui";

type Student = { id: string; name: string; out: boolean; starts: boolean | null };
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };

const CHOICES = [["", "Not marked"], ["there", "There"], ["not", "Not there"]] as const;
const outNote = (s: Student) => s.out && <span className="who-came-note"> (said they can&apos;t make it)</span>;

/**
 * Every student with a tick, those not marked apart under them with a choice each (it starts at Not marked, and nothing is
 * saved for one left there), and Save who came kept at the foot of the screen. Only what this person changes is held here,
 * over what the server last gave, so a second person's saved marks show once this one saves; each row is sent with how it
 * was drawn, and the server writes over only the ones changed.
 */
export function WhoCameForm({ students, save }: { students: Student[]; save: (rows: { id: string; came: boolean | null; was: boolean | null }[]) => Promise<Done> }) {
  const [edits, setEdits] = useState<Record<string, boolean>>({});
  const mark = (s: Student) => edits[s.id] ?? s.starts;
  const choose = (id: string, came: boolean | null) => setEdits((now) => {
    const next = { ...now };
    if (came === null) delete next[id]; else next[id] = came;
    return next;
  });
  const listed = students.filter((s) => s.starts !== null), unmarked = students.filter((s) => s.starts === null);
  const [state, run, pending] = useActionState(async () => {
    const sent = edits;
    const r = await safely(() => save(students.map((s) => ({ id: s.id, came: sent[s.id] ?? s.starts, was: s.starts }))), failed);
    // What was sent is the server's now; a tick changed while it was being saved stays.
    if (r.ok) setEdits((now) => Object.fromEntries(Object.entries(now).filter(([id, came]) => sent[id] !== came)));
    return r;
  }, null);
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      {listed.length > 0 && <Card title="Students" titleId="students-h">
        <fieldset className="checks">
          <legend>Tick who is here</legend>
          {listed.map((s) => (
            <label key={s.id} htmlFor={`came-${s.id}`}>
              <input type="checkbox" id={`came-${s.id}`} checked={mark(s) === true} onChange={(e) => choose(s.id, e.target.checked)} />
              <span>{s.name}{outNote(s)}</span>
            </label>
          ))}
        </fieldset>
      </Card>}
      {unmarked.length > 0 && <Card title="Not marked" titleId="unmarked-h" description="Families see no mark for these students unless you choose one. Once saved, a mark can be changed but not taken away.">
        <div className="who-came-unmarked">
          {unmarked.map((s) => (
            <fieldset className="connected" key={s.id}>
              <legend>{s.name}{outNote(s)}</legend>
              <div className="connected-options">
                {CHOICES.map(([value, words]) => {
                  const came = value === "" ? null : value === "there";
                  return (
                    <label className="connected-option" key={value}>
                      <input type="radio" name={`mark-${s.id}`} value={value} checked={mark(s) === came} onChange={() => choose(s.id, came)} />{words}
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ))}
        </div>
      </Card>}
      <div className="who-came-foot">
        {state && !pending && <ActionOutcome state={state} />}
        <Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save who came"}</Button>
      </div>
    </form>
  );
}
