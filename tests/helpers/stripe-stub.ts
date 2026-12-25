// A fake Stripe: one HTTP server on a free port. It answers the calls the Stripe store plugin makes
// (src/plugins/stripe/), in Stripe's shapes, for the keys it knows: the account, webhook endpoints, Products and Prices,
// and Checkout Sessions (made, read with their payment expanded, expired, listed by payment). It keeps to what Stripe's
// documentation says of each (docs.stripe.com/api/checkout/sessions/create, /api/charges/object, /api/idempotent_requests):
// a line names a Price or gives its `price_data` whole, 100 lines and $0.50 are the limits, a part refund leaves
// `refunded` false, and a key used again answers the same Session, or an error when what is asked differs. It stands at Boosters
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
  currency: string; client_reference_id: string | null; url: string | null; livemode: boolean; payment_intent: string | null;
  /** Its charge is `refunded` once all of it is given back; `amount_refunded` is the cents given back so far. */
  refunded: boolean; amount_refunded?: number; metadata?: Record<string, string>;
  /** The payment's own status, once there is one: "succeeded", "processing" (a bank debit clearing), "requires_payment_method" (it failed). */
  piStatus?: string;
  form: Record<string, string>;
};
export type StripeCall = { verb: string; path: string; key: string | null; form: Record<string, string>; query: Record<string, string> };

export type StripeStub = {
  base: string;
  calls: StripeCall[];
  /** The keys Stripe answers to, each to its account. */
  keys: Map<string, { accountId: string; name: string; livemode: boolean }>;
  products: StubProduct[]; prices: StubPrice[];
  sessions: Map<string, StubSession>;
  webhooks: Map<string, { url: string; secret: string; events: string[]; key: string }>;
  /** Refuse to make a webhook endpoint (an address Stripe can't reach). */
  refuseWebhook: boolean;
  /** Answer a Session's create with this subtotal instead of the prices' (a price changed at Stripe meanwhile). */
  subtotalOverride: number | null;
  /** Changes a Session as it is made, for an answer that isn't what was asked for. */
  tamper: ((s: StubSession) => void) | null;
  /** Answers a charge with no `amount_refunded`. */
  noRefundAmount: boolean;
  /** Every request that reached the relay's old Stripe routes (`/v1/stripe/...`), by path: none is ever made. */
  relayCalls: string[];
  /** Pays (or refunds) a Session as Stripe would; a bank debit leaves it complete and unpaid while it clears, or when it fails. */
  pay(id: string, o?: { amountTotal?: number; currency?: string }): void;
  debit(id: string, outcome: "processing" | "requires_payment_method"): void;
  /** A bank debit still processing, now in, or failed. */
  settle(id: string, outcome: "succeeded" | "requires_payment_method"): void;
  /** All of it given back, or this many cents more. */
  refund(id: string, cents?: number): void;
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

function sessionView(s: StubSession, expand: boolean, noRefundAmount = false) {
  const { id, status, payment_status, amount_subtotal, amount_total, currency, client_reference_id, url, livemode, refunded, amount_refunded = 0, metadata = {}, payment_intent } = s;
  const charge = { id: `ch_${payment_intent?.slice(3)}`, object: "charge", amount: amount_total, ...(noRefundAmount ? {} : { amount_refunded }), refunded };
  return {
    object: "checkout.session", mode: "payment", id, status, payment_status, amount_subtotal, amount_total, currency, client_reference_id, url, livemode, metadata,
    payment_intent: expand && payment_intent ? { id: payment_intent, object: "payment_intent", status: s.piStatus ?? "succeeded", latest_charge: charge } : payment_intent,
  };
}

/** What a Session's lines come to, or why Stripe refuses them: each names a Price of the account's, or gives `price_data` with every field it requires. */
function subtotalOf(form: Record<string, string>, prices: StubPrice[]): number | string {
  const at = [...new Set(Object.keys(form).flatMap((k) => /^line_items\[(\d+)\]/.exec(k)?.[1] ?? []))];
  if (at.length === 0) return "You must provide line_items";
  if (at.length > 100) return "Too many line_items: at most 100";
  let subtotal = 0;
  for (const i of at) {
    const of = (k: string) => form[`line_items[${i}]${k}`], quantity = Number(of("[quantity]"));
    if (!Number.isInteger(quantity) || quantity < 1) return "quantity is required";
    let each: number;
    if (of("[price]") !== undefined) {
      const price = prices.find((p) => p.id === of("[price]") && p.active !== false);
      if (!price || price.unit_amount === null) return "No such price";
      each = price.unit_amount;
    } else {
      if (of("[price_data][currency]") !== "usd") return "Missing required param: price_data[currency]";
      if (!of("[price_data][product_data][name]")) return "Missing required param: price_data[product_data][name]";
      if (!/^\d+$/.test(of("[price_data][unit_amount]") ?? "")) return "Missing required param: price_data[unit_amount]";
      each = Number(of("[price_data][unit_amount]"));
    }
    subtotal += each * quantity;
  }
  return subtotal < 50 ? "The Checkout Session's total amount must convert to at least 50 cents." : subtotal;
}

export async function startStripeStub(): Promise<StripeStub> {
  const stub = {
    base: "", calls: [], keys: new Map(), products: [], prices: [], sessions: new Map(), webhooks: new Map(), refuseWebhook: false, subtotalOverride: null,
    tamper: null, noRefundAmount: false, relayCalls: [],
  } as unknown as StripeStub;
  let made = 0;
  const byKey = new Map<string, { asked: string; id: string }>();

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
      if (verb === "POST" && path === "/v1/checkout/sessions") {
        const idem = req.headers["idempotency-key"] ? `${acct.accountId}|${String(req.headers["idempotency-key"])}` : null, was = idem ? byKey.get(idem) : undefined;
        if (was) return was.asked === raw ? send(res, 200, sessionView(stub.sessions.get(was.id)!, false)) : send(res, 400, { error: { type: "idempotency_error" } });
        const subtotal = subtotalOf(form, stub.prices);
        if (typeof subtotal === "string") return send(res, 400, refused(subtotal));
        made++;
        const id = `cs_test_${made}${randomBytes(6).toString("hex")}`;
        const amount = stub.subtotalOverride ?? subtotal;
        const s: StubSession = { id, status: "open", payment_status: "unpaid", amount_subtotal: amount, amount_total: amount, currency: "usd",
          client_reference_id: form.client_reference_id ?? null, url: `https://checkout.stripe.com/c/pay/${id}`, livemode: acct.livemode, payment_intent: null, refunded: false,
          metadata: Object.fromEntries(Object.entries(form).flatMap(([k, v]) => { const m = /^metadata\[(.+)\]$/.exec(k); return m ? [[m[1]!, v]] : []; })), form };
        stub.tamper?.(s);
        stub.sessions.set(id, s);
        if (idem) byKey.set(idem, { asked: raw, id });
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
        if (verb === "GET" && !cs[2]) return send(res, 200, sessionView(s, Object.values(query).includes("payment_intent.latest_charge"), stub.noRefundAmount));
      }
      return send(res, 404, refused("Unrecognized request URL"));
    })().catch(() => { if (!res.headersSent) send(res, 500, { error: { type: "api_error" } }); }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  stub.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stub.pay = (id, o = {}) => {
    const s = stub.sessions.get(id)!;
    s.status = "complete"; s.payment_status = "paid"; s.payment_intent = `pi_${randomBytes(8).toString("hex")}`;
    if (o.amountTotal !== undefined) s.amount_total = o.amountTotal;
    if (o.currency) s.currency = o.currency;
  };
  stub.debit = (id, outcome) => {
    const s = stub.sessions.get(id)!;
    s.status = "complete"; s.payment_status = "unpaid"; s.payment_intent = `pi_${randomBytes(8).toString("hex")}`; s.piStatus = outcome;
  };
  stub.settle = (id, outcome) => {
    const s = stub.sessions.get(id)!;
    s.piStatus = outcome;
    if (outcome === "succeeded") s.payment_status = "paid";
  };
  stub.refund = (id, cents) => { const s = stub.sessions.get(id)!; s.amount_refunded = cents === undefined ? s.amount_total : (s.amount_refunded ?? 0) + cents; s.refunded = s.amount_refunded >= s.amount_total; };
  stub.signed = (body, secret, atMs = Date.now()) => {
    const t = Math.floor(atMs / 1000);
    return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`, "utf8").digest("hex")}`;
  };
  stub.reset = () => {
    made = 0;
    byKey.clear(); stub.tamper = null; stub.noRefundAmount = false;
    stub.calls.length = 0; stub.keys.clear(); stub.products.length = 0; stub.prices.length = 0; stub.sessions.clear(); stub.webhooks.clear();
    stub.refuseWebhook = false; stub.subtotalOverride = null; stub.relayCalls.length = 0;
  };
  stub.close = () => new Promise<void>((r) => server.close(() => r()));
  return stub;
}
