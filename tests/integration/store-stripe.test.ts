import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { asc, eq } from "drizzle-orm";

// Stripe, faked on one local server (tests/helpers/stripe-stub.ts), which also stands at the relay's address to record
// any call to its old Stripe routes: nothing here calls Stripe or Boosters Rocket Connect.
const base = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/stripe/api-base", () => ({ stripeApiBase: () => base.url }));
vi.mock("@/lib/connect/address", () => ({ connectRelayUrl: () => base.url }));

import { asStaff, renderPage, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { AccessDenied } from "@/lib/guards";
import { auditLog, qboRelay, setting, storeItem, storeOption, storeOrder, storeOrderAddress, stripeConnection } from "@/lib/db/schema";
import { secretBox } from "@/lib/crypto/secret-box";
import { addToBag, checkoutBag, type Shopper } from "@/lib/store/bag";
import { myBag, myOrder, myOrderAddress } from "@/lib/store/my-store";
import { storeOrdersForStaff } from "@/lib/store/staff";
import { saveShipping } from "@/lib/store/shipping-staff";
import type { ShipAddress } from "@/lib/store/shipping-rules";
import { stripeStates } from "@/plugins/stripe/orders";
import StoreSettingsPage from "@/app/staff/(app)/settings/store/page";
import { readBackOrders } from "@/lib/store/read-back";
import { syncCatalog } from "@/lib/store/sync";
import { storeWhere } from "@/lib/store/where";
import { installedPlugin, PLUGINS_ON_KEY } from "@/plugins/index";
import { connectOwnKeyAction, disconnectStripeAction, setStripeStockAction } from "@/app/staff/(app)/store/stripe/actions";
import { POST as webhook } from "@/app/api/store/webhook/[key]/route";
import { STRIPE_AAD } from "@/plugins/stripe/keys";
import { signatureHolds } from "@/plugins/stripe/webhook";
import { newRelayKey } from "@/lib/connect/sign";
import { CONNECT_KEY_AAD } from "@/lib/connect/relay";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedBagLine, seedShipping, seedStoreItem, seedStoreOrder, seedStoreWhere } from "../helpers/store";
import { startStripeStub, type StripeStub } from "../helpers/stripe-stub";
import { openPublicShop } from "../helpers/public-shop";
import { checkoutShopAction, priceShopBagAction } from "@/app/shop/actions";
import { shopOrderPath } from "@/lib/store/shop-link";

/**
 * The Stripe store plugin, slice P2 of docs/superpowers/specs/2026-11-29-store-plugin-design.md: connecting the club's
 * account with its own key (the only way since issue #236: nothing goes through Boosters Rocket Connect), its Products and Prices copied with the portal's
 * stock, one Checkout Session per order, and Stripe's signed notices, which only name Sessions to read back. The key
 * and the webhook's secret are kept sealed and never reach an audit row.
 */
// Keys of Stripe's shape, made up and joined at run time, so no scanner takes the source for a real key.
const fakeKey = (kind: string, body: string) => [kind, "live", `FAKE${body}`].join("_");
const LIVE_KEY = fakeKey("sk", "ClubOwnKeyAbcdefghij0123456789");
const OTHER_KEY = fakeKey("sk", "AnotherAccountsKeyXyz98765432");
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
  stub.keys.set(OTHER_KEY, { accountId: "acct_1Another", name: "Another club", livemode: true });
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
    expect(await connectOwnKeyAction(OTHER_KEY)).toMatchObject({ ok: false, errors: ["Stripe is already connected. Disconnect it first to connect another account."] });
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
  });
});

describe("no way through Boosters Rocket (issue #236)", () => {
  it("has no callback route, and the portal's code names none of the relay's Stripe routes", () => {
    const root = path.resolve(__dirname, "../..");
    expect(existsSync(path.join(root, "src/app/api/stripe"))).toBe(false);
    const files = (readdirSync(path.join(root, "src"), { recursive: true }) as string[]).filter((f) => /\.(tsx?|mjs)$/.test(f));
    expect(files.filter((f) => readFileSync(path.join(root, "src", f), "utf8").includes("/v1/stripe/"))).toEqual([]);
  });

  it("connects and disconnects with no call to the relay, even with the portal registered there", async () => {
    const key = await newRelayKey();
    const sealed = secretBox().seal(key.privateKeyPkcs8, CONNECT_KEY_AAD);
    await db.insert(qboRelay).values({ publicKey: key.publicKey, privateKeyCiphertext: sealed.ciphertext, privateKeyKeyId: sealed.keyId, keyMadeAt: new Date(), portalId: PORTAL_ID, portalIdSavedAt: new Date() });
    await connectedWithOwnKey();
    expect(await row()).toMatchObject({ way: "own", accountId: "acct_1ClubOwn" });
    expect(await disconnectStripeAction()).toEqual({ ok: true, message: "Stripe is disconnected." });
    expect(stub.webhooks.size).toBe(0);
    expect(stub.relayCalls).toEqual([]);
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

  it("tells Stripe nothing of a buyer in the public shop, and gives them 35 minutes to pay", async () => {
    const { ys } = await bagWithTees();
    await db.update(storeItem).set({ publicShop: true });
    await openPublicShop();
    signedOut();
    const picks = [{ optionId: ys.id, quantity: 1 }], bag = await priceShopBagAction(picks);
    if (!bag.ok || !bag.bag.open) throw new Error("not priced");
    expect(bag.bag.button).toBe("Pay $18.00 on Stripe");
    const from = Date.now() / 1000;
    const r = await checkoutShopAction(picks, bag.bag.stamp, { name: "Dana Ortiz", email: "dana@example.net", pickupName: "Uncle Fennimore" }, crypto.randomUUID());
    const [o] = await db.select().from(storeOrder), form = [...stub.sessions.values()][0]!.form;
    expect(r).toEqual({ ok: true, go: `https://checkout.stripe.com/c/pay/${o!.providerRef}` });
    expect(form).toMatchObject({ client_reference_id: o!.id, "metadata[portal_order]": o!.id });
    expect(form.success_url).toContain(shopOrderPath(o!.id));
    expect(Object.keys(form).filter((k) => /for|name|email/.test(k))).toEqual([]);
    expect(JSON.stringify(form)).not.toMatch(/Dana|dana|Fennimore/);
    expect(Number(form.expires_at) - from).toBeGreaterThan(34 * 60);
    expect(Number(form.expires_at) - from).toBeLessThan(36 * 60);
    // Left unpaid: expired at Stripe and closed here by the first round past 30 minutes.
    await readBackOrders(new Date(o!.createdAt.getTime() + 31 * 60_000));
    expect((await db.select().from(storeOrder))[0]!.state).toBe("expired");
    expect([...stub.sessions.values()][0]!.status).toBe("expired");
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

describe("shipping (docs/superpowers/specs/2026-12-22-store-shipping-design.md, slice H3)", () => {
  const TO: ShipAddress = { name: "Parcel Person", line1: "12 Example Street", line2: "", city: "Springfield", state: "IL", zip: "62701" };
  const orders = () => db.select().from(storeOrder);
  const orderNow = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
  const sessions = () => [...stub.sessions.values()];
  const optionOf = async (price: string) => (await db.select().from(storeOption).where(eq(storeOption.sourceId, price)))[0]!.id;
  /** Shipping on at $8.00 and $3.00 a heavy piece: the pin ($5.00) can ship and the shirt ($18.00) is heavy. */
  async function shipping() {
    await connectedWithOwnKey();
    await db.update(storeItem).set({ shown: true, ships: "yes" }).where(eq(storeItem.source, "stripe"));
    await db.update(storeItem).set({ ships: "heavy" }).where(eq(storeItem.sourceId, "prod_Tee"));
    await seedShipping({ on: true, flatCents: 800, heavyCents: 300 });
  }
  const add = async (p: SeededParent, price: string, quantity: number) => seedBagLine({ familyId: p.identity.familyId, optionId: await optionOf(price), quantity, addedBy: p.identity.parentId });
  const ship = async (p: SeededParent, cents: number, to = TO) => checkoutBag(who(p), (await myBag(p.identity.familyId, await storeWhere())).stampToShip(cents), to);
  async function shipped(p = a, to = TO) {
    await add(p, "price_Pin", 1);
    const r = await ship(p, 800, to);
    if (!r.ok) throw new Error(r.errors.join(" "));
    return { id: r.orderId, ref: (await orderNow(r.orderId)).providerRef! };
  }

  it("can be turned on, with nothing more to know about it", async () => {
    await connectedWithOwnKey();
    expect(await saveShipping({ on: true, flat: "8", heavy: "3" }, { actor: { door: "staff", id: admin.id, label: "admin" }, ip: null, permission: "Settings.Store.ReadWrite" })).toMatchObject({ ok: true });
    asStaff(admin);
    const page = await renderPage(StoreSettingsPage);
    expect(page).toContain("Flat amount an order");
    expect(page).not.toContain("change tax by address");
  });

  it.each([["light", [["price_Pin", 2]], 1000, 800], ["heavy", [["price_TeeYS", 2]], 3600, 1400], ["mixed", [["price_Pin", 1], ["price_TeeYS", 1]], 2300, 1100]] as const)(
    "asks Stripe for the shipping of a %s bag apart from its items, and tells it no address", async (_name, pieces, items, cents) => {
      await shipping();
      for (const [price, n] of pieces) await add(a, price, n);
      const r = await ship(a, cents);
      expect(r.ok).toBe(true);
      const [s] = sessions();
      expect(s).toMatchObject({ status: "open", amount_subtotal: items, amount_total: items + cents, shipping: [cents] });
      expect(s!.form).toMatchObject({ "shipping_options[0][shipping_rate_data][display_name]": "Shipping", "shipping_options[0][shipping_rate_data][fixed_amount][amount]": String(cents) });
      expect(Object.keys(s!.form).filter((k) => /address|customer|automatic_tax|shipping_options\[1\]/.test(k))).toEqual([]);
      const sent = JSON.stringify(stub.calls);
      for (const part of [TO.name, TO.line1, TO.city, TO.zip]) expect(sent).not.toContain(part);
      expect((await orders())[0]).toMatchObject({ state: "waiting", totalCents: items + cents, shipCents: cents });
    });

  it("sends a pickup order as before, and a free shipping as no shipping at all", async () => {
    await shipping();
    await add(a, "price_Pin", 1);
    expect((await checkoutBag(who(a), await stampOf(a))).ok).toBe(true);
    await seedShipping({ on: true, flatCents: 0, heavyCents: 300 });
    await add(a, "price_Pin", 1);
    expect((await ship(a, 0)).ok).toBe(true);
    const id = (await orders()).map((o) => o.id), fields = ["mode", "client_reference_id", "success_url", "cancel_url", "submit_type", "expires_at", "line_items[0][price]", "line_items[0][quantity]", "metadata[portal_order]", "metadata[for]",
      "payment_intent_data[metadata][portal_order]"];
    expect(id).toHaveLength(2);
    // Every field, in the order it was always sent in.
    for (const s of sessions()) expect(Object.keys(s.form)).toEqual(fields);
    expect((await orders()).map((o) => o.shipCents).sort()).toEqual([0, null]);
  });

  it.each([["missing", []], ["different", [700]], ["there twice", [800, 800]]] as const)("closes a page whose shipping is %s, and gives the bag back with no address kept", async (_name, made) => {
    await shipping();
    await add(a, "price_Pin", 1);
    stub.shippingOverride = [...made];
    expect(await ship(a, 800)).toEqual({ ok: false, errors: ["Stripe couldn't open a payment page just now. Your bag is as it was: try again in a few minutes. Nothing was charged; your bag is as it was."] });
    expect(sessions().map((s) => s.status)).toEqual(["expired"]);
    expect((await orders()).map((o) => o.state)).toEqual(["cancelled"]);
    expect(await db.select().from(storeOrderAddress)).toEqual([]);
    expect((await myBag(a.identity.familyId, await storeWhere())).lines).toHaveLength(1);
  });

  it("still says a price changed, even by exactly what the shipping costs", async () => {
    await shipping();
    await add(a, "price_Pin", 1);
    stub.subtotalOverride = 1300;
    const r = await ship(a, 800);
    expect(r).toMatchObject({ ok: false, errors: [expect.stringContaining("Stripe's prices have changed since this page was drawn.")] });
    expect(sessions().map((s) => s.status)).toEqual(["expired"]);
  });

  it("the stub refuses a rate with no name or amount, as Stripe's reference says", async () => {
    await connectedWithOwnKey();
    const lacking: Record<string, string>[] = [{ "shipping_options[0][shipping_rate_data][display_name]": "Shipping" }, { "shipping_options[0][shipping_rate_data][fixed_amount][amount]": "800", "shipping_options[0][shipping_rate_data][fixed_amount][currency]": "usd" }];
    for (const wrong of lacking) {
      const res = await fetch(`${stub.base}/v1/checkout/sessions`, { method: "POST", headers: { authorization: `Bearer ${LIVE_KEY}` }, body: new URLSearchParams({ mode: "payment", ...wrong }) });
      expect(res.status).toBe(400);
    }
  });

  it("reads Paid and is in To ship once paid in full, never when short by the shipping, and leaves it when refunded", async () => {
    await shipping();
    const o = await shipped();
    const toShip = async () => (await storeOrdersForStaff("ship")).map((x) => x.id);
    stub.pay(o.ref, { amountTotal: 500 });
    await send(notice(sessionEvent("checkout.session.completed", o.ref)));
    expect((await orderNow(o.id)).state).toBe("waiting");
    expect(await toShip()).toEqual([]);
    stub.pay(o.ref, { amountTotal: 1300 });
    // A forged notice changes nothing, though Stripe would now say paid.
    expect((await send(notice(sessionEvent("checkout.session.completed", o.ref), { secret: "whsec_someoneelse000000" }))).status).toBe(404);
    expect((await orderNow(o.id)).state).toBe("waiting");
    await send(notice(sessionEvent("checkout.session.completed", o.ref)));
    expect(await orderNow(o.id)).toMatchObject({ state: "paid", takenCents: 1300, shipCents: 800 });
    expect(await toShip()).toEqual([o.id]);
    stub.refund(o.ref);
    await readBackOrders();
    expect((await orderNow(o.id)).state).toBe("refunded");
    expect(await toShip()).toEqual([]);
  });

  it("makes one order and one page for two presses at once", async () => {
    await shipping();
    await add(a, "price_Pin", 1);
    const stamp = (await myBag(a.identity.familyId, await storeWhere())).stampToShip(800);
    const r = await Promise.all([checkoutBag(who(a), stamp, TO), checkoutBag(who(a), stamp, TO)]);
    expect(r.filter((x) => x.ok)).toHaveLength(1);
    expect(await orders()).toHaveLength(1);
    expect(sessions()).toHaveLength(1);
    expect(await db.select().from(storeOrderAddress)).toHaveLength(1);
  });

  it("shows each family its own order and address alone", async () => {
    await shipping();
    const b = await seedSignedInParent(FAMILY_B);
    const mine = await shipped(), theirs = await shipped(b, { ...TO, line1: "9 Other Road" });
    expect(await myOrderAddress(a.identity.familyId, mine.id)).toEqual(TO);
    expect(await myOrderAddress(a.identity.familyId, theirs.id)).toBeNull();
    expect(await myOrder(a.identity.familyId, theirs.id)).toBeNull();
    stub.pay(theirs.ref);
    await send(notice(sessionEvent("checkout.session.completed", theirs.ref)));
    expect([(await orderNow(mine.id)).state, (await orderNow(theirs.id)).state]).toEqual(["waiting", "paid"]);
  });

  it("lets Stripe be disconnected while a paid order waits to be sent, asks nothing of it then, and sees a refund once connected again", async () => {
    await shipping();
    const o = await shipped();
    stub.pay(o.ref);
    await readBackOrders();
    expect(await disconnectStripeAction()).toEqual({ ok: true, message: "Stripe is disconnected." });
    stub.refund(o.ref);
    const calls = stub.calls.length;
    // Paid long ago: only its waiting to be sent has it asked about.
    await db.update(storeOrder).set({ paidAt: new Date(Date.now() - 200 * 86_400_000) }).where(eq(storeOrder.id, o.id));
    expect(await readBackOrders()).toEqual({ asked: 1, changed: 0, failed: 0 });
    expect(stub.calls).toHaveLength(calls);
    expect((await storeOrdersForStaff("ship")).map((x) => x.id)).toEqual([o.id]);
    await connectedWithOwnKey();
    expect(await readBackOrders()).toEqual({ asked: 1, changed: 1, failed: 0 });
    expect((await orderNow(o.id)).state).toBe("refunded");
  });

  it("still fails when Stripe refuses the key, or it can't be opened, so Health says so", async () => {
    await shipping();
    const o = await shipped();
    stub.keys.delete(LIVE_KEY);
    await expect(stripeStates([o.ref])).rejects.toMatchObject({ code: "unauthorized" });
    expect((await readBackOrders()).failed).toBe(1);
    await db.update(stripeConnection).set({ keyCiphertext: "not-a-sealed-key" });
    await expect(stripeStates([o.ref])).rejects.toMatchObject({ code: "unauthorized" });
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
