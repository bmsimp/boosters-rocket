"use client";
import { startTransition, useActionState, useRef, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome } from "@/app/components/notice";
import { TextInput } from "@/app/components/ui";
import type { Done } from "@/app/staff/(app)/seasons/forms";

const failed: Done = { ok: false, errors: [ACTION_FAILED] };
const noSubmit = (e: { preventDefault: () => void }) => e.preventDefault();

function Outcome({ state }: { state: Done | null }) {
  if (!state) return null;
  return <ActionOutcome state={state} />;
}

/**
 * The QuickBooks product or service a payment requirement is met by, chosen from the list last read from QuickBooks, and
 * the day its invoices count from (empty: all of them). Only what was changed here is sent, so an old page never puts the other back.
 * Given only what it shows: each item's id (the value sent back), its name and whether it can be chosen.
 */
export function PaymentItemForm({ items, chosen, countFrom, save }: {
  items: { qboId: string; label: string }[]; chosen: string | null; countFrom: string | null;
  save: (change: { itemQboId?: string | null; countFrom?: string | null }) => Promise<Done>;
}) {
  const [value, setValue] = useState(chosen ?? "");
  const [from, setFrom] = useState(countFrom ?? "");
  const [partDay, setPartDay] = useState(false);
  // What this page last showed or saved: a part someone else changed since isn't sent back by a press here.
  const last = useRef({ value, from });
  const date = useRef<HTMLInputElement>(null);
  const [state, run, pending] = useActionState(async (): Promise<Done> => {
    const r = await safely(() => save({ ...(value !== last.current.value ? { itemQboId: value || null } : {}), ...(from !== last.current.from ? { countFrom: from || null } : {}) }), failed);
    if (r.ok) last.current = { value, from };
    return r;
  }, null);
  const press = () => {
    // A day only partly typed reads as empty, which would count every invoice.
    const part = date.current?.validity.badInput ?? false;
    setPartDay(part);
    if (part) date.current?.focus();
    else startTransition(() => run());
  };
  return (
    <form onSubmit={noSubmit} className="stack">
      <label className="field"><span>Product or service in QuickBooks</span>
        <select value={value} onChange={(e) => setValue(e.target.value)}>
          <option value="">None chosen yet</option>
          {items.map((i) => <option key={i.qboId} value={i.qboId}>{i.label}</option>)}
        </select></label>
      <TextInput ref={date} id="count-from" type="date" label="Count invoices from" value={from} onChange={(e) => setFrom(e.target.value)}
        hint="Older invoices are left out, so last season's don't count as paid. With no date, every invoice counts." error={partDay ? "Enter the whole date, or clear it." : undefined} />
      {!partDay && <Outcome state={state} />}
      <button type="button" className="btn btn-outlined" disabled={pending} onClick={press}>{pending ? "Saving…" : "Save product and date"}</button>
    </form>
  );
}
