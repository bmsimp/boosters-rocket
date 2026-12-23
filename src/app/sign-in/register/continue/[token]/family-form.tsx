"use client";
import { useEffect, useRef, useState } from "react";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, Button, TextInput } from "@/app/components/ui";
import { REGISTER_COPY as COPY } from "@/lib/registration/copy";
import { MAX_STUDENTS } from "@/lib/registration/rules";
import { sendRegistrationAction } from "../../../password-actions";
import { RegisterMessage } from "../../message";

type State = "open" | "sent" | "spent" | "full";
const NAME_MAX = 100;

/**
 * The family's one page: who they are, their students and another guardian if they like. What is typed stays through a
 * refusal. `email`, the address the link was mailed to, is shown and can't be changed; null draws the one message for a
 * link that can't be used.
 */
export function RegisterFamily({ token, email }: { token: string; email: string | null }) {
  const [state, setState] = useState<State>(email === null ? "spent" : "open");
  const [name, setName] = useState(""), [familyName, setFamilyName] = useState("");
  const [students, setStudents] = useState([""]);
  const [otherName, setOtherName] = useState(""), [otherEmail, setOtherEmail] = useState("");
  const [refused, setRefused] = useState<{ ok: false; errors: string[] } | null>(null);
  const [pending, setPending] = useState(false);
  const answer = useRef<HTMLDivElement>(null), newest = useRef<HTMLInputElement>(null);
  useEffect(() => { if (refused) answer.current?.focus(); }, [refused]);
  // A field just added takes the focus, never the first one as the page opens.
  useEffect(() => { if (students.length > 1) newest.current?.focus(); }, [students.length]);

  const send = async () => {
    if (pending) return;
    setPending(true);
    const r = await safely(() => sendRegistrationAction(token, { name, familyName, students, otherName, otherEmail }), { ok: false as const, errors: [COPY.failed] });
    setPending(false);
    if (r.ok) setState("sent"); else if ("state" in r) setState(r.state); else setRefused(r);
  };

  if (state === "sent") return <RegisterMessage title={COPY.sentTitle} answer>{COPY.sent}</RegisterMessage>;
  if (state === "full") return <RegisterMessage title={COPY.fullTitle} answer>{COPY.full}</RegisterMessage>;
  if (state === "spent") return <RegisterMessage title={COPY.spentTitle} answer={email !== null}>{COPY.spent}</RegisterMessage>;
  return (
    <>
      <h1 className="page-title">{COPY.formTitle}</h1>
      <form action={send} className="stack" onSubmit={(e) => { if (pending) e.preventDefault(); }}>
        <p className="lede">{COPY.formLede}</p>
        <p>{COPY.email}: <strong>{email}</strong></p>
        <TextInput id="register-name" label={COPY.name} autoComplete="name" maxLength={NAME_MAX} required value={name} onChange={(e) => setName(e.target.value)} />
        <TextInput id="register-family" label={COPY.familyName} hint={COPY.familyNameHint} autoComplete="off" maxLength={NAME_MAX} required value={familyName} onChange={(e) => setFamilyName(e.target.value)} />
        <fieldset className="stack register-part">
          <legend>{COPY.students}</legend>
          {students.map((s, i) => (
            <TextInput key={i} id={`register-student-${i + 1}`} label={COPY.student(i + 1)} autoComplete="off" maxLength={NAME_MAX} required={i === 0} value={s}
              ref={i === students.length - 1 ? newest : undefined} onChange={(e) => setStudents(students.map((x, at) => (at === i ? e.target.value : x)))} />
          ))}
          {students.length < MAX_STUDENTS && <p><Button variant="outlined" onClick={() => setStudents([...students, ""])}>{COPY.addStudent}</Button></p>}
        </fieldset>
        <fieldset className="stack register-part">
          <legend>{COPY.other}</legend>
          <p className="hint">{COPY.otherLede}</p>
          <TextInput id="register-other-name" label={COPY.otherName} autoComplete="off" maxLength={NAME_MAX} value={otherName} onChange={(e) => setOtherName(e.target.value)} />
          <TextInput id="register-other-email" type="email" inputMode="email" label={COPY.otherEmail} autoComplete="off" maxLength={320} value={otherEmail} onChange={(e) => setOtherEmail(e.target.value)} />
        </fieldset>
        <ActionOutcome state={refused} ref={answer} />
        <Button type="submit" size="lg" busy={pending}>{pending ? COPY.sending : COPY.send}</Button>
      </form>
    </>
  );
}
