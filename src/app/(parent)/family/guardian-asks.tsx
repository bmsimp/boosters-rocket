"use client";
import { startTransition, useEffect, useId, useRef, useState, type FormEvent, type MouseEvent, type Ref } from "react";
import { useSearchParams } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Drawer, List, ListRow, LocalTime, Notice, TextInput } from "@/app/components/ui";
import { QUESTIONS, requestAddedWords, requestDeclinedWords, WRITE_TO_THE_CLUB } from "@/lib/parents/guardian-request-words";
import { askForGuardianAction, takeBackRequestAction } from "./guardian-actions";

type Done = { ok: true; message: string } | { ok: false; errors: string[]; refusal?: true };
/** One of the parent's own requests: its id (to take it back), the name they typed, where it stands and when they asked. */
export type ShownAsk = { id: string; name: string; state: "waiting" | "added" | "declined"; askedAt: string };

/** An answer: a refusal the parent can put right is a warning, anything that broke a problem. */
function Answer({ state, ref }: { state: Done | null; ref: Ref<HTMLDivElement> }) {
  if (state && !state.ok && state.refusal) return <Notice tone="warning" ref={ref} tabIndex={-1}>{state.errors[0]}</Notice>;
  return <ActionOutcome state={state} ref={ref} />;
}

/** A press's answer, taking the focus once it is drawn: the row or the fields that were pressed may be gone. */
function useAnswer() {
  const [answer, setAnswer] = useState<Done | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (answer) ref.current?.focus(); }, [answer]);
  return { answer, setAnswer, ref };
}

/**
 * The card's content on Family: the parent's own requests for another guardian and the button to ask. It is given only
 * what it shows. The card outlives its rows, so the answer to Take back my request stays when the row has gone.
 */
export function GuardianAsks({ asks, familyName, clubEmail }: { asks: ShownAsk[]; familyName: string; clubEmail: string | null }) {
  const { answer, setAnswer, ref } = useAnswer();
  const [taking, setTaking] = useState<string | null>(null);
  const takeBack = (id: string) => {
    if (taking) return;
    setTaking(id);
    startTransition(async () => {
      const r = await safely<Done>(() => takeBackRequestAction(id), { ok: false, errors: [ACTION_FAILED] });
      setTaking(null);
      setAnswer(r);
    });
  };
  return (
    <>
      <Answer state={answer} ref={ref} />
      {asks.length > 0 && (
        <List label="Your requests">
          {asks.map((a) => (
            <ListRow key={a.id} title={a.name} meta={a.state === "waiting" ? <>You asked on <LocalTime iso={a.askedAt} dateOnly />. The club hasn&apos;t answered yet.</>
              : a.state === "added" ? requestAddedWords(a.name)
              : <>{requestDeclinedWords(a.name)} {QUESTIONS} {clubEmail ? <a href={`mailto:${clubEmail}`}>{WRITE_TO_THE_CLUB}</a> : WRITE_TO_THE_CLUB}.</>}
              detail={a.state === "waiting" && (
                <Button variant="outlined" busy={taking === a.id} onClick={() => takeBack(a.id)}>
                  {taking === a.id ? "Taking it back…" : "Take back my request"}<span className="visually-hidden">: {a.name}</span>
                </Button>
              )} />
          ))}
        </List>
      )}
      <div className="box-foot"><AskDrawer familyName={familyName} /></div>
    </>
  );
}

/** The Drawer at `?ask=guardian`: a name, an email, and one answer for every address. What was typed stays after a refusal. */
function AskDrawer({ familyName }: { familyName: string }) {
  const { answer, setAnswer, ref } = useAnswer();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const form = useId();
  // Opened again, it starts without the last answer: "Sent" over an empty form would read as this one's.
  const open = useSearchParams().get("ask") === "guardian";
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) { setWasOpen(open); if (open) setAnswer(null); }
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    startTransition(async () => {
      const r = await safely<Done>(() => askForGuardianAction(name, email), { ok: false, errors: [ACTION_FAILED] });
      setPending(false);
      setAnswer(r);
      if (r.ok) { setName(""); setEmail(""); }
    });
  };
  // As the sheet's own Close does it, so Back, the address and the focus end up the same.
  const close = (e: MouseEvent<HTMLButtonElement>) => e.currentTarget.closest("dialog")?.querySelector<HTMLElement>(".sheet-close")?.click();
  return (
    <Drawer param="ask" value="guardian" label="Ask the club to add someone" variant="tonal" description={`They'll see everything you see for ${familyName}, once the club adds them.`}
      footer={<>
        <Button variant="text" onClick={close}>{answer?.ok ? "Close" : "Cancel"}</Button>
        <Button type="submit" form={form} busy={pending}>{pending ? "Sending…" : "Send to the club"}</Button>
      </>}>
      <form id={form} className="stack" onSubmit={send}>
        <Answer state={answer} ref={ref} />
        <TextInput id="ask-name" label="Their name" autoComplete="off" maxLength={100} required value={name} onChange={(e) => setName(e.target.value)} />
        <TextInput id="ask-email" label="Their email" hint="They'll sign in with it, so use their own." type="email" inputMode="email" autoComplete="off" maxLength={254} required
          value={email} onChange={(e) => setEmail(e.target.value)} />
      </form>
    </Drawer>
  );
}
