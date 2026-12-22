"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { usePageAnswer } from "@/app/components/page-answer";
import { ActionOutcome, Button } from "@/app/components/ui";

type Done = { ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[] };

/**
 * A row's own press (Move up, Move down on Store items and Files): saves at once, then draws the page again, a refusal by it.
 * `onPage`: its answer, either way, is drawn under the page's head (PageAnswer), for one whose row changes with it.
 */
export function RowPress({ label, busyLabel, who, variant = "text", size = "sm", onPage = false, act }: {
  label: string; busyLabel: string; who: string; variant?: "text" | "outlined"; size?: "sm" | "lg"; onPage?: boolean; act: () => Promise<Done>;
}) {
  const router = useRouter();
  const sayOnPage = usePageAnswer();
  const [pending, start] = useTransition();
  const [state, setState] = useState<Done | null>(null);
  return (
    <span className="row-actions">
      <Button variant={variant} size={size} busy={pending} onClick={() => { if (!pending) start(async () => {
        const r = await safely(() => act(), { ok: false, errors: [ACTION_FAILED] } as Done);
        if (onPage && sayOnPage) sayOnPage(r); else setState(r.ok ? null : r);
        router.refresh();
      }); }}>
        {pending ? busyLabel : label}{who && <span className="visually-hidden">: {who}</span>}
      </Button>
      {state && <ActionOutcome state={state} />}
    </span>
  );
}
