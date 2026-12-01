"use client";
import { startTransition, useActionState, useRef, useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button, ChoiceGroup, LinkButton } from "@/app/components/ui";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };

/** `warn` is what follows from a choice, said by the button before the press. Where is the club's store?: one choice of the places offered, then the press. Its answer takes the focus. */
export function WhereForm({ options, current, save }: { options: { value: string; label: string; hint: string; warn?: string; warnLink?: { href: string; label: string } }[]; current: string; save: (where: string) => Promise<Done> }) {
  const [value, setValue] = useState(current);
  const answer = useRef<HTMLDivElement>(null);
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => save(value), { ok: false, errors: [ACTION_FAILED] } as Done);
    requestAnimationFrame(() => answer.current?.focus());
    return r;
  }, null);
  const chosen = options.find((o) => o.value === value);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending && value !== current) startTransition(() => run()); }}>
      <ChoiceGroup name="store-where" legend="Where is the club's store?" legendHidden options={options} value={value} onChange={setValue} cols={1} />
      {state && <ActionOutcome state={state} ref={answer} />}
      {value !== current && chosen?.warn && <p className="hint">{chosen.warn}</p>}
      {value !== current && chosen?.warnLink && <p><LinkButton variant="tonal" href={chosen.warnLink.href}>{chosen.warnLink.label}</LinkButton></p>}
      <p><Button type="submit" size="lg" busy={pending} aria-disabled={value === current || undefined}>
        {pending ? "Saving…" : value === "none" ? "Turn the store off" : `Use ${(chosen?.label ?? "this store").replace(/^The /, "the ")}`}
      </Button></p>
    </form>
  );
}
