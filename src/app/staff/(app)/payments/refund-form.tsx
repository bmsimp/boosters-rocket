"use client";
import { useId, useRef, useState, useTransition } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, TextInput } from "@/app/components/ui";
import { formatMoney } from "@/lib/cents";
import { typedCents } from "@/lib/dues/rules";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };

/** Which lines a refund was for: an amount for each, which add up to what came off the dues. Its Drawer goes once a change is saved, so the answer is the page's; saved as it was, the Drawer stays and says so itself. */
export function RefundForm({ offCents, lines, save }: { offCents: number; lines: { id: string; words: string; cents: number; startCents: number; savedCents: number }[];
  save: (parts: { line: string; amount: string }[]) => Promise<Done> }) {
  const id = useId(), say = usePageAnswer();
  const [amounts, setAmounts] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, l.startCents > 0 ? (l.startCents / 100).toFixed(2) : ""])));
  const [state, setState] = useState<Done | null>(null);
  const [pending, start] = useTransition();
  const answer = useRef<HTMLDivElement>(null);
  const sum = lines.reduce((n, l) => n + (typedCents(amounts[l.id]!) ?? 0), 0), left = offCents - sum;
  const send = () => {
    if (pending) return;
    start(async () => {
      const r = await safely(() => save(lines.map((l) => ({ line: l.id, amount: amounts[l.id]! }))), failed);
      if (r.ok && say && lines.some((l) => (typedCents(amounts[l.id]!) ?? 0) !== l.savedCents)) return say(r);
      setState(r);
      requestAnimationFrame(() => answer.current?.focus());
    });
  };
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); send(); }}>
      {lines.map((l) => (
        <TextInput key={l.id} id={`${id}-${l.id}`} label={l.words} hint={`${formatMoney(l.cents)} was paid.`} inputMode="decimal" maxLength={20} autoComplete="off" value={amounts[l.id]!}
          onChange={(e) => setAmounts((old) => ({ ...old, [l.id]: e.target.value }))} />
      ))}
      <p className="num">{left === 0 ? `Adds up to ${formatMoney(offCents)}.` : left > 0 ? `${formatMoney(left)} still to place.` : `${formatMoney(-left)} too much.`}</p>
      {state && <ActionOutcome state={state} ref={answer} />}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : "Save the refund"}</Button></p>
    </form>
  );
}
