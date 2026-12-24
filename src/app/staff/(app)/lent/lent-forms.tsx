"use client";
import { startTransition, useActionState, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, ChoiceGroup, ConfirmDialog, Select, TextArea, TextInput } from "@/app/components/ui";
import { ITEM_NAME_MAX, LENT_OWNERS, LENT_SORTS, NOTE_MAX, NUMBER_MAX, OWNER_WORDS, SERIAL_MAX, SIZE_MAX, SORT_WORDS, numbersFrom, piecesWords } from "@/lib/lent/rules";

// The Lent items pages' forms and presses (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 2). Each is
// given only what it shows, and the bound action, which carries the id.
type Done = { ok: true; message: string; itemId?: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };

export type ItemStart = { name: string; sort: string; belongsTo: string; cost: string };

/** An item: a new one opens its page, where its pieces are added; a change says what it did here. */
export function ItemForm({ id, initial, label, save }: { id: string; initial?: ItemStart; label: string; save: (f: ItemStart, started: ItemStart) => Promise<Done> }) {
  const router = useRouter();
  const [f, setF] = useState<ItemStart>(initial ?? { name: "", sort: "uniform", belongsTo: "club", cost: "" });
  const [started, setStarted] = useState(f); // what a change began from, so it undoes no one else's (merged(), items.ts)
  const set = (k: keyof ItemStart) => (v: string) => setF((old) => ({ ...old, [k]: v }));
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => save(f, started), failed);
    if (r.ok) setStarted(f);
    if (r.ok && r.itemId) router.push(`/staff/lent/${r.itemId}`);
    return r;
  }, null);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <TextInput id={`${id}-name`} label="Name" maxLength={ITEM_NAME_MAX} value={f.name} onChange={(e) => set("name")(e.target.value)} autoComplete="off" />
      <ChoiceGroup name={`${id}-sort`} legend="What is it?" cols={1} value={f.sort} onChange={set("sort")} options={LENT_SORTS.map((value) => ({ value, label: SORT_WORDS[value] }))} />
      <ChoiceGroup name={`${id}-owner`} legend="Who does it belong to?" cols={1} value={f.belongsTo} onChange={set("belongsTo")} options={LENT_OWNERS.map((value) => ({ value, label: OWNER_WORDS[value] }))} />
      <TextInput id={`${id}-cost`} label="Cost to replace one" hint="Only staff see it. Leave it empty if you don't know." inputMode="decimal" maxLength={20} value={f.cost} onChange={(e) => set("cost")(e.target.value)} autoComplete="off" />
      {state && <ActionOutcome state={state} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : label}</Button></p>
    </form>
  );
}

const NO_PIECES = { from: "", to: "", size: "", serialNumber: "" };

/** One piece, or a row of numbers. The button says how many the press adds. Once added, the form is empty for the next size. */
export function AddPiecesForm({ add }: { add: (f: typeof NO_PIECES) => Promise<Done> }) {
  const [f, setF] = useState(NO_PIECES);
  const set = (k: keyof typeof NO_PIECES) => (v: string) => setF((old) => ({ ...old, [k]: v }));
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => add(f), failed);
    if (r.ok) setF(NO_PIECES);
    return r;
  }, null);
  const n = numbersFrom(f.from, f.to);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <TextInput id="pieces-from" label="From number" maxLength={NUMBER_MAX} value={f.from} onChange={(e) => set("from")(e.target.value)} autoComplete="off" />
      <TextInput id="pieces-to" label="To number" hint="Leave it empty to add one piece." inputMode="numeric" maxLength={NUMBER_MAX} value={f.to} onChange={(e) => set("to")(e.target.value)} autoComplete="off" />
      <TextInput id="pieces-size" label="Size" maxLength={SIZE_MAX} value={f.size} onChange={(e) => set("size")(e.target.value)} autoComplete="off" />
      <TextInput id="pieces-serial" label="Serial number" hint="Only when you add one piece." maxLength={SERIAL_MAX} value={f.serialNumber} onChange={(e) => set("serialNumber")(e.target.value)} autoComplete="off" />
      {state && <ActionOutcome state={state} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Adding…" : n.ok ? `Add ${piecesWords(n.numbers.length)}` : "Add pieces"}</Button></p>
    </form>
  );
}

export type PieceStart = { size: string; serialNumber: string; note: string };

export function PieceForm({ initial, save }: { initial: PieceStart; save: (f: PieceStart, started: PieceStart) => Promise<Done> }) {
  const [f, setF] = useState(initial);
  const [started, setStarted] = useState(initial);
  const set = (k: keyof PieceStart) => (v: string) => setF((old) => ({ ...old, [k]: v }));
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => save(f, started), failed);
    if (r.ok) setStarted(f);
    return r;
  }, null);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <TextInput id="piece-size" label="Size" maxLength={SIZE_MAX} value={f.size} onChange={(e) => set("size")(e.target.value)} autoComplete="off" />
      <TextInput id="piece-serial" label="Serial number" maxLength={SERIAL_MAX} value={f.serialNumber} onChange={(e) => set("serialNumber")(e.target.value)} autoComplete="off" />
      <TextArea id="piece-note" label="Note for staff" hint="Families never see it." rows={3} maxLength={NOTE_MAX} value={f.note} onChange={(e) => set("note")(e.target.value)} />
      {state && <ActionOutcome state={state} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save this piece"}</Button></p>
    </form>
  );
}

/** One press on a piece (Set aside for repair, Put 114 back in use): the page reads itself again, so its answer is the page's. */
export function PiecePress({ label, variant, act }: { label: string; variant: "filled" | "outlined"; act: () => Promise<Done> }) {
  const say = usePageAnswer();
  const [pending, start] = useTransition();
  return <Button variant={variant} busy={pending} onClick={() => { if (!pending) start(async () => { const r = await safely(() => act(), failed); say?.(r); }); }}>{pending ? "Saving…" : label}</Button>;
}

/** Retire, for an item or a piece: asked first, since nothing undoes it. */
export function Retire({ label, consequence, cancelLabel, act }: { label: string; consequence: string; cancelLabel: string; act: () => Promise<Done> }) {
  const say = usePageAnswer();
  return <ConfirmDialog label={label} consequence={consequence} cancelLabel={cancelLabel} busyLabel="Retiring…" answerHere={false}
    act={async () => { const r = await act(); if (r.ok) say?.(r); return r; }} />;
}

/** Mark as lost: asked first. It charges nothing. `piece`: "marching jacket 114"; `whose`: "Maya's". */
export function MarkLost({ piece, whose, act }: { piece: string; whose: string; act: () => Promise<Done> }) {
  const say = usePageAnswer();
  return <ConfirmDialog label="Mark as lost" title={`Mark ${piece} as lost?`} consequence={`It leaves ${whose} list, and nothing is charged.`} cancelLabel="Keep it as lent" busyLabel="Marking…" variant="outlined" answerHere={false}
    act={async () => { const r = await act(); if (r.ok) say?.(r); return r; }} />;
}

/** Put 114 back in use, where a charge may stand: asked first, in words about the charge, which this leaves as it is. */
export function PutBack({ label, warning, act }: { label: string; warning: string; act: () => Promise<Done> }) {
  const say = usePageAnswer();
  return <ConfirmDialog label={label} consequence={warning} cancelLabel="Keep it as lost" busyLabel="Saving…" variant="filled" answerHere={false}
    act={async () => { const r = await act(); if (r.ok) say?.(r); return r; }} />;
}

export type AskStart = { title: string; amount: string; stepId: string };

/** What the family of a lost piece's student is asked to pay: its title, the amount and the step it goes in. Sent, its Drawer is gone, so the answer is the page's. */
export function AskToPayForm({ initial, steps, label, ask }: { initial: AskStart; steps: { id: string; name: string }[]; label: string; ask: (f: AskStart) => Promise<Done> }) {
  const say = usePageAnswer();
  const [f, setF] = useState(initial);
  const set = (k: keyof AskStart) => (e: { target: { value: string } }) => setF((old) => ({ ...old, [k]: e.target.value }));
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => ask(f), failed);
    if (r.ok) say?.(r);
    return r;
  }, null);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <TextInput id="ask-title" label="Title" hint="The family sees it." maxLength={120} value={f.title} onChange={set("title")} autoComplete="off" />
      <TextInput id="ask-amount" label="Amount" inputMode="decimal" maxLength={20} value={f.amount} onChange={set("amount")} autoComplete="off" />
      <Select id="ask-step" label="Step" value={f.stepId} onChange={set("stepId")}>{steps.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
      {state && !state.ok && <ActionOutcome state={state} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Asking…" : label}</Button></p>
    </form>
  );
}

/** Remove, for an item or a piece added by mistake: its page goes with it, so the press leads to `goTo`. */
export function Remove({ label, consequence, goTo, act }: { label: string; consequence: string; goTo: string; act: () => Promise<Done> }) {
  const router = useRouter();
  return <ConfirmDialog label={label} consequence={consequence} cancelLabel="Keep it" busyLabel="Removing…" answerHere={false}
    act={async () => { const r = await act(); if (r.ok) router.push(goTo); return r; }} />;
}
