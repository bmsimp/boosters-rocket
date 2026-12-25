"use client";
import { useRef, useState } from "react";
import { ActionOutcome, Button, LinkButton, Notice, Select } from "@/app/components/ui";
import { formatMoney } from "@/lib/cents";
import { LINES, PER_SIZE, readBag, writeBag } from "../browser-bag";

type Option = { id: string; name: string; priceCents: number; upTo: number; soldOut: boolean };
type Said = { ok: true; message: string } | { ok: false; errors: string[] };

/** An item's size and how many, and Add to bag, which keeps them in this browser and asks the server nothing. Its answer is drawn in place and takes the focus. */
export function AddToBag({ itemId, itemName, options }: { itemId: string; itemName: string; options: Option[] }) {
  const [optionId, setOptionId] = useState(options.find((o) => !o.soldOut)?.id ?? options[0]!.id);
  const [quantity, setQuantity] = useState(1);
  const [said, setSaid] = useState<Said | null>(null);
  const answer = useRef<HTMLDivElement>(null);
  const size = options.find((o) => o.id === optionId)!;
  const most = Math.min(PER_SIZE, size.upTo), many = Math.min(quantity, Math.max(1, most));
  const differ = new Set(options.map((o) => o.priceCents)).size > 1;
  // A lone size is said too, but for one that is no size at all.
  const lone = options.length === 1 && size.name !== "One size";
  const add = (): Said => {
    const bag = readBag(), had = bag.find((p) => p.optionId === optionId);
    const now = (had?.quantity ?? 0) + many;
    if (now > most) return { ok: false, errors: [`You can have ${most} of ${size.name} at most, and your bag has ${had?.quantity ?? 0}.`] };
    if (!had && bag.length >= LINES) return { ok: false, errors: [`Your bag holds ${LINES} different items and sizes at most. Check out what's in it first.`] };
    const next = had ? bag.map((p) => (p === had ? { ...p, quantity: now } : p)) : [...bag, { itemId, optionId, quantity: many }];
    if (!writeBag(next)) return { ok: false, errors: ["This browser won't keep a bag. Turn off private browsing, or try another browser."] };
    return { ok: true, message: `Added ${many} of ${itemName}${options.length > 1 || lone ? `, ${size.name},` : ""} to your bag.` };
  };
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); setSaid(add()); setQuantity(1); requestAnimationFrame(() => answer.current?.focus()); }}>
      {options.length > 1 && (
        <Select id="size" label="Size" value={optionId} onChange={(e) => { setOptionId(e.target.value); setSaid(null); }}>
          {options.map((o) => <option key={o.id} value={o.id} disabled={o.soldOut}>{o.name}{o.soldOut ? ": Sold out" : differ ? `: ${formatMoney(o.priceCents)}` : ""}</option>)}
        </Select>
      )}
      {lone && <p>Size: {size.name}</p>}
      <Select id="how-many" label="How many" value={String(many)} onChange={(e) => setQuantity(Number(e.target.value))}>
        {Array.from({ length: Math.max(1, most) }, (_, n) => n + 1).map((n) => <option key={n} value={n}>{n}</option>)}
      </Select>
      <p><Button type="submit" size="lg">Add to bag</Button></p>
      {said && (said.ok ? (
        <Notice tone="done" ref={answer} tabIndex={-1}>{said.message}<div className="box-foot"><LinkButton variant="tonal" href="/shop/bag">Go to your bag</LinkButton></div></Notice>
      ) : <ActionOutcome state={said} ref={answer} />)}
    </form>
  );
}
