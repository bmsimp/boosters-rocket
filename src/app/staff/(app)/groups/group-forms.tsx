"use client";
import { createContext, startTransition, useActionState, useContext, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome } from "@/app/components/notice";
import { BulkAction, type BulkAnswer } from "@/app/components/ui/bulk-action";
import { Button, ConfirmDialog, LinkButton, TextInput, Toolbar, useBulkSelection } from "@/app/components/ui";
import { PRESS_MAX } from "@/lib/bulk";

// The Groups pages' forms and presses (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md, section 6): a group's name
// in a Drawer (Add a group, Rename this group), Remove from the group on each student's row, and Add students on many
// at once. Each is given only what it shows: names, and the bound action, which carries the ids.
type Done = { ok: true; message: string; groupId?: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };

/** A group's name: a new group opens its page, where its students are added; a rename says what it did here. */
export function GroupNameForm({ id, initial, label, save }: { id: string; initial?: string; label: string; save: (name: string) => Promise<Done> }) {
  const router = useRouter();
  const [name, setName] = useState(initial ?? "");
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => save(name), failed);
    if (r.ok && r.groupId) router.push(`/staff/groups/${r.groupId}`);
    return r;
  }, null);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <TextInput id={`${id}-name`} label="Name" hint="Such as Drumline, Color guard or Jazz band. Families see it on the group's events, messages and files." maxLength={60}
        value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
      {state && <ActionOutcome state={state} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : label}</Button></p>
    </form>
  );
}

// A row's press re-reads the page and its row goes, so the answers are kept above the list, the newest first.
const Answers = createContext<(r: Done) => void>(() => {});

export function PressAnswers({ children }: { children: ReactNode }) {
  const [outcomes, setOutcomes] = useState<{ n: number; state: Done }[]>([]);
  const pressed = useRef(0);
  const add = (r: Done) => { const n = ++pressed.current; setOutcomes((had) => [{ n, state: r }, ...had]); };
  return (
    <Answers.Provider value={add}>
      {outcomes.map((o) => <ActionOutcome key={o.n} state={o.state} />)}
      {children}
    </Answers.Provider>
  );
}

/**
 * Remove from the group, on a student's row: the student's name is read out with it, not drawn. One press, unless
 * leaving changes what they are asked for (`stops`: the words that say so), which a dialog says first.
 */
export function RemoveStudent({ who, first, group, stops, act }: { who: string; first: string; group: string; stops: string | null; act: () => Promise<Done> }) {
  const add = useContext(Answers);
  const [pending, start] = useTransition();
  if (stops !== null) {
    return (
      <ConfirmDialog label="Remove from the group" context={who} variant="outlined" size="sm" title={`Remove ${who} from ${group}?`} consequence={`${stops} Anything already signed or paid is kept.`}
        cancelLabel={`Keep ${first} in the group`} busyLabel="Removing…" answerHere={false} act={async () => { const r = await act(); if (r.ok) add(r); return r; }} />
    );
  }
  const press = () => { if (!pending) start(async () => { const r = await safely(() => act(), failed); add(r.ok ? r : { ok: false, errors: r.errors.map((e) => `${who}: ${e}`) }); }); };
  return (
    <Button variant="outlined" size="sm" busy={pending} onClick={press}>
      {pending ? "Removing…" : "Remove from the group"}<span className="visually-hidden">: {who}</span>
    </Button>
  );
}

/** A student the Add students press can take: their id, name and family's name, as the row shows them. */
export type StudentPick = { id: string; name: string; familyName: string };

/** `then`: what the group's requirements do for the students added, said before the press; empty when it is on none. */
export function AddStudentsBulk({ group, rows, then, act }: { group: string; rows: StudentPick[]; then: string; act: (ids: string[]) => Promise<BulkAnswer> }) {
  const shown = new Map(rows.map((r) => [r.id, { name: r.name, line: `${r.name}, ${r.familyName}` }]));
  const words = (n: number) => (n === 1 ? "Add 1 student" : `Add ${n} students`);
  return (
    <BulkAction rows={shown} cap={PRESS_MAX} label={words} confirmLabel={(n) => `${words(n)} to ${group}`} busyLabel="Adding…" done="Added"
      description={`Their families see this group's events, messages and files at once, earlier ones included.${then}`} act={act} />
  );
}

/**
 * Find a student to add: a GET form (`?q=`), so the page reads its own list again. A new search would drop what is
 * ticked, which lives only in the browser, so while anything is ticked Find waits and says why (FindWhileTicking).
 */
export function FindStudents({ here, typed, max, held = false }: { here: string; typed: string; max: number; held?: boolean }) {
  return (
    <form method="get" action={here} role="search" onSubmit={(e) => { if (held) e.preventDefault(); }}>
      <Toolbar label="Find students to add" end={typed && !held ? <LinkButton href={here} variant="text">Show every student</LinkButton> : undefined}>
        <TextInput id="group-q" label="Find a student" hint="Part of a student's or family's name." name="q" type="search" defaultValue={typed} maxLength={max} autoComplete="off" />
        <Button type="submit" variant="outlined" aria-disabled={held || undefined} aria-describedby={held ? "group-q-held" : undefined}>Find</Button>
      </Toolbar>
      {held && <p id="group-q-held" className="field-hint">Add the students ticked first: a new search clears the ticks.</p>}
    </form>
  );
}

/** FindStudents inside the Add students list, held while anything is ticked. */
export function FindWhileTicking(p: { here: string; typed: string; max: number }) {
  const { count } = useBulkSelection();
  return <FindStudents {...p} held={count > 0} />;
}
