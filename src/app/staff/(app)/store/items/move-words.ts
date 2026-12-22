import type { MoveBlock, MovePlan, MoveRow } from "@/lib/store/books-move";

/** Where the page's press is sent (./move/confirm/route.ts), and what it answers. */
export const MOVE_CONFIRM = "/staff/store/items/move/confirm";
export type MoveAnswer = { ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[] };
/** An answer that never came, or that isn't the portal's, says nothing of whether the store moved. */
export const MOVE_UNKNOWN: MoveAnswer = { ok: false, errors: ["We couldn't confirm whether the store moved. Reload the page to see where it is now."] };

/** The press's answer while the books are being read: that read may be another press's, or this one's own first copy's, which may yet move it. */
export const readingAlready = (books: string): string => `${books} is being read already, so we can't tell yet whether the store will move. Reload the page in a minute to check, though it can take a few minutes.`;

/** The first line of the list of what would move, on the page that moves the store. */
export const MOVE_TOP = "move-top";

/** That the portal's store moves into the books only when staff confirm it, and what stands in the way, in at most two sentences. */
export function notMovedWords(books: string, canRead: boolean, plan: MovePlan | null, onItems: boolean): string {
  const only = "It moves only when staff confirm it, and that can't be undone.";
  if (!canRead) return `${only} First, an Admin needs to connect ${books} and read the roster, on its page in Settings.`;
  if (!plan) return `${only} Press Read items from ${books}${onItems ? "" : " on Store items"} to see what would move.`;
  return `${only} ${plan.blocked ? blockWords(plan.blocked, books) : "Until then, families use this store as they do now."}`;
}

/** Why the portal's store can't be moved into the books as things stand (src/lib/store/books-move.ts), and what to do: one sentence. */
export function blockWords(why: MoveBlock, books: string): string {
  if (why === "nothing_to_sell") return `${books} has no product or service with a price, so add one there, then read the items again.`;
  if (why === "would_be_empty") return `Moving now would leave families with no items, so first choose a priced ${books} product for an item they see, with Change this item.`;
  if (why === "none_would_move") return `None of your items would move, so first choose a priced ${books} product for at least one, with Change this item.`;
  return `A product chosen here is already in the store from ${books}, so these items can't move, but an Admin can choose ${books} in Store settings instead.`;
}

/** An item's product as the confirmation names it, with its category in the books, as two in different ones may have one name. */
export const productOf = (row: MoveRow): string => `${row.productName}${row.category === null ? "" : ` (in ${row.category})`}`;

/** What becomes of an item the move leaves behind, for its line in the confirmation. */
export function leftWords(row: MoveRow, books: string): string {
  if (row.outcome === "no_product") return `No ${books} product`;
  if (row.outcome === "shared") return `Its product, ${productOf(row)}, goes to ${row.takenBy}`;
  if (row.unsold === "missing") return `Its product isn't in ${books} any more`;
  if (row.unsold === "inactive") return `Its product, ${productOf(row)}, is inactive in ${books}`;
  if (row.unsold === "kind") return `Its product, ${productOf(row)}, isn't a kind the store sells`;
  if (row.unsold === "price") return `Its product, ${productOf(row)}, has no price in ${books}`;
  return `Its product has no name in ${books}`;
}

/**
 * Why a read didn't work (SyncResult's `why`), in one sentence: that it couldn't be finished, where that is known, or
 * that the items couldn't be read or saved, which may be either. It never says the store was to change: most reads
 * never change it.
 */
export function failedWords(why: string | null, books: string): string {
  if (why === "not_ready") return `${books} needs an Admin to connect it, or a change of company is under way.`;
  if (why === "busy" || why === "read_again" || why === "cut_off") return `The read of ${books} couldn't be finished just then.`;
  if (why === "moved") return `Another ${books} company was connected while the items were being read.`;
  return `The items couldn't be read from ${books} or saved.`;
}
