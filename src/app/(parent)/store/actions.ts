"use server";
import { revalidatePath } from "next/cache";
import { parentAction, type ParentCtx } from "@/lib/guards";
import { isUuid } from "@/lib/seasons/ids";
import { addToBag, checkoutBag, putCodeInBag, setBagQuantity, takeCodeOut, type Shopper } from "@/lib/store/bag";
import { checkMyOrder } from "@/lib/store/states";
import { MAX_QUANTITY, sourceText } from "@/lib/store/rules";
import { ADDRESS_FIELDS, checkAddress, NO_ADDRESS, startAddress, type ShipAddress } from "@/lib/store/shipping-rules";
import { readMyDetails, whoseDetailsNow } from "@/lib/parents/my-family";

// The club store's presses for the signed-in parent (docs/superpowers/specs/2026-11-29-store-plugin-design.md,
// section 2). Whose bag and whose orders is decided from the session alone (ctx.familyId): no argument names a family.
// Each argument comes from the browser, whatever its type says, and is checked here before the library sees it; the
// library then looks every id up within the session's family, or among the items shown now.
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const shopper = (ctx: ParentCtx): Shopper => ({ familyId: ctx.familyId, parentId: ctx.parentId, email: ctx.email, ip: ctx.ip });
const quantity = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_QUANTITY;
const refresh = () => { for (const p of ["/store", "/store/bag", "/"]) revalidatePath(p); };

/** Adds sizes of one item to the family's bag, for one person ("family" or a student's id). */
export const addToBagAction = parentAction(async (ctx, itemId: unknown, picks: unknown, forKey: unknown): Promise<Done> => {
  if (!isUuid(itemId) || typeof forKey !== "string" || forKey.length > 40 || !Array.isArray(picks) || picks.length === 0 || picks.length > 60) return NOT_FROM_PAGE;
  const clean: { optionId: string; quantity: number }[] = [];
  for (const p of picks as unknown[]) {
    if (typeof p !== "object" || p === null) return NOT_FROM_PAGE;
    const { optionId, quantity: q } = p as Record<string, unknown>;
    if (!isUuid(optionId) || !quantity(q) || clean.some((c) => c.optionId === optionId)) return NOT_FROM_PAGE;
    clean.push({ optionId, quantity: q });
  }
  const r = await addToBag(shopper(ctx), itemId, clean, forKey);
  if (r.ok) refresh();
  return r.ok ? { ok: true, message: r.message } : r;
});

/** Changes how many of one line of the family's bag (0 takes it out). */
export const setBagQuantityAction = parentAction(async (ctx, lineId: unknown, q: unknown): Promise<Done> => {
  if (!isUuid(lineId) || !quantity(q)) return NOT_FROM_PAGE;
  const r = await setBagQuantity(shopper(ctx), lineId, q);
  if (r.ok) refresh();
  return r;
});

/** Keeps the discount code typed with the family's bag, if it works for it. */
export const putCodeInBagAction = parentAction(async (ctx, typed: unknown): Promise<Done> => {
  if (typeof typed !== "string" || typed.length > 100) return NOT_FROM_PAGE;
  const r = await putCodeInBag(shopper(ctx), typed);
  if (r.ok) refresh();
  return r;
});

/** Takes the discount code out of the family's bag. */
export const removeCodeAction = parentAction(async (ctx): Promise<Done> => {
  const r = await takeCodeOut(shopper(ctx));
  refresh();
  return r;
});

/** The address typed on the Bag page, its parts as one line of plain text each; null for anything the page doesn't send. */
function typedAddress(v: unknown): ShipAddress | null {
  if (typeof v !== "object" || v === null || Array.isArray(v) || Object.keys(v).length !== ADDRESS_FIELDS.length) return null;
  const given = v as Record<string, unknown>;
  if (!ADDRESS_FIELDS.every((f) => typeof given[f] === "string" && (given[f] as string).length <= 400)) return null;
  return Object.fromEntries(ADDRESS_FIELDS.map((f) => [f, sourceText(given[f], 400, { oneLine: true })])) as ShipAddress;
}

/** The address Ship it starts from: the signed-in guardian's own, as the portal holds it. Asked for once Ship it is chosen, so the page never carries one it doesn't show. */
export const shipStartAction = parentAction(async (ctx): Promise<ShipAddress> => {
  const mine = await readMyDetails(ctx, await whoseDetailsNow());
  return mine ? startAddress(mine.name, mine.values) : NO_ADDRESS;
});

/**
 * Checks out the family's whole bag. `seenStamp`: the bag's stamp as the Bag page drew it, for the choice made there.
 * `shipTo`: the address to ship it to, or null to pick it up; it names no one's record, and is kept with this order
 * alone. Answers where to go next.
 */
export const checkoutAction = parentAction(async (ctx, seenStamp: unknown, shipTo: unknown = null): Promise<{ ok: true; go: string } | { ok: false; errors: string[] }> => {
  if (typeof seenStamp !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(seenStamp)) return NOT_FROM_PAGE as { ok: false; errors: string[] };
  let to: ShipAddress | null = null;
  if (shipTo !== null) {
    const typed = typedAddress(shipTo);
    if (!typed) return NOT_FROM_PAGE as { ok: false; errors: string[] };
    const checked = checkAddress(typed);
    if (!checked.ok) return { ok: false, errors: Object.values(checked.errors) };
    to = checked.address;
  }
  const r = await checkoutBag(shopper(ctx), seenStamp, to);
  refresh();
  return r.ok ? { ok: true, go: r.go } : r;
});

/** "Check again" on one of the family's own orders waiting for payment. */
export const checkOrderAction = parentAction(async (ctx, orderId: unknown): Promise<Done> => {
  if (!isUuid(orderId)) return NOT_FROM_PAGE;
  const r = await checkMyOrder(shopper(ctx), orderId);
  revalidatePath(`/store/orders/${orderId}`);
  return r;
});
