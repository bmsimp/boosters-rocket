import type { MoveWait } from "@/lib/store/books-move";

/** Why a good read of the books didn't move the portal's store into them (src/lib/store/books-move.ts), and what to do. */
export function waitWords(why: MoveWait, books: string): string {
  if (why === "nothing_to_sell") return `${books} has no product or service with a price, so nothing moved. Add one there, then read the items again.`;
  if (why === "would_be_empty") return `No item families see has a ${books} product that can be sold, so moving would empty the store. Choose one with Change this item, then read the items again.`;
  return `An item here is already in the store as one of ${books}'s, so nothing moved. Ask an Admin to choose where the store is under Settings, Store.`;
}

/**
 * Why a read didn't work (SyncResult's `why`): the books were read and the store couldn't be changed, where that is
 * known; otherwise that they couldn't be read or saved, which may be either.
 */
export function failedWords(why: string | null, books: string): string {
  if (why === "not_ready") return `${books} needs an Admin to connect it, or a change of company is under way.`;
  if (why === "busy" || why === "read_again" || why === "cut_off") return `${books} was read, but the store couldn't be changed just then.`;
  if (why === "moved") return `Another ${books} company was connected while the items were being read.`;
  return `${books}'s items couldn't be read or saved.`.replace("s's", "s'");
}
