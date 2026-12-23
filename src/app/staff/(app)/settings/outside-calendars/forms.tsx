"use client";
import { useEffect, useId, useRef, useState, useTransition, type FormEvent, type MouseEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, ConfirmDialog, Drawer, TextInput } from "@/app/components/ui";
import { NAME_MAX } from "@/plugins/outside-calendars/limits";

// The Outside calendars pages' Drawers and presses (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, section
// 4). Each is given only what it shows, and the bound action, which carries the id. A saved address is never sent here.
type Done = { ok: true; message: string; calendarId?: string; next?: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };
const ADDRESS_HINT = "On a school's website, look for iCal or Subscribe. In Google Calendar, copy the public address in iCal format.";

/**
 * Add a calendar and Change this calendar: a name and an address, read at once by the press. What was typed stays after
 * a refusal. A new calendar opens its page; a change says what it did here, and its address field is empty again.
 * Nothing closes it while the address is read, since the save would go through all the same.
 */
export function CalendarDrawer({ change, save }: { change?: { name: string; host: string; shown: boolean }; save: (f: { name: string; address: string; was?: string }) => Promise<Done> }) {
  const router = useRouter(), form = useId(), param = change ? "change" : "add";
  const [name, setName] = useState(change?.name ?? "");
  const [was, setWas] = useState(change?.name);
  const [address, setAddress] = useState("");
  const [answer, setAnswer] = useState<Done | null>(null);
  const [pending, start] = useTransition();
  const said = useRef<HTMLDivElement>(null);
  useEffect(() => { if (answer) said.current?.focus(); }, [answer]);
  // Opened again, it starts as new: without the last answer, or what was typed and cancelled.
  const open = useSearchParams()?.get(param) === "calendar";
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) { setWasOpen(open); if (open) { setAnswer(null); setName(change?.name ?? ""); setWas(change?.name); setAddress(""); } }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    start(async () => {
      const r = await safely(() => save({ name, address, ...(was === undefined ? {} : { was }) }), failed);
      // A new calendar's page says it was added.
      if (r.ok && r.calendarId) { router.replace(`/staff/settings/outside-calendars/${r.calendarId}?was=added`); return; }
      setAnswer(r);
      if (r.ok) setAddress("");
    });
  };
  // As the sheet's own Close does it, so Back, the address and the focus end up the same.
  const close = (e: MouseEvent<HTMLButtonElement>) => e.currentTarget.closest("dialog")?.querySelector<HTMLElement>(".sheet-close")?.click();
  const reads = !change || address.trim() !== "";
  return (
    <Drawer param={param} value="calendar" label={change ? "Change this calendar" : "Add a calendar"} variant={change ? "outlined" : "filled"} busy={pending}
      description={change ? undefined : "You see its events before any family does."}
      footer={<>
        <Button variant="text" onClick={close}>{answer?.ok ? "Close" : "Cancel"}</Button>
        <Button type="submit" form={form} busy={pending}>{pending ? (reads ? "Finding its events…" : "Saving…") : reads ? "Find its events" : "Save the name"}</Button>
      </>}>
      <form id={form} className="stack" onSubmit={submit}>
        {answer && <ActionOutcome state={answer} ref={said} />}
        <TextInput id={`${param}-name`} label="Name families will see" maxLength={NAME_MAX} readOnly={pending} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        <TextInput id={`${param}-address`} label={change ? "New address of the calendar" : "Address of the calendar"} inputMode="url" readOnly={pending}
          hint={change ? `It's read from ${change.host} now. Leave this empty to keep that address.` : ADDRESS_HINT}
          value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} />
        {change?.shown && address.trim() !== "" && <p>Families see the new events as soon as they&apos;re found.</p>}
      </form>
    </Drawer>
  );
}

/** One press whose answer is the page's, since the page reads itself again: Show to families, Read it again, Leave out. */
export function Press({ label, busy, context, variant, size, act }: { label: string; busy: string; /** The row's name, for a screen reader. */ context?: string; variant: "filled" | "tonal" | "outlined"; size?: "sm" | "lg"; act: () => Promise<Done> }) {
  const say = usePageAnswer();
  const [pending, start] = useTransition();
  return (
    <Button variant={variant} size={size} busy={pending} onClick={() => { if (!pending) start(async () => { say?.(await safely(() => act(), failed)); }); }}>
      {pending ? busy : label}{context && <span className="visually-hidden">: {context}</span>}
    </Button>
  );
}

/** Stop showing: it can be shown again, so it isn't a danger. */
export function StopShowing({ name, act }: { name: string; act: () => Promise<Done> }) {
  const say = usePageAnswer();
  return <ConfirmDialog label="Stop showing this calendar" title={`Stop showing ${name}?`} consequence="Its events leave every family's calendar now. You can show it again later." cancelLabel="Keep showing it"
    busyLabel="Stopping…" variant="outlined" answerHere={false} act={async () => { const r = await act(); if (r.ok) say?.(r); return r; }} />;
}

/** Remove: its page goes with it, so the press leads to the list, which says so. */
export function RemoveCalendar({ name, act }: { name: string; act: () => Promise<Done> }) {
  const router = useRouter();
  return <ConfirmDialog label="Remove this calendar" title={`Remove ${name}?`} consequence="You'd need its address to add it again." cancelLabel="Keep this calendar"
    busyLabel="Removing…" answerHere={false} act={async () => { const r = await act(); if (r.ok) router.replace("/staff/settings/outside-calendars?was=removed"); return r; }} />;
}

/** Turn off outside calendars: this page is gone once it is off, so a whole load of Integrations says so. */
export function TurnOffCalendars({ shown, act }: { shown: number; act: () => Promise<Done> }) {
  return (
    <ConfirmDialog label="Turn off outside calendars" title="Turn off outside calendars?" cancelLabel="Keep them on" busyLabel="Turning off…"
      consequence={shown === 0 ? "No family sees an outside calendar now." : `Families stop seeing ${shown === 1 ? "1 calendar" : `${shown} calendars`} now.`}
      act={async () => { const r = await act(); if (r.ok && r.next) window.location.assign(r.next); return r; }}>
      <p>The calendars you added are kept, for when you turn this on again.</p>
    </ConfirmDialog>
  );
}
