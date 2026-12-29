import "server-only";
import { stuckOrders } from "./close";
import { cancelStuckOrderAction } from "./order-actions";

/**
 * Cancel this order, in Store orders' row menu for orders QuickBooks holds no invoice for (the slot `store.stuckOrders`):
 * what its confirm says, with why this one can't be paid, and its action, which asks QuickBooks again before anything.
 */
export async function stuckOrderPresses(orders: readonly { id: string; familyName: string }[]) {
  const stuck = await stuckOrders(orders.map((o) => o.id));
  return new Map(orders.filter((o) => stuck.has(o.id)).map((o) => [o.id, {
    consequence: "QuickBooks has no invoice for this order. Its items go back in the store, and the family sees it as cancelled.",
    act: cancelStuckOrderAction.bind(null, o.id),
  }]));
}
