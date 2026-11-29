import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { asc, eq } from "drizzle-orm";

// Stripe and the relay's Stripe half, faked on one local server (tests/helpers/stripe-stub.ts): nothing here calls Stripe.
const base = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/stripe/api-base", () => ({ stripeApiBase: () => base.url }));
vi.mock("@/lib/connect/address", () => ({ connectRelayUrl: () => base.url }));

import { asStaff, redirectOf, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { AccessDenied } from "@/lib/guards";
import { auditLog, qboRelay, setting, storeItem, storeOption, storeOrder, stripeConnection } from "@/lib/db/schema";
import { secretBox } from "@/lib/crypto/secret-box";
import { addToBag, checkoutBag, type Shopper } from "@/lib/store/bag";
import { myBag } from "@/lib/store/my-store";
import { readBackOrders } from "@/lib/store/read-back";
import { syncCatalog } from "@/lib/store/sync";
import { storeWhere } from "@/lib/store/where";
import { installedPlugin, PLUGINS_ON_KEY } from "@/plugins/index";
import { connectOwnKeyAction, connectStripeAction, disconnectStripeAction, setStripeStockAction } from "@/app/staff/(app)/store/stripe/actions";
import { GET as callback } from "@/app/api/stripe/callback/route";
import { POST as webhook } from "@/app/api/store/webhook/[key]/route";
import { STRIPE_AAD } from "@/plugins/stripe/keys";
import { signatureHolds } from "@/plugins/stripe/webhook";
import { newRelayKey } from "@/lib/connect/sign";
import { CONNECT_KEY_AAD } from "@/lib/connect/relay";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedStoreItem, seedStoreOrder, seedStoreWhere } from "../helpers/store";
import { startStripeStub, type StripeStub } from "../helpers/stripe-stub";

/**
 * The Stripe store plugin, slice P2 of docs/superpowers/specs/2026-11-29-store-plugin-design.md: connecting the club's
 * account with its own key or through Boosters Rocket (the relay), its Products and Prices copied with the portal's
 * stock, one Checkout Session per order, and Stripe's signed notices, which only name Sessions to read back. The key
 * and the webhook's secret are kept sealed and never reach an audit row.
 */
// Keys of Stripe's shape, made up and joined at run time, so no scanner takes the source for a real key.
const fakeKey = (kind: string, body: string) => [kind, "live", `FAKE${body}`].join("_");
const LIVE_KEY = fakeKey("sk", "ClubOwnKeyAbcdefghij0123456789");
const RELAY_KEY = fakeKey("sk", "ConnectAccessTokenXyz9876543210");
const PORTAL_ID = "brp_test0portal0id01";

let stub: StripeStub;
beforeAll(async () => { stub = await startStripeStub(); base.url = stub.base; });
afterAll(async () => { await stub.close(); });

let admin: Awaited<ReturnType<typeof seedStaff>>;
let a: SeededParent;
const who = (p: SeededParent): Shopper => ({ familyId: p.identity.familyId, parentId: p.identity.parentId, email: p.identity.email, ip: null });
const stampOf = async (p: SeededParent) => (await myBag(p.identity.familyId, await storeWhere())).stamp;
const row = async () => (await db.select().from(stripeConnection))[0];
const auditsOf = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));

async function stripeIsTheStore() {
  await db.insert(setting).values({ key: PLUGINS_ON_KEY, value: ["stripe"] }).onConflictDoUpdate({ target: setting.key, set: { value: ["stripe"] } });
  await seedStoreWhere("stripe");
}

async function connectedWithOwnKey() {
  asStaff(admin);
  const r = await connectOwnKeyAction(LIVE_KEY);
  expect(r.ok).toBe(true);
}

/** A notice as Stripe sends it, signed with the portal's endpoint's secret unless given another. */
function notice(event: unknown, o: { secret?: string; atMs?: number; header?: string } = {}) {
  const body = JSON.stringify(event);
  const secret = o.secret ?? [...stub.webhooks.values()][0]!.secret;
  return new Request("http://localhost/api/store/webhook/stripe", {
    method: "POST", body, headers: { "content-type": "application/json", "stripe-signature": o.header ?? stub.signed(body, secret, o.atMs) },
  });
}
const send = (r: Request) => webhook(r, { params: Promise.resolve({ key: "stripe" }) });
const sessionEvent = (type: string, id: string, livemode = true) => ({ id: "evt_1", object: "event", type, livemode, data: { object: { id, object: "checkout.session" } } });

beforeEach(async () => {
  await resetDb();
  signedOut();
  stub.reset();
  stub.keys.set(LIVE_KEY, { accountId: "acct_1ClubOwn", name: "Marching Band Boosters", livemode: true });
  stub.keys.set(RELAY_KEY, { accountId: "acct_1Connected", name: "Band Boosters via Connect", livemode: true });
  stub.products.push({ id: "prod_Tee", name: "Band T-shirt", description: "Soft cotton." }, { id: "prod_Pin", name: "Spirit pin", description: null },
    { id: "prod_Old", name: "Old hoodie", description: null, active: false });
  stub.prices.push(
    { id: "price_TeeYS", product: "prod_Tee", nickname: "Youth S", unit_amount: 1800, created: 1 },
    { id: "price_TeeAL", product: "prod_Tee", nickname: "Adult L", unit_amount: 2000, created: 2 },
    { id: "price_Pin", product: "prod_Pin", nickname: null, unit_amount: 500, created: 3 },
    { id: "price_PinEur", product: "prod_Pin", nickname: "Euro", unit_amount: 450, currency: "eur", created: 4 },
    { id: "price_PinSub", product: "prod_Pin", nickname: "Monthly", unit_amount: 100, type: "recurring", created: 5 },
  );
  admin = await seedStaff({ email: "admin@club.test", name: "Admin", admin: true });
  a = await seedSignedInParent(FAMILY_A);
  await stripeIsTheStore();
});

describe("connecting with the club's own key", () => {
  it("checks the key with Stripe, keeps it sealed, makes the webhook endpoint and reads the products in, hidden", async () => {
    asStaff(admin);
    expect(await connectOwnKeyAction(fakeKey("pk", "NotASecretKey123"))).toMatchObject({ ok: false });
    expect(await connectOwnKeyAction(fakeKey("sk", "UnknownKeyToStripe0000000"))).toEqual({ ok: false, errors: ["Stripe didn't accept that key. Copy it again from Stripe's Developers page."] });
    expect(await row()).toBeUndefined();
    const r = await connectOwnKeyAction(`  ${LIVE_KEY}  `);
    expect(r).toEqual({ ok: true, message: "Stripe is connected to Marching Band Boosters. Its products are in Store items, hidden until you show them." });
    const c = (await row())!;
    expect(c).toMatchObject({ way: "own", accountId: "acct_1ClubOwn", accountName: "Marching Band Boosters", livemode: true });
    expect(JSON.stringify(c)).not.toContain(LIVE_KEY);
    expect(secretBox().open({ ciphertext: c.keyCiphertext!, keyId: c.keyKeyId! }, STRIPE_AAD.key)).toBe(LIVE_KEY);
    // One label can't open the other.
    expect(() => secretBox().open({ ciphertext: c.keyCiphertext!, keyId: c.keyKeyId! }, STRIPE_AAD.webhook)).toThrow();
    const [hook] = [...stub.webhooks.values()];
    expect(hook).toMatchObject({ url: "http://localhost:3000/api/store/webhook/stripe", events: expect.arrayContaining(["checkout.session.completed", "checkout.session.expired", "charge.refunded"]) });
    expect(JSON.stringify(c)).not.toContain(hook!.secret);
    const items = await db.select().from(storeItem).where(eq(storeItem.source, "stripe")).orderBy(asc(storeItem.name));
    expect(items.map((i) => [i.name, i.shown])).toEqual([["Band T-shirt", false], ["Spirit pin", false]]);
    const sizes = await db.select().from(storeOption).orderBy(asc(storeOption.place), asc(storeOption.name));
    expect(sizes.map((s) => [s.name, s.priceCents, s.sourceId]).sort()).toEqual([["Adult L", 2000, "price_TeeAL"], ["One size", 500, "price_Pin"], ["Youth S", 1800, "price_TeeYS"]]);
    const audit = await auditsOf("store.connected");
    expect(audit).toHaveLength(1);
    expect(audit[0]!.after).toMatchObject({ plugin: "stripe", way: "own", account: "acct_1ClubOwn", livemode: true, webhook: true });
    const all = JSON.stringify(await db.select().from(auditLog));
    expect(all).not.toContain(LIVE_KEY);
    expect(all).not.toContain(hook!.secret);
    // A second account while one is connected is refused, and nothing else is made.
    expect(await connectOwnKeyAction(RELAY_KEY)).toMatchObject({ ok: false, errors: ["Stripe is already connected. Disconnect it first to connect another account."] });
    expect(stub.webhooks.size).toBe(1);
  });

  it("connects with no webhook when Stripe won't make one: payments are read back every 15 minutes", async () => {
    stub.refuseWebhook = true;
    await connectedWithOwnKey();
    expect((await row())!.webhookEndpointId).toBeNull();
    expect((await auditsOf("store.connected"))[0]!.after).toMatchObject({ webhook: false });
  });

  it("is an Admin's alone, and refused while Stripe isn't the club's store", async () => {
    const clerk = await seedStaff({ email: "clerk@club.test" });
    asStaff(clerk);
    await expect(connectOwnKeyAction(LIVE_KEY)).rejects.toBeInstanceOf(AccessDenied);
    await db.update(setting).set({ value: [] }).where(eq(setting.key, PLUGINS_ON_KEY));
    asStaff(admin);
    await expect(connectOwnKeyAction(LIVE_KEY)).rejects.toBeInstanceOf(AccessDenied);
    expect(await row()).toBeUndefined();
    const off = await callback(new Request("http://localhost/api/stripe/callback?code=x&state=y"));
    expect(off.status).toBe(404);
  });
});

describe("connecting through Boosters Rocket", () => {
  async function registered() {
    const key = await newRelayKey();
    const sealed = secretBox().seal(key.privateKeyPkcs8, "qbo:relay-key");
    await db.insert(qboRelay).values({ publicKey: key.publicKey, privateKeyCiphertext: sealed.ciphertext, privateKeyKeyId: sealed.keyId, keyMadeAt: new Date(), portalId: PORTAL_ID, portalIdSavedAt: new Date() });
    stub.portals.set(PORTAL_ID, key.publicKey);
  }
  const back = (q: Record<string, string>) => callback(new Request(`http://localhost/api/stripe/callback?${new URLSearchParams(q)}`));

  it("sends the Admin to the relay with a single-use state, and keeps the account only for that state, once", async () => {
    await registered();
    asStaff(admin);
    const go = await redirectOf(connectStripeAction());
    expect(go).toMatch(new RegExp(`^${stub.base}/v1/stripe/connect/go/[A-Za-z0-9_-]{16,}$`));
    const state = stub.started[0]!;
    expect((await row())!.stateHash).not.toContain(state);
    // A return with another state stores nothing, and leaves the connect in progress as it was.
    const wrong = await back({ code: stub.grantFor("not-the-state", { accountId: "acct_1Connected", key: RELAY_KEY, livemode: true }), state: "not-the-state" });
    expect(wrong.headers.get("location")).toBe("http://localhost:3000/staff/settings/store");
    expect((await row())!.way).toBeNull();
    expect((await row())!.stateHash).not.toBeNull();
    // Another Admin can't finish this one's connect.
    const other = await seedStaff({ email: "other-admin@club.test", admin: true });
    asStaff(other);
    await back({ code: stub.grantFor(state, { accountId: "acct_1Connected", key: RELAY_KEY, livemode: true }), state });
    expect((await row())!.way).toBeNull();
    // This Admin, this state: connected, with the account's name read from Stripe with its key.
    asStaff(admin);
    await redirectOf(connectStripeAction());
    const fresh = stub.started[1]!;
    const code = stub.grantFor(fresh, { accountId: "acct_1Connected", key: RELAY_KEY, livemode: true });
    const ok = await back({ code, state: fresh });
    expect(ok.headers.get("location")).toBe("http://localhost:3000/staff/settings/store");
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(await row()).toMatchObject({ way: "relay", accountId: "acct_1Connected", accountName: "Band Boosters via Connect", livemode: true, stateHash: null });
    expect((await db.select().from(storeItem)).length).toBe(2);
    // The same return again: the state is spent.
    await back({ code, state: fresh });
    expect((await auditsOf("store.connected"))).toHaveLength(1);
    expect((await auditsOf("store.connect.refused")).map((r) => (r.after as { reason: string }).reason)).toEqual(["state", "state", "state"]);
    expect(JSON.stringify(await db.select().from(auditLog))).not.toContain(RELAY_KEY);
  });

  it("refuses an account whose key isn't the account's, or a key of the other mode", async () => {
    await registered();
    asStaff(admin);
    await redirectOf(connectStripeAction());
    await back({ code: stub.grantFor(stub.started[0]!, { accountId: "acct_1SomeoneElse", key: RELAY_KEY, livemode: true }), state: stub.started[0]! });
    expect((await row())!.way).toBeNull();
    await redirectOf(connectStripeAction());
    await back({ code: stub.grantFor(stub.started[1]!, { accountId: "acct_1Connected", key: RELAY_KEY, livemode: false }), state: stub.started[1]! });
    expect((await row())!.way).toBeNull();
    expect((await auditsOf("store.connect.refused")).map((r) => (r.after as { reason: string }).reason)).toEqual(["key", "code"]);
  });

  it("keeps nothing when the registration changed while the connect was under way", async () => {
    await registered();
    asStaff(admin);
    await redirectOf(connectStripeAction());
    // Between the redemption and the store, the portal's key is replaced (the state was spent, so nothing held it).
    stub.beforeAccountRead = async () => {
      const key = await newRelayKey();
      const sealed = secretBox().seal(key.privateKeyPkcs8, "qbo:relay-key");
      await db.update(qboRelay).set({ publicKey: key.publicKey, privateKeyCiphertext: sealed.ciphertext, privateKeyKeyId: sealed.keyId, portalId: null });
    };
    await back({ code: stub.grantFor(stub.started[0]!, { accountId: "acct_1Connected", key: RELAY_KEY, livemode: true }), state: stub.started[0]! });
    expect(await row()).toMatchObject({ way: null, accountId: null, keyCiphertext: null, refusal: "code" });
    expect([...stub.webhooks.values()]).toEqual([]);
    expect((await auditsOf("store.connected"))).toHaveLength(0);
  });

  it("with no registration, starts nothing and says why", async () => {
    asStaff(admin);
    expect(await redirectOf(connectStripeAction())).toBe("/staff/settings/store");
    expect(stub.started).toEqual([]);
    expect((await row())!.refusal).toBe("not_registered");
  });

  it("Disconnect deauthorizes the account at the relay and takes the webhook endpoint off", async () => {
    await registered();
    asStaff(admin);
    await redirectOf(connectStripeAction());
    await back({ code: stub.grantFor(stub.started[0]!, { accountId: "acct_1Connected", key: RELAY_KEY, livemode: true }), state: stub.started[0]! });
    expect(stub.webhooks.size).toBe(1);
    expect(await disconnectStripeAction()).toEqual({ ok: true, message: "Stripe is disconnected." });
    expect(stub.webhooks.size).toBe(0);
    expect(stub.deauthorized).toEqual(["acct_1Connected"]);
    expect(await row()).toMatchObject({ way: null, accountId: null, keyCiphertext: null, webhookSecretCiphertext: null });
  });
});

describe("the catalog and the portal's stock", () => {
  it("keeps the stock staff set when products are read again, and takes counts only for Stripe's own sizes", async () => {
    await connectedWithOwnKey();
    const [tee] = await db.select().from(storeItem).where(eq(storeItem.sourceId, "prod_Tee"));
    const sizes = await db.select().from(storeOption).where(eq(storeOption.itemId, tee!.id)).orderBy(asc(storeOption.place));
    expect(await setStripeStockAction(tee!.id, { [sizes[0]!.id]: "7", [sizes[1]!.id]: "" })).toEqual({ ok: true, message: "Stock saved." });
    expect(await setStripeStockAction(tee!.id, { [sizes[0]!.id]: "-1" })).toMatchObject({ ok: false });
    const portal = await seedStoreItem({ name: "Portal scarf", options: [{ name: "One size", priceCents: 900, stock: 3 }] });
    expect(await setStripeStockAction(portal.itemId, { [portal.optionIds[0]!]: "50" })).toMatchObject({ ok: false });
    expect(await setStripeStockAction(tee!.id, { [portal.optionIds[0]!]: "50" })).toMatchObject({ ok: false });
    stub.products[0]!.name = "Band T-shirt <b>2026</b>";
    expect((await syncCatalog(installedPlugin("stripe")!)).ok).toBe(true);
    const again = await db.select().from(storeOption).where(eq(storeOption.itemId, tee!.id)).orderBy(asc(storeOption.place));
    expect(again.map((s) => s.stock)).toEqual([7, null]);
    expect((await db.select().from(storeItem).where(eq(storeItem.id, tee!.id)))[0]!.name).toBe("Band T-shirt <b>2026</b>");
    expect((await db.select().from(storeOption).where(eq(storeOption.id, portal.optionIds[0]!)))[0]!.stock).toBe(3);
    expect((await auditsOf("store.stock.set"))).toHaveLength(1);
  });
});

describe("checking out on Stripe", () => {
  async function bagWithTees() {
    await connectedWithOwnKey();
    await db.update(storeItem).set({ shown: true }).where(eq(storeItem.source, "stripe"));
    const [tee] = await db.select().from(storeItem).where(eq(storeItem.sourceId, "prod_Tee"));
    const [ys] = await db.select().from(storeOption).where(eq(storeOption.sourceId, "price_TeeYS"));
    await db.update(storeOption).set({ stock: 5 }).where(eq(storeOption.id, ys!.id));
    await addToBag(who(a), tee!.id, [{ optionId: ys!.id, quantity: 2 }], "family");
    return { ys: ys! };
  }

  it("makes one Session for the whole order, with the portal's reference, and tells Stripe no family's name or email", async () => {
    const { ys } = await bagWithTees();
    const r = await checkoutBag(who(a), await stampOf(a));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [s] = [...stub.sessions.values()];
    expect(r.go).toBe(s!.url);
    expect(s!.form).toMatchObject({
      mode: "payment", client_reference_id: r.orderId, "line_items[0][price]": "price_TeeYS", "line_items[0][quantity]": "2",
      success_url: `http://localhost:3000/store/orders/${r.orderId}`, cancel_url: `http://localhost:3000/store/orders/${r.orderId}`, "metadata[portal_order]": r.orderId,
    });
    const sent = JSON.stringify(s!.form);
    for (const m of [String(a.identity.familyId), a.identity.email, FAMILY_A.family.name]) expect(sent).not.toContain(m);
    expect(stub.calls.find((c) => c.path === "/v1/checkout/sessions" && c.verb === "POST")).toBeTruthy();
    const [order] = await db.select().from(storeOrder).where(eq(storeOrder.id, r.orderId));
    expect(order).toMatchObject({ state: "waiting", payPlugin: "stripe", providerRef: s!.id });
    expect((await db.select().from(storeOption).where(eq(storeOption.id, ys.id)))[0]!.held).toBe(2);
  });

  it("closes a Session whose subtotal isn't the order's at once, and gives the bag back", async () => {
    await bagWithTees();
    stub.subtotalOverride = 3000;
    const r = await checkoutBag(who(a), await stampOf(a));
    expect(r.ok).toBe(false);
    expect([...stub.sessions.values()].map((s) => s.status)).toEqual(["expired"]);
    expect((await db.select().from(storeOrder)).map((o) => o.state)).toEqual(["cancelled"]);
    expect((await myBag(a.identity.familyId, await storeWhere())).lines).toHaveLength(1);
  });

  it("marks an order paid only when Stripe, asked again, says the Session is paid in full", async () => {
    await bagWithTees();
    const r = await checkoutBag(who(a), await stampOf(a));
    if (!r.ok) throw new Error("checkout");
    const id = [...stub.sessions.keys()][0]!;
    const state = async () => (await db.select().from(storeOrder).where(eq(storeOrder.id, r.orderId)))[0]!.state;
    // Unsigned, forged, signed with another secret, or too old: a bare 404, and nothing read.
    const ev = sessionEvent("checkout.session.completed", id);
    expect((await send(notice(ev, { header: "t=1,v1=00" }))).status).toBe(404);
    expect((await send(notice(ev, { secret: "whsec_someoneelse000000" }))).status).toBe(404);
    expect((await send(notice(ev, { atMs: Date.now() - 10 * 60_000 }))).status).toBe(404);
    // Signed, but Stripe still says open: nothing changes, whatever the notice says.
    expect((await send(notice(ev))).status).toBe(200);
    expect(await state()).toBe("waiting");
    // Paid in another currency: never marked paid.
    stub.pay(id, { currency: "eur" });
    await send(notice(ev));
    expect(await state()).toBe("waiting");
    // A notice of the other mode names nothing.
    stub.pay(id, { currency: "usd" });
    await send(notice(sessionEvent("checkout.session.completed", id, false)));
    expect(await state()).toBe("waiting");
    await send(notice(ev));
    expect(await state()).toBe("paid");
    // A refund at Stripe: its charge is found back to the Session and read again.
    stub.refund(id);
    const pi = stub.sessions.get(id)!.payment_intent!;
    await send(notice({ id: "evt_2", type: "charge.refunded", livemode: true, data: { object: { id: "ch_1", object: "charge", payment_intent: pi } } }));
    expect(await state()).toBe("refunded");
  });

  it("the worker reads a waiting order back, and an expired Session gives the stock back", async () => {
    const { ys } = await bagWithTees();
    const r = await checkoutBag(who(a), await stampOf(a));
    if (!r.ok) throw new Error("checkout");
    stub.sessions.get([...stub.sessions.keys()][0]!)!.status = "expired";
    await readBackOrders();
    expect((await db.select().from(storeOrder).where(eq(storeOrder.id, r.orderId)))[0]!.state).toBe("expired");
    expect((await db.select().from(storeOption).where(eq(storeOption.id, ys.id)))[0]!.held).toBe(0);
  });

  it("a bank debit still clearing stays waiting; one that failed gives the stock back, and the worker can close it", async () => {
    const { ys } = await bagWithTees();
    const r = await checkoutBag(who(a), await stampOf(a));
    if (!r.ok) throw new Error("checkout");
    const id = [...stub.sessions.keys()][0]!;
    const state = async () => (await db.select().from(storeOrder).where(eq(storeOrder.id, r.orderId)))[0]!.state;
    stub.debit(id, "processing");
    await send(notice(sessionEvent("checkout.session.completed", id)));
    expect(await state()).toBe("waiting");
    stub.debit(id, "requires_payment_method");
    await send(notice(sessionEvent("checkout.session.async_payment_failed", id)));
    expect(await state()).toBe("expired");
    expect((await db.select().from(storeOption).where(eq(storeOption.id, ys.id)))[0]!.held).toBe(0);
  });

  it("Disconnect waits for orders waiting on Stripe", async () => {
    await bagWithTees();
    const r = await checkoutBag(who(a), await stampOf(a));
    if (!r.ok) throw new Error("checkout");
    expect(await disconnectStripeAction()).toEqual({ ok: false, errors: ["1 order is waiting for payment on Stripe. Disconnect once it is paid or closed, within a day."] });
    expect((await row())!.way).toBe("own");
  });

  it("never attaches a Session the portal didn't make to an order", async () => {
    await connectedWithOwnKey();
    const tee = await seedStoreItem({ name: "Tee", source: "stripe", sourceId: "prod_X", options: [{ name: "S", priceCents: 1500, sourceId: "price_X" }] });
    const id = await seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, state: "waiting", source: "stripe", payPlugin: "stripe", providerRef: "cs_test_portalmade",
      lines: [{ optionId: tee.optionIds[0]!, itemName: "Tee", optionName: "S", quantity: 1, priceCents: 1500, forName: "The family" }] });
    // A Session made at the club's table, paid, that no order holds: the notice reads it and changes nothing.
    stub.sessions.set("cs_test_tablesale", { id: "cs_test_tablesale", status: "complete", payment_status: "paid", amount_subtotal: 1500, amount_total: 1500, currency: "usd",
      client_reference_id: null, url: null, livemode: true, payment_intent: "pi_table", refunded: false, form: {} });
    expect((await send(notice(sessionEvent("checkout.session.completed", "cs_test_tablesale")))).status).toBe(200);
    expect((await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!.state).toBe("waiting");
  });
});

describe("the signature check", () => {
  it("opens the portal's registration key under the label it is sealed with", () => {
    expect(CONNECT_KEY_AAD).toBe("qbo:relay-key");
  });

  it("takes any of several v1 signatures, and refuses one a byte off or outside five minutes", () => {
    const body = '{"a":1}', secret = "whsec_test0000000000";
    const good = stub.signed(body, secret);
    expect(signatureHolds(body, good, secret)).toBe(true);
    expect(signatureHolds(body, `${good},v1=${"0".repeat(64)}`, secret)).toBe(true);
    expect(signatureHolds(`${body} `, good, secret)).toBe(false);
    expect(signatureHolds(body, good, "whsec_other000000000")).toBe(false);
    expect(signatureHolds(body, stub.signed(body, secret, Date.now() - 301_000), secret)).toBe(false);
    expect(signatureHolds(body, null, secret)).toBe(false);
    expect(signatureHolds(body, "v1=abc", secret)).toBe(false);
  });
});
