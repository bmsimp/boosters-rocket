// Shipping a store order (docs/superpowers/specs/2026-12-22-store-shipping-design.md): the club's choice, whether a bag
// may be shipped and what it pays, and the one way an order's address is removed. Reads the club's setting and the bag
// it is handed; the only family data here is the addresses removed, by order, and nothing of them is returned or
// audited. Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { eq, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/lib/db/client";
import { setting, storeOrderAddress } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { MAX_SHIP_CENTS, NO_SHIPPING, STORE_SHIPPING_KEY, shipCents, type ItemShips, type ShippingSetting } from "./shipping-rules";
import { payWayOf, type PayWay, type StoreWhere } from "./where";

const cents = z.number().int().min(0).max(MAX_SHIP_CENTS);
// A value from before the product was kept has none, and reads as none.
const stored = z.object({ on: z.boolean(), flatCents: cents, heavyCents: cents, product: z.object({ id: z.string().min(1).max(40), scope: z.string().min(1).max(40) }).optional() });

/** The club's choice as stored; off when nothing (or nothing readable) is. */
export async function shippingSetting(tx?: Tx): Promise<ShippingSetting> {
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, STORE_SHIPPING_KEY));
  const v = stored.safeParse(row?.value);
  return v.success ? v.data : NO_SHIPPING;
}

/** Whether this way to pay can charge for shipping: the plugin says so (`store.checkout`'s `ships`). Never at the booster table. */
export const wayShips = (way: PayWay | null): boolean => way !== null && way.kind !== "table" && way.plugin.slots["store.checkout"]?.ships === true;

/** Whether it can charge for it just now too: nothing it needs chosen is missing or gone (`store.checkout`'s `shipsNow`). */
export async function wayShipsNow(way: PayWay | null, tx?: Tx): Promise<boolean> {
  if (way === null || way.kind === "table" || !wayShips(way)) return false;
  return (await way.plugin.slots["store.checkout"]?.shipsNow?.(tx)) ?? true;
}

/** Whether the club ships now: it turned shipping on, and its store can just now. */
export const clubShips = async (w: StoreWhere, tx?: Tx): Promise<boolean> => (await shippingSetting(tx)).on && (await wayShipsNow(await payWayOf(w, tx), tx));

/** What a bag is offered: nothing (the club doesn't ship, or can't just now, or the bag is paid at the booster table), why it can only be picked up, or what shipping it costs. */
export type BagShipping = { kind: "none" } | { kind: "pickup_only"; items: string[]; more: boolean } | { kind: "offered"; cents: number };

/** Works out what a bag is offered, from its own lines and how this family pays for it. The bag's page and its checkout both ask this. */
export async function bagShipping(lines: readonly { itemName: string; ships: ItemShips; quantity: number }[], way: PayWay | null, tx?: Tx): Promise<BagShipping> {
  if (lines.length === 0 || !wayShips(way)) return { kind: "none" };
  const s = await shippingSetting(tx);
  if (!s.on || !(await wayShipsNow(way, tx))) return { kind: "none" };
  const amount = shipCents(lines, s);
  if (amount !== null) return { kind: "offered", cents: amount };
  return { kind: "pickup_only", items: [...new Set(lines.filter((l) => l.ships === "no").map((l) => l.itemName))], more: lines.some((l) => l.ships !== "no") };
}

/**
 * Removes the addresses of the orders `which` picks, each with its audit row (`store.order.address_removed`, never with
 * the address), in the caller's transaction: at once when an order closes unpaid, and by the daily clean-up
 * SHIP_ADDRESS_DAYS after it was sent or refunded. Answers how many went.
 */
export async function removeAddresses(tx: Tx, which: SQL | undefined, why: "closed_unpaid" | "past_its_time", actor: Actor): Promise<number> {
  if (!which) return 0;
  const gone = await tx.delete(storeOrderAddress).where(which).returning({ orderId: storeOrderAddress.orderId });
  for (const { orderId } of gone) await writeAudit({ actor, action: "store.order.address_removed", targetType: "store_order", targetId: orderId, after: { why } }, tx);
  return gone.length;
}

/** The address of one order that closed unpaid. */
export const removeAddressOf = (tx: Tx, orderId: string, actor: Actor): Promise<number> => removeAddresses(tx, eq(storeOrderAddress.orderId, orderId), "closed_unpaid", actor);
