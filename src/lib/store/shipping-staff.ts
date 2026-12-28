// Staff only: the club's choice to ship store orders, and which items can go (docs/superpowers/specs/
// 2026-12-22-store-shipping-design.md, section 3). It changes what every family can buy and what it pays, so no parent
// code may import it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts). Each write is one transaction with
// its audit row, holding where the store is as the other item writes do.
import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { setting, storeItem } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { typedCents } from "@/lib/seasons/setup";
import { clubShips, shippingSetting, wayShips } from "./shipping";
import { MAX_SHIP_CENTS, SHIPS_WORDS, STORE_SHIPPING_KEY, type ItemShips, type ShippingProduct, type ShippingSetting } from "./shipping-rules";
import { shippingSaid } from "./shipping-off";
import { NO_STORE, type Done, type StaffOp } from "./staff";
import { holdStoreWhere, payWayOf, sourceOf, storeWhere, type PayWay } from "./where";

/** Said when the club's store can't ship: how families pay for it can't charge for shipping. */
const CANT_SHIP = "The club's store can't ship orders now. Reload the page.";
/** Said when shipping is off: an item's shipping isn't asked. */
export const NOT_SHIPPING = "The club isn't shipping orders now. Reload the page.";

/** An amount from $0.00 to $100.00, as typed; null for anything else. */
function amount(raw: string): number | null {
  if (/^\$?0{1,9}(\.0{0,2})?$/.test(raw.trim())) return 0;
  const cents = typedCents(raw);
  return cents !== null && cents <= MAX_SHIP_CENTS ? cents : null;
}

/** Shipping's fields as Store settings sends them. `product`: the books' product shipping is billed as, "" for none; left out where the store needs none. */
export type ShippingInput = { on: boolean; flat: string; heavy: string; product?: string | null };
/** The answer, naming the field that is wrong when one is. */
export type ShippingDone = Done & { field?: "product" | "flat" | "heavy" };

/** The books' field for the product shipping is billed as, while the store is paid through books that have one. */
const shippingProductOf = (way: PayWay | null) => (way?.kind === "accounting" && wayShips(way) ? way.plugin.slots["store.shippingProduct"] ?? null : null);
type ProductSlot = NonNullable<ReturnType<typeof shippingProductOf>>;

/**
 * The product to keep: the one chosen, looked up again in the books' list. Turning shipping on needs one; turning it off
 * never waits for one, so the product kept stays when the choice no longer holds.
 */
async function productFor(slot: ProductSlot, input: ShippingInput, had: ShippingProduct | undefined, tx: Tx): Promise<{ ok: true; product?: ShippingProduct } | { ok: false; error: string }> {
  if (!input.product) return input.on ? { ok: false, error: `Choose the ${slot.label} shipping is billed as.` } : { ok: true };
  const r = await slot.check(input.product, tx);
  if (r.ok) return { ok: true, product: r.product };
  return input.on ? r : { ok: true, product: had };
}

/** The setting as its audit row says it, the product by its name in the books too. */
const said = async (s: ShippingSetting, slot: ProductSlot | null, tx: Tx) => shippingSaid(s, s.product ? (await slot?.chosen(s.product, tx))?.label ?? null : undefined);

/** The Shipping card's field for the product, for a store paid through books that need one: its choices, the one kept, whether it can still be billed, and what staff should know of the address. Null for any other store. */
export async function shippingProductField(way: PayWay | null, setting: ShippingSetting) {
  const slot = shippingProductOf(way);
  if (!slot) return null;
  const [choices, kept, note] = await Promise.all([slot.choices(), setting.product ? slot.chosen(setting.product) : null, slot.note()]);
  return { label: slot.label, hint: slot.hint, empty: slot.empty, note, choices: choices.map((c) => ({ value: c.value, label: c.label })),
    value: kept?.active ? kept.value : "", gone: kept && !kept.active ? kept.label : null };
}

/**
 * Saves whether the club ships orders, the flat amount an order, the extra for each heavy piece, and, where the store is
 * paid through books that bill shipping as one of their products, which. It can be turned on only while families pay
 * online through a plugin that can charge for shipping, with that product chosen; it can always be turned off.
 * `store.shipping.changed`, with the amounts and the product before and after.
 */
export async function saveShipping(input: ShippingInput, op: StaffOp): Promise<ShippingDone> {
  const flatCents = amount(input.flat), heavyCents = amount(input.heavy);
  if (flatCents === null) return { ok: false, field: "flat", errors: ["Enter the flat amount in dollars and cents, from 0.00 to 100.00."] };
  if (heavyCents === null) return { ok: false, field: "heavy", errors: ["Enter the heavy extra in dollars and cents, from 0.00 to 100.00."] };
  return db.transaction(async (tx) => {
    await holdStoreWhere(tx);
    const way = await payWayOf(await storeWhere(tx), tx);
    if (input.on && !wayShips(way)) return { ok: false as const, errors: [CANT_SHIP] };
    // The row first, so two Admins saving at once are one after the other and each audit row says what it changed.
    await tx.insert(setting).values({ key: STORE_SHIPPING_KEY, value: await shippingSetting(tx) }).onConflictDoNothing();
    await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, STORE_SHIPPING_KEY)).for("update");
    const before = await shippingSetting(tx);
    const slot = shippingProductOf(way);
    // Another way to pay has no such product; while there is none at all, the one kept stays to start from.
    const chosen = slot ? await productFor(slot, input, before.product, tx) : { ok: true as const, product: wayShips(way) ? undefined : before.product };
    if (!chosen.ok) return { ok: false as const, field: "product" as const, errors: [chosen.error] };
    const { product } = chosen;
    const after: ShippingSetting = { on: input.on, flatCents, heavyCents, ...(product ? { product } : {}) };
    if (before.on === after.on && before.flatCents === flatCents && before.heavyCents === heavyCents && before.product?.id === product?.id && before.product?.scope === product?.scope) return { ok: true as const, message: "Nothing changed." };
    await tx.update(setting).set({ value: after, updatedAt: new Date() }).where(eq(setting.key, STORE_SHIPPING_KEY));
    await writeAudit({ actor: op.actor, action: "store.shipping.changed", permission: op.permission, before: await said(before, slot, tx), after: await said(after, slot, tx), ip: op.ip }, tx);
    return { ok: true as const, message: !after.on ? "Shipping is off. Families pick orders up." : before.on ? "Saved. New orders pay this." : "Shipping is on. Next, choose which items can ship." };
  });
}

/** Says whether one item can ship: one row of Store items' Change shipping, checked again as an item its source still sells. */
export async function setItemShips(id: string, ships: ItemShips, op: StaffOp): Promise<Done> {
  return db.transaction(async (tx) => {
    await holdStoreWhere(tx);
    const w = await storeWhere(tx);
    const source = sourceOf(w);
    if (!source) return { ok: false as const, errors: [NO_STORE] };
    if (!(await clubShips(w, tx))) return { ok: false as const, errors: [NOT_SHIPPING] };
    const [row] = await tx.select({ ships: storeItem.ships }).from(storeItem)
      .where(and(eq(storeItem.id, id), eq(storeItem.source, source), isNull(storeItem.goneAt))).for("update");
    if (!row) return { ok: false as const, errors: ["It isn't in the store any more."] };
    if (row.ships === ships) return { ok: false as const, errors: [`Its shipping is already ${SHIPS_WORDS[ships]}.`] };
    await tx.update(storeItem).set({ ships, updatedAt: new Date() }).where(eq(storeItem.id, id));
    await writeAudit({ actor: op.actor, action: "store.item.shipping_changed", permission: op.permission, targetType: "store_item", targetId: id, before: { ships: row.ships }, after: { ships }, ip: op.ip }, tx);
    return { ok: true as const, message: `Changed to ${SHIPS_WORDS[ships]}.` };
  });
}
