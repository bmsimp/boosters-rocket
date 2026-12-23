"use client";
import { usePageAnswer } from "@/app/components/page-answer";
import { ConfirmDialog } from "@/app/components/ui";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };

/** The two presses that stop the link, each asking first. What they did is said under the page's head: turning off takes both buttons away. */
export function LinkPresses({ replace, turnOff }: { replace: () => Promise<Done>; turnOff: () => Promise<Done> }) {
  const sayOnPage = usePageAnswer();
  const said = (act: () => Promise<Done>) => async () => { const r = await act(); if (r.ok) sayOnPage?.(r); return r; };
  return (
    <>
      <ConfirmDialog label="Make a new link" cancelLabel="Keep this link" busyLabel="Making a new link…" variant="outlined" answerHere={false}
        consequence="The old link and any printed QR codes stop working." act={said(replace)} />
      <ConfirmDialog label="Turn off registration" cancelLabel="Keep it on" busyLabel="Turning it off…" answerHere={false}
        consequence="The link stops working. Families who already registered stay in Requests." act={said(turnOff)} />
    </>
  );
}
