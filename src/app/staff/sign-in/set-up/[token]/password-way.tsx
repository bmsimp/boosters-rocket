"use client";
import { useEffect, useRef, useState } from "react";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Checkbox, Field, Notice, TextInput } from "@/app/components/ui";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { chooseStaffPasswordAction, finishStaffPasswordAction } from "../../actions";

type No = { ok: false; errors: string[]; unsure?: true };
type App = { key: string; qr: { size: number; path: string } };
const failed: No = { ok: false, errors: [COPY.setUpFailed] };

/**
 * "Use a password instead", from a staff set-up link: the password, then the authenticator app, whose first code saves
 * everything at once. The page holds the app's key and QR code in this state alone, so a reload starts over.
 * `onDone` is given the backup codes; `onStopped` an answer after which this link's page can go no further.
 */
export function PasswordWay({ token, onDone, onBack, onStopped }: { token: string; onDone: (r: { message: string; codes: string[] }) => void; onBack: () => void; onStopped: (r: No) => void }) {
  const [app, setApp] = useState<App | null>(null);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<No | null>(null);
  // Each step's heading takes the focus the last press had.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [app]);

  const refused = (r: No) => {
    if (r.unsure || r.errors.includes(COPY.linkNoGood)) { onStopped(r); return; }
    if (r.errors.includes(COPY.appGone)) setApp(null);
    setProblem(r);
  };
  const choose = async () => {
    if (busy) return;
    setBusy(true); setProblem(null);
    const r = await safely(() => chooseStaffPasswordAction(token, password, again), failed);
    setBusy(false);
    if (!r.ok) { refused(r); return; }
    setPassword(""); setAgain(""); setCode(""); setApp(r.app);
  };
  const finish = async () => {
    if (busy) return;
    setBusy(true); setProblem(null);
    const r = await safely<Awaited<ReturnType<typeof finishStaffPasswordAction>> | No>(() => finishStaffPasswordAction(token, code), { ok: false as const, errors: [COPY.appUnsure], unsure: true });
    setBusy(false);
    if (r.ok) onDone(r); else refused(r);
  };

  if (!app) {
    return (
      <>
        <h1 className="page-title" ref={heading} tabIndex={-1}>{COPY.passwordTitle}</h1>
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
      <h1 className="page-title" ref={heading} tabIndex={-1}>{COPY.appTitle}</h1>
      <div className="stack">
        <p>{COPY.appScan}</p>
        <svg className="app-qr" viewBox={`0 0 ${app.qr.size} ${app.qr.size}`} role="img" aria-label={COPY.appQrLabel} shapeRendering="crispEdges" xmlns="http://www.w3.org/2000/svg">
          <rect width={app.qr.size} height={app.qr.size} fill="white" />
          <path d={app.qr.path} fill="black" />
        </svg>
        <div>
          <p>{COPY.appKey}</p>
          <code className="app-key">{app.key}</code>
        </div>
        <CopyButton text={app.key.replace(/ /g, "")} label={COPY.copyKey} />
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

/** The ten backup codes, this once. The way on asks for the tick that they are saved, in words when it is missing. */
export function BackupCodes({ codes, onSaved }: { codes: string[]; onSaved: () => void }) {
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<No | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return (
    <>
      <h1 className="page-title" ref={heading} tabIndex={-1}>{COPY.codesTitle}</h1>
      <div className="stack">
        <p>{COPY.codesKeep}</p>
        <ul className="backup-codes" aria-label={COPY.codesTitle}>{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ul>
        <CopyButton text={codes.join("\n")} label={COPY.copyCodes} />
        <Checkbox id="staff-codes-saved" label={COPY.codesSaved} checked={saved} onChange={(e) => { setSaved(e.target.checked); setProblem(null); }} />
        <ActionOutcome state={problem} />
        <Button size="lg" onClick={() => (saved ? onSaved() : setProblem({ ok: false, errors: [COPY.codesSavedFirst] }))}>{COPY.codesDone}</Button>
      </div>
    </>
  );
}

/** A press that copies `text`, and only it, saying in words whether it did. */
function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); } catch { setCopied(false); }
  };
  return (
    <div className="stack">
      <Button variant="outlined" onClick={() => void copy()}>{label}</Button>
      {copied !== null && <Notice tone={copied ? "done" : "problem"}>{copied ? COPY.copied : COPY.copyFailed}</Notice>}
    </div>
  );
}
