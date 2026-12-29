// The club store's plain rules and words (docs/superpowers/specs/2026-11-29-store-plugin-design.md, docs/agents/store.md):
// what an order's state reads as, how many of a size may go in a bag, and what a size has left. Pure: no database, no
// family. Parent code may import it (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import { createHash } from "node:crypto";

/** The most of one size, for one person, a bag line or an order line holds (the table's check says the same). */
export const MAX_QUANTITY = 20;
/** The most lines a bag holds: one checkout is one order, and a bag is not a shelf. */
export const MAX_BAG_LINES = 30;
/** How long an order waits for its payment page before the core closes it unpaid and gives its stock back. */
export const WAITING_MS = 24 * 3_600_000;
/** A buyer's order in the public shop holds its stock for this long, from when it is placed (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 5): the store job closes it after, once its service says it can't be paid. */
export const BUYER_WAITING_MS = 30 * 60_000;
/** How long a buyer's payment page is asked to stay open: past BUYER_WAITING_MS, and over the 30 minutes Stripe takes at least. */
export const BUYER_PAGE_MS = 35 * 60_000;
/** The most of one size a buyer's bag holds. */
export const SHOP_MAX_QUANTITY = 10;
/** At most this many buyers' orders wait for payment at once, so strangers can't hold the club's stock. */
export const SHOP_WAITING_MAX = 30;
/** The most characters of How to pick up. */
export const PICK_UP_MAX = 500;
/** The kinds of photo an item may have, read from its bytes: a picture any browser draws, with nothing in it that runs. */
export const STORE_PHOTO_TYPES = ["jpeg", "png"] as const;
export type StorePhotoType = (typeof STORE_PHOTO_TYPES)[number];
/** The most bytes one item's photo may have (5 MB); the schema's check holds the same number. The form makes a phone's photo smaller first. */
export const STORE_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
/** The MIME type a photo route sends: built from the stored type, never from anything staff sent. */
export const STORE_PHOTO_MIME: Readonly<Record<StorePhotoType, string>> = { jpeg: "image/jpeg", png: "image/png" };
/** The most characters of a staff note on an order (the schema's check holds the same number). */
export const STORE_NOTE_MAX = 500;
export { MAX_SIZES } from "./limits";
/** The most one size of the portal's own store may cost: $10,000.00. */
export const MAX_PRICE_CENTS = 1_000_000;
/** A source's price as a size may follow it: null for none, or one of 0, which nothing is sold at. */
export const sourcePriceOf = (cents: number | null | undefined): number | null => (typeof cents === "number" && cents > 0 ? cents : null);
/** The most one size's stock count may be. */
export const MAX_STOCK = 100_000;

/** Where the club's store is, as `store.where` holds it: no store, the portal's own, or a store plugin's key. */
export const STORE_WHERE_KEY = "store.where";
/** Whether the public shop is open, and how its orders are picked up (./public-shop.ts). */
export const PUBLIC_SHOP_KEY = "store.public";

/**
 * An order's sales tax as the service it was paid on gave it (docs/superpowers/specs/2026-12-22-store-sales-tax-design.md,
 * section 5): what it took, the tax in that, and whether the tax was added to the prices (what it took is the order's
 * total and the tax together) or was already in them. Null when either isn't known.
 */
export function taxOf(o: { totalCents: number; takenCents: number | null; taxCents: number | null }): { takenCents: number; taxCents: number; added: boolean } | null {
  if (o.takenCents === null || o.taxCents === null) return null;
  return { takenCents: o.takenCents, taxCents: o.taxCents, added: o.taxCents > 0 && o.takenCents === o.totalCents + o.taxCents };
}

/** What a discount code takes off: an amount, or a percentage. */
export const STORE_CODE_KINDS = ["amount", "percent"] as const;
export type StoreCodeKind = (typeof STORE_CODE_KINDS)[number];
/** An order a code leaves with less than this is free: a card payment has a least amount (the discount codes spec, section 4). */
export const LEAST_PAID_CENTS = 50;

/**
 * What a code takes off these lines, in cents (the discount codes spec, section 4): an amount once an order, never more
 * than what it applies to costs; a percentage of all it applies to together, rounded once to the nearest cent. An order
 * left with under LEAST_PAID_CENTS is free, so the rest comes off too. 0: it takes nothing off, so it doesn't work.
 * `itemIds`: the items it is for, null for the whole bag.
 */
export function discountOf(code: { kind: StoreCodeKind; amountCents: number | null; percent: number | null; itemIds: readonly string[] | null },
  lines: readonly { itemId: string; cents: number }[]): number {
  const sum = (ls: typeof lines) => ls.reduce((n, l) => n + l.cents, 0);
  const all = sum(lines);
  const on = code.itemIds === null ? all : sum(lines.filter((l) => code.itemIds!.includes(l.itemId)));
  if (on <= 0) return 0;
  const off = code.kind === "amount" ? Math.min(code.amountCents ?? 0, on) : Math.floor((on * (code.percent ?? 0) + 50) / 100);
  if (off === 0) return 0;
  return all - off < LEAST_PAID_CENTS ? all : off;
}

/**
 * How much of a discount comes off each line, so every payment service is told the same cents: in proportion to what
 * each line the code is for costs, rounded down, and the cents left over one each to the largest remainders, then in the
 * lines' order. They add up to `cents` exactly, no line gets more than it costs, and the same lines always split the same
 * way. `on`: whether the code is for the line. One that takes off more than those lines cost made the whole order free
 * (discountOf()), so it is split over every line. Null for a line the discount isn't on.
 */
export function splitDiscount(cents: number, lines: readonly { cents: number; on: boolean }[]): (number | null)[] {
  const sum = (ls: typeof lines) => ls.reduce((n, l) => n + l.cents, 0);
  const every = cents > sum(lines.filter((l) => l.on));
  const base = every ? sum(lines) : sum(lines.filter((l) => l.on));
  if (base <= 0 || cents > base) throw new Error("A discount is more than its lines cost");
  // Whole numbers throughout: a large bag's product is past what a number holds exactly.
  const parts = lines.map((l, i) => (every || l.on ? { i, exact: BigInt(cents) * BigInt(l.cents) } : null));
  const out = parts.map((p) => (p === null ? null : Number(p.exact / BigInt(base))));
  let left = cents - out.reduce<number>((n, c) => n + (c ?? 0), 0);
  const rest = parts.flatMap((p) => (p === null ? [] : [{ i: p.i, over: p.exact % BigInt(base) }])).sort((a, b) => (a.over === b.over ? a.i - b.i : a.over > b.over ? -1 : 1));
  for (const r of rest) if (left > 0) { out[r.i]! += 1; left -= 1; }
  return out;
}

/** Where an order stands: waiting for its payment page, to pay at the booster table, paid, or closed unpaid or refunded. */
export const STORE_ORDER_STATES = ["waiting", "table", "paid", "expired", "cancelled", "refunded"] as const;
export type OrderState = (typeof STORE_ORDER_STATES)[number];

/** How a paid order leaves the club: to pick up (null), or to ship, and whether it has been sent. */
export type OrderShip = { sent: boolean } | null;
export const shipOf = (o: { shipCents: number | null; sentAt: Date | null }): OrderShip => (o.shipCents === null ? null : { sent: o.sentAt !== null });

/** How an order reads to the family and on Store orders. A paid one reads by whether staff marked it picked up, or sent for one to ship. */
export function orderWords(state: OrderState, pickedUp: boolean, ship: OrderShip = null): { words: string; tone: "done" | "due" | "info" | "neutral" } {
  switch (state) {
    case "waiting": return { words: "Waiting for payment", tone: "due" };
    case "table": return { words: "Pay at the booster table", tone: "due" };
    case "paid": if (ship) return ship.sent ? { words: "Sent", tone: "done" } : { words: "To be sent", tone: "info" };
      return pickedUp ? { words: "Picked up", tone: "done" } : { words: "Ready to pick up", tone: "info" };
    case "expired": return { words: "Not paid in time", tone: "neutral" };
    case "cancelled": return { words: "Cancelled", tone: "neutral" };
    case "refunded": return { words: "Refunded", tone: "neutral" };
  }
}

/** What a size has left for a new bag line or checkout: null when its stock isn't counted. Never below 0. */
export const leftOf = (o: { stock: number | null; held: number }): number | null => (o.stock === null ? null : Math.max(0, o.stock - o.held));

/** How many of a size the item page offers: up to MAX_QUANTITY, and no more than is left. */
export const offerUpTo = (o: { stock: number | null; held: number }): number => Math.min(MAX_QUANTITY, leftOf(o) ?? MAX_QUANTITY);

/** An order's number as people read it: the first eight of its id. */
export const orderNumber = (id: string): string => id.slice(0, 8);

/** "3 pieces", "1 piece". */
export const piecesWords = (n: number): string => `${n} ${n === 1 ? "piece" : "pieces"}`;

/** The name of an item's lowest price, for its card: "From $18.00" when the sizes differ, the one price otherwise. */
export function priceFrom(prices: readonly number[], money: (cents: number) => string): string {
  if (prices.length === 0) return "";
  const low = Math.min(...prices), high = Math.max(...prices);
  return low === high ? money(low) : `From ${money(low)}`;
}

/**
 * A text from a store's source, made safe to keep: trimmed, its control characters and the marks that turn text's
 * direction (which can make a name read as another) taken out, its runs of blank space made one, and cut to `max`
 * characters. `oneLine`, for a name: line breaks become spaces; a description keeps them. Kept and drawn as text only;
 * this is about size and tidiness, not markup.
 */
export function sourceText(v: unknown, max: number, o: { oneLine?: boolean } = {}): string {
  if (typeof v !== "string") return "";
  const lines = o.oneLine ? v.replace(/[\r\n]+/g, " ") : v.replace(/\r\n?/g, "\n");
  const clean = lines.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‎‏‪-‮⁦-⁩]/g, "").replace(/[ \t]+/g, " ").trim();
  return clean.length > max ? clean.slice(0, max).trimEnd() : clean;
}

/**
 * The bag as the Bag page drew it, in one short stamp: every line's id, size, quantity, whom it is for and price. The
 * checkout is refused when the bag it would check out has another stamp, so a family never checks out lines or prices
 * it didn't see (a guardian's change on another phone, or a price changed since), even when the total came out the same.
 * The discount code that works for the bag, and what it takes off, are in it too, and so is `ship`: what shipping it
 * costs, when the family chose to ship it; null to pick it up. So nobody pays shipping they weren't shown.
 */
export function bagStamp(lines: readonly { id: string; optionId: string; quantity: number; forKey: string; priceCents: number }[], discount: { codeId: string; cents: number } | null = null, ship: number | null = null): string {
  const text = [...lines].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((l) => `${l.id}:${l.optionId}:${l.quantity}:${l.forKey}:${l.priceCents}`).join("|");
  const all = [text, ...(discount ? [`code:${discount.codeId}:${discount.cents}`] : []), ...(ship === null ? [] : [`ship:${ship}`])].join("|");
  return createHash("sha256").update(all).digest("base64url").slice(0, 32);
}
