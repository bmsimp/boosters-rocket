import "server-only";
import type { ReactNode } from "react";
import { CancelStuckOrder } from "./cancel-stuck-order";
import { stuckOrders } from "./close";
import { cancelStuckOrderAction } from "./order-actions";

/**
 * Cancel this order, on Store orders' rows of orders QuickBooks holds no invoice for (the slot `store.stuckOrders`): the
 * booster table's press and words, and why this one can't be paid. Its action asks QuickBooks again before anything.
 */
export async function stuckOrderPresses(orders: readonly { id: string; familyName: string }[]): Promise<Map<string, ReactNode>> {
  const stuck = await stuckOrders(orders.map((o) => o.id));
  return new Map(orders.filter((o) => stuck.has(o.id)).map((o) => [o.id, <CancelStuckOrder key={o.id} familyName={o.familyName} act={cancelStuckOrderAction.bind(null, o.id)} />]));
}
