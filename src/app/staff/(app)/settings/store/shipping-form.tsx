"use client";
import { startTransition, useActionState, useRef, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, Checkbox, LinkButton, Notice, Select, TextInput } from "@/app/components/ui";
import { formatMoney, toCents } from "@/lib/cents";
import { MAX_SHIP_CENTS } from "@/lib/store/shipping-rules";

type Done = { ok: true; message: string } | { ok: false; errors: string[]; field?: "product" | "flat" | "heavy" };
/** The books' product shipping is billed as: what can be chosen, the one kept, and the name of one kept that can't be billed any more. */
type Product = { label: string; hint: string; empty: string; note: string | null; choices: { value: string; label: string }[]; value: string; gone: string | null };
const typed = (cents: number) => (cents / 100).toFixed(2);
/** An amount as typed, with or without its "$"; null when it isn't one the server takes. */
const read = (raw: string) => { const c = toCents(raw.trim().replace(/^\$/, "")); return c !== null && c >= 0 && c <= MAX_SHIP_CENTS ? c : null; };

/** Whether the club ships orders and what it charges: the product it is billed as where the books need one, the flat amount an order and the extra for each heavy piece, with an example worked out from what is typed. `note`: what the store service wants known before shipping through it. */
export function ShippingForm({ on: wasOn, flatCents, heavyCents, product, note, save }: { on: boolean; flatCents: number; heavyCents: number; product: Product | null; note?: string; save: (on: boolean, flat: string, heavy: string, product: string | null) => Promise<Done> }) {
  const [on, setOn] = useState(wasOn);
  const [billedAs, setBilledAs] = useState(product?.value ?? "");
  const [flat, setFlat] = useState(typed(flatCents));
  const [heavy, setHeavy] = useState(typed(heavyCents));
  const answer = useRef<HTMLDivElement>(null);
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => save(on, flat, heavy, product ? billedAs : null), { ok: false, errors: [ACTION_FAILED] } as Done);
    requestAnimationFrame(() => (!r.ok && r.field ? document.getElementById(`ship-${r.field}`) : answer.current)?.focus());
    return r;
  }, null);
  const wrong = (f: "product" | "flat" | "heavy") => (!pending && state && !state.ok && state.field === f ? state.errors[0] : undefined);
  // The example uses what is typed, and says so when it can't: neither amount set yet, or one that can't be read.
  const f = read(flat), h = read(heavy);
  const own = f !== null && h !== null && f + h > 0;
  const [a, b] = own ? [f, h] : [800, 300];
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) startTransition(() => run()); }}>
      <Checkbox id="ship-on" label="Families can have orders shipped" checked={on} onChange={(e) => setOn(e.target.checked)} />
      {product?.gone && <Notice tone="warning" live="none">{wasOn ? "Orders can't be shipped now: " : ""}{product.gone} can&apos;t be billed any more.{product.choices.length > 0 && " Choose another product."}</Notice>}
      {product && (
        <Select id="ship-product" label={product.label} hint={product.choices.length ? product.hint : product.empty} error={wrong("product")} value={billedAs} onChange={(e) => setBilledAs(e.target.value)}>
          <option value="">None</option>
          {product.choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </Select>
      )}
      <TextInput id="ship-flat" label="Flat amount an order" error={wrong("flat")} inputMode="decimal" maxLength={20} value={flat} onChange={(e) => setFlat(e.target.value)} />
      <TextInput id="ship-heavy" label="Heavy extra for each piece" error={wrong("heavy")} inputMode="decimal" maxLength={20} value={heavy} onChange={(e) => setHeavy(e.target.value)} />
      <p className="hint">{own ? "" : `For example, with ${formatMoney(a)} and ${formatMoney(b)}: `}{own ? "A" : "a"} bag with 2 hoodies, marked heavy, pays {formatMoney(a)} + 2 × {formatMoney(b)} = {formatMoney(a + 2 * b)}.</p>
      {note && <p className="hint">{note}</p>}
      {product?.note && <p className="hint">{product.note}</p>}
      {state && (state.ok || !state.field) && <ActionOutcome state={state} ref={answer} />}
      <p className="row-actions">
        <Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save shipping"}</Button>
        {wasOn && <LinkButton variant="tonal" size="lg" href="/staff/store/items">Choose which items can ship</LinkButton>}
      </p>
    </form>
  );
}
