"use client";
import { startTransition, useActionState, useState } from "react";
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
 * the day its invoices count from (empty: all of them).
 * Given only what it shows: each item's id (the value sent back), its name and whether it can be chosen.
 */
export function PaymentItemForm({ items, chosen, countFrom, save }: {
  items: { qboId: string; label: string }[]; chosen: string | null; countFrom: string | null;
  save: (itemQboId: string | null, countFrom: string | null) => Promise<Done>;
}) {
  const [value, setValue] = useState(chosen ?? "");
  const [from, setFrom] = useState(countFrom ?? "");
  const [state, run, pending] = useActionState(async () => safely(() => save(value === "" ? null : value, from === "" ? null : from), failed), null);
  return (
    <form onSubmit={noSubmit} className="stack">
      <label className="field"><span>Product or service in QuickBooks</span>
        <select value={value} onChange={(e) => setValue(e.target.value)}>
          <option value="">None chosen yet</option>
          {items.map((i) => <option key={i.qboId} value={i.qboId}>{i.label}</option>)}
        </select></label>
      <TextInput id="count-from" type="date" label="Count invoices from" value={from} onChange={(e) => setFrom(e.target.value)}
        hint="Older invoices are left out, so last season's don't count as paid. With no date, every invoice counts." />
      <Outcome state={state} />
      <button type="button" className="btn btn-outlined" disabled={pending} onClick={() => startTransition(() => run())}>{pending ? "Saving…" : "Save product and date"}</button>
    </form>
  );
}
