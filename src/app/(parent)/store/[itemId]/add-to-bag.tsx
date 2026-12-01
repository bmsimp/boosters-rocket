"use client";
import { startTransition, useActionState, useRef, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { formatMoney } from "@/lib/cents";
import { ActionOutcome, Button, LinkButton, Notice, Select } from "../../../components/ui";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
type Option = { id: string; name: string; priceCents: number; upTo: number; soldOut: boolean; notAtTable: boolean };

/**
 * The item page's form: a quantity for each size (a sold out size can't be chosen), who it's for, the total of what is
 * chosen, and Add to bag. Its answer is drawn in place and takes the focus, with Go to your bag after a good one. The
 * press is aria-disabled while busy, never disabled, so the focus stays on it.
 */
export function AddToBag({ itemName, options, choices, add }: {
  itemName: string; options: Option[]; choices: { key: string; label: string }[];
  add: (picks: { optionId: string; quantity: number }[], forKey: string) => Promise<Done>;
}) {
  const [qty, setQty] = useState<Record<string, number>>(() => Object.fromEntries(options.map((o) => [o.id, 0])));
  const [forKey, setForKey] = useState(choices[0]?.key ?? "family");
  const answer = useRef<HTMLDivElement>(null);
  const [state, run, pending] = useActionState(async () => {
    const picks = options.map((o) => ({ optionId: o.id, quantity: qty[o.id] ?? 0 })).filter((p) => p.quantity > 0);
    const r = await safely(() => add(picks, forKey), { ok: false, errors: [ACTION_FAILED] } as Done);
    if (r.ok) setQty(Object.fromEntries(options.map((o) => [o.id, 0])));
    requestAnimationFrame(() => answer.current?.focus());
    return r;
  }, null);
  const pieces = options.reduce((n, o) => n + (qty[o.id] ?? 0), 0);
  const total = options.reduce((n, o) => n + (qty[o.id] ?? 0) * o.priceCents, 0);
  // No size this family can buy, for where it pays: the way on, not a form with nothing to choose.
  const blocked = options.some((o) => o.notAtTable) && options.every((o) => o.notAtTable || o.soldOut);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <div className="store-sizes">
        {options.map((o) => (
          <div className="store-size" key={o.id}>
            <div><span className="store-size-name">{o.name}</span><span className="store-size-price hint num">{o.soldOut ? "Sold out" : o.notAtTable ? `${formatMoney(o.priceCents)} · Not at the booster table` : formatMoney(o.priceCents)}</span></div>
            <Select id={`qty-${o.id}`} label={<span className="visually-hidden">How many {o.name}</span>} disabled={o.soldOut || o.notAtTable}
              value={String(qty[o.id] ?? 0)} onChange={(e) => setQty({ ...qty, [o.id]: Number(e.target.value) })}>
              {Array.from({ length: (o.soldOut || o.notAtTable ? 0 : o.upTo) + 1 }, (_, n) => <option key={n} value={n}>{n}</option>)}
            </Select>
          </div>
        ))}
      </div>
      {options.some((o) => o.notAtTable) && <Notice tone="info" live="none">Your family pays at the booster table, and {options.every((o) => o.notAtTable) ? "this item" : "some sizes"} can&apos;t be paid for there. Ask the club about {options.every((o) => o.notAtTable) ? "it" : "them"}.</Notice>}
      {blocked ? <p><LinkButton href="/store" variant="outlined">Back to the store</LinkButton></p> : <>
      <Select id="for" label="For" hint="We put this name on the order at pickup." value={forKey} onChange={(e) => setForKey(e.target.value)}>
        {choices.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
      </Select>
      <p className="store-total"><span>{pieces === 0 ? "Nothing chosen yet" : `${pieces} ${pieces === 1 ? "piece" : "pieces"}`}</span><span className="num">{formatMoney(total)}</span></p>
      <p><Button type="submit" size="lg" busy={pending} aria-disabled={pieces === 0 || undefined}>{pending ? "Adding…" : "Add to bag"}</Button></p>
      {pieces === 0 && !state && options.some((o) => !o.soldOut) && <p className="hint">Choose how many of {itemName} you&apos;d like first.</p>}
      </>}
      {state && (state.ok ? (
        <Notice tone="done" ref={answer} tabIndex={-1}>{state.message}<div className="box-foot"><LinkButton variant="tonal" href="/store/bag">Go to your bag</LinkButton></div></Notice>
      ) : <ActionOutcome state={state} ref={answer} />)}
    </form>
  );
}
