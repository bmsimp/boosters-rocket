"use client";
import { useState } from "react";
import { safely } from "@/app/components/action-error";
import { ActionOutcome, Button, TextInput } from "@/app/components/ui";
import { REGISTER_COPY as COPY } from "@/lib/registration/copy";
import { askToRegisterAction } from "../../password-actions";
import { RegisterMessage } from "../message";

type State = "open" | "asked" | "off" | "full";
type Refused = { ok: false; errors: string[] };

/**
 * What the club's link shows under its bar: an email field and its button, then the one answer, the same whatever the
 * address. One component draws each, so an answer outlives the page being drawn again.
 */
export function RegisterAsk({ token, club, state: at }: { token: string; club: string; state: Exclude<State, "asked"> }) {
  const [state, setState] = useState<State>(at);
  const [failed, setFailed] = useState<Refused | null>(null);
  const [pending, setPending] = useState(false);
  const send = async (f: FormData) => {
    if (pending) return;
    setPending(true);
    const r = await safely<{ state: State } | Refused>(() => askToRegisterAction(token, f.get("email")), { ok: false, errors: [COPY.failed] });
    setPending(false);
    if ("state" in r) { setFailed(null); setState(r.state); } else setFailed(r);
  };
  const answer = state !== at;
  if (state === "off") return <RegisterMessage title={COPY.offTitle} answer={answer}>{COPY.off}</RegisterMessage>;
  if (state === "full") return <RegisterMessage title={COPY.fullTitle} answer={answer}>{COPY.full}</RegisterMessage>;
  if (state === "asked") {
    return (
      <>
        <RegisterMessage title={COPY.askedTitle} answer>{COPY.asked}</RegisterMessage>
        <p><Button variant="outlined" onClick={() => setState("open")}>{COPY.differentEmail}</Button></p>
      </>
    );
  }
  return (
    <>
      <h1 className="page-title">{COPY.title(club)}</h1>
      <form action={send} className="stack" onSubmit={(e) => { if (pending) e.preventDefault(); }}>
        <p className="lede">{COPY.lede}</p>
        <TextInput id="register-email" name="email" type="email" label={COPY.email} autoComplete="email" inputMode="email" maxLength={320} required />
        <ActionOutcome state={failed} />
        <Button type="submit" size="lg" busy={pending}>{pending ? COPY.asking : COPY.ask}</Button>
      </form>
    </>
  );
}
