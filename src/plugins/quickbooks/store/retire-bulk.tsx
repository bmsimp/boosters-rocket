"use client";
import { BulkAction, type BulkAnswer } from "@/app/components/ui/bulk-action";
import { RETIRE_MAX } from "./retire-words";

type Act = (ids: string[]) => Promise<BulkAnswer>;
const items = (n: number) => `${n} ${n === 1 ? "item" : "items"}`;

/** Retire, on the ticked rows of Store items: a confirm that says what follows and names what else each is used for. */
export function RetireBulk({ rows, act }: { rows: { id: string; name: string; line: string }[]; act: Act }) {
  return (
    <BulkAction rows={new Map(rows.map((r) => [r.id, { name: r.name, line: r.line }]))} variant="danger" cap={RETIRE_MAX} label={(n) => `Retire ${items(n)}`} confirmLabel={(n) => `Retire ${items(n)}`}
      title={(n) => `Retire ${items(n)}?`} cancelLabel={(n) => (n === 1 ? "Keep it" : "Keep them")} busyLabel="Retiring…" done="Retired"
      description={(n) => (n === 1 ? "It'll be inactive in QuickBooks and gone from the store. Orders already placed stay as they are." : "They'll be inactive in QuickBooks and gone from the store. Orders already placed stay as they are.")} act={act} />
  );
}

/** Bring back, on the ticked rows of Retired items. */
export function BringBackBulk({ rows, act }: { rows: { id: string; name: string }[]; act: Act }) {
  return (
    <BulkAction rows={new Map(rows.map((r) => [r.id, { name: r.name, line: r.name }]))} cap={RETIRE_MAX} label={(n) => `Bring back ${items(n)}`} confirmLabel={(n) => `Bring back ${items(n)}`}
      busyLabel="Bringing back…" done="Brought back" description={(n) => (n === 1 ? "It'll be active in QuickBooks again. It comes back hidden." : "They'll be active in QuickBooks again. They come back hidden.")} act={act} />
  );
}
