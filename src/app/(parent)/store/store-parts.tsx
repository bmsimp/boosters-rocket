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

/** An item's picture: no photo is kept yet (the store spec's slice C2), so every item shows the store's own mark. */
export function ItemPhoto() {
  return <span className="store-photo" aria-hidden="true"><BagIcon size={48} /></span>;
}

/** An order's state as a status label: its words and its tone's icon. */
export function OrderBadge({ state, pickedUp }: { state: OrderState; pickedUp: boolean }) {
  const w = orderWords(state, pickedUp);
  return <StatusBadge tone={w.tone as Tone}>{w.words}</StatusBadge>;
}

/** "3 T-shirts, Youth M and Adult L, for Maya": an order's lines in one line, for a list row. */
export function orderSummary(lines: readonly { itemName: string; optionName: string; quantity: number; forName: string }[]): ReactNode {
  const pieces = lines.reduce((n, l) => n + l.quantity, 0);
  const items = [...new Set(lines.map((l) => l.itemName))];
  const who = [...new Set(lines.map((l) => l.forName))];
  return `${pieces} ${pieces === 1 ? "piece" : "pieces"}: ${items.join(", ")}, for ${who.join(" and ")}`;
}

/** An amount, in the club's one way. */
export const money = (cents: number) => formatMoney(cents);
