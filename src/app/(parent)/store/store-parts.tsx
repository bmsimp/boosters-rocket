import type { ReactNode } from "react";
import { formatMoney } from "@/lib/cents";
import { orderWords, type OrderState } from "@/lib/store/rules";
import { StatusBadge, type Tone } from "../../components/ui";

/** A bag, drawn as a line icon: on the Store page's Bag button and its empty states. */
export function BagIcon({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 8h14l-1 13H6z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" />
    </svg>
  );
}

/** An item's picture: no photo is kept yet (the store spec's slice C2), so every item shows the store's own mark. `big`: the item's own page, capped so its sizes stay in the first screenful. */
export function ItemPhoto({ big = false }: { big?: boolean }) {
  return <span className={big ? "store-photo is-big" : "store-photo"} aria-hidden="true"><BagIcon size={48} /></span>;
}

/** Whom a line is for, inside a sentence: "For Maya", "For the family". */
export const forWords = (name: string) => `For ${name === "The family" ? "the family" : name}`;

/** An order's state as a status label: its words and its tone's icon. */
export function OrderBadge({ state, pickedUp }: { state: OrderState; pickedUp: boolean }) {
  const w = orderWords(state, pickedUp);
  return <StatusBadge tone={w.tone as Tone}>{w.words}</StatusBadge>;
}

/** An order's state as a list row's status: its tone's icon, and its words at the start of the meta line. */
export function orderStatus(state: OrderState, pickedUp: boolean): { tone: Tone; words: string } {
  const w = orderWords(state, pickedUp);
  return { tone: w.tone as Tone, words: w.words };
}

/** "Band hoodie and 2 more": an order's items in a few words, for a list row's title. */
export function orderSummary(lines: readonly { itemName: string }[]): ReactNode {
  const items = [...new Set(lines.map((l) => l.itemName))];
  return items.length <= 1 ? (items[0] ?? "") : `${items[0]} and ${items.length - 1} more`;
}

/** An amount, in the club's one way. */
export const money = (cents: number) => formatMoney(cents);
