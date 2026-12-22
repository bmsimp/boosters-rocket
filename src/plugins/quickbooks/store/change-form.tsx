"use client";
import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, ChoiceGroup, Notice, Select, TextArea, TextInput } from "@/app/components/ui";

type Fields = { name: string; price: string; description: string; tax: string };
type Done = ({ ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[] }) & { now?: Fields };
type Save = (itemQboId: string, input: Fields, was: Fields) => Promise<Done>;
/** One QuickBooks item a row can change: the item itself, or one size of a group, with a change of it still open, if any. */
export type ChangeSize = { id: string; label: string; start: Fields; used: string | null; open: "waiting" | "stuck" | null };
type Shared = { keptSizes: number; ownDescription: boolean; salesTaxOff: boolean; save: Save };

/** The form of Change in QuickBooks: for a group of sizes, first which size, as each is its own item there. */
export function ChangeItemForm({ sizes, group, ...shared }: { sizes: ChangeSize[]; group: boolean } & Shared) {
  const id = useId();
  const [chosen, setChosen] = useState((sizes.find((s) => s.open === null) ?? sizes[0]!).id);
  const size = sizes.find((s) => s.id === chosen) ?? sizes[0]!;
  return (
    <div className="stack">
      {group && (
        <Select id={`${id}-size`} label="Size" value={size.id} onChange={(e) => setChosen(e.target.value)}>
          {sizes.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </Select>
      )}
      {size.open
        ? <Notice tone={size.open === "stuck" ? "warning" : "info"} live="none">{size.open === "stuck" ? "An earlier change to this size needs a look on Reconciliation first." : "A change to this size is on its way to QuickBooks."}</Notice>
        : <ItemFields key={size.id} size={size} {...shared} />}
    </div>
  );
}

const alike = (a: Fields, b: Fields) => a.name === b.name && a.price === b.price && a.description === b.description && a.tax === b.tax;

/**
 * Name, price, description and sales tax, each as last read from QuickBooks. What the fields started from goes with the
 * press, so the server sends only what staff changed, and nothing over a change made there since. An answer that says
 * how the item stands now fills the fields with it.
 */
function ItemFields({ size, keptSizes, ownDescription, salesTaxOff, save }: { size: ChangeSize } & Shared) {
  const id = useId();
  const router = useRouter();
  const sayOnPage = usePageAnswer();
  const [was, setWas] = useState(size.start);
  const [f, setF] = useState(size.start);
  const [given, setGiven] = useState(size.start);
  const [outcome, setOutcome] = useState<Done | null>(null);
  const [pending, startSaving] = useTransition();
  const answer = useRef<HTMLDivElement>(null);
  // The page was drawn again with the item as it is now: taken in, unless something has been typed.
  if (!alike(size.start, given)) {
    setGiven(size.start);
    if (alike(f, was)) { setWas(size.start); setF(size.start); }
  }
  const set = (k: keyof Fields) => (v: string) => setF((old) => ({ ...old, [k]: v }));
  function submit() {
    if (pending) return;
    startSaving(async () => {
      const r = await safely(() => save(size.id, f, was), { ok: false as const, errors: [ACTION_FAILED] } as Done);
      setOutcome(r);
      if (r.now) { setWas(r.now); setF(r.now); }
      requestAnimationFrame(() => answer.current?.focus());
      if (r.ok && r.status === "waiting") sayOnPage?.(r); // its row says it is on its way, and this form goes
      if (r.ok || r.now) router.refresh();
    });
  }
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      {size.used && <p>{size.used}</p>}
      <TextInput id={`${id}-name`} label="Name" required maxLength={100} value={f.name} onChange={(e) => set("name")(e.target.value)} />
      <TextInput id={`${id}-price`} label="Price" inputMode="decimal" maxLength={12} value={f.price} onChange={(e) => set("price")(e.target.value)}
        hint={`New orders use this price. Orders and invoices already made keep theirs.${keptSizes > 0 ? ` ${keptSizes === 1 ? "1 size keeps its own price" : `${keptSizes} sizes keep their own prices`}.` : ""}`} />
      <TextArea id={`${id}-desc`} label="Description (optional)" rows={3} maxLength={4000} value={f.description} onChange={(e) => set("description")(e.target.value)}
        hint={ownDescription ? "Families see the store's own description, in Change store details." : undefined} />
      <ChoiceGroup name={`${id}-tax`} legend="Sales tax" cols={1} value={f.tax} onChange={set("tax")}
        hint={salesTaxOff ? "Sales tax isn't turned on in QuickBooks, so nothing is taxed yet." : undefined}
        options={[{ value: "taxable", label: "Taxable" }, { value: "exempt", label: "Tax exempt" }]} />
      {outcome && <ActionOutcome state={outcome} ref={answer} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save to QuickBooks"}</Button></p>
    </form>
  );
}
