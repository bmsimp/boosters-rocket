import type { RowDone } from "@/lib/bulk";

// What a press of Retire or Bring back says of all its rows together (the item changes spec's section 2). Plain words
// and one number, read by the browser too: nothing of a club or a family is in it.

/** At most this many items are retired, or brought back, in one press: each asks QuickBooks twice. */
export const RETIRE_MAX = 25;

const are = (n: number) => (n === 1 ? "is" : "are");

/** The press's answer in a sentence for each outcome: done, on its way, and not done, with how many are still ticked past the cap. */
export function retireWords(active: boolean, r: { rows: readonly RowDone[]; left: readonly string[] }): string {
  const done = r.rows.filter((x) => x.outcome === "done" && x.said === undefined).length, waiting = r.rows.filter((x) => x.outcome === "done").length - done, not = r.rows.length - done - waiting;
  const items = (n: number) => `${n} ${n === 1 ? "item" : "items"}`;
  const parts: string[] = [];
  if (done > 0) parts.push(active ? `${items(done)} ${are(done)} back in the store, hidden.` : `${items(done)} ${are(done)} retired. Find ${done === 1 ? "it" : "them"} under Retired items.`);
  if (waiting > 0) parts.push(`${items(waiting)} ${are(waiting)} on the way to QuickBooks.`);
  if (not > 0) parts.push(`${items(not)} ${not === 1 ? "wasn't" : "weren't"} ${active ? "brought back" : "retired"}.`);
  if (r.left.length > 0) parts.push(`${r.left.length} more ${are(r.left.length)} still selected: up to ${RETIRE_MAX} are done at a time.`);
  return parts.join(" ");
}
