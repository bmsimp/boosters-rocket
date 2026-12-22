"use client";
import { startTransition, useActionState, useRef, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Checkbox, TextInput } from "@/app/components/ui";
import { formatMoney, toCents } from "@/lib/cents";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const typed = (cents: number) => (cents / 100).toFixed(2);

/** Whether the club ships orders and what it charges: the flat amount an order and the extra for each heavy piece, with an example worked out from what is typed. */
export function ShippingForm({ on: wasOn, flatCents, heavyCents, save }: { on: boolean; flatCents: number; heavyCents: number; save: (on: boolean, flat: string, heavy: string) => Promise<Done> }) {
  const [on, setOn] = useState(wasOn);
  const [flat, setFlat] = useState(typed(flatCents));
  const [heavy, setHeavy] = useState(typed(heavyCents));
  const answer = useRef<HTMLDivElement>(null);
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => save(on, flat, heavy), { ok: false, errors: [ACTION_FAILED] } as Done);
    requestAnimationFrame(() => answer.current?.focus());
    return r;
  }, null);
  // The example uses what is typed once both amounts are set, and round figures until then.
  const f = toCents(flat), h = toCents(heavy);
  const [a, b] = f !== null && h !== null && f > 0 && h > 0 ? [f, h] : [800, 300];
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <Checkbox id="ship-on" label="Families can have orders shipped" checked={on} onChange={(e) => setOn(e.target.checked)} />
      <TextInput id="ship-flat" label="Flat amount an order" inputMode="decimal" maxLength={20} value={flat} onChange={(e) => setFlat(e.target.value)} />
      <TextInput id="ship-heavy" label="Heavy extra for each piece" inputMode="decimal" maxLength={20} value={heavy} onChange={(e) => setHeavy(e.target.value)} />
      <p className="hint">A bag with 2 hoodies, marked heavy, pays {formatMoney(a)} + 2 × {formatMoney(b)} = {formatMoney(a + 2 * b)}.</p>
      {state && <ActionOutcome state={state} ref={answer} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save shipping"}</Button></p>
    </form>
  );
}
