"use server";
import { revalidatePath } from "next/cache";
import { staffAction } from "@/lib/guards";
import { saveShipping, type ShippingDone } from "@/lib/store/shipping-staff";
import { setStoreWhere } from "@/lib/store/staff";

// Where the club's store is (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3): an Admin's choice
// alone. The value comes from the browser and is checked again against the installed store plugins.
const WRITE = "Settings.Store.ReadWrite" as const;
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };

/** Says where the club's store is: "none", or an installed store plugin's key, which is turned on beside it. */
export const setStoreWhereAction = staffAction(WRITE, async (ctx, where: unknown): Promise<Done> => {
  if (typeof where !== "string" || !/^[a-z][a-z0-9-]{0,39}$/.test(where)) return NOT_FROM_PAGE;
  const r = await setStoreWhere(where, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: WRITE });
  if (r.ok) { revalidatePath("/staff", "layout"); revalidatePath("/", "layout"); }
  return r;
});

/** Saves whether the club ships orders, the two amounts, each as typed, and the books' product it is billed as, by its id, where the card drew that field (saveShipping() checks them all). */
export const saveShippingAction = staffAction(WRITE, async (ctx, on: unknown, flat: unknown, heavy: unknown, product: unknown = null): Promise<ShippingDone> => {
  if (typeof on !== "boolean" || typeof flat !== "string" || flat.length > 20 || typeof heavy !== "string" || heavy.length > 20) return NOT_FROM_PAGE;
  if (product !== null && (typeof product !== "string" || product.length > 40)) return NOT_FROM_PAGE;
  const r = await saveShipping({ on, flat, heavy, product }, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: WRITE });
  if (r.ok) { revalidatePath("/staff/settings/store"); revalidatePath("/staff/store/items"); revalidatePath("/store", "layout"); }
  return r;
});
