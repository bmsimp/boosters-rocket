"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, Checkbox, ConfirmDialog, Drawer, LinkButton, Select, TextInput, type Confirmed } from "@/app/components/ui";
import type { TripChoice } from "@/lib/student-health/sheets";
import { makeSheetAction } from "./actions";

const OTHER = "other";
const dayWords = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/**
 * A trip and its students: a calendar event fills in the students of its groups, and each can be ticked or cleared. The
 * search only narrows what is drawn: a student ticked stays ticked. Print this sheet records it and opens it, printing.
 */
export function SheetDrawer({ trips, students, days }: { trips: TripChoice[]; students: { id: string; name: string }[]; days: { min: string; max: string } }) {
  const router = useRouter();
  const [trip, setTrip] = useState(trips.length ? "" : OTHER);
  const [find, setFind] = useState("");
  const shown = students.filter((s) => s.name.toLowerCase().includes(find.trim().toLowerCase()));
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
      if (r.ok) router.push(`/staff/student-health/sheets/${r.id}?print=1`); else setErrors(r.errors);
    });
  };
  return (
    <Drawer param="sheet" label="Print a trip sheet" variant="filled" size="lg" footer={<>
      <Button type="submit" form="trip-sheet" size="lg" busy={pending}>{pending ? "Making the sheet…" : "Print this sheet"}</Button>
      <LinkButton variant="text" size="lg" href="/staff/student-health">Cancel</LinkButton>
    </>}>
    <form id="trip-sheet" className="stack" onSubmit={(e) => { e.preventDefault(); send(); }}>
      {trips.length > 0 && (
        <Select id="sheet-trip" label="Trip" value={trip} onChange={(e) => choose(e.target.value)}>
          <option value="">Choose the trip</option>
          {trips.map((t) => <option key={t.id} value={t.id}>{t.title}, {dayWords(t.on)}</option>)}
          <option value={OTHER}>A trip that isn&apos;t on the calendar</option>
        </Select>
      )}
      {trip === OTHER && <>
        <TextInput id="sheet-name" label="The trip's name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        <TextInput id="sheet-day" type="date" label="Day of the trip" min={days.min} max={days.max} value={day} onChange={(e) => setDay(e.target.value)} />
      </>}
      <TextInput id="sheet-find" type="search" label="Find a student" autoComplete="off" value={find} onChange={(e) => setFind(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} />
      <div className="row-actions">
        <span role="status">{ticked.size} of {students.length} ticked</span>
        {ticked.size < students.length
          ? <Button variant="text" onClick={() => setTicked(new Set(students.map((s) => s.id)))}>Tick every student</Button>
          : <Button variant="text" onClick={() => setTicked(new Set())}>Clear every student</Button>}
      </div>
      <fieldset className="checks">
        <legend>Students on this sheet</legend>
        {shown.length === 0 && <p>No student has that name.</p>}
        {shown.map((s) => <Checkbox key={s.id} id={`sheet-${s.id}`} label={s.name} checked={ticked.has(s.id)} onChange={(e) => tick(s.id, e.target.checked)} />)}
      </fieldset>
      <p className="hint">Everyone who holds this sheet can read every student on it. Print one for each chaperone&apos;s group.</p>
      {errors && <ActionOutcome state={{ ok: false, errors }} />}
    </form>
    </Drawer>
  );
}

/** The row goes once it is marked, so the answer is the page's. */
export function DestroyedButton({ trip, act }: { trip: string; act: () => Promise<Confirmed> }) {
  const say = usePageAnswer();
  return <ConfirmDialog label="Mark this sheet destroyed" context={trip} variant="tonal" size="sm" cancelLabel="Not yet" busyLabel="Marking it…" answerHere={false}
    consequence="Only press this once every copy is destroyed." act={async () => { const r = await act(); if (r.ok) say?.(r); return r; }} />;
}

/** Prints the page. One just made (`?print=1`) prints as it opens, once: the address then loses it, so a reload doesn't. */
export function PrintButton() {
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || new URLSearchParams(window.location.search).get("print") !== "1") return;
    asked.current = true;
    window.history.replaceState(null, "", window.location.pathname);
    void document.fonts.ready.then(() => window.print());
  }, []);
  return <Button size="lg" onClick={() => window.print()}>Print this sheet</Button>;
}
