"use client";
import { useEffect, useRef, useState } from "react";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Field, TextInput } from "@/app/components/ui";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { AppScan, CodesToKeep, type AppToScan } from "./shown-once";

type No = { ok: false; errors: string[]; unsure?: true };
/** The two presses, of a set-up link's page or of setup's (./set-up-form.tsx). */
export type PasswordActs = {
  choose: (password: string, again: string) => Promise<{ ok: true; app: AppToScan } | No>;
  finish: (code: string) => Promise<{ ok: true; message: string; codes: string[] } | No>;
};
const failed: No = { ok: false, errors: [COPY.setUpFailed] };

/**
 * "Use a password instead", from a staff set-up link or from setup: the password, then the authenticator app, whose first code saves
 * everything at once. The page holds the app's key and QR code in this state alone, so a reload starts over.
 * `onDone` is given the backup codes; `onStopped` an answer after which this page can go no further (`gone`, its words for that).
 */
export function PasswordWay({ acts, gone, heading: H = "h1", onDone, onBack, onStopped }: { acts: PasswordActs; gone: string; heading?: "h1" | "h2"; onDone: (r: { message: string; codes: string[] }) => void; onBack: () => void; onStopped: (r: No) => void }) {
  const [app, setApp] = useState<AppToScan | null>(null);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<No | null>(null);
  // Each step's heading takes the focus the last press had.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [app]);

  const refused = (r: No) => {
    if (r.unsure || r.errors.includes(gone)) { onStopped(r); return; }
    if (r.errors.includes(COPY.appGone)) setApp(null);
    setProblem(r);
  };
  const choose = async () => {
    if (busy) return;
    setBusy(true); setProblem(null);
    const r = await safely(() => acts.choose(password, again), failed);
    setBusy(false);
    if (!r.ok) { refused(r); return; }
    setPassword(""); setAgain(""); setCode(""); setApp(r.app);
  };
  const finish = async () => {
    if (busy) return;
    setBusy(true); setProblem(null);
    const r = await safely<Awaited<ReturnType<PasswordActs["finish"]>>>(() => acts.finish(code), { ok: false as const, errors: [COPY.appUnsure], unsure: true });
    setBusy(false);
    if (r.ok) onDone(r); else refused(r);
  };

  if (!app) {
    return (
      <>
        <H className="page-title" ref={heading} tabIndex={-1}>{COPY.passwordTitle}</H>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void choose(); }}>
          <p className="help" id="staff-password-rule">{COPY.passwordRule}</p>
          <Field id="staff-new-password" label={COPY.password}>
            {(aria) => <input {...aria} aria-describedby="staff-password-rule" name="password" type="password" autoComplete="new-password" required maxLength={1024} value={password} onChange={(e) => setPassword(e.target.value)} />}
          </Field>
          <TextInput id="staff-new-password-again" label={COPY.passwordAgain} name="again" type="password" autoComplete="new-password" required maxLength={1024} value={again} onChange={(e) => setAgain(e.target.value)} />
          <ActionOutcome state={problem} />
          <Button type="submit" size="lg" busy={busy}>{busy ? COPY.checking : COPY.toApp}</Button>
          <Button variant="outlined" onClick={onBack}>{COPY.usePasskey}</Button>
        </form>
      </>
    );
  }
  return (
    <>
      <H className="page-title" ref={heading} tabIndex={-1}>{COPY.appTitle}</H>
      <div className="stack">
        <AppScan app={app} />
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void finish(); }}>
          <p id="staff-app-code-words">{COPY.appCodeLede}</p>
          <Field id="staff-app-code" label={COPY.appCode}>
            {(aria) => <input {...aria} aria-describedby="staff-app-code-words" name="code" type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={20} required value={code} onChange={(e) => setCode(e.target.value)} />}
          </Field>
          <ActionOutcome state={problem} />
          <Button type="submit" size="lg" busy={busy}>{busy ? COPY.checking : COPY.appConfirm}</Button>
        </form>
        <p className="help">{COPY.appKeepOpen}</p>
      </div>
    </>
  );
}

/** The ten backup codes, this once. */
export function BackupCodes({ codes, heading: H = "h1", onSaved }: { codes: string[]; heading?: "h1" | "h2"; onSaved: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return (
    <>
      <H className="page-title" ref={heading} tabIndex={-1}>{COPY.codesTitle}</H>
      <CodesToKeep codes={codes} done={COPY.codesDone} onSaved={onSaved} />
    </>
  );
}
