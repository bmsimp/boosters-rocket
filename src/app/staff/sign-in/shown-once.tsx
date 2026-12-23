"use client";
import { useState } from "react";
import { ActionOutcome, Button, Checkbox, Notice } from "@/app/components/ui";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";

/**
 * What staff portal sign-in shows this once and never again: a new authenticator app's QR code and key, and the backup
 * codes. Drawn the same from a set-up link and on Your account.
 */
export type AppToScan = { key: string; qr: { size: number; path: string } };

export function AppScan({ app }: { app: AppToScan }) {
  return (
    <>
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
    </>
  );
}

/** The ten backup codes. The way on asks for the tick that they are saved, in words when it is missing. */
export function CodesToKeep({ codes, done, onSaved }: { codes: string[]; done: string; onSaved: () => void }) {
  const [saved, setSaved] = useState(false);
  const [missing, setMissing] = useState(false);
  return (
    <div className="stack">
      <p>{COPY.codesKeep}</p>
      <ul className="backup-codes" aria-label={COPY.codesTitle}>{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ul>
      <CopyButton text={codes.join("\n")} label={COPY.copyCodes} />
      <Checkbox id="staff-codes-saved" label={COPY.codesSaved} checked={saved} onChange={(e) => { setSaved(e.target.checked); setMissing(false); }} />
      <ActionOutcome state={missing ? { ok: false, errors: [COPY.codesSavedFirst] } : null} />
      <Button size="lg" onClick={() => (saved ? onSaved() : setMissing(true))}>{done}</Button>
    </div>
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
