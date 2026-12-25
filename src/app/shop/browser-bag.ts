"use client";
import { useSyncExternalStore } from "react";

/**
 * A buyer's bag, kept in this browser tab alone (sessionStorage) until they check out: which size of which item, and how
 * many. No name, no price: the server names and prices it at every look, and drops what the shop doesn't sell.
 */
export type BagPick = { itemId: string; optionId: string; quantity: number };
const KEY = "shop-bag", CHANGED = "shop-bag-changed";
/** A press that got no answer. The portal's own words tell people to sign out and back in, and a buyer never signed in. */
export const SHOP_FAILED = "That didn't go through. Check your connection and try again.";
/** The server checks the same two numbers again (src/lib/store/rules.ts). */
export const PER_SIZE = 10, LINES = 30;

const isPick = (p: unknown): p is BagPick => {
  const x = (p ?? {}) as Record<string, unknown>;
  return typeof x.itemId === "string" && typeof x.optionId === "string" && Number.isInteger(x.quantity) && (x.quantity as number) >= 1 && (x.quantity as number) <= PER_SIZE;
};

export function readBag(): BagPick[] {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter(isPick).slice(0, LINES) : [];
  } catch { return []; }
}

/** Keeps the bag; false when this browser won't. */
export function writeBag(bag: readonly BagPick[]): boolean {
  try {
    if (bag.length === 0) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, JSON.stringify(bag.map(({ itemId, optionId, quantity }) => ({ itemId, optionId, quantity }))));
    window.dispatchEvent(new Event(CHANGED));
    return true;
  } catch { return false; }
}

const subscribe = (f: () => void) => { window.addEventListener(CHANGED, f); return () => window.removeEventListener(CHANGED, f); };

/** How many pieces are in the bag; 0 until the page runs. */
export const useBagPieces = (): number => useSyncExternalStore(subscribe, () => readBag().reduce((n, p) => n + p.quantity, 0), () => 0);
