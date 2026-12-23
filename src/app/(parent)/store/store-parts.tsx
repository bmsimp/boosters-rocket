import type { ReactNode } from "react";
import { formatMoney } from "@/lib/cents";
import { orderWords, type OrderShip, type OrderState } from "@/lib/store/rules";
import { StatusBadge, type Tone } from "../../components/ui";

/** A bag, drawn as a line icon: on the Store page's Bag button and its empty states. */
export function BagIcon({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 8h14l-1 13H6z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" />
    </svg>
  );
}

/**
 * An item's picture: its photo, served by the portal's own route (src/app/(parent)/store/photos/[id]/route.ts), or the
 * store's own mark for an item with none. `from`: the route that sends it, the public shop's its own
 * (src/app/shop/photos/[id]/route.ts). Drawn beside the item's name, so it says nothing the name doesn't. `big`: the
 * item's own page, capped so its sizes stay in the first screenful.
 */
export function ItemPhoto({ photoId, big = false, from = "/store/photos" }: { photoId: string | null; big?: boolean; from?: "/store/photos" | "/shop/photos" }) {
  return (
    <span className={big ? "store-photo is-big" : "store-photo"} aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element -- the portal's own route, which checks what may be seen and is never cached */}
      {photoId ? <img src={`${from}/${photoId}`} alt="" loading={big ? undefined : "lazy"} /> : <BagIcon size={48} />}
    </span>
  );
}

/** Whom a line is for, inside a sentence: "For Maya", "For the family". */
export const forWords = (name: string) => `For ${name === "The family" ? "the family" : name}`;

/** An order's state as a status label: its words and its tone's icon. */
export function OrderBadge({ state, pickedUp, ship }: { state: OrderState; pickedUp: boolean; ship: OrderShip }) {
  const w = orderWords(state, pickedUp, ship);
  return <StatusBadge tone={w.tone as Tone}>{w.words}</StatusBadge>;
}

/** An order's state as a list row's status: its tone's icon, and its words at the start of the meta line. */
export function orderStatus(state: OrderState, pickedUp: boolean, ship: OrderShip): { tone: Tone; words: string } {
  const w = orderWords(state, pickedUp, ship);
  return { tone: w.tone as Tone, words: w.words };
}

/** "Band hoodie and 2 more": an order's items in a few words, for a list row's title. */
export function orderSummary(lines: readonly { itemName: string }[]): ReactNode {
  const items = [...new Set(lines.map((l) => l.itemName))];
  return items.length <= 1 ? (items[0] ?? "") : `${items[0]} and ${items.length - 1} more`;
}

/** A discount code's line, in the bag and on its order: "HOODIE5, on Band hoodie", its word alone when it is for everything. */
export const codeWords = (d: { words: string; on: readonly string[] }) => (d.on.length ? `${d.words}, on ${d.on.join(", ")}` : d.words);

/** What a code took off, as an amount: "−$5.00". */
export const offWords = (cents: number) => `−${formatMoney(cents)}`;

/** An amount, in the club's one way. */
export const money = (cents: number) => formatMoney(cents);
