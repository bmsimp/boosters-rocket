"use client";
import { startTransition, useActionState, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome } from "@/app/components/notice";
import { ChoiceGroup } from "@/app/components/choice-group";
import { Button, Checkbox, FieldError, TextInput } from "@/app/components/ui";
import { formatMoney } from "@/lib/cents";
import { FEE_TICK_WORDS, FEE_WORDS, typedFee } from "@/lib/dues/rules";

type Done = { ok: true; message: string } | { ok: false; errors: string[]; field?: "fee" | "tick" };
type Tracking = "byHand" | "none";
export type HowChosen = { tracking: Tracking; service: string; fee: string; ticked: boolean };

/** The two ways of keeping track of payments with no accounting system, as the setup step and the turn-off dialog ask them too (mock, screen 2b). */
export const PAYMENTS_OPTIONS = [
  { value: "byHand", label: "Track payments by hand", hint: "Staff mark a family paid, with the amount and date. Parents see paid or owed." },
  { value: "none", label: "Don't track payments", hint: "Payment requirements are hidden from parents and don't count toward a step." },
];
const NO_SERVICE = { value: "none", label: "No", hint: "Families pay the club directly, and staff mark it." };
const typed = (cents: number) => (cents > 0 ? formatMoney(cents) : "");

/**
 * How families pay with no accounting system on (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section
 * 3; mock, screen 4): whether payments are tracked, and tracked by hand, whether families can pay online, on which
 * service and for what fee. One press saves it all. A fee that is new asks for its tick; the server asks again. Given
 * only what is chosen now and the services to offer, in the page's words.
 */
export function PaymentsChoice({ chosen, services, save }: {
  chosen: { tracking: Tracking; service: string; feeCents: number }; services: { value: string; label: string; hint: string }[]; save: (how: HowChosen) => Promise<Done>;
}) {
  const router = useRouter();
  const [tracking, setTracking] = useState<Tracking>(chosen.tracking);
  const [service, setService] = useState(chosen.service);
  const [fee, setFee] = useState(typed(chosen.feeCents));
  const [ticked, setTicked] = useState(false);
  const answer = useRef<HTMLDivElement>(null);
  const online = tracking === "byHand" && service !== "none";
  const cents = typedFee(fee), asksTick = online && cents !== chosen.feeCents && cents !== 0;
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => save({ tracking, service, fee, ticked: asksTick && ticked }), { ok: false, errors: [ACTION_FAILED] } as Done);
    if (r.ok) {
      setTicked(false);
      if (online && cents !== null) setFee(typed(cents));
      router.refresh();
    }
    requestAnimationFrame(() => (!r.ok && r.field ? document.getElementById(`dues-${r.field}`) : answer.current)?.focus());
    return r;
  }, null);
  const wrong = (f: "fee" | "tick") => (!pending && state && !state.ok && state.field === f ? state.errors[0] : undefined);
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }} className="stack" noValidate>
      <ChoiceGroup name="payments" legend="Payments" hint="How the club keeps track of what families pay, without an accounting system." value={tracking}
        onChange={(v) => setTracking(v === "none" ? "none" : "byHand")} options={PAYMENTS_OPTIONS} cols={1} />
      {tracking === "byHand" && (
        <ChoiceGroup name="dues-service" legend="Can families pay online?" hint="They pay on the service's own page." value={service} onChange={setService} options={[NO_SERVICE, ...services]} cols={1} />
      )}
      {online && (
        <TextInput id="dues-fee" label={FEE_WORDS} hint="Added to each online payment. Leave it empty for no fee." error={wrong("fee")} inputMode="decimal" autoComplete="off" maxLength={20}
          value={fee} onChange={(e) => setFee(e.target.value)} />
      )}
      {asksTick && (
        <fieldset className="checks">
          <legend>Before you charge a fee</legend>
          <Checkbox id="dues-tick" checked={ticked} onChange={(e) => setTicked(e.target.checked)} label={FEE_TICK_WORDS} aria-invalid={wrong("tick") ? true : undefined} aria-describedby={wrong("tick") ? "dues-tick-error" : undefined} />
          {wrong("tick") && <FieldError id="dues-tick-error">{wrong("tick")}</FieldError>}
        </fieldset>
      )}
      {state && (state.ok || !state.field) && <ActionOutcome state={state} ref={answer} />}
      <p><Button type="submit" busy={pending}>{pending ? "Saving…" : "Save how families pay"}</Button></p>
    </form>
  );
}
