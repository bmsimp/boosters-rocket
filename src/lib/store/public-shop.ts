// The public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md): whether it is open, and what it shows to
// someone who isn't signed in. It reads no family, student, guardian or session, and imports nothing that does
// (tests/integration/public-shop.test.ts). One setting, `store.public`, closed until an Admin opens it on Store settings
// (./public-shop-staff.ts).
import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { PICK_UP_MAX, PUBLIC_SHOP_KEY } from "./rules";
import { itemShown, itemsShown, photoShown, type ShopItem } from "./shown";
import { storeWhere, type StoreWhere } from "./where";

/** What `store.public` holds: open or closed, and how a buyer picks an order up. */
const stored = z.object({ open: z.boolean(), pickUp: z.string().max(PICK_UP_MAX) });
export type ShopSetting = z.infer<typeof stored>;

/** A store that can sell to the public: a store plugin's (Square, Stripe), never the books' or the portal's own. */
export const canSellPublicly = (w: StoreWhere): boolean => w.kind === "provider" && w.plugin.kind === "store";

/** The setting as stored: closed, with no words, when nothing (or nothing readable) is. */
export async function shopSetting(tx?: Tx): Promise<ShopSetting> {
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, PUBLIC_SHOP_KEY));
  const s = stored.safeParse(row?.value);
  return s.success ? s.data : { open: false, pickUp: "" };
}

/** How a buyer picks an order up, in staff's words as they are now, whether or not the shop is open. */
export const shopPickUp = async (): Promise<string> => (await shopSetting()).pickUp;

/** The store the public shop sells from while it is open; null while it is closed, or the store can't sell to the public. */
export async function openShop(tx?: Tx): Promise<StoreWhere | null> {
  if (!(await shopSetting(tx)).open) return null;
  const w = await storeWhere(tx);
  return canSellPublicly(w) ? w : null;
}

/** The shop's items, in staff's order; null while it is closed. */
export async function publicItems(): Promise<ShopItem[] | null> {
  const w = await openShop();
  return w && itemsShown(w, "public");
}

/** One of the shop's items by the id in the address: "closed" while the shop is, null for any other id. */
export async function publicItem(itemId: unknown): Promise<ShopItem | "closed" | null> {
  const w = await openShop();
  return w ? itemShown(w, "public", itemId) : "closed";
}

/** The photo of one of the shop's items; null for anything else, and for every photo while the shop is closed. */
export async function publicPhoto(photoId: unknown) {
  const w = await openShop();
  return w && photoShown(w, "public", photoId);
}
