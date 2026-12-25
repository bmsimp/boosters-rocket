"use client";
import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, ConfirmDialog, TextInput, useBulkSelection } from "@/app/components/ui";
import { formatMoney } from "@/lib/cents";

// Bill families' form and its one press (the billing spec, section 2), each given only what it shows and the bound action.
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };
export type BillStart = { amount: string; dueOn: string; countFrom: string };

/** Step 1, the bill's terms. `countFromFixed`: the day in words for someone who may not change it, in place of its field. */
export function BillTermsForm({ initial, each, product, today, maySetCountFrom, check, next }: {
  initial: BillStart; each: "family" | "student"; product: string; today: string; maySetCountFrom: boolean; next: string;
  check: (ask: { amount: string; dueOn: string; countFrom: string | null }) => Promise<Done>;
}) {
  const router = useRouter();
  const [f, setF] = useState(initial);
  const set = (k: keyof BillStart) => (e: { target: { value: string } }) => setF((old) => ({ ...old, [k]: e.target.value }));
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => check({ amount: f.amount, dueOn: f.dueOn, countFrom: maySetCountFrom ? f.countFrom : null }), failed);
    if (r.ok) router.push(next);
    return r;
  }, null);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <TextInput id="bill-amount" label={`Amount for each ${each}`} inputMode="decimal" maxLength={20} autoComplete="off" value={f.amount} onChange={set("amount")} />
      <TextInput id="bill-due" label="Due date" type="date" min={today} value={f.dueOn} onChange={set("dueOn")} />
      {maySetCountFrom && <TextInput id="bill-count-from" label="Count invoices from" type="date" max={today} value={f.countFrom} onChange={set("countFrom")}
        hint={`Older invoices for ${product} are left out, so last year's don't count as paid. Changing it here changes it for this payment.`} />}
      {state && !state.ok && <ActionOutcome state={state} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Reading QuickBooks…" : "Check who to bill"}</Button></p>
    </form>
  );
}

/** Reads QuickBooks again on the terms of the check shown. What is ticked stays so, but for anyone who can't be billed now. */
export function CheckAgain({ check }: { check: () => Promise<Done> }) {
  const router = useRouter(), say = usePageAnswer();
  const [, run, pending] = useActionState(async () => { say?.(await safely(check, failed)); router.refresh(); return null; }, null);
  return <Button variant="outlined" size="sm" busy={pending} onClick={() => { if (!pending) startTransition(() => run()); }}>{pending ? "Reading QuickBooks…" : "Check again"}</Button>;
}

/** Bill the ticked ones: how many invoices, of how much, and what they come to, before anything is made. */
export function BillPress({ each, amountCents, starts, act }: { each: { one: string; many: string }; amountCents: number; /** Who starts ticked. */ starts: string[]; act: (ids: string[]) => Promise<Done> }) {
  const router = useRouter(), say = usePageAnswer(), { selection, pageIds, tick, untick, closeMenu } = useBulkSelection();
  const ids = [...selection.ids].filter((id) => pageIds.includes(id)), gone = [...selection.ids].filter((id) => !pageIds.includes(id)).join(), n = ids.length, label = `Bill ${n} ${n === 1 ? each.one : each.many}`;
  // Ticked, and no longer to be billed since a newer check: the count is of those who can be.
  useEffect(() => { if (gone) untick(gone.split(",")); });
  // Not billed at all since a newer check, and not on offer before it: ticked, as they would have started.
  const offered = useRef(pageIds);
  useEffect(() => {
    const fresh = starts.filter((id) => !offered.current.includes(id));
    offered.current = pageIds;
    if (fresh.length) tick(fresh);
  });
  if (n === 0) return null;
  return (
    <ConfirmDialog label={label} variant="filled" cancelLabel="Go back" confirmLabel={`Make ${n} ${n === 1 ? "invoice" : "invoices"}`} busyLabel="Billing…" answerHere={false}
      consequence={<>{n === 1 ? "1 invoice" : `${n} invoices`} of {formatMoney(amountCents)} will be added to QuickBooks, <b className="num">{formatMoney(amountCents * n)}</b> in all. QuickBooks won&apos;t email them.</>}
      act={async () => {
        const r = await act(ids);
        if (r.ok) untick(ids);
        // Said on the page, a refusal too, and the dialog closes either way: what the press found may have redrawn the list under it.
        closeMenu();
        say?.(r);
        router.refresh();
        return { ok: true as const, message: "" };
      }} />
  );
}
