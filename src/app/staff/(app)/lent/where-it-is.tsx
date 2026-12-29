import type { PieceRow } from "@/lib/lent/items";
import { CalendarDate, StatusBadge } from "@/app/components/ui";

const STATE = { set_aside: "Set aside", lost: "Lost", retired: "Retired" } as const;

/** Where a piece is, in words: who has it, ready to lend, or why it can't be lent. `lastWith`: who had a lost piece last, on its own page. */
export function WhereItIs({ piece: p, lastWith }: { piece: Pick<PieceRow, "state" | "lentTo">; lastWith?: string }) {
  if (p.lentTo) return <>Lent to {p.lentTo.student}{!p.lentTo.active && ", no longer active"}</>;
  if (p.state === "lost" && lastWith) return <>Lost. {lastWith} had it last.</>;
  return p.state === "ready" ? <>Ready to lend</> : <StatusBadge tone="neutral">{STATE[p.state]}</StatusBadge>;
}

/** A lent piece's status in a table, in its own column beside its date: late once the day has passed. Nothing for one with no date. */
export const LateOrNot = ({ backBy, late }: { backBy: string | null; late: boolean }) => (!backBy ? null : late ? <StatusBadge tone="late">Late</StatusBadge> : <>On time</>);

/** When a lent piece is due back, in a line of words, marked once the day has passed; nothing for one that isn't lent or has no date. */
export function BackBy({ backBy, late }: { backBy: string | null; late: boolean }) {
  if (!backBy) return null;
  return <><CalendarDate iso={backBy} />{late && <> <StatusBadge tone="late">Late</StatusBadge></>}</>;
}
