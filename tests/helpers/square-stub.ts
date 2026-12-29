import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { db } from "@/lib/db/client";
import { qboRelay, squareConnection } from "@/lib/db/schema";
import { secretBox } from "@/lib/crypto/secret-box";
import { newRelayKey } from "@/lib/connect/sign";

// A stand-in for Square's API and for Boosters Rocket Connect's Square routes, on one local server, so the Square store
// plugin's tests never reach the real Square (src/plugins/square/api.ts's squareHosts() and the relay's address are
// replaced from outside with this server's). Its answers have the shapes of Square's own, as its API reference and a
// sandbox seller give them (version 2025-10-16; Square's changelogs through 2026-11-18 only add fields to these
// shapes), trimmed to the fields the plugin reads plus a few it must ignore.

export type StubCall = { method: string; path: string; body: unknown; headers: Record<string, string | string[] | undefined> };
export type StubOrder = Record<string, unknown> & { id: string; state: string; tenders?: { id: string; payment_id: string; amount_money: { amount: number; currency: string } }[] };
export type SquareStub = {
  base: string;
  calls: StubCall[];
  merchant: Record<string, unknown>;
  locations: Record<string, unknown>[];
  objects: Record<string, unknown>[];
  counts: { catalog_object_id: string; quantity: string; location_id?: string }[];
  orders: Map<string, StubOrder>;
  payments: Map<string, Record<string, unknown>>;
  links: Map<string, { id: string; orderId: string; key: string }>;
  /** Cents added to every price Square charges on a new payment link: a price changed at Square since the last read. */
  priceDrift: number;
  /** What comes off a new payment link's order in all, instead of its discounts: 0 ignores them. */
  discountOverride: number | null;
  /** The tax a club set on an item in Square, by variation: its percent, and whether it is already in the price. Applied only to an order that asks for it. */
  taxes: Map<string, { percent: number; included?: boolean }>;
  /** Answer a new link's order with these amounts of the shipping asked for, in cents: none, another, or one twice. */
  shippingOverride: number[] | null;
  /** Leave the tax asked for off the shipping, as if Square passed over it. */
  dropShippingTax: boolean;
  /** Square puts none of the catalog's taxes on the items, though the order asks: what naming a tax beside them might do. */
  dropItemTax: boolean;
  /** Square lists no tax on a line whose discount leaves nothing of it. */
  dropFreeLineTax: boolean;
  /** Refuse the catalog's second page: it can't be read whole. */
  failSecondPage: boolean;
  /** A tax the club set to apply to custom amounts too, in percent: on a named amount only when the order asks for taxes. `always` breaks that rule, for a total the portal must refuse. */
  customTax: { percent: number; always?: boolean } | null;
  /** What a part refund lowers: nothing, as Square's reference has it, the payment's own amount, as its guide to refunds says, or its total and its tender's too, which no page rules out. */
  refundLowers: "nothing" | "payment" | "all";
  /** A status every Square API request answers instead, once. */
  failNext: number | null;
  /** Payments Square answers this status for instead, each time it is asked. */
  withheld: Map<string, number>;
  /** Run once before the seller is read back (/v2/merchants/me): something changing while a connect is under way. */
  beforeSellerRead: (() => Promise<void>) | null;
  codes: Set<string>;
  /** Boosters Rocket Connect's side: the portal's registered key, the redemption codes it issued, and its forwarding key. */
  relay: { publicKey: string | null; issued: Map<string, { portalState: string; environment: string }>; started: { portal_state: string; environment: string }[] };
  /** A payment made on an order's page. `source` is Square's word for how it was paid. Refused on a page that is closed. */
  pay(orderId: string, cents: number, status?: string, source?: string): string;
  /** What Square's page would charge for an order the portal made: its lines and any tax added. */
  dueOn(orderId: string): number;
  refund(paymentId: string, cents: number): void;
  reset(): void;
  close(): Promise<void>;
};

export const STUB_MERCHANT = "MLSTUBMERCHANT1";
export const STUB_LOCATION = "LSTUBMAIN0001";
export const STUB_PORTAL_ID = "brp_a1b2c3d4e5f6g7h8";

/** A payment that took nothing and never will. */
const UNPAID = new Set(["FAILED", "CANCELED"]);

const variation = (id: string, itemId: string, name: string, cents: number, o: { track?: boolean; overrides?: unknown[]; pricing?: string } = {}) => ({
  type: "ITEM_VARIATION", id, version: 1, is_deleted: false, present_at_all_locations: true,
  item_variation_data: { item_id: itemId, name, ordinal: 1, pricing_type: o.pricing ?? "FIXED_PRICING", price_money: o.pricing === "VARIABLE_PRICING" ? undefined : { amount: cents, currency: "USD" },
    track_inventory: o.track ?? false, sellable: true, stockable: true, location_overrides: o.overrides ?? [] },
});

type StubCharge = { uid: string; name?: string; amount_money: { amount: number; currency: string }; calculation_phase?: string; scope?: string; taxable?: boolean; applied_taxes?: { tax_uid: string }[] };

/** A tax the club set up in Square, as its catalog holds one. */
export const stubTax = (id: string, percentage: string, o: { enabled?: boolean; inclusive?: boolean; elsewhere?: boolean } = {}): Record<string, unknown> => ({
  type: "TAX", id, version: 1, is_deleted: false, ...(o.elsewhere ? { present_at_all_locations: false, present_at_location_ids: ["LOTHER"] } : { present_at_all_locations: true }),
  tax_data: { name: `Sales tax ${id}`, calculation_phase: "TAX_SUBTOTAL_PHASE", inclusion_type: o.inclusive ? "INCLUSIVE" : "ADDITIVE", percentage, applies_to_custom_amounts: true, enabled: o.enabled ?? true },
});

/** A small seller's catalog: a shirt in two sizes (one tracked), a cap Square doesn't count, and items the plugin must pass over. */
export function stubCatalog(): Record<string, unknown>[] {
  return [
    { type: "ITEM", id: "ITEMSHIRT", version: 3, is_deleted: false, present_at_all_locations: true,
      item_data: { name: "Band <b>T-shirt</b>", description: "<p>Soft cotton</p>", description_plaintext: "Soft cotton", is_archived: false, image_ids: ["IMGSHIRT"],
        variations: [variation("VARYM", "ITEMSHIRT", "Youth M", 1800, { track: true }), variation("VARAL", "ITEMSHIRT", "Adult L", 2000, { track: true, overrides: [{ location_id: STUB_LOCATION, sold_out: true }] })] } },
    { type: "ITEM", id: "ITEMCAP", version: 2, is_deleted: false, present_at_all_locations: true,
      item_data: { name: "Club cap", description_plaintext: "", variations: [variation("VARCAP", "ITEMCAP", "Regular", 1500)] } },
    // Passed over: a donation at a price set at the register, an archived item, and one sold only at another location.
    { type: "ITEM", id: "ITEMDONATE", is_deleted: false, present_at_all_locations: true,
      item_data: { name: "Donation", variations: [variation("VARDON", "ITEMDONATE", "Any amount", 0, { pricing: "VARIABLE_PRICING" })] } },
    { type: "ITEM", id: "ITEMOLD", is_deleted: false, present_at_all_locations: true, item_data: { name: "Old hoodie", is_archived: true, variations: [variation("VAROLD", "ITEMOLD", "M", 3000)] } },
    { type: "ITEM", id: "ITEMELSEWHERE", is_deleted: false, present_at_all_locations: false, present_at_location_ids: ["LOTHER"],
      item_data: { name: "Stadium seat", variations: [variation("VARSEAT", "ITEMELSEWHERE", "One", 2500)] } },
    { type: "IMAGE", id: "IMGSHIRT", image_data: { name: "shirt", url: "https://items-images-production.s3.us-west-2.amazonaws.com/files/shirt/original.jpeg", caption: "" } },
  ];
}

export async function startSquareStub(): Promise<SquareStub> {
  let n = 0;
  const stub = {
    calls: [], merchant: {}, locations: [], objects: [], counts: [], orders: new Map(), payments: new Map(), links: new Map(), taxes: new Map(), customTax: null, refundLowers: "nothing", priceDrift: 0, discountOverride: null, failNext: null, shippingOverride: null, dropShippingTax: false, dropItemTax: false, dropFreeLineTax: false, failSecondPage: false, withheld: new Map(), codes: new Set(),
    relay: { publicKey: null, issued: new Map(), started: [] },
  } as unknown as SquareStub;
  const fill = () => {
    stub.taxes = new Map(); stub.customTax = null; stub.refundLowers = "nothing";
    stub.shippingOverride = null; stub.dropShippingTax = false; stub.dropItemTax = false; stub.dropFreeLineTax = false; stub.failSecondPage = false;
    stub.calls = [];
    stub.merchant = { id: STUB_MERCHANT, business_name: "FZN Band Boosters", country: "US", language_code: "en-US", currency: "USD", status: "ACTIVE", main_location_id: STUB_LOCATION };
    stub.locations = [
      { id: "LCLOSED", name: "Old shop", status: "INACTIVE", currency: "USD" },
      { id: STUB_LOCATION, name: "Booster table", status: "ACTIVE", currency: "USD", merchant_id: STUB_MERCHANT },
    ];
    stub.objects = stubCatalog();
    stub.counts = [{ catalog_object_id: "VARYM", quantity: "12", location_id: STUB_LOCATION }, { catalog_object_id: "VARAL", quantity: "4", location_id: STUB_LOCATION }];
    stub.orders = new Map(); stub.payments = new Map(); stub.links = new Map(); stub.priceDrift = 0; stub.discountOverride = null; stub.failNext = null; stub.withheld = new Map(); stub.codes = new Set(["code-from-square-0001"]); stub.beforeSellerRead = null;
    stub.relay = { publicKey: null, issued: new Map(), started: [] };
  };
  fill();
  stub.reset = fill;
  /** What each payment was made for, whatever a refund lowers. */
  const made = new Map<string, number>();
  stub.pay = (orderId, cents, status = "COMPLETED", source = "CARD") => {
    const order = stub.orders.get(orderId)!;
    if (order.state === "CANCELED") throw new Error("the page of a canceled order takes no payment");
    const id = `PAY${++n}`;
    made.set(id, cents);
    stub.payments.set(id, { id, status, order_id: orderId, location_id: order.location_id, amount_money: { amount: cents, currency: "USD" }, total_money: { amount: cents, currency: "USD" }, source_type: source });
    order.tenders = [...(order.tenders ?? []), { id, payment_id: id, amount_money: { amount: cents, currency: "USD" } }];
    // Square: DRAFT until it is paid, then OPEN. What a declined card leaves isn't documented: a tender here, the harder case.
    if (order.state === "DRAFT" && !UNPAID.has(status)) order.state = "OPEN";
    return id;
  };
  stub.dueOn = (orderId) => (stub.orders.get(orderId)!.total_money as { amount: number }).amount;
  stub.refund = (paymentId, cents) => {
    const p = stub.payments.get(paymentId)!;
    p.refunded_money = { amount: cents, currency: "USD" };
    if (stub.refundLowers === "nothing") return;
    const left = { amount: made.get(paymentId)! - cents, currency: "USD" };
    p.amount_money = left;
    if (stub.refundLowers === "payment") return;
    p.total_money = left;
    for (const t of stub.orders.get(p.order_id as string)!.tenders ?? []) if (t.id === paymentId) t.amount_money = left;
  };

  const priceOf = (variationId: string): number | null => {
    for (const o of stub.objects) for (const v of ((o.item_data as { variations?: { id: string; item_variation_data: { price_money?: { amount: number } } }[] })?.variations ?? [])) {
      if (v.id === variationId) return v.item_variation_data.price_money?.amount ?? null;
    }
    return null;
  };

  /** A tax of the catalog, by its id, while it is enabled. */
  const taxObject = (id: string) => {
    const t = stub.objects.find((o) => o.type === "TAX" && o.id === id)?.tax_data as { percentage: string; inclusion_type: string; enabled: boolean } | undefined;
    return t?.enabled ? t : undefined;
  };
  /** The enabled taxes on the item a variation is of: what `auto_apply_taxes` puts on its line. */
  const taxIdsOf = (variationId: string): string[] => {
    const item = stub.objects.map((o) => o.item_data as { variations?: { id: string }[]; tax_ids?: string[]; is_taxable?: boolean } | undefined).find((d) => d?.variations?.some((v) => v.id === variationId));
    return item?.is_taxable === false ? [] : (item?.tax_ids ?? []).filter((id) => taxObject(id));
  };

  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = new URL(req.url!, "http://stub");
      let body: unknown = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
      stub.calls.push({ method: req.method!, path: url.pathname + url.search, body, headers: req.headers });
      const json = (status: number, value: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
      const b = (body ?? {}) as Record<string, unknown>;
      const p = url.pathname;
      if (p.startsWith("/v1/square/") || p === "/v1/portal/check") return relay(p, b, json, req.headers, raw);
      if (p.startsWith("/v2/") && stub.failNext !== null) { const s = stub.failNext; stub.failNext = null; return json(s, { errors: [{ category: "API_ERROR", code: "INTERNAL_SERVER_ERROR", detail: "words the portal must never keep" }] }); }
      if (p === "/oauth2/token") {
        if (b.grant_type === "authorization_code" && (!stub.codes.has(String(b.code)) || !b.client_secret)) return json(401, { message: "Not Authorized", type: "service.not_authorized" });
        if (b.grant_type === "authorization_code") stub.codes.delete(String(b.code));
        return json(200, { access_token: `EAAAstub-access-${++n}`, token_type: "bearer", expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString().replace(/\.\d+Z$/, "Z"),
          merchant_id: STUB_MERCHANT, refresh_token: `EQAAstub-refresh-${n}`, short_lived: false });
      }
      if (p === "/oauth2/revoke") return json(200, { success: true });
      const auth = String(req.headers.authorization ?? "");
      if (!auth.startsWith("Bearer EAAAstub-access-")) return json(401, { errors: [{ category: "AUTHENTICATION_ERROR", code: "UNAUTHORIZED" }] });
      if (p === "/v2/merchants/me") {
        const before = stub.beforeSellerRead;
        stub.beforeSellerRead = null;
        return void (before ?? (async () => {}))().then(() => json(200, { merchant: stub.merchant }));
      }
      if (p === "/v2/locations") return json(200, { locations: stub.locations });
      if (p === "/v2/catalog/list") {
        // Two pages, as Square pages a longer catalog.
        const second = url.searchParams.get("cursor") === "page-2";
        if (second && stub.failSecondPage) return json(500, { errors: [{ category: "API_ERROR", code: "INTERNAL_SERVER_ERROR" }] });
        const types = (url.searchParams.get("types") ?? "").split(",");
        const asked = stub.objects.filter((o) => types.includes(String(o.type)));
        const half = Math.ceil(asked.length / 2);
        return json(200, second ? { objects: asked.slice(half) } : { objects: asked.slice(0, half), cursor: "page-2" });
      }
      if (p === "/v2/inventory/counts/batch-retrieve") {
        const ids = (b.catalog_object_ids as string[]) ?? [];
        return json(200, { counts: stub.counts.filter((c) => ids.includes(c.catalog_object_id)).map((c) => ({ catalog_object_type: "ITEM_VARIATION", state: "IN_STOCK", location_id: STUB_LOCATION, calculated_at: new Date().toISOString(), ...c })) });
      }
      if (p === "/v2/online-checkout/payment-links" && req.method === "POST") {
        const key = String(b.idempotency_key);
        const again = [...stub.links.values()].find((l) => l.key === key);
        const o = b.order as { location_id: string; reference_id: string; line_items: { catalog_object_id?: string; name?: string; base_price_money?: { amount: number }; quantity: string; note?: string; applied_discounts?: { discount_uid: string }[] }[]; discounts?: { uid: string; name: string; type: string; scope: string; amount_money: { amount: number; currency: string } }[]; pricing_options?: { auto_apply_taxes?: boolean };
          service_charges?: StubCharge[]; taxes?: { uid: string; catalog_object_id: string; scope: string }[] };
        const namedTaxes = o.taxes ?? [];
        // As Square's reference has it: a charge has an amount or a percent, one before tax is at the order's level, and a tax named is one the order lists.
        const badCharge = (c: StubCharge) => !c.name || !Number.isInteger(c.amount_money?.amount) || !c.calculation_phase || (c.calculation_phase === "SUBTOTAL_PHASE" && c.scope === "LINE_ITEM")
          || (c.applied_taxes ?? []).some((t) => !namedTaxes.some((x) => x.uid === t.tax_uid));
        if ((o.service_charges ?? []).some(badCharge) || namedTaxes.some((t) => !taxObject(t.catalog_object_id))) return json(400, { errors: [{ category: "INVALID_REQUEST_ERROR", code: "BAD_REQUEST" }] });
        const orderId = again?.orderId ?? `SQORDER${++n}`;
        // A discount with no catalog object needs a type, and one named on a line must be the order's.
        const discounts = new Map((o.discounts ?? []).map((d) => [d.uid, d]));
        if ([...discounts.values()].some((d) => d.type !== "FIXED_AMOUNT" || d.scope !== "LINE_ITEM" || !(d.amount_money.amount > 0) || !/^[A-Za-z0-9_.-]{1,60}$/.test(d.uid) || d.name.length > 255)
          || o.line_items.some((l) => (l.applied_discounts ?? []).some((a) => !discounts.has(a.discount_uid)))) return json(400, { errors: [{ category: "INVALID_REQUEST_ERROR", code: "BAD_REQUEST" }] });
        if (!again) {
          const lines = o.line_items.map((l, i) => ({ uid: `L${i}`, catalog_object_id: l.catalog_object_id, name: l.name, quantity: l.quantity, note: l.note, applied_discounts: l.applied_discounts,
            base_price_money: { amount: (l.catalog_object_id ? priceOf(l.catalog_object_id) ?? 0 : l.base_price_money!.amount) + stub.priceDrift, currency: "USD" } }));
          // As Square's guide to orders has it: the catalog's taxes, only when the order asks. That a payment link does the
          // same is for a sandbox order to show (docs/runbooks/before-the-first-family.md, part 9): no test here proves it.
          let sum = 0, added = 0, tax = 0, off = 0;
          // A line's fixed discounts come off it once each, whatever its quantity, never below nothing, and before any tax.
          const offs = lines.map((l) => Math.min(l.base_price_money.amount * Number(l.quantity), (l.applied_discounts ?? []).reduce((n, a) => n + discounts.get(a.discount_uid)!.amount_money.amount, 0)));
          if (stub.discountOverride !== null) offs[0]! += stub.discountOverride - offs.reduce((n, c) => n + c, 0);
          const auto = o.pricing_options?.auto_apply_taxes === true;
          // The order's own list of taxes: those it named, and the catalog's that Square applied by itself.
          const taxes: Record<string, unknown>[] = namedTaxes.map((t) => ({ ...t }));
          const everywhere = namedTaxes.filter((t) => t.scope === "ORDER");
          /** Taxes one line or charge with the catalog's own, by their uids in the order, and says so on it. */
          const taxed = (cost: number, uids: string[]) => {
            let total = 0;
            const applied_taxes = uids.map((tax_uid) => {
              const t = taxObject(String(taxes.find((x) => x.uid === tax_uid)!.catalog_object_id))!, percent = Number(t.percentage), included = t.inclusion_type === "INCLUSIVE";
              const part = included ? Math.round(cost - cost / (1 + percent / 100)) : Math.round((cost * percent) / 100);
              total += part; if (!included) added += part;
              return { tax_uid, applied_money: { amount: part, currency: "USD" } };
            });
            tax += total;
            return { total, applied_taxes };
          };
          for (const [i, l] of lines.entries()) {
            off += offs[i]!;
            const cost = l.base_price_money.amount * Number(l.quantity) - offs[i]!;
            // A named amount (a dues line) has no item: only a tax the club set for custom amounts can be on it.
            const t: { percent: number; included?: boolean } | null | undefined = l.catalog_object_id ? (auto ? stub.taxes.get(l.catalog_object_id) : null) : auto || stub.customTax?.always ? stub.customTax : null;
            const part = !t ? 0 : t.included ? Math.round(cost - cost / (1 + t.percent / 100)) : Math.round((cost * t.percent) / 100);
            sum += cost; tax += part; if (!t?.included) added += part;
            const own = auto && !stub.dropItemTax && !(stub.dropFreeLineTax && cost === 0) && l.catalog_object_id ? taxIdsOf(l.catalog_object_id) : [];
            for (const id of own) if (!taxes.some((x) => x.uid === `auto-${id}`)) taxes.push({ uid: `auto-${id}`, catalog_object_id: id, scope: "LINE_ITEM", auto_applied: true });
            const uids = [...own.map((id) => `auto-${id}`), ...everywhere.map((x) => x.uid)];
            if (uids.length) Object.assign(l, { applied_taxes: taxed(cost, uids).applied_taxes });
          }
          // A charge is taxed only by a tax it names, or by one of the whole order's when it may be taxed.
          const asked = o.service_charges ?? [];
          const service_charges = (stub.shippingOverride && asked[0] ? stub.shippingOverride.map((amount, i) => ({ ...asked[0]!, uid: `${asked[0]!.uid}${i || ""}`, amount_money: { amount, currency: "USD" } })) : asked).map((c) => {
            const uids = stub.dropShippingTax ? [] : [...(c.applied_taxes ?? []).map((x) => x.tax_uid), ...(c.taxable ? everywhere.map((x) => x.uid) : [])];
            const t = taxed(c.amount_money.amount, uids);
            sum += c.amount_money.amount;
            return { ...c, type: "CUSTOM", applied_money: c.amount_money, total_tax_money: { amount: t.total, currency: "USD" }, applied_taxes: t.applied_taxes };
          });
          stub.orders.set(orderId, { id: orderId, location_id: o.location_id, reference_id: o.reference_id, state: "DRAFT", line_items: lines, source: { name: "Boosters Rocket" }, discounts: o.discounts,
            total_discount_money: { amount: off, currency: "USD" },
            ...(taxes.length ? { taxes } : {}), ...(service_charges.length ? { service_charges } : {}),
            total_service_charge_money: { amount: service_charges.reduce((x, c) => x + c.amount_money.amount, 0), currency: "USD" },
            total_tax_money: { amount: tax, currency: "USD" }, total_money: { amount: sum + added, currency: "USD" } });
          stub.links.set(`LINK${n}`, { id: `LINK${n}`, orderId, key });
        }
        const link = [...stub.links.values()].find((l) => l.orderId === orderId)!;
        return json(200, { payment_link: { id: link.id, version: 1, order_id: orderId, url: `https://square.link/u/${link.id}`, long_url: `https://checkout.square.site/merchant/${STUB_MERCHANT}/order/${orderId}`, created_at: new Date().toISOString() },
          related_resources: { orders: [stub.orders.get(orderId)] } });
      }
      const linkPath = /^\/v2\/online-checkout\/payment-links\/([A-Za-z0-9]+)$/.exec(p);
      if (linkPath && req.method === "DELETE") {
        const link = stub.links.get(linkPath[1]!);
        if (!link) return json(404, { errors: [{ code: "NOT_FOUND" }] });
        stub.links.delete(link.id);
        const order = stub.orders.get(link.orderId)!;
        const held = (order.tenders ?? []).some((t) => !UNPAID.has(String(stub.payments.get(t.payment_id)!.status)));
        if (!held) order.state = "CANCELED";
        return json(200, { id: link.id, cancelled_order_id: held ? undefined : order.id });
      }
      if (p === "/v2/orders/batch-retrieve") {
        const ids = (b.order_ids as string[]) ?? [];
        return json(200, { orders: ids.flatMap((id) => (stub.orders.has(id) ? [stub.orders.get(id)] : [])) });
      }
      const payPath = /^\/v2\/payments\/([A-Za-z0-9]+)$/.exec(p);
      if (payPath && stub.withheld.has(payPath[1]!)) return json(stub.withheld.get(payPath[1]!)!, { errors: [{ code: "REFUSED" }] });
      if (payPath) return stub.payments.has(payPath[1]!) ? json(200, { payment: stub.payments.get(payPath[1]!) }) : json(404, { errors: [{ code: "NOT_FOUND" }] });
      json(404, { errors: [{ code: "NOT_FOUND" }] });
    });
  });

  async function relay(p: string, b: Record<string, unknown>, json: (s: number, v: unknown) => void, headers: Record<string, string | string[] | undefined>, raw: string) {
    // Every relay request is signed by the portal's registered key, as the relay checks it.
    if (!stub.relay.publicKey || !(await signedByPortal(stub.relay.publicKey, p, headers, raw))) return json(401, { error: "unauthorized" });
    // The registration's check (the core's, src/lib/connect/relay.ts): the relay knows this portal by its id and key.
    if (p === "/v1/portal/check") {
      return headers["x-brc-portal"] === STUB_PORTAL_ID ? json(200, { status: "ok", portal: { name: "Stub Band Boosters", environments: ["production"] } }) : json(401, { error: "unauthorized" });
    }
    if (p === "/v1/square/connect/start") { stub.relay.started.push(b as never); return json(200, { url: `${stub.base}/v1/square/connect/go/ticket-${"x".repeat(20)}${++n}` }); }
    if (p === "/v1/square/connect/redeem") {
      const got = stub.relay.issued.get(String(b.code));
      if (!got) return json(400, { error: "invalid_code" });
      stub.relay.issued.delete(String(b.code));
      return json(200, { portal_state: got.portalState, environment: got.environment, merchant_id: STUB_MERCHANT, access_token: `EAAAstub-access-${++n}`, refresh_token: `EQAAstub-refresh-${n}`,
        expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(), forward_key: RELAY_FORWARD.publicKey });
    }
    if (p === "/v1/square/token/refresh") return json(200, { access_token: `EAAAstub-access-${++n}`, refresh_token: `EQAAstub-refresh-${n}`, expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString() });
    if (p === "/v1/square/token/revoke") return json(200, { revoked: true });
    json(404, { error: "not_found" });
  }

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  stub.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stub.close = () => new Promise<void>((r) => server.close(() => r()));
  return stub;
}

async function signedByPortal(publicKey: string, path: string, headers: Record<string, string | string[] | undefined>, body: string): Promise<boolean> {
  const h = (k: string) => String(headers[k] ?? "");
  const canonical = ["BRC1", "POST", path, h("x-brc-timestamp"), h("x-brc-nonce"), createHash("sha256").update(body).digest("hex")].join("\n");
  try {
    const key = await crypto.subtle.importKey("raw", Buffer.from(publicKey, "base64url"), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, Buffer.from(h("x-brc-signature"), "base64url"), new TextEncoder().encode(canonical));
  } catch {
    return false;
  }
}

/** The relay's forwarding key pair, made once for the suite: the relay signs the notices it passes on with its private half. */
export const RELAY_FORWARD = await (async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return { privateKey: pair.privateKey, publicKey: Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64url") };
})();

/** A notice as the relay passes one on: the body Square sent, signed with the relay's forwarding key over its canonical string. */
export async function relayForwardHeaders(path: string, body: string, o: { at?: Date; key?: CryptoKey; portalId?: string } = {}): Promise<Record<string, string>> {
  const ts = String(Math.floor((o.at ?? new Date()).getTime() / 1000)), nonce = "nonce-of-the-relay-0001";
  const canonical = ["BRC1-FWD", o.portalId ?? STUB_PORTAL_ID, "POST", path, ts, nonce, createHash("sha256").update(body).digest("hex")].join("\n");
  const sig = Buffer.from(await crypto.subtle.sign({ name: "Ed25519" }, o.key ?? RELAY_FORWARD.privateKey, new TextEncoder().encode(canonical))).toString("base64url");
  return { "x-brc-timestamp": ts, "x-brc-nonce": nonce, "x-brc-signature": sig };
}

/** The portal registered with Boosters Rocket Connect (the qbo_relay row, as Settings, Boosters Rocket Connect leaves it), and the stub told its key. */
export async function seedRelayRegistered(stub: SquareStub): Promise<void> {
  const key = await newRelayKey();
  const sealed = secretBox().seal(key.privateKeyPkcs8, "qbo:relay-key");
  await db.insert(qboRelay).values({ publicKey: key.publicKey, privateKeyCiphertext: sealed.ciphertext, privateKeyKeyId: sealed.keyId, keyMadeAt: new Date(), portalId: STUB_PORTAL_ID, portalIdSavedAt: new Date() });
  stub.relay.publicKey = key.publicKey;
}

/** Square connected with the club's own app, as a finished connect leaves it: tokens sealed, the seller and its location, and the app's webhook key. */
export async function seedSquareConnected(o: { webhookKey?: string; accessExpiresAt?: Date; mode?: "own_app" | "relay" } = {}): Promise<void> {
  const box = secretBox();
  const s = (v: string, aad: string) => box.seal(v, aad);
  const access = s("EAAAstub-access-seeded", "square:access-token"), refresh = s("EQAAstub-refresh-seeded", "square:refresh-token");
  const secret = s("sandbox-sq0csb-stub-secret-0123456789", "square:app-secret"), hook = s(o.webhookKey ?? "stub-signature-key", "square:webhook-key");
  const mode = o.mode ?? "own_app";
  await db.insert(squareConnection).values({
    connectMode: mode, environment: "sandbox", applicationId: "sandbox-sq0idb-stubapplication01", applicationSecretCiphertext: secret.ciphertext, applicationSecretKeyId: secret.keyId,
    webhookKeyCiphertext: hook.ciphertext, webhookKeyKeyId: hook.keyId, tokenMode: mode, tokenEnvironment: "sandbox", merchantId: STUB_MERCHANT, merchantName: "FZN Band Boosters",
    locationId: STUB_LOCATION, locationName: "Booster table", accessTokenCiphertext: access.ciphertext, accessTokenKeyId: access.keyId,
    accessExpiresAt: o.accessExpiresAt ?? new Date(Date.now() + 25 * 86_400_000), refreshTokenCiphertext: refresh.ciphertext, refreshTokenKeyId: refresh.keyId,
    relayForwardKey: mode === "relay" ? RELAY_FORWARD.publicKey : null, connectedAt: new Date(),
  }).onConflictDoNothing();
}
