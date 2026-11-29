import type { HomeLine } from "@/plugins/types";
import { ordersToHandOut } from "@/lib/store/staff";
import { storeWhere } from "@/lib/store/where";

/** The staff home's store line (the store spec, section 3): paid orders still to hand out, while the club has a store. A count only. */
export async function storeHomeLines(): Promise<HomeLine[]> {
  if ((await storeWhere()).kind === "none") return [];
  const n = await ordersToHandOut();
  if (n === 0) return [];
  return [{ key: "store-orders", words: `${n} store ${n === 1 ? "order" : "orders"} to hand out`, detail: "Paid and waiting at the booster table.", href: "/staff/store/orders", link: "See store orders" }];
}
