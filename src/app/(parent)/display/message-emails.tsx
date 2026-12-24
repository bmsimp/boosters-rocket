"use client";
import { startTransition, useActionState, useState } from "react";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Card, Checkbox } from "@/app/components/ui";
import { MESSAGE_EMAILS_COPY as COPY } from "@/lib/parents/message-emails-copy";
import { saveMessageEmailsAction } from "./message-emails-actions";

type Result = { ok: true; message: string } | { ok: false; errors: string[] };

/**
 * Whether this parent gets club messages by email: one box and Save. Given only what they chose. No form `action`: React
 * resets a form after one, and the box would go back to how the page loaded beside an answer that says otherwise.
 */
export function MessageEmails({ on: saved }: { on: boolean }) {
  const [on, setOn] = useState(saved);
  const [result, run, pending] = useActionState(async (): Promise<Result> =>
    safely(() => saveMessageEmailsAction(on), { ok: false as const, errors: [COPY.failed] }), null);
  return (
    <Card title={COPY.card} titleId="emails-h">
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
        <Checkbox id="message-emails" label={COPY.box} hint={COPY.hint} checked={on} onChange={(e) => setOn(e.target.checked)} />
        <div className="row-actions"><Button type="submit" variant="tonal" busy={pending}>Save</Button></div>
        <ActionOutcome state={result} />
      </form>
    </Card>
  );
}
