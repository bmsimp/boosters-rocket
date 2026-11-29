// The Stripe store's stock (the store spec's section 3: "with Stripe, a size's stock count is set here"). Stripe keeps
// no stock, so the portal keeps a count for each size of each product copied from Stripe, which its catalog copy
// leaves as staff set it (src/lib/store/sync.ts). Blank is not counted. Staff code only (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts); it reads no family's data.
import "server-only";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { storeItem, storeOption } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { leftOf } from "@/lib/store/rules";

/** The most a count may be. */
export const STOCK_MAX = 100_000;

export type StripeSize = { id: string; name: string; priceCents: number; stock: number | null; held: number; left: number | null };
export type StripeProduct = { id: string; name: string; shown: boolean; sizes: StripeSize[] };

/** Every product copied from Stripe that it still sells, shown ones first in their order, then the hidden by name, each with its sizes. */
export async function stripeProducts(): Promise<StripeProduct[]> {
  const items = await db.select({ id: storeItem.id, name: storeItem.name, shown: storeItem.shown }).from(storeItem)
    .where(and(eq(storeItem.source, "stripe"), isNull(storeItem.goneAt))).orderBy(desc(storeItem.shown), asc(storeItem.place), asc(storeItem.name), asc(storeItem.id));
  if (items.length === 0) return [];
  const options = await db.select().from(storeOption).where(and(inArray(storeOption.itemId, items.map((i) => i.id)), isNull(storeOption.goneAt)))
    .orderBy(asc(storeOption.place), asc(storeOption.id));
  return items.map((i) => ({
    ...i,
    sizes: options.filter((o) => o.itemId === i.id).map((o) => ({ id: o.id, name: o.name, priceCents: o.priceCents, stock: o.stock, held: o.held, left: leftOf(o) })),
  }));
}

type Done = { ok: true; message: string } | { ok: false; errors: string[] };

/**
 * Sets the count of each size of one product copied from Stripe (null: not counted), checked again here: the product
 * is Stripe's and still sold, each size is one of its own. One transaction with `store.stock.set`, naming each size's
 * count before and after. A count below what waiting orders hold leaves nothing more to buy; it never takes back an order.
 */
export async function setStripeStock(itemId: string, counts: ReadonlyMap<string, number | null>, op: { actor: Actor; ip: string | null; permission: string }): Promise<Done> {
  return db.transaction(async (tx) => {
    const [item] = await tx.select({ id: storeItem.id }).from(storeItem)
      .where(and(eq(storeItem.id, itemId), eq(storeItem.source, "stripe"), isNull(storeItem.goneAt))).for("update");
    if (!item) return { ok: false as const, errors: ["That product isn't in the store any more. Reload the page."] };
    const sizes = await tx.select({ id: storeOption.id, stock: storeOption.stock }).from(storeOption)
      .where(and(eq(storeOption.itemId, itemId), isNull(storeOption.goneAt))).orderBy(asc(storeOption.id)).for("update");
    if ([...counts.keys()].some((id) => !sizes.some((s) => s.id === id))) return { ok: false as const, errors: ["Its sizes have changed in Stripe. Reload the page."] };
    const changed = sizes.filter((s) => counts.has(s.id) && counts.get(s.id) !== s.stock);
    if (changed.length === 0) return { ok: true as const, message: "Nothing to change." };
    for (const s of changed) await tx.update(storeOption).set({ stock: counts.get(s.id) ?? null, updatedAt: new Date() }).where(eq(storeOption.id, s.id));
    await writeAudit({ actor: op.actor, action: "store.stock.set", permission: op.permission, ip: op.ip, targetType: "store_item", targetId: itemId,
      before: Object.fromEntries(changed.map((s) => [s.id, s.stock])), after: Object.fromEntries(changed.map((s) => [s.id, counts.get(s.id) ?? null])) }, tx);
    return { ok: true as const, message: "Stock saved." };
  });
}
