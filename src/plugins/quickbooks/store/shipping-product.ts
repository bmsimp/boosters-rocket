// Staff only: the QuickBooks product shipping is billed as (docs/superpowers/specs/2026-12-22-store-shipping-design.md,
// slice H4), the slot `store.shippingProduct`: the first field of Store settings' Shipping card. The core keeps the choice in
// `store.shipping`, with the company it is of. The choices are QuickBooks' products as last read (`qbo_item`), in the
// company the roster was read from; their names are QuickBooks text, drawn as text only. No parent code may import it
// (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import "server-only";
import { and, eq } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboItem } from "@/lib/db/schema";
import type { ShippingProduct } from "@/lib/store/shipping-rules";
import type { StoreItemProduct } from "@/plugins/types";
import { isQboId } from "@/plugins/quickbooks/connection/client";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import { listItems } from "@/plugins/quickbooks/money/items";
import { billable, sendsShipTo, SHIPPING_TYPES } from "./shipping";

/** The products shipping can be billed as: active, and neither counted, a category nor a bundle. */
export async function shippingChoices(): Promise<StoreItemProduct[]> {
  return (await listItems()).filter((i) => i.active && (SHIPPING_TYPES as readonly (string | null)[]).includes(i.type)).map((i) => ({ value: i.qboId, label: i.name, active: true }));
}

/** The product kept, by its name as last read; `active` false once it can't be billed. Null for another company's. */
export async function shippingChosen(product: ShippingProduct, tx?: Tx): Promise<StoreItemProduct | null> {
  const source = await getRosterSource(tx);
  if (source === null || product.scope !== source) return null;
  const [row] = await (tx ?? db).select({ name: qboItem.name, active: qboItem.active, type: qboItem.type }).from(qboItem).where(and(eq(qboItem.qboId, product.id), eq(qboItem.realmId, source)));
  return { value: product.id, label: row?.name ?? `The product numbered ${product.id}`, active: row?.active === true && (SHIPPING_TYPES as readonly (string | null)[]).includes(row.type) };
}

/** A choice from the page, looked up again: only a product the list offers now, of the roster's company. */
export async function checkShippingProduct(value: string, tx: Tx): Promise<{ ok: true; product: ShippingProduct; name: string } | { ok: false; error: string }> {
  const source = await getRosterSource(tx);
  const [row] = source !== null && isQboId(value) ? await tx.select({ name: qboItem.name }).from(qboItem).where(and(eq(qboItem.qboId, value), billable(source))) : [];
  if (source === null || !row) return { ok: false, error: "Shipping can't be billed as that QuickBooks product now. Choose another." };
  return { ok: true, product: { id: value, scope: source }, name: row.name };
}

/** What staff should know of the address, while it goes on the invoice. */
export async function shippingNote(): Promise<string | null> {
  const source = await getRosterSource();
  return source !== null && (await sendsShipTo(source)) ? "Each shipped order's address goes on its invoice, and QuickBooks keeps it." : null;
}
