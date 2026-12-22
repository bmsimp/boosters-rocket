import "server-only";
import type { ReactNode } from "react";
import { ConfirmDialog } from "@/app/components/ui";
import { stuckOrders } from "./close";
import { cancelStuckOrderAction } from "./order-actions";

/**
 * Cancel this order, on Store orders' rows of orders QuickBooks holds no invoice for (the slot `store.stuckOrders`): the
 * booster table's press and words, and why this one can't be paid. Its action asks QuickBooks again before anything.
 */
export async function stuckOrderPresses(orders: readonly { id: string; familyName: string }[]): Promise<Map<string, ReactNode>> {
  const stuck = await stuckOrders(orders.map((o) => o.id));
  return new Map(orders.filter((o) => stuck.has(o.id)).map((o) => [o.id, (
    <ConfirmDialog key={o.id} label="Cancel this order" context={o.familyName} variant="danger" size="sm" cancelLabel="Keep the order" busyLabel="Cancelling…"
      consequence="QuickBooks has no invoice for this order. Its items go back in the store, and the family sees it as cancelled." act={cancelStuckOrderAction.bind(null, o.id)} />
  )]));
}
