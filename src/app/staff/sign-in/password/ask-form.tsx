"use client";
import { useEffect, useRef, useState } from "react";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Notice, TextInput } from "@/app/components/ui";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { askStaffResetAction } from "../actions";

type Result = { ok: true; message: string } | { ok: false; errors: string[] };

/** One field and a button, then the one answer, the same whatever the address. The words about passkeys are for everyone, before and after. */
export function StaffResetAsk() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => { if (result?.ok) answer.current?.focus(); }, [result]);
  const ask = async () => {
    if (busy) return;
    setBusy(true); setResult(null);
    setResult(await safely<Result>(() => askStaffResetAction(email), { ok: false, errors: [COPY.askFailed] }));
    setBusy(false);
  };
  const passkey = <p className="help">{COPY.askPasskey}</p>;
  if (result?.ok) return <><Notice tone="info" ref={answer} tabIndex={-1}>{result.message}</Notice>{passkey}</>;
  return (
    <>
      <p className="lede">{COPY.askLede}</p>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
        <TextInput id="staff-reset-email" label={COPY.email} name="email" type="email" required autoComplete="username" maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)} />
        <ActionOutcome state={result} />
        <Button type="submit" size="lg" busy={busy}>{busy ? COPY.asking : COPY.askButton}</Button>
      </form>
      {passkey}
    </>
  );
}
