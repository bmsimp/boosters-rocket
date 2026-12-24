"use client";
import { useEffect, useRef, useState } from "react";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Field, LinkButton, Notice, TextInput } from "@/app/components/ui";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { resetStaffPasswordAction } from "../../actions";

type Result = { ok: true; message: string } | { ok: false; errors: string[]; unsure?: true };

/** The new password, typed twice; or one message that the link can't be used. One component draws both, so its answer outlives the page being drawn again. */
export function StaffReset({ token, usable }: { token: string; usable: boolean }) {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const line = useRef<HTMLDivElement>(null);
  const over = result !== null && (result.ok || result.unsure === true || result.errors.includes(COPY.resetNoGood));
  useEffect(() => { if (over) line.current?.focus(); }, [over]);
  const save = async () => {
    if (busy) return;
    setBusy(true); setResult(null);
    setResult(await safely<Result>(() => resetStaffPasswordAction(token, password, again), { ok: false, errors: [COPY.resetUnsure], unsure: true }));
    setBusy(false);
  };
  const title = <h1 className="page-title">{COPY.resetTitle}</h1>;
  const signIn = <p><LinkButton size="lg" plain href="/staff/sign-in">{COPY.toSignIn}</LinkButton></p>;
  if (result?.ok) return <>{title}<Notice tone="done" ref={line} tabIndex={-1}>{result.message}</Notice>{signIn}</>;
  if (result?.unsure) return <>{title}<Notice tone="problem" ref={line} tabIndex={-1}>{COPY.resetUnsure}</Notice>{signIn}</>;
  if (over || !usable) {
    return (
      <>
        {title}
        <Notice tone="info" ref={line} tabIndex={-1}>{COPY.resetNoGood}</Notice>
        <p><LinkButton size="lg" plain href="/staff/sign-in/password">{COPY.askAgain}</LinkButton></p>
      </>
    );
  }
  return (
    <>
      {title}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <p className="help" id="staff-reset-rule">{COPY.passwordRule}</p>
        <Field id="staff-reset-password" label={COPY.newPassword}>
          {(aria) => <input {...aria} aria-describedby="staff-reset-rule" name="password" type="password" autoComplete="new-password" required maxLength={1024} value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        <TextInput id="staff-reset-again" label={COPY.passwordAgain} name="again" type="password" autoComplete="new-password" required maxLength={1024} value={again} onChange={(e) => setAgain(e.target.value)} />
        <ActionOutcome state={result} />
        <Button type="submit" size="lg" busy={busy}>{busy ? COPY.saving : COPY.savePassword}</Button>
      </form>
    </>
  );
}
