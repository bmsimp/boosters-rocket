"use client";
import { startTransition, useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Checkbox, ChoiceGroup, Notice } from "@/app/components/ui";
import { TAX_TICK, TAX_WARNING, type CreditSetting } from "@/lib/fundraising/rules";
import { saveFundraisingAction } from "./actions";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };

/**
 * The club's choice. Neither way can be picked while payments aren't tracked by hand, and the page says why. By family
 * shows its tax warning, and asks for the tick each time the club changes to it: never filled in, and empty again after
 * any other choice.
 */
export function FundraisingForm({ initial, byHand }: { initial: CreditSetting; byHand: boolean }) {
  const router = useRouter();
  const [way, setWay] = useState<string>(initial), [asked, setAsked] = useState(false);
  const [touched, setTouched] = useState(false); // changed since the last answer, which is then no longer about what is picked
  const [state, run, pending] = useActionState(async (): Promise<Done> => {
    setTouched(false);
    const r = await safely(() => saveFundraisingAction(way, asked), { ok: false, errors: [ACTION_FAILED] });
    // Refused: another Admin may have changed the setting since, so what is saved now decides whether the tick is asked.
    if (r.ok) setAsked(false); else router.refresh();
    return r;
  }, null);
  const off = (value: CreditSetting) => !byHand && initial !== value;
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <ChoiceGroup name="way" legend="Who does the money raised count for?" legendHidden cols={1} value={way} onChange={(v) => { setWay(v); setAsked(false); setTouched(true); }} options={[
        { value: "off", label: "Off", hint: "No fundraising credit." },
        { value: "equal", label: "Equal shares", hint: "What was raised is split evenly over every family or student.", disabled: off("equal") },
        { value: "family", label: "By family", hint: "Each family is credited with what it raised.", disabled: off("family") },
      ]} />
      {way === "family" && <Notice tone="warning" live="none" title="Tax risk" titleId="tax-h" level={3}><p>{TAX_WARNING}</p></Notice>}
      {way === "family" && initial !== "family" && <Checkbox id="asked" label={TAX_TICK} checked={asked} onChange={(e) => { setAsked(e.target.checked); setTouched(true); }} />}
      {!byHand && <Notice tone="info" live="none">Fundraising credit works only while payments are tracked by hand.</Notice>}
      {state && !touched && <ActionOutcome state={state} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save fundraising credit"}</Button></p>
    </form>
  );
}
