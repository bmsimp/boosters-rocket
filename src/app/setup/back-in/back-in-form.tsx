"use client";
import { useState } from "react";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, BackButton, Button, TextInput } from "@/app/components/ui";
import { StaffSetUp } from "@/app/staff/sign-in/set-up-form";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { addBackInPasskeyAction, chooseBackInPasswordAction, finishBackInPasswordAction, startBackInAction } from "./actions";

type No = { ok: false; errors: string[] };
const WORDS = { title: COPY.backInSetUpTitle, lede: COPY.backInSetUpLede, unsupported: COPY.backInUnsupported, gone: COPY.backInGone, out: { href: "/setup", label: COPY.backToSetup } };

/** The Admin's email, then their new passkey, or password and authenticator app, all on this page. */
export function BackIn() {
  const [email, setEmail] = useState("");
  const [context, setContext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<No | null>(null);
  if (context !== null) {
    return <StaffSetUp context={context} words={WORDS} focusTitle acts={{
      add: (response) => addBackInPasskeyAction(context, response),
      choose: (password, again) => chooseBackInPasswordAction(context, password, again),
      finish: (code) => finishBackInPasswordAction(context, code),
    }} />;
  }
  const start = async () => {
    if (busy) return;
    setBusy(true); setProblem(null);
    const r = await safely<{ ok: true; context: string } | No>(() => startBackInAction(email), { ok: false, errors: [COPY.askFailed] });
    setBusy(false);
    if (r.ok) setContext(r.context); else setProblem(r);
  };
  return (
    <>
      <BackButton plain href="/setup" label={COPY.backToSetup} />
      <h1 className="page-title">{COPY.backInTitle}</h1>
      <p className="lede">{COPY.backInLede}</p>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void start(); }}>
        <TextInput id="back-in-email" label={COPY.backInEmail} name="email" type="email" required autoComplete="off" maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)} />
        <ActionOutcome state={problem} />
        <Button type="submit" size="lg" busy={busy}>{busy ? COPY.checking : COPY.backInNext}</Button>
      </form>
    </>
  );
}
