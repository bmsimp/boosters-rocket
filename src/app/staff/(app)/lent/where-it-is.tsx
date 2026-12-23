import type { PieceRow } from "@/lib/lent/items";
import { CalendarDate, StatusBadge } from "@/app/components/ui";

const STATE = { set_aside: "Set aside", lost: "Lost", retired: "Retired" } as const;

/** Where a piece is, in words: who has it, ready to lend, or why it can't be lent. */
export function WhereItIs({ piece: p }: { piece: Pick<PieceRow, "state" | "lentTo"> }) {
  if (p.lentTo) return <>Lent to {p.lentTo.student}{!p.lentTo.active && ", no longer active"}</>;
  return p.state === "ready" ? <>Ready to lend</> : <StatusBadge tone="neutral">{STATE[p.state]}</StatusBadge>;
}

/** When a lent piece is due back, marked once the day has passed; nothing for one that isn't lent or has no date. */
export function BackBy({ piece: { lentTo } }: { piece: Pick<PieceRow, "lentTo"> }) {
  if (!lentTo?.backBy) return null;
  return <><CalendarDate iso={lentTo.backBy} />{lentTo.late && <> <StatusBadge tone="late">Late</StatusBadge></>}</>;
}
