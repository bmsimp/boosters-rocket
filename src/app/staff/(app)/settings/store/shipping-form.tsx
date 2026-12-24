"use client";
import { startTransition, useActionState, useRef, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Checkbox, LinkButton, TextInput } from "@/app/components/ui";
import { formatMoney, toCents } from "@/lib/cents";
import { MAX_SHIP_CENTS } from "@/lib/store/shipping-rules";

type Done = { ok: true; message: string } | { ok: false; errors: string[]; field?: "flat" | "heavy" };
const typed = (cents: number) => (cents / 100).toFixed(2);
/** An amount as typed, with or without its "$"; null when it isn't one the server takes. */
const read = (raw: string) => { const c = toCents(raw.trim().replace(/^\$/, "")); return c !== null && c >= 0 && c <= MAX_SHIP_CENTS ? c : null; };

/** Whether the club ships orders and what it charges: the flat amount an order and the extra for each heavy piece, with an example worked out from what is typed. `note`: what the store service wants known before shipping through it. */
export function ShippingForm({ on: wasOn, flatCents, heavyCents, note, save }: { on: boolean; flatCents: number; heavyCents: number; note?: string; save: (on: boolean, flat: string, heavy: string) => Promise<Done> }) {
  const [on, setOn] = useState(wasOn);
  const [flat, setFlat] = useState(typed(flatCents));
  const [heavy, setHeavy] = useState(typed(heavyCents));
  const answer = useRef<HTMLDivElement>(null);
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => save(on, flat, heavy), { ok: false, errors: [ACTION_FAILED] } as Done);
    requestAnimationFrame(() => (!r.ok && r.field ? document.getElementById(`ship-${r.field}`) : answer.current)?.focus());
    return r;
  }, null);
  const wrong = (f: "flat" | "heavy") => (!pending && state && !state.ok && state.field === f ? state.errors[0] : undefined);
  // The example uses what is typed, and says so when it can't: neither amount set yet, or one that can't be read.
  const f = read(flat), h = read(heavy);
  const own = f !== null && h !== null && f + h > 0;
  const [a, b] = own ? [f, h] : [800, 300];
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <Checkbox id="ship-on" label="Families can have orders shipped" checked={on} onChange={(e) => setOn(e.target.checked)} />
      <TextInput id="ship-flat" label="Flat amount an order" error={wrong("flat")} inputMode="decimal" maxLength={20} value={flat} onChange={(e) => setFlat(e.target.value)} />
      <TextInput id="ship-heavy" label="Heavy extra for each piece" error={wrong("heavy")} inputMode="decimal" maxLength={20} value={heavy} onChange={(e) => setHeavy(e.target.value)} />
      <p className="hint">{own ? "" : `For example, with ${formatMoney(a)} and ${formatMoney(b)}: `}{own ? "A" : "a"} bag with 2 hoodies, marked heavy, pays {formatMoney(a)} + 2 × {formatMoney(b)} = {formatMoney(a + 2 * b)}.</p>
      {note && <p className="hint">{note}</p>}
      {state && (state.ok || !state.field) && <ActionOutcome state={state} ref={answer} />}
      <p className="row-actions">
        <Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save shipping"}</Button>
        {wasOn && <LinkButton variant="tonal" size="lg" href="/staff/store/items">Choose which items can ship</LinkButton>}
      </p>
    </form>
  );
}
