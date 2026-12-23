"use client";
import { useState } from "react";

/** A value staff copy (into Microsoft or Google, or a link to share): shown read-only with a Copy button, or `button`, its own words. */
export function CopyField({ label, value, button = "Copy" }: { label: string; value: string; button?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { setCopied(false); }
  };
  return (
    <div className="field copy-field">
      <span>{label}</span>
      <div className="copy-row">
        <input readOnly value={value} aria-label={label} onFocus={(e) => e.currentTarget.select()} />
        <button type="button" className="btn btn-outlined" onClick={copy}>{copied ? "Copied" : button}</button>
      </div>
      <span aria-live="polite" className="visually-hidden">{copied ? `${label} copied` : ""}</span>
    </div>
  );
}
