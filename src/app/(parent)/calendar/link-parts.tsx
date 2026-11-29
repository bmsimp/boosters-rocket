"use client";
import { startTransition, useEffect, useId, useRef, useState } from "react";
import { ActionOutcome, Button, ConfirmDialog, LinkButton, Notice } from "../../components/ui";
import { ACTION_FAILED, safely } from "../../components/action-error";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
/** The guardian's own link and each service's address for it. */
export type ShownLink = { address: string; google: string; apple: string; outlook: string };

const KEEP_IT = "Anyone with this link can see your family's calendar, so keep it to yourselves.";

/** The guardian's link, shown to copy into a calendar the buttons don't cover, with Copy the link saying in words whether it did. */
function CopyLink({ address }: { address: string }) {
  const id = useId();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async () => {
    try { await navigator.clipboard.writeText(address); setState("copied"); } catch { setState("failed"); }
  };
  return (
    <div className="stack">
      <div className="field">
        <label className="field-label" htmlFor={id}>Or copy your link into another calendar</label>
        <input id={id} type="text" readOnly value={address} onFocus={(e) => e.currentTarget.select()} />
      </div>
      <div><Button variant="outlined" onClick={() => void copy()}>Copy the link</Button></div>
      <div aria-live="polite">
        {state === "copied" && <Notice tone="done" live="none">Copied. Paste it where your calendar asks for a link.</Notice>}
        {state === "failed" && <Notice tone="problem" live="none">That didn&apos;t copy. Select the link and copy it yourself.</Notice>}
      </div>
    </div>
  );
}

/**
 * The Drawer's body. It stays in place while the page is drawn again after a press (the link made, replaced or turned
 * off), so the press's answer is kept at its top and takes the focus, whatever the body now shows.
 */
export function FeedBody({ link, make, remove }: { link: ShownLink | null; make: () => Promise<Done>; remove: () => Promise<Done> }) {
  const [answer, setAnswer] = useState<Done | null>(null);
  const [pending, setPending] = useState(false);
  const answerRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (answer) answerRef.current?.focus(); }, [answer]);
  /** A press, its answer kept here; a ConfirmDialog is given the answer back to close on. */
  const kept = (act: () => Promise<Done>) => async (): Promise<Done> => {
    const r = await safely(act, { ok: false as const, errors: [ACTION_FAILED] });
    setAnswer(r);
    return r;
  };
  const first = () => {
    if (pending) return;
    setPending(true);
    startTransition(async () => { await kept(make)(); setPending(false); });
  };
  return (
    <div className="stack">
      <ActionOutcome state={answer} ref={answerRef} />
      {link === null ? (
        <>
          <div><Button size="lg" busy={pending} onClick={first}>{pending ? "Making your link…" : "Make my calendar link"}</Button></div>
          <Notice tone="info" live="none">{KEEP_IT}</Notice>
        </>
      ) : (
        <>
          <div className="stack">
            <LinkButton plain href={link.google} size="lg" target="_blank" rel="noreferrer">Add to Google Calendar</LinkButton>
            <LinkButton plain href={link.apple} size="lg" variant="tonal">Add to Apple Calendar</LinkButton>
            <LinkButton plain href={link.outlook} size="lg" variant="tonal" target="_blank" rel="noreferrer">Add to Outlook</LinkButton>
          </div>
          <CopyLink address={link.address} />
          <Notice tone="info" live="none">{KEEP_IT}</Notice>
          <div className="row-actions">
            <ConfirmDialog label="Make a new link" variant="outlined" cancelLabel="Keep my link" busyLabel="Making your link…" answerHere={false}
              consequence="Your old link stops working. Calendars using it stop updating until you add the new one." act={kept(make)} />
            <ConfirmDialog label="Turn off this link" cancelLabel="Keep my link" busyLabel="Turning it off…" answerHere={false}
              consequence="Your link stops working. Calendars using it stop updating." act={kept(remove)} />
          </div>
        </>
      )}
    </div>
  );
}
