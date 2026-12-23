"use client";
import { useEffect, useRef, useState } from "react";
import { staffAuthClient } from "@/lib/auth/client";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, Button, LinkButton, Notice } from "@/app/components/ui";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { addStaffPasskeyAction } from "../../actions";
import { passkeysWork, readCeremony, toSetUpAction } from "../../ceremony";
import { BackupCodes, PasswordWay } from "./password-way";

/** `unsure`: the answer was lost, so the sign-in may be set up. */
type Result = { ok: true; message: string } | { ok: false; errors: string[]; unsure?: true };
const no = (error: string): Result => ({ ok: false, errors: [error] });

/**
 * What the page shows under its bar: "Add a passkey" with "Use a password instead" under it, or one message that the
 * link can't be used (`link` null). One component draws both ways and their answers, the backup codes among them, so an
 * answer outlives the page being drawn again, its link now used.
 */
export function StaffSetUp({ token, link }: { token: string; link: string | null }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [way, setWay] = useState<"passkey" | "password">("passkey");
  const [codes, setCodes] = useState<string[] | null>(null);
  useEffect(() => {
    /* eslint-disable-next-line react-hooks/set-state-in-effect */
    setUnsupported(!passkeysWork(window as unknown as Parameters<typeof passkeysWork>[0], "create"));
  }, []);
  const title = <h1 className="page-title">{COPY.setUpTitle}</h1>;
  if (codes) return <BackupCodes codes={codes} onSaved={() => setCodes(null)} />;
  if (result?.ok) return <>{title}<Done message={result.message} /></>;
  if (way === "password" && !result) {
    return <PasswordWay token={token} onBack={() => setWay("passkey")} onDone={(r) => { setCodes(r.codes); setResult({ ok: true, message: r.message }); }}
      onStopped={(r) => { setWay("passkey"); setResult(r); }} />;
  }
  if (link === null) return <>{title}<Notice tone="info">{COPY.linkNoGood}</Notice><ToSignIn /></>;
  const add = async () => {
    if (busy) return;
    setBusy(true); setResult(null);
    try {
      const act = (response: unknown) => safely<Result>(() => addStaffPasskeyAction(token, response), { ok: false, errors: [COPY.addUnsure], unsure: true });
      const r = readCeremony<Result>(await staffAuthClient.passkey.addPasskey({ context: link, fetchOptions: toSetUpAction(act) }));
      // A 404 for the options: the link stopped working since the page was opened.
      setResult(r.kind === "answer" ? r.body : no(r.kind === "cancelled" ? COPY.addCancelled
        : r.status === 404 ? COPY.linkNoGood : r.status === 429 ? COPY.tooManyTries : COPY.addFailed));
    } catch { setResult(no(COPY.addFailed)); }
    setBusy(false);
  };
  // Once signing in may be the way on, it is the page's main button. A link that has stopped working can't add one.
  const gone = result?.ok === false && result.errors.includes(COPY.linkNoGood);
  const signInFirst = gone || (result?.ok === false && result.unsure === true);
  return (
    <>
      {title}
      <p className="lede">{COPY.setUpLede}</p>
      {unsupported && !signInFirst ? <Notice tone="info" live="none">{COPY.addUnsupported}</Notice> : (
        <>
          <ActionOutcome state={result} />
          {signInFirst && <ToSignIn />}
          {!gone && !unsupported && <Button size="lg" variant={signInFirst ? "outlined" : "filled"} busy={busy} onClick={add}>{busy ? COPY.adding : COPY.addPasskey}</Button>}
        </>
      )}
      {!gone && (
        <>
          <p className="help" id="staff-password-way">{COPY.passwordInstead}</p>
          <Button variant={unsupported && !signInFirst ? "filled" : "outlined"} size={unsupported && !signInFirst ? "lg" : "md"} aria-describedby="staff-password-way" onClick={() => { if (!busy) { setResult(null); setWay("password"); } }}>{COPY.usePassword}</Button>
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
