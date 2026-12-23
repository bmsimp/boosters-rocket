"use client";
import { startTransition, useEffect, useRef, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, Card, Checkbox, ConfirmDialog, LinkButton, List, ListRow, Notice, StatusBadge, TextInput } from "@/app/components/ui";
import type { AddAnswer, AddForm, Done } from "../answers";

/** A guardian as the page shows them. `holder`: whoever has the address already, and what to tick before they are joined. */
export type GuardianShown = { name: string; email: string; confirmed: boolean; added: boolean; holder: { id: string; name: string; says: string } | null };
type Student = { position: number; name: string; added: boolean };
const EMPTY_ANSWER = { ok: false, errors: [ACTION_FAILED] } as Extract<AddAnswer, { ok: false }>;

/**
 * What a family sent and the presses that answer it: the family's name in a field, a tick for each address that is
 * someone's already, Add and Decline. With `made`, the family is saved and only what is missing is left to add. A name
 * the books refuse opens a field for it, with the free name they offer.
 */
export function AddFamily({ made, waits, familyName, students, guardians, blocked, says, add, decline, declineSays }: {
  made: boolean; waits: string | null; familyName: string; students: Student[]; guardians: GuardianShown[];
  /** Why no add is offered, with the pages of those it is about, or null. */
  blocked: { says: string; people: { name: string; href: string }[] } | null; says: string | null;
  add: (form: AddForm) => Promise<AddAnswer>; decline: (note: string) => Promise<Done>; declineSays: string;
}) {
  const sayOnPage = usePageAnswer();
  const [name, setName] = useState(familyName);
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [names, setNames] = useState<Record<number, string>>({});
  const [refused, setRefused] = useState<Extract<AddAnswer, { ok: false }> | null>(null);
  const [pending, setPending] = useState(false);
  const outcome = useRef<HTMLDivElement>(null);
  useEffect(() => { if (refused) outcome.current?.focus(); }, [refused]);
  const settle = (r: Done) => { setRefused(null); sayOnPage?.(r); };

  const ticked = (g: GuardianShown | undefined) => (g?.holder && ticks[g.holder.id] ? g.holder.id : null);
  const press = () => {
    if (pending) return;
    setPending(true);
    startTransition(async () => {
      const r = await safely(() => add({ familyName: name, same: { own: ticked(guardians[0]), other: ticked(guardians[1]) }, names }), EMPTY_ANSWER);
      setPending(false);
      if (r.ok || r.settled) { settle(r); return; }
      const student = r.student;
      if (student) setNames((old) => ({ ...old, [student.position]: student.offer ?? old[student.position] ?? students.find((s) => s.position === student.position)?.name ?? "" }));
      setRefused(r);
    });
  };
  const holders = guardians.filter((g) => g.holder !== null && !g.added);
  const offer = refused?.offer;
  const state = (added: boolean) => (made ? { trail: added ? <StatusBadge tone="done">Added</StatusBadge> : <StatusBadge tone="due">Not added yet</StatusBadge> } : {});
  return (
    <>
      <Card title={made ? "So far" : "What they sent"} titleId="sent-h">
        <div className="stack stack-wide">
          {!made && <TextInput id="family-name" label="Family name" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />}
          <h3>Students</h3>
          <List>{students.map((s) => <ListRow key={s.position} title={s.name} {...state(s.added)}
            detail={!s.added && names[s.position] !== undefined ? <TextInput id={`student-${s.position}`} label={`Add ${s.name} as`} maxLength={100} value={names[s.position]} onChange={(e) => setNames({ ...names, [s.position]: e.target.value })} /> : undefined} />)}</List>
          <h3>Guardians</h3>
          <List>{guardians.map((g) => <ListRow key={g.email} title={g.name} meta={g.email}
            trail={<>{made ? state(g.added).trail : <StatusBadge tone={g.confirmed ? "done" : "due"}>{g.confirmed ? "Email confirmed" : "Email not confirmed"}</StatusBadge>}</>} />)}</List>
        </div>
      </Card>
      {holders.length > 0 && (
        <Card title="Already in the portal" titleId="holders-h">
          <div className="stack">{holders.map((g) => (
            <Checkbox key={g.email} id={`same-${g.holder!.id}`} label={`Let ${g.holder!.name} see this family too`} hint={`${g.email}. ${g.holder!.says}`}
              checked={ticks[g.holder!.id] ?? false} onChange={(e) => setTicks({ ...ticks, [g.holder!.id]: e.target.checked })} />))}</div>
        </Card>
      )}
      <div className="stack">
        {blocked ? <Notice tone="warning" live="none">{blocked.says}</Notice> : waits ? <Notice tone="info" live="none">{waits}</Notice> : says && <Notice tone="info" live="none">{says}</Notice>}
        {blocked?.people.map((p) => <p key={p.href}><LinkButton variant="tonal" href={p.href}>Open {p.name}</LinkButton></p>)}
        <ActionOutcome state={refused} ref={outcome} />
        {offer && <p><Button variant="tonal" onClick={() => { setName(offer); setRefused(null); }}>Use “{offer}”</Button></p>}
        <div className="row-actions">
          {!blocked && <Button size="lg" busy={pending} onClick={press}>{pending ? "Adding…" : made ? "Add the students and guardians" : "Add this family"}</Button>}
          {!made && <ConfirmDialog label="Decline this request" cancelLabel="Keep it waiting" busyLabel="Declining…" size="lg" consequence={declineSays} answerHere={false}
            reason={{ label: "Note (optional)", hint: "Only staff see this note.", maxLength: 500 }}
            act={async (note: string) => {
              const r = await decline(note);
              if (r.ok || r.settled) settle(r);
              return r;
            }} />}
        </div>
      </div>
    </>
  );
}

/** Close this request: for a family already here, or one staff finish by hand. Nobody is emailed. */
export function CloseRequest({ act }: { act: () => Promise<Done> }) {
  const sayOnPage = usePageAnswer();
  const [pending, setPending] = useState(false);
  const [refused, setRefused] = useState<Done | null>(null);
  const press = () => {
    if (pending) return;
    setPending(true);
    startTransition(async () => {
      const r = await safely(act, EMPTY_ANSWER as Done);
      setPending(false);
      if (r.ok || r.settled) { setRefused(null); sayOnPage?.(r); } else setRefused(r);
    });
  };
  return <><ActionOutcome state={refused} /><p><Button variant="outlined" busy={pending} onClick={press}>{pending ? "Closing…" : "Close this request"}</Button></p></>;
}
