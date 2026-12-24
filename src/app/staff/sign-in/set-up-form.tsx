"use client";
import { useEffect, useRef, useState } from "react";
import { staffAuthClient } from "@/lib/auth/client";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, Button, LinkButton, Notice } from "@/app/components/ui";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { passkeysWork, readCeremony, toSetUpAction } from "./ceremony";
import { BackupCodes, PasswordWay, type PasswordActs } from "./password-way";

/** `unsure`: the answer was lost, so the sign-in may be set up. */
type Result = { ok: true; message: string } | { ok: false; errors: string[]; unsure?: true };
const no = (error: string): Result => ({ ok: false, errors: [error] });

/** Whose page it is: its presses, and its words. `gone` is the one answer that nothing more can be done here, and `out` the way on from it. */
export type SetUpActs = PasswordActs & { add: (response: unknown) => Promise<Result> };
export type SetUpWords = { title: string; /** Once it is set up, when that ends more than the sign-in's set-up. */ doneTitle?: string; lede: string; unsupported: string; gone: string; out: { href: string; label: string } };

/**
 * Setting up a staff sign-in, from a set-up link (./set-up/[token]) or from setup, letting an Admin back in
 * (src/app/setup/back-in) or for a new club's first Admin (src/app/setup/first-admin-step.tsx): "Add a passkey" with "Use a password instead" under it, or one message that it can't be done
 * (`context` null; otherwise what the passkey's challenge is asked for). One component draws both ways and their answers, the backup codes among them, so an
 * answer outlives the page being drawn again, its link now used.
 */
export function StaffSetUp({ context, acts, words, focusTitle = false, heading: H = "h1", change }: { context: string | null; acts: SetUpActs; words: SetUpWords; /** Drawn by a press: its title takes the focus that press had. */ focusTitle?: boolean;
  /** "h2" on a page that has a title of its own. */ heading?: "h1" | "h2"; /** A way back from the first screen, to correct what was entered before it. */ change?: { label: string; onPress: () => void } }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [way, setWay] = useState<"passkey" | "password">("passkey");
  const [codes, setCodes] = useState<string[] | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (focusTitle) heading.current?.focus(); }, [focusTitle]);
  useEffect(() => {
    /* eslint-disable-next-line react-hooks/set-state-in-effect */
    setUnsupported(!passkeysWork(window as unknown as Parameters<typeof passkeysWork>[0], "create"));
  }, []);
  const title = <H className="page-title" ref={heading} tabIndex={focusTitle ? -1 : undefined}>{result?.ok ? words.doneTitle ?? words.title : words.title}</H>;
  const out = <p><LinkButton size="lg" plain href={words.out.href}>{words.out.label}</LinkButton></p>;
  if (codes) return <BackupCodes codes={codes} heading={H} onSaved={() => setCodes(null)} />;
  if (result?.ok) return <>{title}<Done message={result.message} /></>;
  if (way === "password" && !result) {
    return <PasswordWay acts={acts} gone={words.gone} heading={H} onBack={() => setWay("passkey")} onDone={(r) => { setCodes(r.codes); setResult({ ok: true, message: r.message }); }}
      onStopped={(r) => { setWay("passkey"); setResult(r); }} />;
  }
  if (context === null) return <>{title}<Notice tone="info">{words.gone}</Notice>{out}</>;
  const add = async () => {
    if (busy) return;
    setBusy(true); setResult(null);
    try {
      const act = (response: unknown) => safely<Result>(() => acts.add(response), { ok: false, errors: [COPY.addUnsure], unsure: true });
      const r = readCeremony<Result>(await staffAuthClient.passkey.addPasskey({ context, fetchOptions: toSetUpAction(act) }));
      // A 404 for the options: the link, or setup's session, stopped working since the page was opened.
      setResult(r.kind === "answer" ? r.body : no(r.kind === "cancelled" ? COPY.addCancelled
        : r.status === 404 ? words.gone : r.status === 429 ? COPY.tooManyTries : COPY.addFailed));
    } catch { setResult(no(COPY.addFailed)); }
    setBusy(false);
  };
  // Once signing in may be the way on, it is the page's main button. A link that has stopped working can't add one.
  const gone = result?.ok === false && result.errors.includes(words.gone);
  const signInFirst = gone || (result?.ok === false && result.unsure === true);
  return (
    <>
      {title}
      <p className="lede">{words.lede}</p>
      {unsupported && !signInFirst ? <Notice tone="info" live="none">{words.unsupported}</Notice> : (
        <>
          <ActionOutcome state={result} />
          {gone ? out : signInFirst && <ToSignIn />}
          {!gone && !unsupported && <Button size="lg" variant={signInFirst ? "outlined" : "filled"} busy={busy} onClick={add}>{busy ? COPY.adding : COPY.addPasskey}</Button>}
        </>
      )}
      {!gone && (
        <>
          <p className="help" id="staff-password-way">{COPY.passwordInstead}</p>
          <Button variant={unsupported && !signInFirst ? "filled" : "outlined"} size={unsupported && !signInFirst ? "lg" : "md"} aria-describedby="staff-password-way" onClick={() => { if (!busy) { setResult(null); setWay("password"); } }}>{COPY.usePassword}</Button>
          {change && !signInFirst && <Button variant="text" onClick={() => { if (!busy) change.onPress(); }}>{change.label}</Button>}
        </>
      )}
    </>
  );
}

const ToSignIn = () => <p><LinkButton size="lg" plain href="/staff/sign-in">{COPY.toSignIn}</LinkButton></p>;

/** It is set up: the words take the focus the button had. */
function Done({ message }: { message: string }) {
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => { line.current?.focus(); }, []);
  return (
    <>
      <Notice tone="done" ref={line} tabIndex={-1}>{message}</Notice>
      <ToSignIn />
    </>
  );
}
