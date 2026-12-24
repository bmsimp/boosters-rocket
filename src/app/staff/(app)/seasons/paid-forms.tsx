"use client";
import { startTransition, useActionState, useId, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome } from "@/app/components/notice";
import { BulkAction, Button, ConfirmDialog, TextArea, TextInput, type BulkAnswer, type BulkField } from "@/app/components/ui";
import type { Done } from "./forms";

// Payments by hand on a payment requirement's pages (stage 5's slice P5b): the Mark paid form inside its Drawer, the
// same fields for many rows at once in the table's selection bar, Undo this payment behind its ConfirmDialog, and the
// amount a requirement asks. Each is given only what it shows; the server checks every field again.
const failed: Done = { ok: false, errors: [ACTION_FAILED] };
const noSubmit = (e: { preventDefault: () => void }) => e.preventDefault();
/** What the server takes for a mark: the amount as typed, the club's date, and the note for staff. */
export type MarkValues = { amount: string; paidOn: string; note: string };
const NOTE_LABEL = "Note for staff (optional)";
const NOTE_HINT = "The family never sees it.";

/** Mark paid for one family or student: the amount received (the amount owed to start with), the date paid (today), and a note. */
export function MarkPaidForm({ name, amount, today, act }: { name: string; amount: string; today: string; act: (values: MarkValues) => Promise<Done> }) {
  const id = useId();
  const [values, setValues] = useState<MarkValues>({ amount, paidOn: today, note: "" });
  const set = (k: keyof MarkValues) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [k]: e.target.value }));
  const [state, run, pending] = useActionState(async () => safely(() => act(values), failed), null);
  return (
    <form onSubmit={noSubmit} className="stack">
      <TextInput id={`${id}-amount`} label="Amount received" inputMode="decimal" maxLength={20} value={values.amount} onChange={set("amount")} />
      <TextInput id={`${id}-date`} label="Date paid" type="date" max={today} value={values.paidOn} onChange={set("paidOn")} />
      <TextArea id={`${id}-note`} label={NOTE_LABEL} hint={NOTE_HINT} rows={2} maxLength={500} value={values.note} onChange={set("note")} />
      {state && <ActionOutcome state={state} />}
      <Button busy={pending} onClick={() => startTransition(() => run())}>{pending ? "Marking…" : `Mark ${name} paid`}</Button>
    </form>
  );
}

/** "Mark 6 families paid": the same Drawer's fields for every row ticked, one amount and date for them all. */
export function MarkManyPaid({ rows, noun, amount, today, leavesOut, act }: {
  rows: { id: string; name: string }[]; noun: { one: string; many: string }; amount: string; today: string;
  /** Someone in the list has fundraising credit on it, or an online payment, so they are not among these rows. */
  leavesOut: { credit: boolean; online: boolean };
  act: (ids: string[], values: MarkValues) => Promise<BulkAnswer>;
}) {
  const shown = new Map(rows.map((r) => [r.id, { name: r.name, line: `${r.name}: to be marked paid` }]));
  const fields: BulkField[] = [
    { name: "amount", label: "Amount received from each", initial: amount, maxLength: 20, inputMode: "decimal" },
    { name: "paidOn", label: "Date paid", kind: "date", initial: today, maxLength: 10 },
    { name: "note", label: NOTE_LABEL, kind: "note", hint: NOTE_HINT, initial: "", maxLength: 500 },
  ];
  const leftOut = [...(leavesOut.credit ? ["fundraising credit"] : []), ...(leavesOut.online ? ["an online payment"] : [])].join(" or ");
  const words = (n: number) => `Mark ${n} ${n === 1 ? noun.one : noun.many} paid`;
  return (
    <BulkAction rows={shown} label={words} confirmLabel={words} busyLabel="Marking…" done="marked paid" fields={fields}
      description={`Their families see it as paid at once. Any already marked paid${leftOut ? `, or with ${leftOut}, are left out` : " are skipped"}.`}
      act={(ids: string[], v: Record<string, string>) => act(ids, { amount: v.amount ?? "", paidOn: v.paidOn ?? "", note: v.note ?? "" })} />
  );
}

/** Undo this payment, behind its dialog: the family reads it as owed again. */
export function UndoPayment({ name, act }: { name: string; act: () => Promise<Done> }) {
  return (
    <ConfirmDialog label="Undo this payment" context={name} title={`Undo the payment for ${name}?`} size="sm" busyLabel="Undoing…"
      consequence="The family sees it as owed again. The mark stays in the audit log." act={act} />
  );
}

/** The amount a payment requirement asks of each family or student, or none. */
export function OwedForm({ initial, each, save }: { initial: string; each: string; save: (amount: string) => Promise<Done> }) {
  const id = useId();
  const [amount, setAmount] = useState(initial);
  const [state, run, pending] = useActionState(async () => safely(() => save(amount), failed), null);
  return (
    <form onSubmit={noSubmit} className="stack">
      <TextInput id={id} label={`Amount owed by ${each} (optional)`} inputMode="decimal" maxLength={20} value={amount} onChange={(e) => setAmount(e.target.value)} />
      {state && <ActionOutcome state={state} />}
      <Button variant="outlined" busy={pending} onClick={() => startTransition(() => run())}>{pending ? "Saving…" : "Save the amount owed"}</Button>
    </form>
  );
}
