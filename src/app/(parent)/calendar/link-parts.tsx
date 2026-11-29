"use client";
import { startTransition, useId, useRef, useState } from "react";
import { ActionOutcome, Button } from "../../components/ui";
import { ACTION_FAILED, safely } from "../../components/action-error";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };

/** The guardian's link, shown to copy into a calendar the buttons don't cover, with Copy the link saying in words whether it did. */
export function CopyLink({ address }: { address: string }) {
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
      <p role="status" className="help">{state === "copied" ? "Copied. Paste it where your calendar asks for a link." : state === "failed" ? "That didn't copy. Select the link and copy it yourself." : ""}</p>
    </div>
  );
}

/** One press with no argument (making the first link): busy while it runs, its answer in place and focused. */
export function PressButton({ label, busyLabel, act }: { label: string; busyLabel: string; act: () => Promise<Done> }) {
  const [pending, setPending] = useState(false);
  const [answer, setAnswer] = useState<Done | null>(null);
  const answerRef = useRef<HTMLDivElement>(null);
  const press = () => {
    if (pending) return;
    setPending(true);
    startTransition(async () => {
      const r = await safely(() => act(), { ok: false as const, errors: [ACTION_FAILED] });
      setPending(false);
      setAnswer(r);
      requestAnimationFrame(() => answerRef.current?.focus());
    });
  };
  return (
    <div className="stack">
      <div><Button size="lg" busy={pending} onClick={press}>{pending ? busyLabel : label}</Button></div>
      <ActionOutcome state={answer} ref={answerRef} />
    </div>
  );
}
