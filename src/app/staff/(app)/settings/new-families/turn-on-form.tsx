"use client";
import { useState } from "react";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button, TextInput } from "@/app/components/ui";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };

/** The last day the link works, and the button that turns registration on. Once on, the page is drawn again with the link, and says so under its head. */
export function TurnOnForm({ first, day, last, act }: { first: string; day: string; last: string; act: (until: string) => Promise<Done> }) {
  const sayOnPage = usePageAnswer();
  const [until, setUntil] = useState(day);
  const [answer, setAnswer] = useState<Done | null>(null);
  const [pending, setPending] = useState(false);
  const run = async () => {
    if (pending) return;
    setPending(true);
    const r = await safely(() => act(until), { ok: false, errors: [ACTION_FAILED] } as Done);
    setPending(false);
    if (r.ok) { setAnswer(null); sayOnPage?.(r); } else setAnswer(r);
  };
  return (
    <form action={run} className="stack">
      <TextInput id="registration-until" type="date" label="Last day" hint="The link stops working after this day." min={first} max={last} required value={until} onChange={(e) => setUntil(e.target.value)} />
      <ActionOutcome state={answer} />
      <Button type="submit" size="lg" busy={pending}>{pending ? "Turning it on…" : "Turn on registration"}</Button>
    </form>
  );
}
