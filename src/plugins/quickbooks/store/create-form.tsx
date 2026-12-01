"use client";
import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, ChoiceGroup, Select, TextArea, TextInput } from "@/app/components/ui";

type Done = { ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[] };
type Fields = { name: string; price: string; description: string; incomeAccount: string; tax: string; kind: string; onHand: string };

/**
 * The form of Create an item in QuickBooks (the store spec, section 9.4): name, price, description, income account,
 * sales tax (Taxable or Tax exempt, with no default: staff choose), and what it is (a product, a service, or, only in a
 * QuickBooks that counts stock, a product QuickBooks counts, with how many there are now). The server checks every
 * field again. `fresh`: the page's own Drawer, emptied once the item is made, ready for the next.
 */
export function CreateItemForm({ accounts, startAccount, countsStock, salesTaxOff, start, fresh, save }: {
  accounts: { id: string; name: string }[]; startAccount: string; countsStock: boolean; salesTaxOff: boolean;
  start: { name: string; price: string; description: string } | null; fresh: boolean; save: (input: Fields) => Promise<Done>;
}) {
  const id = useId();
  const router = useRouter();
  const sayOnPage = usePageAnswer();
  // The kept account may be gone once the accounts are read again: then staff choose, and no other is drawn as chosen.
  const account = (v: string) => (accounts.some((a) => a.id === v) ? v : "");
  const blank = (): Fields => ({ name: start?.name ?? "", price: start?.price ?? "", description: start?.description ?? "", incomeAccount: startAccount, tax: "", kind: "product", onHand: "" });
  const [f, setF] = useState<Fields>(blank);
  const [outcome, setOutcome] = useState<Done | null>(null);
  const [pending, startSaving] = useTransition();
  const answer = useRef<HTMLDivElement>(null);
  const set = (k: keyof Fields) => (v: string) => setF((old) => ({ ...old, [k]: v }));
  const kinds = [
    { value: "product", label: "Product", hint: start ? "Something families take home." : "Something families take home. Add its stock later with Change store details." },
    { value: "service", label: "Service", hint: "A ticket, a fee or a class." },
    ...(countsStock && !start ? [{ value: "counted", label: "Product counted in QuickBooks", hint: "QuickBooks keeps how many you have." }] : []),
  ];
  function submit() {
    if (pending) return;
    startSaving(async () => {
      const r = await safely(() => save({ ...f, incomeAccount: account(f.incomeAccount) }), { ok: false as const, errors: [ACTION_FAILED] });
      setOutcome(r);
      requestAnimationFrame(() => answer.current?.focus());
      if (!r.ok) return;
      if (!fresh) sayOnPage?.(r); // its row, and this Drawer with it, go once the item is made
      if (fresh) setF({ ...blank(), incomeAccount: f.incomeAccount });
      router.refresh();
    });
  }
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <TextInput id={`${id}-name`} label="Name" required maxLength={100} value={f.name} onChange={(e) => set("name")(e.target.value)} />
      <TextInput id={`${id}-price`} label="Price" hint={start ? "The price in QuickBooks. Families pay each size's price from the old store." : undefined} inputMode="decimal" maxLength={12} value={f.price} onChange={(e) => set("price")(e.target.value)} />
      <TextArea id={`${id}-desc`} label="Description (optional)" rows={2} maxLength={4000} value={f.description} onChange={(e) => set("description")(e.target.value)} />
      <Select id={`${id}-income`} label="Income account" hint="Where its sales go in your books." value={account(f.incomeAccount)} onChange={(e) => set("incomeAccount")(e.target.value)}>
        {account(f.incomeAccount) === "" && <option value="">Choose an account</option>}
        {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </Select>
      <ChoiceGroup name={`${id}-tax`} legend="Sales tax" cols={1} value={f.tax} onChange={set("tax")}
        hint={salesTaxOff ? "Sales tax isn't turned on in QuickBooks, so nothing is taxed yet." : undefined}
        options={[{ value: "taxable", label: "Taxable", hint: "QuickBooks adds sales tax to the invoice." }, { value: "exempt", label: "Tax exempt", hint: "No sales tax on this item." }]} />
      <ChoiceGroup name={`${id}-kind`} legend="What is it?" cols={1} value={f.kind} onChange={set("kind")} options={kinds} />
      {f.kind === "counted" && <TextInput id={`${id}-onhand`} label="How many you have now" inputMode="numeric" maxLength={6} value={f.onHand} onChange={(e) => set("onHand")(e.target.value)} />}
      {outcome && <ActionOutcome state={outcome} ref={answer} />}
      <p className="hint">This adds the item to your QuickBooks products and services.</p>
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Creating…" : "Create this item in QuickBooks"}</Button></p>
    </form>
  );
}
