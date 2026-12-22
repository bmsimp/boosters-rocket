"use client";
import { startTransition, useEffect, useRef, useState, type ReactNode } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, ConfirmDialog } from "@/app/components/ui";

type Done = { ok: true; message: string; status?: "attention" } | { ok: false; errors: string[]; settled?: true };

/**
 * What an add does (`says`, the page's words), then the two answers to a request: the add (left out, `add` null, when the page says it can't be done) and the decline.
 * Once one has gone through, or someone else's has, the page is drawn again as answered, without these buttons, and
 * says so under its head.
 */
export function AnswerRequest({ says, add, decline, declineSays }: { says: ReactNode; add: { label: string; act: () => Promise<Done> } | null; decline: (note: string) => Promise<Done>; declineSays: string }) {
  const sayOnPage = usePageAnswer();
  const [pending, setPending] = useState(false);
  const [refused, setRefused] = useState<Done | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (refused) ref.current?.focus(); }, [refused]);
  const press = () => {
    if (pending || !add) return;
    setPending(true);
    startTransition(async () => {
      const r = await safely(add.act, { ok: false, errors: [ACTION_FAILED] } as Done);
      setPending(false);
      if (r.ok || r.settled) { setRefused(null); sayOnPage?.(r); } else setRefused(r);
    });
  };
  return (
    <div className="stack">
      {says}
      <ActionOutcome state={refused} ref={ref} />
      <div className="row-actions">
        {add && <Button size="lg" busy={pending} onClick={press}>{pending ? "Adding…" : add.label}</Button>}
        <ConfirmDialog label="Decline this request" cancelLabel="Keep it waiting" busyLabel="Declining…" size="lg" consequence={declineSays} answerHere={false}
          reason={{ label: "Note (optional)", hint: "Only staff see this note.", maxLength: 500 }}
          act={async (note: string) => {
            const r = await decline(note);
            if (r.ok || r.settled) { setRefused(null); sayOnPage?.(r); }
            return r;
          }} />
      </div>
    </div>
  );
}
