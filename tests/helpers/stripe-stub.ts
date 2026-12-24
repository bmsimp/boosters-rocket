// A fake Stripe: one HTTP server on a free port. It answers the calls the Stripe store plugin makes
// (src/plugins/stripe/), in Stripe's shapes, for the keys it knows: the account, webhook endpoints, Products and Prices,
// and Checkout Sessions (made, read with their payment expanded, expired, listed by payment), the tax settings and registrations. It stands at Boosters
// Rocket Connect's address too, only to record any call to the relay's old Stripe routes (`/v1/stripe/...`): since
// issue #236 the plugin makes none, and the tests check `relayCalls` stays empty. Set both by replacing the modules
// that name them:
//
//   const base = vi.hoisted(() => ({ url: "" }));
//   vi.mock("@/plugins/stripe/api-base", () => ({ stripeApiBase: () => base.url }));
//   vi.mock("@/lib/connect/address", () => ({ connectRelayUrl: () => base.url }));
import { createHmac, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type StubPrice = { id: string; product: string; nickname: string | null; unit_amount: number | null; currency?: string; type?: string; active?: boolean; created?: number };
export type StubProduct = { id: string; name: string; description: string | null; active?: boolean };
export type StubSession = {
  id: string; status: "open" | "complete" | "expired"; payment_status: "paid" | "unpaid" | "no_payment_required"; amount_subtotal: number; amount_total: number;
  currency: string; client_reference_id: string | null; url: string | null; livemode: boolean; payment_intent: string | null; refunded: boolean;
  /** The payment's own status, once there is one: "succeeded", "processing" (a bank debit clearing), "requires_payment_method" (it failed). */
  piStatus?: string;
  form: Record<string, string>;
  /** Stripe was asked for tax on it: how the working out went ("complete" once paid) and the tax, 0 until then. */
  automaticTax?: boolean; taxStatus?: string | null; amountTax?: number;
};
/** The account's Stripe Tax: whether its setup is finished, how many places it is registered in, and what it charges. */
export type StubTax = {
  status: "active" | "pending"; places: number; percent: number;
  /** The prices already hold the tax: it is in the total and not added to it. */
  included: boolean;
  /** How the working out ends when a Session is paid. */
  outcome: "complete" | "failed";
  /** Both tax reads fail with this status, or are never answered. */
  fail: number | "hang" | null;
  /** Make Sessions without automatic tax, whatever was asked. */
  ignored: boolean;
  /** Done before the tax settings are answered: something changed meanwhile. */
  meanwhile: (() => Promise<void>) | null;
};
const NO_TAX: StubTax = { status: "pending", places: 0, percent: 7.5, included: false, outcome: "complete", fail: null, ignored: false, meanwhile: null };
export type StripeCall = { verb: string; path: string; key: string | null; form: Record<string, string>; query: Record<string, string> };

export type StripeStub = {
  base: string;
  calls: StripeCall[];
  /** The keys Stripe answers to, each to its account. */
  keys: Map<string, { accountId: string; name: string; livemode: boolean; noTaxRead?: boolean }>;
  tax: StubTax;
  products: StubProduct[]; prices: StubPrice[];
  sessions: Map<string, StubSession>;
  webhooks: Map<string, { url: string; secret: string; events: string[]; key: string }>;
  /** Refuse to make a webhook endpoint (an address Stripe can't reach). */
  refuseWebhook: boolean;
  /** Answer a Session's create with this subtotal instead of the prices' (a price changed at Stripe meanwhile). */
  subtotalOverride: number | null;
  /** Every request that reached the relay's old Stripe routes (`/v1/stripe/...`), by path: none is ever made. */
  relayCalls: string[];
  /** Pays (or refunds) a Session as Stripe would; a bank debit leaves it complete and unpaid while it clears, or when it fails. */
  pay(id: string, o?: { amountTotal?: number; currency?: string }): void;
  debit(id: string, outcome: "processing" | "requires_payment_method"): void;
  refund(id: string): void;
  /** A notice as Stripe signs it, with this secret at this time. */
  signed(body: string, secret: string, atMs?: number): string;
  reset(): void; close(): Promise<void>;
};

const send = (res: import("node:http").ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};
const refused = (message: string) => ({ error: { type: "invalid_request_error", message } });

/** Stripe's form, as the plugin sent it: every key as written (`line_items[0][price]`). */
const formOf = (raw: string) => Object.fromEntries(new URLSearchParams(raw));

function sessionView(s: StubSession, expand: boolean) {
  const { id, status, payment_status, amount_subtotal, amount_total, currency, client_reference_id, url, livemode, refunded, payment_intent } = s;
  return {
    object: "checkout.session", id, status, payment_status, amount_subtotal, amount_total, currency, client_reference_id, url, livemode,
    // Stripe sends both on every Session, asked for tax or not.
    automatic_tax: { enabled: s.automaticTax ?? false, liability: null, provider: null, status: s.taxStatus ?? null },
    total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: s.amountTax ?? 0 },
    payment_intent: expand && payment_intent ? { id: payment_intent, object: "payment_intent", status: s.piStatus ?? "succeeded", latest_charge: { id: `ch_${payment_intent.slice(3)}`, object: "charge", refunded } } : payment_intent,
  };
}

export async function startStripeStub(): Promise<StripeStub> {
  const stub = {
    base: "", calls: [], keys: new Map(), products: [], prices: [], sessions: new Map(), webhooks: new Map(), refuseWebhook: false, subtotalOverride: null,
    relayCalls: [], tax: { ...NO_TAX },
  } as unknown as StripeStub;
  let made = 0;

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => void (async () => {
      const url = new URL(req.url ?? "/", "http://stub");
      const path = url.pathname, raw = Buffer.concat(chunks).toString("utf8"), verb = req.method ?? "GET";
      if (path.startsWith("/v1/stripe/")) { stub.relayCalls.push(path); return send(res, 404, { error: "not_found" }); }
      const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""))?.[1] ?? null;
      const form = verb === "POST" ? formOf(raw) : {};
      const query = Object.fromEntries(url.searchParams);
      stub.calls.push({ verb, path, key: bearer, form, query });
      const acct = bearer ? stub.keys.get(bearer) : undefined;
      if (!acct) return send(res, 401, refused("Invalid API Key provided"));
      if (verb === "GET" && path === "/v1/account") return send(res, 200, { id: acct.accountId, object: "account", settings: { dashboard: { display_name: acct.name } } });
      if (verb === "POST" && path === "/v1/webhook_endpoints") {
        if (stub.refuseWebhook) return send(res, 400, refused("Invalid URL"));
        const id = `we_${randomBytes(8).toString("hex")}`, secret = `whsec_${randomBytes(16).toString("hex")}`;
        const events = Object.entries(form).filter(([k]) => k.startsWith("enabled_events")).map(([, v]) => v);
        stub.webhooks.set(id, { url: form.url ?? "", secret, events, key: bearer! });
        return send(res, 200, { id, object: "webhook_endpoint", secret, url: form.url });
      }
      const we = /^\/v1\/webhook_endpoints\/(we_[A-Za-z0-9]+)$/.exec(path);
      if (verb === "DELETE" && we) { const had = stub.webhooks.delete(we[1]!); return had ? send(res, 200, { id: we[1], deleted: true }) : send(res, 404, refused("No such webhook endpoint")); }
      const list = (data: unknown[]) => send(res, 200, { object: "list", data, has_more: false });
      if (verb === "GET" && path === "/v1/products") return list(stub.products.filter((p) => (query.active === "true" ? p.active !== false : true)).map((p) => ({ object: "product", active: true, ...p })));
      if (verb === "GET" && path === "/v1/prices") {
        return list(stub.prices.filter((p) => (query.active === "true" ? p.active !== false : true)).map((p) => ({
          object: "price", active: true, currency: "usd", type: "one_time", billing_scheme: "per_unit", created: 0, ...p })));
      }
      if (verb === "GET" && (path === "/v1/tax/settings" || path === "/v1/tax/registrations")) {
        if (stub.tax.fail === "hang") return;
        if (stub.tax.fail !== null) return send(res, stub.tax.fail, { error: { type: "api_error" } });
        if (acct.noTaxRead) return send(res, 403, refused("The provided key does not have the required permissions for this endpoint. Having the 'tax_settings_read' permission would allow this request to continue."));
        if (path === "/v1/tax/settings") {
          await stub.tax.meanwhile?.();
          const pending = stub.tax.status === "pending";
          return send(res, 200, { object: "tax.settings", livemode: acct.livemode, status: stub.tax.status, defaults: { tax_behavior: null, tax_code: null },
            head_office: pending ? null : { address: { line1: "1 Stub Street", city: "Austin", state: "TX", postal_code: "78701", country: "US" } },
            status_details: pending ? { pending: { missing_fields: ["head_office"] } } : { active: {} } });
        }
        return list(Array.from({ length: Math.min(stub.tax.places, Number(query.limit ?? 10)) }, (_, i) => ({ id: `taxreg_${i}`, object: "tax.registration", country: "US", status: "active", livemode: acct.livemode })));
      }
      if (verb === "POST" && path === "/v1/checkout/sessions") {
        const taxed = form["automatic_tax[enabled]"] === "true";
        if (taxed && stub.tax.status === "pending") return send(res, 400, { error: { type: "invalid_request_error", code: "stripe_tax_inactive", message: "Stripe Tax hasn't been activated on your account." } });
        let subtotal = 0;
        for (let i = 0; form[`line_items[${i}][price]`] !== undefined; i++) {
          const price = stub.prices.find((p) => p.id === form[`line_items[${i}][price]`] && p.active !== false);
          if (!price || price.unit_amount === null) return send(res, 400, refused("No such price"));
          subtotal += price.unit_amount * Number(form[`line_items[${i}][quantity]`]);
        }
        made++;
        const id = `cs_test_${made}${randomBytes(6).toString("hex")}`;
        const amount = stub.subtotalOverride ?? subtotal;
        const s: StubSession = { id, status: "open", payment_status: "unpaid", amount_subtotal: amount, amount_total: amount, currency: "usd",
          client_reference_id: form.client_reference_id ?? null, url: `https://checkout.stripe.com/c/pay/${id}`, livemode: acct.livemode, payment_intent: null, refunded: false, form,
          automaticTax: taxed && !stub.tax.ignored, taxStatus: taxed && !stub.tax.ignored ? "requires_location_inputs" : null, amountTax: 0 };
        stub.sessions.set(id, s);
        return send(res, 200, sessionView(s, false));
      }
      if (verb === "GET" && path === "/v1/checkout/sessions") {
        return list([...stub.sessions.values()].filter((s) => s.payment_intent === query.payment_intent).map((s) => sessionView(s, false)));
      }
      const cs = /^\/v1\/checkout\/sessions\/(cs_[A-Za-z0-9_]+)(\/expire)?$/.exec(path);
      if (cs) {
        const s = stub.sessions.get(cs[1]!);
        if (!s) return send(res, 404, refused("No such checkout.session"));
        if (verb === "POST" && cs[2]) {
          if (s.status !== "open") return send(res, 400, refused("Only Checkout Sessions with a status in [\"open\"] can be expired."));
          s.status = "expired"; s.url = null;
          return send(res, 200, sessionView(s, false));
        }
        if (verb === "GET" && !cs[2]) return send(res, 200, sessionView(s, Object.values(query).includes("payment_intent.latest_charge")));
      }
      return send(res, 404, refused("Unrecognized request URL"));
    })().catch(() => { if (!res.headersSent) send(res, 500, { error: { type: "api_error" } }); }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  stub.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stub.pay = (id, o = {}) => {
    const s = stub.sessions.get(id)!;
    s.status = "complete"; s.payment_status = "paid"; s.payment_intent = `pi_${randomBytes(8).toString("hex")}`;
    // Tax is worked out only now, from the address typed, and is nothing with no place registered.
    if (s.automaticTax) {
      const { percent, included, outcome, places } = stub.tax;
      s.taxStatus = outcome;
      s.amountTax = outcome !== "complete" || places === 0 ? 0 : Math.round(included ? s.amount_subtotal - s.amount_subtotal / (1 + percent / 100) : (s.amount_subtotal * percent) / 100);
      if (!included) s.amount_total = s.amount_subtotal + s.amountTax;
    }
    if (o.amountTotal !== undefined) s.amount_total = o.amountTotal;
    if (o.currency) s.currency = o.currency;
  };
  stub.debit = (id, outcome) => {
    const s = stub.sessions.get(id)!;
    s.status = "complete"; s.payment_status = "unpaid"; s.payment_intent = `pi_${randomBytes(8).toString("hex")}`; s.piStatus = outcome;
  };
  stub.refund = (id) => { stub.sessions.get(id)!.refunded = true; };
  stub.signed = (body, secret, atMs = Date.now()) => {
    const t = Math.floor(atMs / 1000);
    return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`, "utf8").digest("hex")}`;
  };
  stub.reset = () => {
    made = 0;
    stub.calls.length = 0; stub.keys.clear(); stub.products.length = 0; stub.prices.length = 0; stub.sessions.clear(); stub.webhooks.clear();
    stub.refuseWebhook = false; stub.subtotalOverride = null; stub.relayCalls.length = 0; stub.tax = { ...NO_TAX };
  };
  stub.close = () => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
  return stub;
}
