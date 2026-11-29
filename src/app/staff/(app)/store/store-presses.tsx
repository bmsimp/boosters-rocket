"use client";
import { useTransition, useState } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { ActionOutcome, Button } from "@/app/components/ui";
import { BulkAction, type BulkAnswer } from "@/app/components/ui/bulk-action";
import { PRESS_MAX } from "@/lib/bulk";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
type Row = { id: string; name: string };

/** Show and Hide, the Store items table's bulk presses: each row is shown or hidden by its own press, and says so. */
export function ShowHideBulk({ rows, show, hide }: { rows: Row[]; show: (ids: string[]) => Promise<BulkAnswer>; hide: (ids: string[]) => Promise<BulkAnswer> }) {
  const names = (verb: string) => new Map(rows.map((r) => [r.id, { name: r.name, line: `${r.name}: ${verb}` }]));
  const n = (k: number) => `${k} ${k === 1 ? "item" : "items"}`;
  return (
    <>
      <BulkAction rows={names("families see it in the store")} cap={PRESS_MAX} label={(k) => `Show ${n(k)}`} confirmLabel={(k) => `Show ${n(k)} to families`}
        busyLabel="Showing…" done="Shown" description="Families see them in the store at once, after the items already shown." act={show} />
      <BulkAction rows={names("families no longer see it")} variant="outlined" cap={PRESS_MAX} label={(k) => `Hide ${n(k)}`} confirmLabel={(k) => `Hide ${n(k)} from families`}
        busyLabel="Hiding…" done="Hidden" description="Families stop seeing them in the store. What's already in a bag can't be checked out." act={hide} />
    </>
  );
}

/** Mark picked up, the Store orders table's bulk press. */
export function PickedUpBulk({ rows, act }: { rows: Row[]; act: (ids: string[]) => Promise<BulkAnswer> }) {
  const n = (k: number) => `${k} ${k === 1 ? "order" : "orders"}`;
  return (
    <BulkAction rows={new Map(rows.map((r) => [r.id, { name: r.name, line: `${r.name}: picked up now` }]))} cap={PRESS_MAX}
      label={(k) => `Mark ${n(k)} picked up`} confirmLabel={(k) => `Mark ${n(k)} picked up`} busyLabel="Marking…" done="Marked"
      description="Families see them as picked up." act={act} />
  );
}

/** A row's own press (Move up, Move down, Undo picked up): saves at once, then draws the page again, its answer by it. */
export function RowPress({ label, busyLabel, who, variant = "text", act }: { label: string; busyLabel: string; who: string; variant?: "text" | "outlined"; act: () => Promise<Done> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [state, setState] = useState<Done | null>(null);
  return (
    <span className="row-actions">
      <Button variant={variant} size="sm" busy={pending} onClick={() => { if (!pending) start(async () => { const r = await safely(() => act(), { ok: false, errors: [ACTION_FAILED] } as Done); setState(r.ok ? null : r); router.refresh(); }); }}>
        {pending ? busyLabel : label}<span className="visually-hidden">: {who}</span>
      </Button>
      {state && <ActionOutcome state={state} />}
    </span>
  );
}
