import type { HomeLine } from "@/plugins/types";
import { ordersToHandOut, ordersToShip } from "@/lib/store/staff";
import { storeWhere } from "@/lib/store/where";

/**
 * The staff home's store lines (the store spec, section 3; the shipping spec, section 3): paid orders still to hand out,
 * while the club has a store, and paid orders still to send, whatever the club's store is now. Counts only.
 */
export async function storeHomeLines(): Promise<HomeLine[]> {
  const [handOut, ship] = await Promise.all([(await storeWhere()).kind === "none" ? 0 : ordersToHandOut(), ordersToShip()]);
  const orders = (n: number) => `${n} store ${n === 1 ? "order" : "orders"}`;
  return [
    ...(handOut > 0 ? [{ key: "store-orders", words: `${orders(handOut)} to hand out`, detail: "Paid and waiting at the booster table.", href: "/staff/store/orders", link: "See store orders" }] : []),
    ...(ship > 0 ? [{ key: "store-orders-to-ship", words: `${orders(ship)} to ship`, detail: "Paid and waiting to be sent.", href: "/staff/store/orders?show=ship", link: "See orders to ship" }] : []),
  ];
}
