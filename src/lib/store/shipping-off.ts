// Staff only: shipping turned off because the store it was chosen for changed: it moved (./staff.ts, ./books-move.ts),
// or its books are another company's now (the QuickBooks plugin's change of company). In the caller's transaction, with
// the audit row. No parent code may import it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import "server-only";
import { eq } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { INSTALLED } from "@/plugins/index";
import { shippingSetting } from "./shipping";
import { STORE_SHIPPING_KEY, type ShippingSetting } from "./shipping-rules";

/** The setting as an audit row says it: the product by its number in the books, and its name there when it is known. */
export function shippingSaid(s: ShippingSetting, name?: string | null): Record<string, unknown> {
  const { product, ...rest } = s;
  return product ? { ...rest, ...(name === undefined ? {} : { product: name }), productId: product.id } : rest;
}

/** The product's name in the books it was chosen in, as last read; null when none of them can say. */
async function productName(s: ShippingSetting, tx: Tx): Promise<string | null | undefined> {
  if (!s.product) return undefined;
  for (const p of INSTALLED) {
    const kept = await p.slots["store.shippingProduct"]?.chosen(s.product, tx);
    if (kept) return kept.label;
  }
  return null;
}

/** Turns shipping off, its amounts kept to start from. `forgetProduct`: the product it was billed as goes too, and nothing changes when there is none. Whether it was on. */
export async function turnShippingOff(tx: Tx, op: { actor: Actor; permission?: string; ip: string | null }, forgetProduct = false): Promise<boolean> {
  await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, STORE_SHIPPING_KEY)).for("update");
  const before = await shippingSetting(tx);
  if (forgetProduct ? !before.product : !before.on) return false;
  const { product, ...rest } = before;
  const after: ShippingSetting = { ...rest, on: false, ...(product && !forgetProduct ? { product } : {}) };
  const name = await productName(before, tx);
  await tx.update(setting).set({ value: after, updatedAt: new Date() }).where(eq(setting.key, STORE_SHIPPING_KEY));
  await writeAudit({ actor: op.actor, action: "store.shipping.changed", permission: op.permission, before: shippingSaid(before, name), after: shippingSaid(after, name), ip: op.ip }, tx);
  return before.on;
}
