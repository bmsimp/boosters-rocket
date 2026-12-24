"use client";
import { useActionState, useEffect, useRef } from "react";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, Button, LinkButton, Notice } from "@/app/components/ui";
import { MESSAGE_EMAILS_COPY as COPY } from "@/lib/parents/message-emails-copy";
import { stopMessageEmailsAction } from "../../password-actions";

type Result = { ok: true; message: string } | { ok: false; errors: string[] };

/** One sentence and the one button, or that the link can't be used (`usable`). Given only the token, which is in the page's address already. */
export function StopEmailsBody({ token, usable }: { token: string; usable: boolean }) {
  const [result, action, pending] = useActionState(async (): Promise<Result> =>
    safely(() => stopMessageEmailsAction(token), { ok: false as const, errors: [COPY.failed] }), null);
  const title = <h1 className="page-title">{COPY.title}</h1>;
  if (result?.ok) return <>{title}<Stopped message={result.message} /></>;
  if (!usable) return <>{title}<Notice tone="info">{COPY.linkNoGood}</Notice><p><LinkButton size="lg" href="/display">{COPY.openDisplay}</LinkButton></p></>;
  return (
    <>
      {title}
      <form action={action} className="stack" onSubmit={(e) => { if (pending) e.preventDefault(); }}>
        <p>{COPY.question}</p>
        <ActionOutcome state={result} />
        <Button type="submit" size="lg" busy={pending}>{COPY.stop}</Button>
      </form>
    </>
  );
}

/** The emails are off: the words take the focus the button had, which is gone with its form. */
function Stopped({ message }: { message: string }) {
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => { line.current?.focus(); }, []);
  return <Notice tone="done" ref={line} tabIndex={-1}>{message}</Notice>;
}
