"use server";
import { beforeSignInAction } from "@/lib/guards";
import { BUYER_FIELDS, checkBuyer, checkoutShop, priceShopBag, type BuyerErrors, type BuyerField, type ShopBag, type ShopPick } from "@/lib/store/shop-checkout";
import { checkShopOrder, type ShopChecked } from "@/lib/store/shop-order";
import { MAX_BAG_LINES, SHOP_MAX_QUANTITY } from "@/lib/store/rules";
import { isUuid } from "@/lib/seasons/ids";

// The public shop's three presses (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 5), for anyone, with
// no sign-in and no session read: the third file beforeSignInAction() is allowed in (tests/integration/invariants.test.ts).
// Every argument comes from the browser, whatever its type says, and is checked here before the library sees it. Whose
// order it is comes from the order's own signed link, or from nobody: no argument names a family or a person's record.
const NOT_FROM_PAGE = { ok: false as const, errors: ["That didn't go through. Reload the page and try again."] };
const plain = (v: unknown, keys: readonly string[]): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every((k) => k in v);

/** The browser's bag: sizes by id, each once, 1 to 10 of each, at most 30. Null for anything else. */
function picksFrom(v: unknown): ShopPick[] | null {
  if (!Array.isArray(v) || v.length > MAX_BAG_LINES) return null;
  const picks: ShopPick[] = [];
  for (const p of v as unknown[]) {
    if (!plain(p, ["optionId", "quantity"])) return null;
    const { optionId, quantity } = p;
    if (!isUuid(optionId) || !Number.isInteger(quantity) || (quantity as number) < 1 || (quantity as number) > SHOP_MAX_QUANTITY || picks.some((x) => x.optionId === optionId)) return null;
    picks.push({ optionId, quantity: quantity as number });
  }
  return picks;
}

/** What the browser's bag holds and costs now. Reads the shop's items and writes nothing. */
export const priceShopBagAction = beforeSignInAction(async (_ctx, bag: unknown): Promise<{ ok: true; bag: ShopBag } | { ok: false; errors: string[] }> => {
  const picks = picksFrom(bag);
  return picks ? { ok: true, bag: await priceShopBag(picks) } : NOT_FROM_PAGE;
});

/** Checks out the browser's bag for the buyer named, and answers where to pay. */
export const checkoutShopAction = beforeSignInAction(async (ctx, bag: unknown, seenStamp: unknown, about: unknown, pressId: unknown): Promise<{ ok: true; go: string } | { ok: false; errors: string[]; fields?: BuyerErrors; again?: true }> => {
  const picks = picksFrom(bag);
  if (!picks || picks.length === 0 || typeof seenStamp !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(seenStamp) || !isUuid(pressId)
    || !plain(about, BUYER_FIELDS) || !BUYER_FIELDS.every((f) => typeof about[f] === "string" && (about[f] as string).length <= 400)) return NOT_FROM_PAGE;
  const checked = checkBuyer(about as Record<BuyerField, string>);
  if (!checked.ok) return { ok: false, errors: Object.values(checked.fields), fields: checked.fields };
  return checkoutShop({ picks, seenStamp, buyer: checked.buyer, pressId, ip: ctx.ip });
});

/** Check again, on the order its own link opens. */
export const checkShopOrderAction = beforeSignInAction((ctx, link: unknown): Promise<ShopChecked> => checkShopOrder(link, ctx.ip));
