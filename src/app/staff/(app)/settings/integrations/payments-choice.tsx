"use client";
import { startTransition, useActionState, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome } from "@/app/components/notice";
import { ChoiceGroup } from "@/app/components/choice-group";
import { Button } from "@/app/components/ui";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };
type Choice = "byHand" | "none";

/** The two ways of keeping track of payments with no accounting system, as the setup step and the turn-off dialog will ask them too (mock, screen 2b). */
export const PAYMENTS_OPTIONS = [
  { value: "byHand", label: "Track payments by hand", hint: "Staff mark a family paid, with the amount and date. Parents see paid or owed." },
  { value: "none", label: "Don't track payments", hint: "Payment requirements are hidden from parents and don't count toward a step." },
];

/** The payments choice and its save, given only what is chosen now. */
export function PaymentsChoice({ chosen, save }: { chosen: Choice; save: (choice: Choice) => Promise<Done> }) {
  const [choice, setChoice] = useState<Choice>(chosen);
  const [state, run, pending] = useActionState(async () => safely(() => save(choice), failed), null);
  return (
    <form onSubmit={(e) => e.preventDefault()} className="stack">
      <ChoiceGroup name="payments" legend="Payments" hint="How the club keeps track of what families pay, without an accounting system." value={choice}
        onChange={(v) => setChoice(v === "none" ? "none" : "byHand")} options={PAYMENTS_OPTIONS} cols={1} />
      {state && <ActionOutcome state={state} />}
      <Button variant="outlined" busy={pending} onClick={() => startTransition(() => run())}>{pending ? "Saving…" : "Save the payments choice"}</Button>
    </form>
  );
}
