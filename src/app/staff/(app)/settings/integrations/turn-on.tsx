"use client";
import { startTransition, useActionState } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome } from "@/app/components/notice";
import { Button } from "@/app/components/ui";

type Done = { ok: true; message: string; next?: string } | { ok: false; errors: string[] };
const failed: Done = { ok: false, errors: [ACTION_FAILED] };

/** "Turn on QuickBooks Online": on, then on to its setup to connect. A refusal is said in place. */
export function TurnOnButton({ name, act }: { name: string; act: () => Promise<Done> }) {
  const router = useRouter();
  const [state, run, pending] = useActionState(async () => {
    const r = await safely(() => act(), failed);
    if (r.ok && r.next) router.push(r.next);
    return r;
  }, null);
  return (
    <>
      <Button variant="tonal" size="sm" busy={pending} onClick={() => startTransition(() => run())}>{pending ? "Turning on…" : `Turn on ${name}`}</Button>
      {state && !state.ok && <ActionOutcome state={state} />}
    </>
  );
}
