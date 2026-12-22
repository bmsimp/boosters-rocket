"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { HealthFacts } from "@/app/components/health-facts";
import { ActionOutcome, Button, CalendarDate, Card, Checkbox, ConfirmDialog, Notice, PageHeader, TextArea, TextInput } from "@/app/components/ui";
import type { HealthAnswer, MyHealth, MySaved } from "@/lib/student-health/my-health";
import { CONTACT_NAME_MAX, CONTACT_PHONE_MAX, CONTACTS_MAX, HEALTH_TEXT_MAX, NO_CONTACT, NO_DETAILS, type HealthContact, type HealthDetails } from "@/lib/student-health/rules";
import { confirmHealthAction, deleteHealthAction, saveHealthAction } from "./actions";

const failed: HealthAnswer = { ok: false, errors: [ACTION_FAILED] };
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * A student's health details: what is saved, or the form to write them. Nothing typed is lost by a refusal: the form
 * keeps its words until they are saved, and shows what another guardian saved meanwhile above them. Nothing here is
 * offered to the browser to remember (`autoComplete="off"`).
 */
export function HealthEditor({ health }: { health: MyHealth }) {
  const { studentId, call, deletesOn } = health;
  const whose = `${call}'s`;
  const [saved, setSaved] = useState<MySaved | null>(health.saved);
  const [writing, setWriting] = useState(!health.saved?.details);
  const [typed, setTyped] = useState<HealthDetails>(health.saved?.details ?? NO_DETAILS);
  const [theirs, setTheirs] = useState(false);
  const [answer, setAnswer] = useState<{ r: HealthAnswer; n: number } | null>(null);
  const [pending, start] = useTransition();
  const said = useRef<HTMLDivElement>(null);
  useEffect(() => { if (answer) said.current?.focus(); }, [answer]);
  // A press that takes its own button away names where the focus goes, once that is drawn.
  const next = useRef<string | null>(null);
  useEffect(() => { if (next.current) { document.getElementById(next.current)?.focus(); next.current = null; } });
  const wrong = answer && !answer.r.ok ? answer.r.fields ?? {} : {};

  const take = (r: HealthAnswer) => {
    setAnswer((a) => ({ r, n: (a?.n ?? 0) + 1 }));
    if (r.ok) { setSaved(r.saved); setTheirs(false); setWriting(!r.saved); setTyped(r.saved?.details ?? NO_DETAILS); }
    else if (r.current !== undefined) { setSaved(r.current); setTheirs(r.current !== null); }
    return r;
  };
  const press = (act: () => Promise<HealthAnswer>) => { if (!pending) start(async () => { take(await safely(act, failed)); }); };
  const set = (part: Partial<HealthDetails>) => setTyped((t) => ({ ...t, ...part }));
  const setContact = (i: number, part: Partial<HealthContact>) => set({ contacts: typed.contacts.map((c, j) => (j === i ? { ...c, ...part } : c)) });

  const remove = (
    <ConfirmDialog label={`Delete ${whose} health details`} cancelLabel="Keep them" busyLabel="Deleting…" answerHere={false}
      consequence="This deletes them from the portal now. Printed sheets and the club's backups may still hold a copy."
      act={async () => { const r = await deleteHealthAction(studentId); if (r.ok) take(r); return r; }} />
  );
  const head = (
    <>
      <PageHeader title={`${upper(whose)} health details`} back={{ href: "/family", label: "Back to Family" }} />
      {answer && <ActionOutcome key={answer.n} state={answer.r} ref={said} />}
    </>
  );

  if (!writing && saved?.details) {
    return (
      <>
        {head}
        <Card title={<>Last checked <CalendarDate iso={saved.checkedOn} /></>} titleId="saved-h">
          <HealthFacts details={saved.details} />
          <div className="health-presses">
            <Button size="lg" busy={pending} onClick={() => press(() => confirmHealthAction(studentId, saved.version))}>Confirm {whose} details are still right</Button>
            <Button id="health-change" variant="outlined" onClick={() => { next.current = "health-nothing"; setTyped(saved.details ?? NO_DETAILS); setAnswer(null); setTheirs(false); setWriting(true); }}>Change {whose} health details</Button>
            {remove}
          </div>
        </Card>
      </>
    );
  }
  return (
    <>
      {head}
      {saved && !saved.details && <Notice tone="warning" live="none">The portal can&apos;t open what was saved before. Please write it again.</Notice>}
      {theirs && saved?.details && (
        <Card title="What the other guardian saved" titleId="theirs-h"><HealthFacts details={saved.details} /></Card>
      )}
      <form className="stack" autoComplete="off" onSubmit={(e) => { e.preventDefault(); press(() => saveHealthAction(studentId, saved?.version ?? null, typed)); }}>
        <Card title="For trips" titleId="trips-h">
          <p>Write only what a chaperone needs to know. Staff the club has named, chaperones on a trip, and every guardian with a sign-in for your family can see it.</p>
          <div className="stack">
            <Checkbox id="health-nothing" label={`${upper(call)} has no allergies, medicines or anything else to tell`} checked={typed.nothing} onChange={(e) => set({ nothing: e.target.checked })} />
            <TextArea id="health-allergies" error={wrong["health-allergies"]} label="Allergies, and what to do" rows={3} maxLength={HEALTH_TEXT_MAX} autoComplete="off" value={typed.allergies} onChange={(e) => set({ allergies: e.target.value })} />
            <TextArea id="health-medicines" error={wrong["health-medicines"]} label="Medicines they take" rows={3} maxLength={HEALTH_TEXT_MAX} autoComplete="off" value={typed.medicines} onChange={(e) => set({ medicines: e.target.value })} />
            <TextArea id="health-other" error={wrong["health-other"]} label="Anything else a chaperone should know" rows={3} maxLength={HEALTH_TEXT_MAX} autoComplete="off" value={typed.other} onChange={(e) => set({ other: e.target.value })} />
          </div>
        </Card>
        {typed.contacts.map((c, i) => (
          <Card key={i} title={i === 0 ? "Emergency contact" : "Second contact"} titleId={`contact-${i}-h`}>
            <div className="stack">
              <TextInput id={`contact-${i}-name`} error={wrong[`contact-${i}-name`]} label="Name" maxLength={CONTACT_NAME_MAX} autoComplete="off" value={c.name} onChange={(e) => setContact(i, { name: e.target.value })} />
              <TextInput id={`contact-${i}-relation`} error={wrong[`contact-${i}-relation`]} label={`How they know ${call}`} maxLength={CONTACT_NAME_MAX} autoComplete="off" value={c.relation} onChange={(e) => setContact(i, { relation: e.target.value })} />
              <TextInput id={`contact-${i}-phone`} error={wrong[`contact-${i}-phone`]} label="Phone" type="tel" inputMode="tel" maxLength={CONTACT_PHONE_MAX} autoComplete="off" value={c.phone} onChange={(e) => setContact(i, { phone: e.target.value })} />
              {typed.contacts.length < CONTACTS_MAX
                ? <div><Button variant="outlined" id="contact-add" onClick={() => { next.current = "contact-1-name"; set({ contacts: [...typed.contacts, NO_CONTACT] }); }}>Add a second contact</Button></div>
                : i > 0 && <div><Button variant="text" onClick={() => { next.current = "contact-add"; set({ contacts: typed.contacts.slice(0, 1) }); }}>Remove the second contact</Button></div>}
            </div>
          </Card>
        ))}
        <p className="hint">The club deletes these on <CalendarDate iso={deletesOn} />.</p>
        <div className="row-actions">
          <Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : `Save ${whose} health details`}</Button>
          {saved && !saved.details && remove}
          {saved?.details && !theirs && <Button variant="text" onClick={() => { next.current = "health-change"; setAnswer(null); setWriting(false); }}>Cancel</Button>}
        </div>
      </form>
    </>
  );
}
