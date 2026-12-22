// The Stripe store's catalog (slot `store.catalog`, the store spec's section 4): the account's active Products, each
// with its active one-time Prices in US dollars, a Price's nickname its size ("Youth M"; a product with one Price and
// no nickname is "One size"). Stripe keeps no stock, so no size carries a count: the portal's own count stays as staff
// set it (src/lib/store/sync.ts). Payment Links the club made by hand are not read: they can't carry the portal's
// order. A product's `images` are not read either: Stripe's docs don't say which host an uploaded one is on, and one set
// through its API can be anywhere, so no host can be listed as Stripe's own yet (issue #334). Names and descriptions are Stripe's text, tidied by the core's copy and drawn as text only. Read by the
// worker's store job, never by a parent page.
import "server-only";
import { formatMoney } from "@/lib/cents";
import type { StoreCatalogItem } from "@/plugins/types";
import { field, int, str, stripeCall, STRIPE_ID } from "./api";
import { stripeKey } from "./keys";

/** Pages of 100 read at most: 500 products and 1,000 prices, past which the core marks nothing gone (a cut read). */
const PRODUCT_PAGES = 5, PRICE_PAGES = 10;

async function listAll(key: string, path: string, query: Record<string, string>, pages: number): Promise<unknown[]> {
  const out: unknown[] = [];
  let after: string | null = null;
  for (let i = 0; i < pages; i++) {
    const page = await stripeCall(key, "GET", path, { query: { ...query, limit: "100", ...(after ? { starting_after: after } : {}) } });
    const data = field(page, "data");
    if (!Array.isArray(data)) break;
    out.push(...data);
    const last = data.length ? str(data[data.length - 1], "id") : null;
    if (field(page, "has_more") !== true || !last) break;
    after = last;
  }
  return out;
}

type Price = { id: string; product: string; nickname: string | null; cents: number; created: number };

/** A Price the portal can sell by: one-time, per unit, in US dollars, with a whole amount. */
function priceOf(p: unknown): Price | null {
  const id = str(p, "id"), product = str(p, "product"), cents = int(p, "unit_amount");
  if (!id || !STRIPE_ID.price.test(id) || !product || !STRIPE_ID.product.test(product)) return null;
  if (field(p, "active") !== true || str(p, "type") !== "one_time" || str(p, "currency") !== "usd" || str(p, "billing_scheme") !== "per_unit") return null;
  if (cents === null || cents < 0 || cents > 10_000_000 || field(p, "custom_unit_amount")) return null;
  return { id, product, nickname: str(p, "nickname"), cents, created: int(p, "created") ?? 0 };
}

/** Every active product with the sizes it can be bought in, in the order its prices were made. */
export async function readStripeCatalog(): Promise<StoreCatalogItem[]> {
  const { key } = await stripeKey();
  const [products, prices] = await Promise.all([
    listAll(key, "/v1/products", { active: "true" }, PRODUCT_PAGES),
    listAll(key, "/v1/prices", { active: "true", type: "one_time" }, PRICE_PAGES),
  ]);
  const byProduct = new Map<string, Price[]>();
  for (const raw of prices) {
    const p = priceOf(raw);
    if (p) byProduct.set(p.product, [...(byProduct.get(p.product) ?? []), p]);
  }
  const items: StoreCatalogItem[] = [];
  for (const raw of products) {
    const id = str(raw, "id");
    if (!id || !STRIPE_ID.product.test(id) || field(raw, "active") !== true) continue;
    const sizes = (byProduct.get(id) ?? []).sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
    if (sizes.length === 0) continue;
    items.push({
      sourceId: id, name: str(raw, "name") ?? "", description: str(raw, "description") ?? "",
      // No `stock`: Stripe keeps none, so the portal's count is left as it is.
      options: sizes.map((s) => ({ sourceId: s.id, name: s.nickname?.trim() || (sizes.length === 1 ? "One size" : formatMoney(s.cents)), priceCents: s.cents })),
    });
  }
  return items;
}
