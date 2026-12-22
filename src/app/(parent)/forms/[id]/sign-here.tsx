"use client";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Notice, TextInput } from "@/app/components/ui";
import { NAME_EMPTY, TYPED_NAME_MAX, cleanTypedName } from "@/lib/forms/typed-name";
import { signFormAction } from "../actions";
import { useFocusWhenNext, focusNext } from "./focus-next";

// The parts of a form signed in the portal that act (docs/superpowers/specs/2026-12-21-signing-design.md, section 2).
// Each is given only what it shows or sends. An action that worked, or that found the words changed, revalidates the
// page, so Next.js draws it again with the action's answer: none of them asks for the page itself.
type Failed = { ok: false; errors: string[]; changed?: boolean };
const failed: Failed = { ok: false, errors: [ACTION_FAILED] };

const SayChanged = createContext<(words: string | null) => void>(() => {});

/**
 * Around the form's box, whatever it now holds: when the club changed the form while the guardian was reading, it says
 * so above the new words, and the notice takes the focus. It outlives the box, which is drawn again with what there is to sign now.
 */
export function FormChanges({ children }: { children: ReactNode }) {
  const [said, setSaid] = useState<{ words: string } | null>(null);
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => { if (said) line.current?.focus(); }, [said]);
  return (
    <SayChanged.Provider value={(words) => setSaid(words === null ? null : { words })}>
      {said && <Notice tone="warning" live="alert" ref={line} tabIndex={-1}>{said.words}</Notice>}
      {children}
    </SayChanged.Provider>
  );
}

/** The form's words, as the server drew them. They take the focus the consent button had, so reading starts at their top. */
export function FormWords({ children }: { children: ReactNode }) {
  const words = useRef<HTMLDivElement>(null);
  useFocusWhenNext("words", words);
  return <div ref={words} tabIndex={-1} className="form-words">{children}</div>;
}

/** What the page says once the guardian has signed: it takes the focus the Sign button had, and is read out. */
export function SignedAnswer({ children }: { children: ReactNode }) {
  const line = useRef<HTMLParagraphElement>(null);
  useFocusWhenNext("answer", line);
  return <p ref={line} tabIndex={-1} className="help">{children}</p>;
}

/** The name and the button. The page gives it the version's id as its key, so new words come with an empty name. */
export function SignHere({ requestId, versionId, signingFor }: { requestId: string; versionId: string; signingFor: string }) {
  const say = useContext(SayChanged);
  const [name, setName] = useState("");
  const [missing, setMissing] = useState(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<Failed | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const press = async () => {
    if (pending) return;
    setResult(null);
    if (cleanTypedName(name) === "") { setMissing(true); input.current?.focus(); return; }
    setMissing(false);
    setPending(true);
    // Set before the action, which brings the page back with the answer; put back if it didn't work.
    focusNext("answer");
    const r = await safely<Failed | { ok: true; message: string }>(() => signFormAction(requestId, versionId, name), failed);
    if (!r.ok) {
      focusNext(null);
      if (r.changed) say(r.errors.join(" ")); else setResult(r);
    } else say(null);
    setPending(false);
  };
  return (
    <form className="sign-here" onSubmit={(e) => { e.preventDefault(); void press(); }} noValidate>
      <p><b>Signing for {signingFor}</b></p>
      <TextInput id="typed-name" label="Type your full name" autoComplete="name" maxLength={TYPED_NAME_MAX} ref={input} value={name}
        onChange={(e) => { setName(e.target.value); setMissing(false); }} error={missing ? NAME_EMPTY : undefined} />
      <ActionOutcome state={result} />
      <div className="box-foot"><Button type="submit" size="lg" busy={pending}>{pending ? "Signing…" : "Sign this form"}</Button></div>
    </form>
  );
}
