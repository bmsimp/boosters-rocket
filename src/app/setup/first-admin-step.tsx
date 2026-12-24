"use client";
import { useEffect, useRef, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Notice, TextInput } from "@/app/components/ui";
import { StaffSetUp } from "@/app/staff/sign-in/set-up-form";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { goToStepAction, saveFirstAdminAction, type FirstAdminState } from "./actions";
import { addFirstAdminPasskeyAction, chooseFirstAdminPasswordAction, finishFirstAdminPasswordAction, startFirstAdminAction } from "./first-admin-actions";
import { leaveToSignIn, SetupStaffSignOut, SIGN_IN_NOT_STARTED } from "./setup-buttons";

type No = { ok: false; errors: string[] };
type Outside = { key: "microsoft" | "google"; name: string };
const no = (error: string): No => ({ ok: false, errors: [error] });
/** /staff goes to setup while it is open, and to Staff sign in once it is finished: the way on from an ended set-up, whichever it was. */
const OUT = { href: "/staff", label: COPY.firstOut };

/**
 * Setup's last step in a new club (the staff sign-in spec, section 6; mock, screen 10): the first Admin's name and email,
 * then their sign-in, set up here in the form's place. The backup codes live in this component alone, and nothing on the
 * step draws the page again once setup is finished. Microsoft and Google, when saved, are the other ways, as they were.
 */
export function FirstAdminStep({ n, name: savedName, email: savedEmail, problem: came, outside, back }: {
  n: number; name: string; email: string; /** What a Microsoft or Google sign-in came back with. */ problem: string | null; outside: Outside[]; back: "books" | "mail";
}) {
  const [name, setName] = useState(savedName);
  const [email, setEmail] = useState(savedEmail);
  const [made, setMade] = useState<{ context: string; email: string } | null>(null);
  const [busy, setBusy] = useState<"portal" | Outside["key"] | null>(null);
  const [problem, setProblem] = useState<No | null>(null);
  const form = useRef<HTMLFormElement>(null);
  // Back from the set-up to correct them: the first field takes the focus its button had.
  const first = useRef<HTMLInputElement>(null);
  const corrected = useRef(false);
  useEffect(() => { if (!made && corrected.current) { corrected.current = false; first.current?.focus(); } }, [made]);

  if (made) {
    return <StaffSetUp context={made.context} heading="h2" focusTitle
      words={{ title: COPY.setUpTitle, doneTitle: COPY.firstDoneTitle, lede: COPY.firstLede(made.email), unsupported: COPY.backInUnsupported, gone: COPY.firstGone, out: OUT }}
      change={{ label: COPY.firstChange, onPress: () => { corrected.current = true; setMade(null); } }}
      acts={{
        add: async (response) => { const r = await addFirstAdminPasskeyAction(made.context, response); return r.ok ? { ok: true, message: COPY.firstDone } : r; },
        choose: (password, again) => chooseFirstAdminPasswordAction(made.context, password, again),
        finish: async (code) => { const r = await finishFirstAdminPasswordAction(made.context, code); return r.ok ? { ...r, message: COPY.firstDonePassword } : r; },
      }} />;
  }
  const start = async () => {
    if (busy) return;
    setBusy("portal"); setProblem(null);
    const r = await safely<{ ok: true; context: string; email: string } | No>(() => startFirstAdminAction(name, email), no(ACTION_FAILED));
    setBusy(null);
    if (r.ok) setMade({ context: r.context, email: r.email }); else setProblem(r);
  };
  // The name and email are saved first, since the account that signs in is matched to that email.
  const leave = async (to: Outside["key"]) => {
    if (busy || !form.current?.reportValidity()) return;
    setBusy(to); setProblem(null);
    const fields = new FormData(form.current);
    const saved = await safely<FirstAdminState>(() => saveFirstAdminAction(null, fields), { error: ACTION_FAILED });
    if (saved && "error" in saved) setProblem(no(saved.error));
    else if (!(await leaveToSignIn(to))) setProblem(no(SIGN_IN_NOT_STARTED));
    setBusy(null);
  };
  return (
    <>
      <h2 className="page-title">Step {n}: First Admin</h2>
      <p className="lede">Who will run the portal? You can add others later.</p>
      <section className="box" aria-labelledby="a-h"><h2 id="a-h">Your name and email</h2>
        <form ref={form} className="stack" onSubmit={(e) => { e.preventDefault(); void start(); }}>
          <TextInput ref={first} id="first-admin-name" label="Name" name="name" required maxLength={100} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
          <TextInput id="first-admin-email" label="Email" name="email" type="email" required maxLength={320} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <ActionOutcome state={problem} />
          <Button type="submit" size="lg" busy={busy === "portal"}>{COPY.firstNext}</Button>
          {outside.map((o) => <Button key={o.key} variant="outlined" busy={busy === o.key} onClick={() => void leave(o.key)}>{`Sign in with ${o.name}`}</Button>)}
        </form>
        {came && <><Notice tone="problem">{came}</Notice><SetupStaffSignOut /></>}
      </section>
      <form action={goToStepAction.bind(null, back)}><button className="btn btn-outlined">{back === "books" ? "Back to your books" : "Back to outgoing mail"}</button></form>
    </>
  );
}
