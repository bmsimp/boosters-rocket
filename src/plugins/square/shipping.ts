// Charging a store order's shipping on Square (docs/superpowers/specs/2026-12-22-store-shipping-design.md, section 6):
// one service charge on the order, named "Shipping", and the check that the order Square made has exactly that. Square is
// told the amount and the word alone: never the address or the parcel's name. Square doesn't tax a charge by itself, so
// it carries the club's Square taxes that are on every item sold at the connected location, read from Square's catalog
// at checkout. They are named by the charge alone (scope LINE_ITEM): the items' own come from `auto_apply_taxes`, as
// for any order, so no item is taxed twice. Reached through ./checkout.ts alone.
import "server-only";
import type { StoreCheckoutOrder } from "@/plugins/types";
import { field, list, squareCall, SquareError, squareId, usdCents, type SquareEnvironment } from "./api";
import { atLocation } from "./catalog";

type Session = { environment: SquareEnvironment; token: string; locationId: string };

/** At most this many pages of the catalog, 100 objects each: a longer one can't be read whole, so nothing is shipped. */
const MAX_PAGES = 50;
/** The whole read's time: the family is waiting, and its order already holds its stock. */
const READ_MS = 20_000;

/** Every item and tax of the seller's catalog. Throws when a page can't be read, or there are too many or they take too long: never a part as the whole. */
async function itemsAndTaxes(s: Session): Promise<unknown[]> {
  const out: unknown[] = [];
  let cursor: string | null = null;
  const until = Date.now() + READ_MS;
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams({ types: "ITEM,TAX" });
    if (cursor) q.set("cursor", cursor);
    const body = await squareCall({ environment: s.environment, token: s.token, verb: "GET", path: `/v2/catalog/list?${q}` });
    out.push(...list(field(body, "objects")).filter((o) => field(o, "is_deleted") !== true));
    const next = field(body, "cursor");
    if (next === undefined || next === null || next === "") return out;
    if (typeof next !== "string" || next.length > 2000 || Date.now() > until) throw new SquareError("unreadable");
    cursor = next;
  }
  throw new SquareError("unreadable");
}

/** Whether an item is sold at this location: there, not archived, with a size sold there, at a fixed price or not. */
const soldAt = (item: unknown, locationId: string): boolean => {
  const data = field(item, "item_data");
  return atLocation(item, locationId) && field(data, "is_archived") !== true
    && list(field(data, "variations")).some((v) => field(v, "is_deleted") !== true && atLocation(v, locationId) && field(field(v, "item_variation_data"), "sellable") !== false);
};

/** The ids of the taxes shipping carries: enabled at this location, and on every item sold there. One untaxed item there, and there are none. */
export function taxesOnEveryItem(objects: readonly unknown[], locationId: string): string[] {
  const sold = objects.filter((o) => field(o, "type") === "ITEM" && soldAt(o, locationId)).map((o) => field(o, "item_data"));
  if (sold.length === 0) return [];
  return objects.filter((o) => field(o, "type") === "TAX" && atLocation(o, locationId) && field(field(o, "tax_data"), "enabled") === true)
    .map((o) => squareId(field(o, "id"))).filter((id): id is string => id !== null)
    .filter((id) => sold.every((d) => field(d, "is_taxable") !== false && list(field(d, "tax_ids")).includes(id))).sort();
}

/** An order's shipping as asked of Square: its amount in cents and the catalog's taxes on it; null when there is none to charge. */
export type AskedShipping = { cents: number; taxIds: readonly string[] } | null;

/** What to ask for, or null for an order to pick up or one whose shipping is free. Throws a SquareError when the catalog can't be read whole. */
export async function shippingToAsk({ shipCents }: Pick<StoreCheckoutOrder, "shipCents">, s: Session): Promise<AskedShipping> {
  return shipCents ? { cents: shipCents, taxIds: taxesOnEveryItem(await itemsAndTaxes(s), s.locationId) } : null;
}

/** The order's own fields for it; none at all when there is nothing to charge. */
export function shippingFields(asked: AskedShipping) {
  if (!asked) return {};
  const taxes = asked.taxIds.map((id, i) => ({ uid: `shipping-tax-${i + 1}`, catalog_object_id: id, scope: "LINE_ITEM" }));
  return {
    service_charges: [{ uid: "shipping", name: "Shipping", amount_money: { amount: asked.cents, currency: "USD" }, calculation_phase: "SUBTOTAL_PHASE",
      treatment_type: "LINE_ITEM_TREATMENT", scope: "ORDER", taxable: taxes.length > 0, ...(taxes.length ? { applied_taxes: taxes.map((t) => ({ tax_uid: t.uid })) } : {}) }],
    ...(taxes.length ? { taxes } : {}),
  };
}

/**
 * Whether the order Square made charges the shipping asked for: one service charge, at that amount before added tax,
 * with the taxes asked for on it and no other. Those taxes are on every item sold there, so every line must have each of
 * them too, but for one a code made free (`freeLines`, their places), which owes no tax whether Square lists it there or
 * not; and no line has one tax twice, or one the order doesn't say which it is. Square's guide warns of doubled
 * taxes where an order names some beside `auto_apply_taxes`, and no page says it never drops one. An order with no
 * shipping to charge is as it was.
 */
export function shippingAsAsked(made: unknown, asked: AskedShipping, freeLines: ReadonlySet<number> = new Set()): boolean {
  if (!asked) return true;
  const charges = list(field(made, "service_charges"));
  if (charges.length !== 1 || usdCents(field(charges[0], "amount_money")) !== asked.cents) return false;
  // A tax is known by the catalog's id: the order's list says which one each `tax_uid` is.
  const idOf = new Map(list(field(made, "taxes")).map((t) => [field(t, "uid"), field(t, "catalog_object_id")]));
  const on = (x: unknown) => list(field(x, "applied_taxes")).map((t) => idOf.get(field(t, "tax_uid")));
  return on(charges[0]).length === asked.taxIds.length && [charges[0], ...list(field(made, "line_items"))].every((x, i) => {
    const ids = on(x);
    return (freeLines.has(i - 1) || asked.taxIds.every((id) => ids.includes(id))) && ids.every((id) => typeof id === "string") && new Set(ids).size === ids.length;
  });
}
