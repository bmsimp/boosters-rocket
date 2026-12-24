// Staff only: opening and closing the public shop, and its words for picking up (docs/superpowers/specs/
// 2026-12-22-public-shop-design.md, section 3), an Admin's alone. It decides what anyone at all can buy, so no parent
// code may import it (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts). Each write is one transaction with
// its audit row. A checkout reads where the store is and then this setting, both FOR SHARE; every write here takes them
// in that order, this one FOR UPDATE, so once a close commits no new order is made.
import "server-only";
import { eq } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { canSellPublicly, shopSetting, type ShopSetting } from "./public-shop";
import { PICK_UP_MAX, PUBLIC_SHOP_KEY, sourceText } from "./rules";
import { itemsShown } from "./shown";
import type { Done, StaffOp } from "./staff";
import { holdStoreWhere, storeWhere, type StoreWhere } from "./where";

export const NO_PUBLIC_SHOP = "The public shop is only for a store in Square or Stripe.";
const NEEDS_PICK_UP = "Say how buyers pick up their orders first.";
const TOO_LONG = `How to pick up can have ${PICK_UP_MAX} characters at most.`;

/** What stops the shop from opening: its service isn't connected, or no item would be sold there. Null when nothing does. */
export type ShopMissing = "connection" | "items" | null;
const connected = async (w: StoreWhere): Promise<boolean> => w.kind === "provider" && ((await w.plugin.slots["store.connect"]?.status())?.connected ?? false);

/** The Public shop card on Store settings; null for a store that can't sell to the public. */
export async function publicShopForStaff(): Promise<(ShopSetting & { items: number; missing: ShopMissing }) | null> {
  const w = await storeWhere();
  if (!canSellPublicly(w)) return null;
  const [s, items, on] = await Promise.all([shopSetting(), itemsShown(w, "public"), connected(w)]);
  return { ...s, items: items.length, missing: !on ? "connection" : items.length === 0 ? "items" : null };
}

/** The setting's row, made if there is none and taken FOR UPDATE, as it stands. */
async function take(tx: Tx): Promise<ShopSetting> {
  await tx.insert(setting).values({ key: PUBLIC_SHOP_KEY, value: await shopSetting(tx) }).onConflictDoNothing();
  await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, PUBLIC_SHOP_KEY)).for("update");
  return shopSetting(tx);
}
const save = (tx: Tx, value: ShopSetting) => tx.update(setting).set({ value, updatedAt: new Date() }).where(eq(setting.key, PUBLIC_SHOP_KEY));

/** Opens the shop, with how its orders are picked up. `store.public.opened`. */
export async function openPublicShop(typed: string, op: StaffOp): Promise<Done> {
  const pickUp = sourceText(typed, PICK_UP_MAX + 1);
  if (pickUp === "") return { ok: false, errors: [NEEDS_PICK_UP] };
  if (pickUp.length > PICK_UP_MAX) return { ok: false, errors: [TOO_LONG] };
  // Asked before the transaction: a plugin may read more than this portal's own rows to answer.
  if (canSellPublicly(await storeWhere()) && !(await connected(await storeWhere()))) return { ok: false, errors: ["The store isn't connected, so nobody could pay. Connect it first."] };
  return db.transaction(async (tx) => {
    await holdStoreWhere(tx);
    const before = await take(tx), w = await storeWhere(tx);
    if (!canSellPublicly(w)) return { ok: false as const, errors: [NO_PUBLIC_SHOP] };
    if (before.open) return { ok: false as const, errors: ["The shop is already open. Reload the page."] };
    if ((await itemsShown(w, "public", tx)).length === 0) return { ok: false as const, errors: ["No item is sold there yet. Choose items first."] };
    await save(tx, { open: true, pickUp });
    await writeAudit({ actor: op.actor, action: "store.public.opened", permission: op.permission, before, after: { open: true, pickUp }, ip: op.ip }, tx);
    return { ok: true as const, message: "The shop is open. Anyone with the address can buy." };
  });
}

/** Saves how orders are picked up, while the shop is open or closed. `store.public.changed`. */
export async function savePickUp(typed: string, op: StaffOp): Promise<Done> {
  const pickUp = sourceText(typed, PICK_UP_MAX + 1);
  if (pickUp === "") return { ok: false, errors: [NEEDS_PICK_UP] };
  if (pickUp.length > PICK_UP_MAX) return { ok: false, errors: [TOO_LONG] };
  return db.transaction(async (tx) => {
    await holdStoreWhere(tx);
    const before = await take(tx);
    if (!canSellPublicly(await storeWhere(tx))) return { ok: false as const, errors: [NO_PUBLIC_SHOP] };
    if (before.pickUp === pickUp) return { ok: true as const, message: "Nothing changed." };
    await save(tx, { ...before, pickUp });
    await writeAudit({ actor: op.actor, action: "store.public.changed", permission: op.permission, before: { pickUp: before.pickUp }, after: { pickUp }, ip: op.ip }, tx);
    return { ok: true as const, message: "Saved. Every order page shows it now." };
  });
}

/** Closes the shop, in the caller's transaction, which holds where the store is: the press below, and a move of the store (setStoreWhere()). False when it was closed. */
export async function closeShopIn(tx: Tx, op: StaffOp): Promise<boolean> {
  const before = await take(tx);
  if (!before.open) return false;
  await save(tx, { ...before, open: false });
  await writeAudit({ actor: op.actor, action: "store.public.closed", permission: op.permission, before: { open: true }, after: { open: false }, ip: op.ip }, tx);
  return true;
}

/** Closes the shop: no new order is made, and those waiting for payment carry on. `store.public.closed`. */
export async function closePublicShop(op: StaffOp): Promise<Done> {
  return db.transaction(async (tx) => {
    await holdStoreWhere(tx);
    return (await closeShopIn(tx, op)) ? { ok: true as const, message: "The shop is closed. Orders already placed carry on." } : { ok: false as const, errors: ["The shop is already closed. Reload the page."] };
  });
}
