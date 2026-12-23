"use client";
import { startTransition, useActionState, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, ChoiceGroup, Notice } from "@/app/components/ui";
import { saveFundraisingAction } from "./actions";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };

/** The club's choice. Equal shares can't be picked while payments aren't tracked by hand, and the page says why. */
export function FundraisingForm({ initial, byHand }: { initial: "off" | "equal"; byHand: boolean }) {
  const [way, setWay] = useState<string>(initial);
  const [state, run, pending] = useActionState(async (): Promise<Done> => safely(() => saveFundraisingAction(way), { ok: false, errors: [ACTION_FAILED] }), null);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <ChoiceGroup name="way" legend="Who does the money raised count for?" legendHidden cols={1} value={way} onChange={setWay} options={[
        { value: "off", label: "Off", hint: "No fundraising credit." },
        { value: "equal", label: "Equal shares", hint: "What was raised is split evenly over every family or student.", disabled: !byHand && initial === "off" },
      ]} />
      {!byHand && <Notice tone="info" live="none">Fundraising credit works only while payments are tracked by hand.</Notice>}
      {state && <ActionOutcome state={state} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save fundraising credit"}</Button></p>
    </form>
  );
}
