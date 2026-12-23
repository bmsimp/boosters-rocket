"use client";
import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ChoiceGroup } from "@/app/components/choice-group";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, Checkbox, ConfirmDialog, TextInput } from "@/app/components/ui";
import { codeSentence } from "@/lib/store/code-words";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
/** A code's fields as typed; `itemIds` null for the whole bag. */
export type CodeFields = { words: string; kind: "amount" | "percent"; off: string; itemIds: string[] | null; endsOn: string; usesMax: string; onceEach: boolean };
const failed = { ok: false as const, errors: [ACTION_FAILED] };

/**
 * Make a code and Change, inside their Drawer on Discount codes. By the button, what the code will do, in words. `used`:
 * an order names the code, so only its last day and its limit are fields and the rest is that sentence. `fresh`: Make a
 * code, whose fields empty once it is made. The server checks every field again.
 */
export function CodeForm({ start, items, today, used = false, fresh = false, save }: {
  start: CodeFields; items: { id: string; name: string }[]; today: string; used?: boolean; fresh?: boolean; save: (values: CodeFields) => Promise<Done>;
}) {
  const id = useId();
  const router = useRouter();
  const [v, setV] = useState(start);
  const [ticked, setTicked] = useState<string[]>(start.itemIds ?? []);
  const [state, setState] = useState<Done | null>(null);
  const [pending, run] = useTransition();
  const answer = useRef<HTMLDivElement>(null);
  const set = (part: Partial<CodeFields>) => setV((old) => ({ ...old, ...part }));
  const chosen = v.itemIds !== null;
  const sentence = codeSentence({ kind: v.kind, off: v.off, onceEach: v.onceEach, items: chosen ? items.filter((i) => ticked.includes(i.id)).map((i) => i.name) : null });
  const submit = () => {
    if (pending) return;
    run(async () => {
      const r = await safely(() => save({ ...v, itemIds: chosen ? ticked : null }), failed);
      setState(r);
      requestAnimationFrame(() => answer.current?.focus());
      if (!r.ok) return;
      if (fresh) { setV(start); setTicked([]); }
      router.refresh();
    });
  };
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      {!used && <>
        <TextInput id={`${id}-words`} label="Code" hint="3 to 20 letters, numbers and dashes." maxLength={20} autoComplete="off" autoCapitalize="characters" spellCheck={false}
          value={v.words} onChange={(e) => set({ words: e.target.value })} />
        <ChoiceGroup name={`${id}-kind`} legend="Money off" value={v.kind} onChange={(kind) => set({ kind: kind as CodeFields["kind"], off: "" })}
          options={[{ value: "amount", label: "An amount" }, { value: "percent", label: "A percentage" }]} />
        <TextInput id={`${id}-off`} label={v.kind === "amount" ? "Amount" : "Percentage"} inputMode={v.kind === "amount" ? "decimal" : "numeric"} maxLength={12} autoComplete="off"
          value={v.off} onChange={(e) => set({ off: e.target.value })} />
        <ChoiceGroup name={`${id}-on`} legend="Takes it off" value={chosen ? "items" : "all"} onChange={(on) => set({ itemIds: on === "items" ? [] : null })}
          options={[{ value: "all", label: "The whole bag" }, { value: "items", label: "Chosen items" }]} />
        {chosen && (
          <fieldset className="checks">
            <legend>Items</legend>
            {items.length === 0 && <p className="hint">Families see no items in the store yet.</p>}
            {items.map((i) => (
              <Checkbox key={i.id} id={`${id}-item-${i.id}`} label={i.name} checked={ticked.includes(i.id)}
                onChange={(e) => setTicked((all) => (e.target.checked ? [...all, i.id] : all.filter((t) => t !== i.id)))} />
            ))}
          </fieldset>
        )}
      </>}
      <TextInput id={`${id}-ends`} label="Ends (optional)" hint="The last day it works." type="date" min={today} value={v.endsOn} onChange={(e) => set({ endsOn: e.target.value })} />
      <TextInput id={`${id}-max`} label="Uses in all (optional)" inputMode="numeric" maxLength={6} autoComplete="off" value={v.usesMax} onChange={(e) => set({ usesMax: e.target.value })} />
      {!used && <Checkbox id={`${id}-once`} label="Once for each family" checked={v.onceEach} onChange={(e) => set({ onceEach: e.target.checked })} />}
      {state && <ActionOutcome state={state} ref={answer} />}
      {sentence && <p>{sentence}</p>}
      {used && <p className="hint">An order has this code, so only its end and its limit can change. For anything else, end it and make another.</p>}
      <p><Button type="submit" size="lg" busy={pending}>{pending ? "Saving…" : fresh ? "Make this code" : "Save this code"}</Button></p>
    </form>
  );
}

/** End this code, behind its confirm. The row stays, ended, without the press, so what it says is drawn under the page's head. */
export function EndCode({ words, act }: { words: string; act: () => Promise<Done> }) {
  const sayOnPage = usePageAnswer();
  const router = useRouter();
  return (
    <ConfirmDialog label="End this code" context={words} title={`End ${words}?`} variant="outlined" size="sm" cancelLabel="Keep it running" busyLabel="Ending…" answerHere={sayOnPage === null}
      consequence="It stops working now. Orders already placed keep their discount."
      act={async () => {
        const r = await safely(() => act(), failed);
        if (r.ok) { sayOnPage?.(r); router.refresh(); }
        return r;
      }} />
  );
}
