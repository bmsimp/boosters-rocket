"use client";
import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome } from "@/app/components/notice";
import { Button, Drawer, ListRow, TextInput } from "@/app/components/ui";
import { sayAbsenceAction, saveAbsenceReasonAction, undoAbsenceAction } from "../actions";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };

/**
 * One of the family's own students on Who can't make it (docs/superpowers/specs/2026-12-22-cant-make-it-design.md,
 * section 2). One press says it, one takes it back; the row then says where things stand, and takes the focus, since the
 * button pressed is gone. Given only what it shows, with the ids its actions look up again within the session's family.
 */
export function StudentRow({ eventId, studentId, name, out, reason, emailing, dayMoved, open }: {
  eventId: string; studentId: string; name: string; out: boolean; reason: string | null;
  /** The person being emailed about it, or null. */
  emailing: string | null;
  dayMoved: boolean; open: boolean;
}) {
  const words = useRef<HTMLSpanElement>(null);
  const [pressed, setPressed] = useState(false);
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => (out ? undoAbsenceAction : sayAbsenceAction)(eventId, studentId), failed);
    if (r.ok) setPressed(true);
    return r;
  }, null);
  useEffect(() => { if (pressed) words.current?.focus(); }, [pressed, out]);
  const press = () => { if (!pending) startTransition(() => run()); };
  const meta = out
    ? [`The club knows ${name} can't make it.`, emailing && `We're emailing ${emailing}.`, reason && `Reason: ${reason}`].filter(Boolean).join(" ")
    : dayMoved ? `Expected. The day changed. If ${name} can't make the new one, please tell us again.` : "Expected";
  const problem = state && !state.ok ? <ActionOutcome state={state} /> : null;
  const say = open && !out ? <Button variant="tonal" size="sm" busy={pending} onClick={press}>{pending ? "Telling the club…" : `${name} can't make it`}</Button> : undefined;
  return (
    <ListRow className="absence-row" title={name} meta={<span ref={words} tabIndex={-1}>{meta}</span>} status={out ? { tone: "done" } : undefined}
      action={dayMoved ? undefined : say}
      detail={open && (out || dayMoved || problem) ? <>
        {problem}
        {out ? (
          <div className="row-actions">
            <Button variant="outlined" size="sm" busy={pending} onClick={press}>{pending ? "Telling the club…" : `${name} can make it after all`}</Button>
            <ReasonDrawer eventId={eventId} studentId={studentId} name={name} reason={reason} />
          </div>
        ) : dayMoved ? say : null}
      </> : undefined} />
  );
}

/** A few words of why, for staff who see who's out: optional, and emptying the field takes them away. */
function ReasonDrawer({ eventId, studentId, name, reason }: { eventId: string; studentId: string; name: string; reason: string | null }) {
  const [typed, setTyped] = useState(reason ?? "");
  const [state, run, pending] = useActionState(async () => safely(() => saveAbsenceReasonAction(eventId, studentId, typed), failed), null);
  const form = `reason-${studentId}`;
  return (
    <Drawer param="reason" value={studentId} variant="text" size="sm" title={`Why ${name} can't make it`}
      label={<>{reason === null ? "Add a reason" : "Change the reason"}<span className="visually-hidden"> for {name}</span></>}
      footer={<Button type="submit" form={form} busy={pending}>{pending ? "Saving…" : "Save this reason"}</Button>}>
      <form id={form} className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
        <TextInput id={`${form}-words`} label="Reason (optional)" hint="Staff who see who's out can read it. Please leave out health details." maxLength={200} autoComplete="off"
          value={typed} onChange={(e) => setTyped(e.target.value)} />
        {state && <ActionOutcome state={state} />}
      </form>
    </Drawer>
  );
}
