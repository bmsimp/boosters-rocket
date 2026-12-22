"use server";
import { revalidatePath } from "next/cache";
import { pluginAction } from "@/lib/guards";
import { isUuid } from "@/lib/seasons/ids";
import { cancelStuckOrder } from "@/plugins/quickbooks/store/close";

// Cancel this order, for a store order QuickBooks holds no invoice for (issue #188), for staff who may change store
// orders, refused while QuickBooks is off. The id comes from the browser: cancelStuckOrder() looks it up and checks it.
const P = "Store.Orders.ReadWrite" as const;
type Done = { ok: true; message: string } | { ok: false; errors: string[] };

export const cancelStuckOrderAction = pluginAction("quickbooks", P, async (ctx, id: unknown): Promise<Done> => {
  if (!isUuid(id)) return { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
  const r = await cancelStuckOrder(id, ctx.staffUserId, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: P });
  revalidatePath("/staff/store/orders");
  if (r.ok) { revalidatePath("/staff"); revalidatePath("/staff/roster", "layout"); revalidatePath("/store", "layout"); }
  return r;
});
