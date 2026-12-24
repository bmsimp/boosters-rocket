"use client";
import { useActionState, useEffect, useRef } from "react";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, Button, LinkButton, Notice } from "@/app/components/ui";
import { EMAIL_LINK_COPY } from "@/lib/parents/email-link-copy";
import { confirmEmailLinkAction } from "../../password-actions";

type Result = { ok: true; message: string } | { ok: false; errors: string[] };

/**
 * What the page shows under its bar: the question and its one button, or one message that the link can't be used
 * (`usable`, the same for every reason). Given the token, which is in the page's address already, whether the club uses Google or
 * Microsoft for parents (`accounts`), and whether it is at Strict (`strict`): both the same for every link.
 * One component draws both and the answer, so the answer survives the page being drawn again, its link now spent.
 */
export function EmailLinkBody({ token, usable, accounts, strict }: { token: string; usable: boolean; accounts: boolean; strict: boolean }) {
  const [result, action, pending] = useActionState(async (): Promise<Result> =>
    safely(() => confirmEmailLinkAction(token), { ok: false as const, errors: [EMAIL_LINK_COPY.failed] }), null);
  const title = <h1 className="page-title">{EMAIL_LINK_COPY.title}</h1>;
  if (result?.ok) return <>{title}<EmailChanged message={result.message} accounts={accounts} strict={strict} /></>;
  if (!usable) return <>{title}<Notice tone="info">{EMAIL_LINK_COPY.linkNoGood}</Notice></>;
  return (
    <>
      {title}
      <form action={action} className="stack" onSubmit={(e) => { if (pending) e.preventDefault(); }}>
        <p>{EMAIL_LINK_COPY.question}</p>
        <p>{accounts ? (strict ? EMAIL_LINK_COPY.consequenceWithAccountsStrict : EMAIL_LINK_COPY.consequenceWithAccounts) : EMAIL_LINK_COPY.consequence}</p>
        <ActionOutcome state={result} />
        <Button type="submit" size="lg" busy={pending}>{pending ? "Changing…" : EMAIL_LINK_COPY.button}</Button>
      </form>
    </>
  );
}

/**
 * The change is made: the words take the focus the button had, which is gone with its form. Where parents use Google or
 * Microsoft, someone whose only way in was just disconnected reads what to do first, in words true for everyone.
 */
export function EmailChanged({ message, accounts, strict }: { message: string; accounts: boolean; strict: boolean }) {
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => { line.current?.focus(); }, []);
  return (
    <>
      <div className="stack">
        <Notice tone="done" ref={line} tabIndex={-1}>{message}</Notice>
        {accounts && <p>{strict ? EMAIL_LINK_COPY.onlyAccountStrict : EMAIL_LINK_COPY.onlyAccount}</p>}
      </div>
      <p><LinkButton size="lg" href="/sign-in">{EMAIL_LINK_COPY.signIn}</LinkButton></p>
      {accounts && !strict && <p><LinkButton variant="outlined" href="/sign-in/password">{EMAIL_LINK_COPY.choosePassword}</LinkButton></p>}
    </>
  );
}
