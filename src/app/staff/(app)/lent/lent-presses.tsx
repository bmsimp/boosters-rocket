"use client";
import { useEffect } from "react";
import { formatCalendarDate } from "@/app/components/calendar-date-format";
import { BulkAction, useBulkSelection, type BulkAnswer } from "@/app/components/ui";
import { piecesWords } from "@/lib/lent/rules";

type Row = { id: string; name: string; student: string; backBy: string | null };

/** An item's ticked pieces, taken back or given another back-by date together: each row by its loan, through the single press's own function (src/lib/bulk.ts). */
export function LentPresses({ rows, takeBack, changeDate }: {
  rows: Row[]; takeBack: (ids: string[]) => Promise<BulkAnswer>; changeDate: (ids: string[], values: Record<string, string>) => Promise<BulkAnswer>;
}) {
  // A ticked piece that came back meanwhile has no box any more, so it is no longer ticked.
  const { selection, untick } = useBulkSelection();
  const gone = [...selection.ids].filter((id) => !rows.some((r) => r.id === id));
  useEffect(() => { if (gone.length > 0) untick(gone); });
  const toTakeBack = new Map(rows.map((r) => [r.id, { name: r.name, line: `${r.name}, from ${r.student}` }]));
  const toDate = new Map(rows.map((r) => [r.id, { name: r.name, line: `${r.name}, ${r.student}: ${r.backBy ? `back by ${formatCalendarDate(r.backBy)}` : "no date"}` }]));
  /** The date the ticked pieces share, or empty when they differ. */
  const shared = (ids: string[]) => {
    const dates = new Set(rows.filter((r) => ids.includes(r.id)).map((r) => r.backBy ?? ""));
    return dates.size === 1 ? [...dates][0]! : "";
  };
  return (
    <>
      <BulkAction rows={toTakeBack} label={(n) => `Take back ${piecesWords(n)}`} confirmLabel={(n) => `Take back ${piecesWords(n)}`} busyLabel="Taking back…" done="Taken back"
        description={(n) => (n === 1 ? "It can be lent again at once." : "They can be lent again at once.")} act={takeBack} />
      <BulkAction rows={toDate} label={() => "Change the back-by date"} confirmLabel={(n) => `Change the date for ${piecesWords(n)}`} busyLabel="Changing…" done="Date changed"
        description={(n) => (n === 1 ? "This piece gets the date you choose." : "Every piece listed gets the date you choose.")}
        fields={[
          // No date is a choice of its own: an empty box is refused, so no date comes off by a press made too soon.
          { name: "to", label: "Back by", kind: "choice", initial: () => "date", maxLength: 4, options: [{ value: "date", label: "A date" }, { value: "none", label: "No date", hint: "Takes the date off." }] },
          { name: "backBy", label: "Date", kind: "date", initial: shared, maxLength: 10, hint: "Today or later. Families are reminded 14 and 3 days before.", when: { name: "to", is: "date" } },
        ]} act={changeDate} />
    </>
  );
}
