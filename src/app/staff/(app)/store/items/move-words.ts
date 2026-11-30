import type { MoveWait } from "@/lib/store/books-move";

/** Why a good read of the books didn't move the portal's store into them (src/lib/store/books-move.ts), and what to do. */
export function waitWords(why: MoveWait, books: string): string {
  if (why === "nothing_to_sell") return `${books} has no product or service with a price, so nothing moved. Add one there, then read the items again.`;
  if (why === "would_be_empty") return `No item families see has a ${books} product that can be sold, so moving would empty the store. Choose one with Change this item, then read the items again.`;
  return `An item here is already in the store as one of ${books}'s, so nothing moved. Ask an Admin to choose where the store is under Settings, Store.`;
}
