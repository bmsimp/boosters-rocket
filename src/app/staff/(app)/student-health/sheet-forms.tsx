"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, Checkbox, ConfirmDialog, Select, TextInput, type Confirmed } from "@/app/components/ui";
import type { TripChoice } from "@/lib/student-health/sheets";
import { makeSheetAction } from "./actions";

const OTHER = "other";
const dayWords = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/** A trip and its students: a calendar event fills in the students of its groups, and each can be ticked or cleared. */
export function SheetForm({ trips, students, today }: { trips: TripChoice[]; students: { id: string; name: string }[]; today: string }) {
  const router = useRouter();
  const [trip, setTrip] = useState(trips.length ? "" : OTHER);
  const [name, setName] = useState(""), [day, setDay] = useState("");
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<string[] | null>(null);
  const [pending, start] = useTransition();
  const choose = (id: string) => { setTrip(id); setTicked(new Set(trips.find((t) => t.id === id)?.studentIds ?? [])); };
  const tick = (id: string, on: boolean) => setTicked((was) => { const next = new Set(was); if (on) next.add(id); else next.delete(id); return next; });
  const send = () => {
    if (pending) return;
    if (trip === "") { setErrors(["Choose the trip."]); return; }
    start(async () => {
      const r = await safely(() => makeSheetAction({ eventId: trip === OTHER ? null : trip, name, day, studentIds: [...ticked] }), { ok: false as const, errors: [ACTION_FAILED] });
      if (r.ok) router.push(`/staff/student-health/sheets/${r.id}`); else setErrors(r.errors);
    });
  };
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); send(); }}>
      {trips.length > 0 && (
        <Select id="sheet-trip" label="Trip" value={trip} onChange={(e) => choose(e.target.value)}>
          <option value="">Choose the trip</option>
          {trips.map((t) => <option key={t.id} value={t.id}>{t.title}, {dayWords(t.on)}</option>)}
          <option value={OTHER}>A trip that isn&apos;t on the calendar</option>
        </Select>
      )}
      {trip === OTHER && <>
        <TextInput id="sheet-name" label="The trip's name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        <TextInput id="sheet-day" type="date" label="Day of the trip" min={today} value={day} onChange={(e) => setDay(e.target.value)} />
      </>}
      <fieldset className="checks">
        <legend>Students on this sheet</legend>
        {students.map((s) => <Checkbox key={s.id} id={`sheet-${s.id}`} label={s.name} checked={ticked.has(s.id)} onChange={(e) => tick(s.id, e.target.checked)} />)}
      </fieldset>
      <p className="hint">Everyone who holds this sheet can read every student on it. Print one for each chaperone&apos;s group.</p>
      {errors && <ActionOutcome state={{ ok: false, errors }} />}
      <div className="row-actions"><Button type="submit" size="lg" busy={pending}>{pending ? "Making the sheet…" : "Print this sheet"}</Button></div>
    </form>
  );
}

/** The row goes once it is marked, so the answer is the page's. */
export function DestroyedButton({ trip, act }: { trip: string; act: () => Promise<Confirmed> }) {
  const say = usePageAnswer();
  return <ConfirmDialog label="Mark this sheet destroyed" context={trip} variant="tonal" size="sm" cancelLabel="Not yet" busyLabel="Marking it…" answerHere={false}
    consequence="Only press this once every copy is destroyed." act={async () => { const r = await act(); if (r.ok) say?.(r); return r; }} />;
}

export function PrintButton() {
  return <Button size="lg" onClick={() => window.print()}>Print</Button>;
}
