import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { createHmac } from "node:crypto";
import { asc, eq } from "drizzle-orm";

// The Square store plugin (docs/superpowers/specs/2026-11-29-store-plugin-design.md, slice P1), against a stand-in for
// Square's API and Boosters Rocket Connect's Square routes (tests/helpers/square-stub.ts): connect both ways, the
// catalog read into the core's tables, one payment link per order, the webhook's signature check, and the read-back.
// Nothing here reaches the real Square: its hosts and the relay's address are replaced from outside.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/square/hosts", () => ({ squareHosts: () => ({ api: stubBase.url, authorize: `${stubBase.url}/oauth2/authorize` }) }));
vi.mock("@/lib/connect/address", () => ({ connectRelayUrl: () => stubBase.url }));

import { asParent, asStaff, pageOutcome, redirectOf, renderPage, signedOut, type Page } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, setting, squareConnection, squarePaymentLink, storeItem, storeOption, storeOrder, storeOrderAddress, student } from "@/lib/db/schema";
import { checkoutBag, addToBag, type Shopper } from "@/lib/store/bag";
import { myBag, myOrder, myOrderAddress } from "@/lib/store/my-store";
import { storeOrdersForStaff } from "@/lib/store/staff";
import { saveShipping } from "@/lib/store/shipping-staff";
import type { ShipAddress } from "@/lib/store/shipping-rules";
import { storeWhere } from "@/lib/store/where";
import { syncCatalog } from "@/lib/store/sync";
import { readBackOrders } from "@/lib/store/read-back";
import { healthReport } from "@/lib/health/report";
import { installedPlugin, pluginOn } from "@/plugins";
import { beginSquareConnect, completeSquareConnect, squareSession, type SquareOp } from "@/plugins/square/connection";
import { beginSquareConnectAction, disconnectSquareAction, saveSquareAppAction, saveSquareWayAction } from "@/plugins/square/actions";
import { POST as webhook } from "@/app/api/store/webhook/[key]/route";
import { GET as callback } from "@/app/api/square/callback/route";
import BagPage from "@/app/(parent)/store/bag/page";
import StoreOrderPage from "@/app/(parent)/store/orders/[orderId]/page";
import StorePage from "@/app/(parent)/store/page";
import FamilyStaffPage from "@/app/staff/(app)/roster/[id]/page";
import StoreOrdersPage from "@/app/staff/(app)/store/orders/page";
import { ordersCsv } from "@/lib/store/table";
import SquareSettingsPage from "@/app/staff/(app)/settings/square/page";
import StoreSettingsPage from "@/app/staff/(app)/settings/store/page";
import { resetDb, seedStaff } from "../helpers/db";
import { seedDuesPayment } from "../helpers/dues";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedSeason } from "../helpers/season";
import { seedBagLine, seedShipping, seedStoreItem } from "../helpers/store";
import { openPublicShop } from "../helpers/public-shop";
import { checkoutShopAction, priceShopBagAction } from "@/app/shop/actions";
import { shopOrderPath } from "@/lib/store/shop-link";
import { relayForwardHeaders, seedRelayRegistered, seedSquareConnected, startSquareStub, STUB_MERCHANT, stubTax, type SquareStub } from "../helpers/square-stub";

let stub: SquareStub;
beforeAll(async () => { stub = await startSquareStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const square = installedPlugin("square")!;
let a: SeededParent, b: SeededParent, admin: Awaited<ReturnType<typeof seedStaff>>;
const who = (p: SeededParent): Shopper => ({ familyId: p.identity.familyId, parentId: p.identity.parentId, email: p.identity.email, ip: null });
const op = (): SquareOp => ({ actor: { door: "staff", id: admin.id, label: admin.email }, ip: null, permission: "Settings.Store.ReadWrite", staffUserId: admin.id });
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const conn = async () => (await db.select().from(squareConnection))[0]!;
const firstStudent = async (p: SeededParent) => (await db.select({ id: student.id, name: student.name }).from(student).where(eq(student.familyId, p.identity.familyId)).orderBy(asc(student.name)))[0]!;
const squareCalls = () => stub.calls.filter((c) => !c.path.startsWith("/v1/"));

async function storeInSquare(on = true): Promise<void> {
  await db.insert(setting).values({ key: "store.where", value: { where: on ? "square" : "none" } }).onConflictDoUpdate({ target: setting.key, set: { value: { where: on ? "square" : "none" } } });
  await db.insert(setting).values({ key: "plugins.on", value: on ? ["square"] : [] }).onConflictDoUpdate({ target: setting.key, set: { value: on ? ["square"] : [] } });
}

beforeEach(async () => {
  await resetDb();
  signedOut();
  stub.reset();
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  admin = await seedStaff({ email: "admin@club.org", name: "Dana Lee", admin: true });
  await storeInSquare();
});

describe("connecting with the club's own Square app", () => {
  it("saves the keys sealed, sends the Admin to Square with a state, and keeps the tokens sealed when Square sends them back", async () => {
    asStaff(admin);
    const way = new FormData(); way.append("mode", "own_app"); way.append("environment", "sandbox");
    expect((await saveSquareWayAction(way)).ok).toBe(true);
    const keys = new FormData();
    keys.append("applicationId", "sandbox-sq0idb-stubapplication01"); keys.append("applicationSecret", "sandbox-sq0csb-stubsecret0123456789"); keys.append("webhookKey", "stub-signature-key");
    expect(await saveSquareAppAction(keys)).toEqual({ ok: true, message: "The club's Square app is saved." });
    const go = await redirectOf(beginSquareConnectAction());
    const u = new URL(go!);
    expect(`${u.origin}${u.pathname}`).toBe(`${stub.base}/oauth2/authorize`);
    expect(u.searchParams.get("client_id")).toBe("sandbox-sq0idb-stubapplication01");
    expect(u.searchParams.get("scope")).toBe("MERCHANT_PROFILE_READ ITEMS_READ INVENTORY_READ ORDERS_READ ORDERS_WRITE PAYMENTS_READ PAYMENTS_WRITE");
    const state = u.searchParams.get("state")!;
    const back = await callback(new Request(`http://localhost/api/square/callback?code=code-from-square-0001&state=${encodeURIComponent(state)}&response_type=code`));
    expect(back.headers.get("location")).toBe("http://localhost:3000/staff/settings/store");
    expect(back.headers.get("cache-control")).toBe("no-store");
    const c = await conn();
    expect(c).toMatchObject({ tokenMode: "own_app", tokenEnvironment: "sandbox", merchantId: STUB_MERCHANT, merchantName: "FZN Band Boosters", locationId: "LSTUBMAIN0001", locationName: "Booster table", stateHash: null });
    // Nothing secret is kept or audited in the clear.
    const rowText = JSON.stringify(c), auditText = JSON.stringify(await db.select().from(auditLog));
    for (const secret of ["EAAAstub-access-", "EQAAstub-refresh-", "sq0csb-stubsecret", "stub-signature-key"]) {
      expect(rowText).not.toContain(secret);
      expect(auditText).not.toContain(secret);
    }
    expect((await audits("store.connected")).map((x) => x.after)).toEqual([{ plugin: "square", mode: "own_app", environment: "sandbox", merchantId: STUB_MERCHANT, locationId: "LSTUBMAIN0001" }]);
    // The token was asked for with the app's own secret, at the portal's redirect address.
    expect(stub.calls.find((x) => x.path === "/oauth2/token")!.body).toMatchObject({ client_id: "sandbox-sq0idb-stubapplication01", grant_type: "authorization_code", redirect_uri: "http://localhost:3000/api/square/callback" });
  });

  it("takes the club's own app's keys only as Square writes them for the Square chosen, names the right form, and keeps none across that choice", async () => {
    asStaff(admin);
    const choose = async (environment: string) => { const f = new FormData(); f.append("mode", "own_app"); f.append("environment", environment); expect((await saveSquareWayAction(f)).ok).toBe(true); };
    const save = (id: string, secret: string, hook = "stub-signature-key") => { const f = new FormData(); f.append("applicationId", id); f.append("applicationSecret", secret); f.append("webhookKey", hook); return saveSquareAppAction(f); };
    const live = ["sq0idp-stubapplication02", "sq0csp-stubsecret9876543210"] as const, sandbox = ["sandbox-sq0idb-stubapplication01", "sandbox-sq0csb-stubsecret0123456789"] as const;
    const no = (id: string, secret: string) => ({ ok: false, errors: [`Enter the Application ID from your app's Credentials page in Square's Developer Console. It starts with ${id}.`, `Enter the Application secret from the same page. It starts with ${secret}.`] });
    await choose("sandbox");
    expect(await save(...live)).toEqual(no("sandbox-sq0idb-", "sandbox-sq0csb-"));
    expect((await save(...sandbox)).ok).toBe(true);
    expect(new URL((await beginSquareConnect(op()) as { url: string }).url).searchParams.has("session")).toBe(false);
    await choose("production");
    expect(await save(...sandbox)).toEqual(no("sq0idp-", "sq0csp-"));
    // The sandbox app's keys are nobody's in production: they can't start a connect, nor fill in for ones left blank.
    expect(await beginSquareConnect(op())).toEqual({ ok: false, reason: "no_app" });
    expect(await save(live[0], "")).toEqual({ ok: false, errors: ["Enter the Application secret."] });
    expect(await save(live[0], live[1], "")).toEqual({ ok: false, errors: ["Enter the webhook subscription's Signature key."] });
    expect((await save(...live)).ok).toBe(true);
    const u = new URL((await beginSquareConnect(op()) as { url: string }).url);
    expect([u.searchParams.get("client_id"), u.searchParams.get("session")]).toEqual([live[0], "false"]);
  });

  it("spends the state once, and refuses another Admin's, an old one, and a refusal at Square, storing nothing", async () => {
    await seedOwnApp();
    const other = await seedStaff({ email: "other@club.org", name: "Other Admin", admin: true });
    const begun = async () => new URL((await beginSquareConnect(op()) as { url: string }).url).searchParams.get("state")!;
    let state = await begun();
    expect(await completeSquareConnect({ code: "code-from-square-0001", state, error: null }, { ...op(), staffUserId: other.id })).toEqual({ ok: false, reason: "state" });
    // A return with another state, as a page elsewhere could send: refused, and the Admin's connect still stands.
    expect(await completeSquareConnect({ code: "code-from-square-0001", state: "not-the-state", error: null }, op())).toEqual({ ok: false, reason: "state" });
    expect((await conn()).stateHash).not.toBeNull();
    // Spent by its own return, whatever Square answered: it can't be used twice.
    expect(await completeSquareConnect({ code: "a-code-square-never-gave", state, error: null }, op())).toEqual({ ok: false, reason: "square" });
    expect(await completeSquareConnect({ code: "code-from-square-0001", state, error: null }, op())).toEqual({ ok: false, reason: "state" });
    state = await begun();
    expect(await completeSquareConnect({ code: null, state, error: "access_denied" }, op())).toEqual({ ok: false, reason: "denied" });
    state = await begun();
    await db.update(squareConnection).set({ stateExpiresAt: new Date(Date.now() - 1000) });
    expect(await completeSquareConnect({ code: "code-from-square-0001", state, error: null }, op())).toEqual({ ok: false, reason: "state" });
    expect((await conn()).tokenMode).toBeNull();
    expect((await audits("square.connect.refused")).map((x) => (x.after as { reason: string }).reason)).toEqual(["state", "state", "square", "state", "denied", "state"]);
  });

  it("refuses a seller that doesn't take US dollars, or has no active location", async () => {
    await seedOwnApp();
    stub.merchant.currency = "CAD";
    let state = new URL((await beginSquareConnect(op()) as { url: string }).url).searchParams.get("state")!;
    expect(await completeSquareConnect({ code: "code-from-square-0001", state, error: null }, op())).toEqual({ ok: false, reason: "currency" });
    stub.reset(); stub.locations = stub.locations.filter((l) => l.status !== "ACTIVE");
    state = new URL((await beginSquareConnect(op()) as { url: string }).url).searchParams.get("state")!;
    expect(await completeSquareConnect({ code: "code-from-square-0001", state, error: null }, op())).toEqual({ ok: false, reason: "no_location" });
    expect((await conn()).tokenMode).toBeNull();
  });
});

describe("connecting again", () => {
  it("refuses another location while orders wait for payment at the one connected", async () => {
    await twoWaiting();
    await db.update(squareConnection).set({ connectMode: "own_app" });
    stub.merchant.main_location_id = "LSECOND";
    stub.locations.push({ id: "LSECOND", name: "Concession stand", status: "ACTIVE", currency: "USD" });
    stub.codes.add("code-from-square-0002");
    const state = new URL((await beginSquareConnect(op()) as { url: string }).url).searchParams.get("state")!;
    expect(await completeSquareConnect({ code: "code-from-square-0002", state, error: null }, op())).toEqual({ ok: false, reason: "orders_waiting" });
    expect((await conn()).locationId).toBe("LSTUBMAIN0001");
  });

  it("refuses another location while a dues payment at the one connected isn't finished", async () => {
    await seedSquareConnected();
    const season = await seedSeason({ name: "Fall 2026", steps: [{ name: "Fees", requirements: [{ title: "Band fee", kind: "payment", appliesTo: "family", owedCents: 900 }] }] });
    await seedDuesPayment({ familyId: a.identity.familyId, startedBy: a.identity.parentId, state: "open", plugin: "square", providerRef: "sq_1", lines: [{ requirementId: season.requirementIds["Band fee"]!, title: "Band fee", cents: 900 }] });
    await db.update(squareConnection).set({ connectMode: "own_app" });
    stub.merchant.main_location_id = "LSECOND";
    stub.locations.push({ id: "LSECOND", name: "Concession stand", status: "ACTIVE", currency: "USD" });
    stub.codes.add("code-from-square-0002");
    const state = new URL((await beginSquareConnect(op()) as { url: string }).url).searchParams.get("state")!;
    expect(await completeSquareConnect({ code: "code-from-square-0002", state, error: null }, op())).toEqual({ ok: false, reason: "dues_waiting" });
    expect((await conn()).locationId).toBe("LSTUBMAIN0001");
  });
});

describe("connecting through Boosters Rocket", () => {
  it("is refused until the portal is registered, then goes by the relay's one-time address and redeems with signed calls", async () => {
    expect(await beginSquareConnect(op())).toEqual({ ok: false, reason: "not_registered" });
    await seedRelayRegistered(stub);
    const r = await beginSquareConnect(op());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.url.startsWith(`${stub.base}/v1/square/connect/go/`)).toBe(true);
    const asked = stub.relay.started[0]!;
    expect(asked.environment).toBe("production");
    stub.relay.issued.set("redemption-code-00000001", { portalState: asked.portal_state, environment: "production" });
    expect(await completeSquareConnect({ code: "redemption-code-00000001", state: asked.portal_state, error: null }, op())).toEqual({ ok: true });
    const c = await conn();
    expect(c).toMatchObject({ tokenMode: "relay", merchantId: STUB_MERCHANT });
    expect(c.relayForwardKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // A code redeemed for another attempt's state is refused.
    const again = await beginSquareConnect(op());
    expect(again.ok).toBe(true);
    stub.relay.issued.set("redemption-code-00000002", { portalState: "someone-elses-state", environment: "production" });
    expect(await completeSquareConnect({ code: "redemption-code-00000002", state: stub.relay.started[1]!.portal_state, error: null }, op())).toEqual({ ok: false, reason: "square" });
  });

  it("renews an access token near its end through the relay, keeping the new one sealed", async () => {
    await seedRelayRegistered(stub);
    await seedSquareConnected({ mode: "relay", accessExpiresAt: new Date(Date.now() + 2 * 86_400_000) });
    const s = await squareSession();
    expect(s.token).toMatch(/^EAAAstub-access-\d+$/);
    expect(stub.calls.filter((c) => c.path === "/v1/square/token/refresh")).toHaveLength(1);
    expect((await conn()).accessExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 20 * 86_400_000);
    // Renewed once: a second call uses it.
    await squareSession();
    expect(stub.calls.filter((c) => c.path === "/v1/square/token/refresh")).toHaveLength(1);
  });
});

describe("the catalog", () => {
  it("copies the items sold at the location with their sizes, prices and stock, new ones hidden, words as text", async () => {
    await seedSquareConnected();
    const r = await syncCatalog(square);
    expect(r).toMatchObject({ ok: true, items: 2, added: 2 });
    const items = await db.select().from(storeItem).where(eq(storeItem.source, "square")).orderBy(asc(storeItem.name));
    expect(items.map((i) => [i.name, i.sourceId, i.shown, i.description])).toEqual([["Band <b>T-shirt</b>", "ITEMSHIRT", false, "Soft cotton"], ["Club cap", "ITEMCAP", false, ""]]);
    const options = await db.select().from(storeOption).orderBy(asc(storeOption.name));
    // Youth M is tracked (12 in stock); Adult L is tracked but sold out at this location; the cap isn't counted.
    expect(options.map((o) => [o.name, o.sourceId, o.priceCents, o.stock])).toEqual([["Adult L", "VARAL", 2000, 0], ["Regular", "VARCAP", 1500, null], ["Youth M", "VARYM", 1800, 12]]);
    const read = await (await import("@/plugins/square/catalog")).readSquareCatalog();
    expect(read.find((i) => i.sourceId === "ITEMSHIRT")!.photoUrl).toBe("https://items-images-production.s3.us-west-2.amazonaws.com/files/shirt/original.jpeg");
    // Stock asked only for the tracked sizes, at the connected location.
    expect(stub.calls.find((c) => c.path === "/v2/inventory/counts/batch-retrieve")!.body).toEqual({ catalog_object_ids: ["VARYM", "VARAL"], location_ids: ["LSTUBMAIN0001"], states: ["IN_STOCK"] });
  });

  it("keeps the items it has when Square can't be read", async () => {
    await seedSquareConnected();
    await syncCatalog(square);
    stub.failNext = 500;
    expect((await syncCatalog(square)).ok).toBe(false);
    expect(await db.select().from(storeItem).where(eq(storeItem.source, "square"))).toHaveLength(2);
    expect((await conn()).lastError).toBe("catalog_unreachable");
  });
});

/** The shirt from Square, shown, in family A's bag: two Youth M for its first student and one cap for the family. */
async function bagged(): Promise<{ shirtM: string; cap: string }> {
  await seedSquareConnected();
  await syncCatalog(square);
  await db.update(storeItem).set({ shown: true }).where(eq(storeItem.source, "square"));
  const [shirt] = await db.select().from(storeItem).where(eq(storeItem.sourceId, "ITEMSHIRT"));
  const [cap] = await db.select().from(storeItem).where(eq(storeItem.sourceId, "ITEMCAP"));
  const shirtM = (await db.select().from(storeOption).where(eq(storeOption.sourceId, "VARYM")))[0]!.id;
  const capR = (await db.select().from(storeOption).where(eq(storeOption.sourceId, "VARCAP")))[0]!.id;
  const first = await firstStudent(a);
  expect((await addToBag(who(a), shirt!.id, [{ optionId: shirtM, quantity: 2 }], String(first.id))).ok).toBe(true);
  expect((await addToBag(who(a), cap!.id, [{ optionId: capR, quantity: 1 }], "family")).ok).toBe(true);
  return { shirtM, cap: capR };
}

describe("checkout", () => {
  it("makes one payment link for the whole bag, telling Square the lines and first names only, and sends the family there", async () => {
    await bagged();
    const r = await checkoutBag(who(a), (await myBag(a.identity.familyId, await storeWhere())).stamp);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.go).toMatch(/^https:\/\/square\.link\/u\/LINK\d+$/);
    const made = stub.calls.find((c) => c.path === "/v2/online-checkout/payment-links")!;
    expect(made.body).toEqual({
      idempotency_key: `br-${r.orderId}`,
      order: { location_id: "LSTUBMAIN0001", reference_id: r.orderId, line_items: [
        { catalog_object_id: "VARYM", quantity: "2", note: `For ${(await firstStudent(a)).name!.split(" ")[0]}` },
        { catalog_object_id: "VARCAP", quantity: "1", note: "For the family" },
      ], pricing_options: { auto_apply_taxes: true } },
      checkout_options: { redirect_url: `http://localhost:3000/store/orders/${r.orderId}`, ask_for_shipping_address: false, allow_tipping: false, enable_coupon: false, enable_loyalty: false },
    });
    // No email, no family name, no last name.
    const sent = JSON.stringify(made.body);
    expect(sent).not.toContain(a.identity.email);
    expect(sent).not.toContain("Alderquist");
    const [order] = await db.select().from(storeOrder).where(eq(storeOrder.id, r.orderId));
    expect(order).toMatchObject({ state: "waiting", payPlugin: "square", familyId: a.identity.familyId });
    expect(await db.select().from(squarePaymentLink)).toEqual([expect.objectContaining({ squareOrderId: order!.providerRef, orderId: r.orderId, merchantId: STUB_MERCHANT })]);
  });

  it("tells Square nothing of a buyer in the public shop: no note, no name, no email", async () => {
    await bagged();
    await db.update(storeItem).set({ publicShop: true });
    await openPublicShop();
    signedOut();
    const [cap] = await db.select().from(storeOption).where(eq(storeOption.sourceId, "VARCAP"));
    const picks = [{ optionId: cap!.id, quantity: 1 }], bag = await priceShopBagAction(picks);
    if (!bag.ok || !bag.bag.open) throw new Error("not priced");
    const r = await checkoutShopAction(picks, bag.bag.stamp, { name: "Dana Ortiz", email: "dana@example.net", pickupName: "Uncle Fennimore" }, crypto.randomUUID());
    expect(r).toMatchObject({ ok: true });
    const [o] = await db.select().from(storeOrder), sent = stub.calls.find((c) => c.path === "/v2/online-checkout/payment-links")!.body as { order: object; checkout_options: { redirect_url: string } };
    expect(sent.order).toMatchObject({ reference_id: o!.id, line_items: [{ catalog_object_id: "VARCAP", quantity: "1" }] });
    expect(sent.checkout_options.redirect_url).toContain(shopOrderPath(o!.id));
    expect(JSON.stringify(sent)).not.toMatch(/"note"|Dana|dana|Fennimore/);
    // Left unpaid, it closes after 30 minutes, once Square says the link and its order are cancelled.
    const deleted = () => stub.calls.filter((c) => c.method === "DELETE" && c.path.startsWith("/v2/online-checkout/payment-links/"));
    const state = async () => (await db.select().from(storeOrder))[0]!.state, at = (min: number) => new Date(o!.createdAt.getTime() + min * 60_000);
    await readBackOrders(at(29));
    expect([await state(), deleted().length]).toEqual(["waiting", 0]);
    await readBackOrders(at(31));
    expect([await state(), deleted().length]).toEqual(["expired", 1]);
  });

  it("refuses, closing the link and giving the bag back, when Square would charge another price", async () => {
    await bagged();
    stub.priceDrift = 100;
    const r = await checkoutBag(who(a), (await myBag(a.identity.familyId, await storeWhere())).stamp);
    expect(r).toEqual({ ok: false, errors: ["A price just changed in Square. Try again in a few minutes. Nothing was charged; your bag is as it was."] });
    expect(stub.calls.some((c) => c.method === "DELETE" && c.path.startsWith("/v2/online-checkout/payment-links/"))).toBe(true);
    expect((await myBag(a.identity.familyId, await storeWhere())).lines).toHaveLength(2);
    expect(await db.select().from(squarePaymentLink)).toEqual([]);
  });

  it("refuses with Square not connected, asking Square nothing", async () => {
    const item = await seedStoreItem({ name: "Tee", source: "square", sourceId: "ITEMSHIRT", options: [{ name: "Youth M", priceCents: 1800, sourceId: "VARYM" }] });
    await seedBagLine({ familyId: a.identity.familyId, optionId: item.optionIds[0]!, quantity: 1, addedBy: a.identity.parentId });
    const r = await checkoutBag(who(a), (await myBag(a.identity.familyId, await storeWhere())).stamp);
    expect(r).toEqual({ ok: false, errors: ["The club's store can't take payments right now. Please check back later. Nothing was charged; your bag is as it was."] });
    expect(squareCalls()).toEqual([]);
  });
});

/** Family A's order checked out to Square, and family B's waiting order on a link of its own. */
async function twoWaiting(): Promise<{ mine: string; mineRef: string; theirs: string; theirsRef: string }> {
  await bagged();
  const r = await checkoutBag(who(a), (await myBag(a.identity.familyId, await storeWhere())).stamp);
  if (!r.ok) throw new Error("checkout failed");
  const capB = (await db.select().from(storeOption).where(eq(storeOption.sourceId, "VARCAP")))[0]!.id;
  await seedBagLine({ familyId: b.identity.familyId, optionId: capB, quantity: 1, addedBy: b.identity.parentId });
  const rb = await checkoutBag(who(b), (await myBag(b.identity.familyId, await storeWhere())).stamp);
  if (!rb.ok) throw new Error("checkout failed");
  const ref = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!.providerRef!;
  return { mine: r.orderId, mineRef: await ref(r.orderId), theirs: rb.orderId, theirsRef: await ref(rb.orderId) };
}

const notice = (o: { orderId: string; merchant?: string; type?: string }) => JSON.stringify({
  merchant_id: o.merchant ?? STUB_MERCHANT, type: o.type ?? "payment.updated", event_id: "6a8f5f28-54a1-4eb0-a98a-3111513fd4fc", created_at: new Date().toISOString(),
  data: { type: "payment", id: "PAYX", object: { payment: { id: "PAYX", order_id: o.orderId, status: "COMPLETED", amount_money: { amount: 999999, currency: "USD" } } } },
});
const signSquare = (body: string, key = "stub-signature-key") => createHmac("sha256", key).update(`http://localhost:3000/api/store/webhook/square${body}`).digest("base64");
const post = (body: string, headers: Record<string, string>) => webhook(new Request("http://localhost/api/store/webhook/square", { method: "POST", body, headers: { "content-type": "application/json", ...headers } }),
  { params: Promise.resolve({ key: "square" }) });
const stateOf = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!.state;

describe("the webhook and the read-back", () => {
  it("marks paid only the family whose order Square says is paid, after reading it back", async () => {
    const o = await twoWaiting();
    // Told before Square holds a payment: read back, still open.
    const body = notice({ orderId: o.mineRef });
    expect((await post(body, { "x-square-hmacsha256-signature": signSquare(body) })).status).toBe(200);
    expect(await stateOf(o.mine)).toBe("waiting");
    const total = (await db.select().from(storeOrder).where(eq(storeOrder.id, o.mine)))[0]!.totalCents;
    stub.pay(o.mineRef, total + 290); // more than the total, as with sales tax
    expect((await post(body, { "x-square-hmacsha256-signature": signSquare(body) })).status).toBe(200);
    expect(await stateOf(o.mine)).toBe("paid");
    expect(await stateOf(o.theirs)).toBe("waiting");
    expect((await audits("store.order.paid")).map((x) => x.targetId)).toEqual([o.mine]);
  });

  it("answers 404 and changes nothing for a forged, re-keyed, or other seller's notice", async () => {
    const o = await twoWaiting();
    stub.pay(o.theirsRef, 5000);
    const body = notice({ orderId: o.theirsRef });
    const tries: Record<string, string>[] = [{}, { "x-square-hmacsha256-signature": "bm90LWEtc2lnbmF0dXJl" }, { "x-square-hmacsha256-signature": signSquare(body, "another-key") }];
    for (const headers of tries) {
      const res = await post(body, headers);
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    // Signed, but the body changed after signing.
    expect((await post(body.replace("COMPLETED", "FAILED"), { "x-square-hmacsha256-signature": signSquare(body) })).status).toBe(404);
    const elsewhere = notice({ orderId: o.theirsRef, merchant: "MLANOTHERSELLER" });
    expect((await post(elsewhere, { "x-square-hmacsha256-signature": signSquare(elsewhere) })).status).toBe(404);
    expect(await stateOf(o.theirs)).toBe("waiting");
    // A signed notice about something else is heard, and nothing is read.
    const before = squareCalls().length;
    const other = JSON.stringify({ merchant_id: STUB_MERCHANT, type: "inventory.count.updated", data: {} });
    expect((await post(other, { "x-square-hmacsha256-signature": signSquare(other) })).status).toBe(200);
    expect(squareCalls().length).toBe(before);
  });

  it("never attaches an order the portal didn't make, even one Square says is paid", async () => {
    await twoWaiting();
    // A sale at the booster table: Square's own order, with no payment link of the portal's.
    stub.orders.set("SQTABLESALE", { id: "SQTABLESALE", location_id: "LSTUBMAIN0001", state: "COMPLETED", reference_id: "" });
    stub.pay("SQTABLESALE", 2000);
    const body = notice({ orderId: "SQTABLESALE" });
    expect((await post(body, { "x-square-hmacsha256-signature": signSquare(body) })).status).toBe(200);
    expect(stub.calls.some((c) => c.path === "/v2/orders/batch-retrieve" && JSON.stringify(c.body).includes("SQTABLESALE"))).toBe(false);
    expect(await db.select().from(storeOrder).where(eq(storeOrder.state, "paid"))).toEqual([]);
  });

  it("takes a notice passed on by the relay only with the relay's signature, at a fresh time", async () => {
    await seedRelayRegistered(stub);
    await db.delete(squareConnection);
    await seedSquareConnected({ mode: "relay" });
    const o = await twoWaiting();
    stub.pay(o.mineRef, 10_000);
    const body = notice({ orderId: o.mineRef });
    // Square's own signature isn't the relay's.
    expect((await post(body, { "x-square-hmacsha256-signature": signSquare(body) })).status).toBe(404);
    expect((await post(body, await relayForwardHeaders("/api/store/webhook/square", body, { at: new Date(Date.now() - 10 * 60_000) }))).status).toBe(404);
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    expect((await post(body, await relayForwardHeaders("/api/store/webhook/square", body, { key: pair.privateKey }))).status).toBe(404);
    expect(await stateOf(o.mine)).toBe("waiting");
    expect((await post(body, await relayForwardHeaders("/api/store/webhook/square", body))).status).toBe(200);
    expect(await stateOf(o.mine)).toBe("paid");
  });

  it("reads back on the worker's round: a payment not yet completed stays open, a refund reads refunded, an unpaid old one is closed", async () => {
    const o = await twoWaiting();
    const total = (await db.select().from(storeOrder).where(eq(storeOrder.id, o.mine)))[0]!.totalCents;
    const payment = stub.pay(o.mineRef, total, "APPROVED");
    await readBackOrders();
    expect(await stateOf(o.mine)).toBe("waiting");
    stub.payments.get(payment)!.status = "COMPLETED";
    await readBackOrders();
    expect(await stateOf(o.mine)).toBe("paid");
    stub.refund(payment, total);
    await readBackOrders();
    expect(await stateOf(o.mine)).toBe("refunded");
    // B's order, a day and more old and never paid: its link closed at Square, then the order closed here.
    await db.update(storeOrder).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(storeOrder.id, o.theirs));
    await readBackOrders();
    expect(await stateOf(o.theirs)).toBe("expired");
    expect(stub.orders.get(o.theirsRef)!.state).toBe("CANCELED");
  });

  it("never closes an old order that has a payment on it", async () => {
    const o = await twoWaiting();
    stub.pay(o.theirsRef, 1, "PENDING");
    await db.update(storeOrder).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(storeOrder.id, o.theirs));
    await readBackOrders();
    expect(await stateOf(o.theirs)).toBe("waiting");
    expect(stub.calls.some((c) => c.method === "DELETE")).toBe(false);
  });
});

describe("sales tax (docs/superpowers/specs/2026-12-22-store-sales-tax-design.md, slice T1)", () => {
  /** Family A's order for two shirts ($36.00) and a cap ($15.00), paid in full on Square's page and read back. */
  async function paidWithTax(): Promise<{ id: string; ref: string; payment: string }> {
    const o = await twoWaiting();
    const payment = stub.pay(o.mineRef, stub.dueOn(o.mineRef));
    await readBackOrders();
    return { id: o.mine, ref: o.mineRef, payment };
  }
  const row = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
  const orderPage = (id: string) => renderPage(StoreOrderPage as Page, { params: { orderId: id } });

  it("asks Square for each item's own tax, says so before paying, and shows what was added once paid, to that family alone", async () => {
    stub.taxes.set("VARYM", { percent: 7.5 });
    await bagged();
    asParent(a.identity);
    const bag = await renderPage(BagPage as Page);
    expect(bag).toContain("Total before tax");
    expect(bag).toContain(">Pay on Square<");
    expect(bag).toContain("which adds any sales tax before you pay. Then you&#x27;ll come back here.");
    const r = await checkoutBag(who(a), (await myBag(a.identity.familyId, await storeWhere())).stamp);
    if (!r.ok) throw new Error("checkout failed");
    const waiting = await orderPage(r.orderId);
    expect(waiting).toContain("Total before tax");
    expect(waiting).not.toContain("Any sales tax was added");
    const ref = (await row(r.orderId)).providerRef!;
    expect(stub.dueOn(ref)).toBe(5370);
    stub.pay(ref, 5370);
    await readBackOrders();
    expect(await row(r.orderId)).toMatchObject({ state: "paid", totalCents: 5100, takenCents: 5370, taxCents: 270, paidCents: null });
    expect((await audits("store.order.paid"))[0]!.after).toMatchObject({ paidCents: 5370, taxCents: 270 });
    const paid = await orderPage(r.orderId);
    expect(paid).toContain("Sales tax");
    expect(paid).toContain("$2.70");
    expect(paid).toContain("Total paid");
    expect(paid).toContain("$53.70");
    expect(paid).not.toContain("Any sales tax was added");
    const list = await renderPage(StorePage as Page);
    expect(list).toContain("$53.70");
    expect(list).not.toContain("$51.00");
    asParent(b.identity);
    expect(await pageOutcome(StoreOrderPage as Page, { params: { orderId: r.orderId } })).toEqual({ notFound: true });
  });

  it("shows staff what Square took with the tax under it, and downloads both on the order's first line only", async () => {
    stub.taxes.set("VARYM", { percent: 7.5 });
    await paidWithTax();
    asStaff(admin);
    const familyPage = await renderPage(FamilyStaffPage as Page, { params: { id: String(a.identity.familyId) } });
    for (const html of [await renderPage(StoreOrdersPage as Page), familyPage]) {
      expect(html).toContain("$53.70");
      expect(html).toContain("$2.70 sales tax");
    }
    const { lines } = await ordersCsv("ready");
    expect(lines).toHaveLength(2);
    expect(lines[0]!.trim()).toMatch(/\$2\.70"?,"?\$53\.70"?,"?"?,"?"?,"?"?,"?Store"?$/);
    expect(lines[1]!.trim().replaceAll('"', "").split(",").slice(-6)).toEqual(["", "", "", "", "", "Store"]);
  });

  it("says a tax already in the price is included, and nothing of tax when there was none", async () => {
    stub.taxes.set("VARYM", { percent: 7.5, included: true });
    const o = await paidWithTax();
    expect(await row(o.id)).toMatchObject({ state: "paid", takenCents: 5100, taxCents: 251 });
    asParent(a.identity);
    let html = await orderPage(o.id);
    expect(html).toContain("Includes $2.51 sales tax.");
    expect(html).toContain("$51.00");
    await db.update(storeOrder).set({ taxCents: 0 }).where(eq(storeOrder.id, o.id));
    html = await orderPage(o.id);
    expect(html).toContain("Total paid");
    expect(html.toLowerCase()).not.toContain("sales tax");
  });

  it("keeps a tax Square doesn't give in US dollars as not known, never 0, and says so as before", async () => {
    const o = await twoWaiting();
    stub.orders.get(o.mineRef)!.total_tax_money = { amount: 270, currency: "CAD" };
    stub.pay(o.mineRef, 5370);
    await readBackOrders();
    expect(await row(o.mine)).toMatchObject({ state: "paid", takenCents: 5370, taxCents: null });
    asParent(a.identity);
    const html = await orderPage(o.mine);
    expect(html).toContain("Any sales tax was added on the payment page; your receipt has it.");
    expect(html).toContain("$51.00");
  });

  it("still never marks paid an order paid below its total, whatever its tax", async () => {
    stub.taxes.set("VARYM", { percent: 7.5 });
    const o = await twoWaiting();
    stub.pay(o.mineRef, 5099);
    await readBackOrders();
    expect(await row(o.mine)).toMatchObject({ state: "waiting", takenCents: null, taxCents: null });
  });

  it("keeps the tax as it was charged when the order is refunded", async () => {
    stub.taxes.set("VARYM", { percent: 7.5 });
    const o = await paidWithTax();
    stub.refund(o.payment, 5370);
    stub.orders.get(o.ref)!.total_tax_money = { amount: 0, currency: "USD" };
    await readBackOrders();
    expect(await row(o.id)).toMatchObject({ state: "refunded", takenCents: 5370, taxCents: 270 });
  });

  it("leaves an order paid before the tax was kept as it was, refunded or not", async () => {
    stub.taxes.set("VARYM", { percent: 7.5 });
    const o = await paidWithTax();
    await db.update(storeOrder).set({ takenCents: null, taxCents: null }).where(eq(storeOrder.id, o.id));
    await readBackOrders();
    expect(await row(o.id)).toMatchObject({ state: "paid", takenCents: null, taxCents: null });
    stub.refund(o.payment, 5370);
    await readBackOrders();
    expect(await row(o.id)).toMatchObject({ state: "refunded", takenCents: null, taxCents: null });
  });

  it("says how much tax an order holds when one item's was added and another's was already in its price", async () => {
    stub.taxes.set("VARYM", { percent: 7.5 });
    stub.taxes.set("VARCAP", { percent: 7.5, included: true });
    const o = await paidWithTax();
    expect(await row(o.id)).toMatchObject({ state: "paid", takenCents: 5370, taxCents: 375 });
    asParent(a.identity);
    const html = await orderPage(o.id);
    expect(html).toContain("$53.70");
    expect(html).toContain("Includes $3.75 sales tax.");
  });
});

describe("shipping (docs/superpowers/specs/2026-12-22-store-shipping-design.md, slice H3)", () => {
  const TO: ShipAddress = { name: "Parcel Person", line1: "12 Example Street", line2: "", city: "Springfield", state: "IL", zip: "62701" };
  const NOT_NOW = { ok: false, errors: ["Square isn't taking orders just now. Try again in a few minutes. Nothing was charged; your bag is as it was."] };
  const row = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
  const optionOf = async (id: string) => (await db.select().from(storeOption).where(eq(storeOption.sourceId, id)))[0]!.id;
  const add = async (p: SeededParent, id: string, quantity: number) => seedBagLine({ familyId: p.identity.familyId, optionId: await optionOf(id), quantity, addedBy: p.identity.parentId });
  const ship = async (p: SeededParent, cents: number, to = TO) => checkoutBag(who(p), (await myBag(p.identity.familyId, await storeWhere())).stampToShip(cents), to);
  const linkCalls = () => stub.calls.filter((c) => c.path === "/v2/online-checkout/payment-links");
  const sentOrder = () => (linkCalls().at(-1)!.body as { order: Record<string, unknown> }).order;
  /** Shipping on at $8.00 and $3.00 a heavy piece: the cap ($15.00) can ship and the shirt ($18.00) is heavy. */
  async function shipping() {
    await seedSquareConnected();
    await syncCatalog(square);
    await db.update(storeItem).set({ shown: true, ships: "yes" }).where(eq(storeItem.source, "square"));
    await db.update(storeItem).set({ ships: "heavy" }).where(eq(storeItem.sourceId, "ITEMSHIRT"));
    await seedShipping({ on: true, flatCents: 800, heavyCents: 300 });
  }
  /** One tax of 10% in Square, on every item but those named. */
  function taxed(percent = "10", ...but: string[]) {
    stub.objects.push(stubTax("TAXSTATE", percent));
    for (const o of stub.objects) if (o.type === "ITEM" && !but.includes(String(o.id))) (o.item_data as { tax_ids?: string[] }).tax_ids = ["TAXSTATE"];
  }
  async function shipped(p = a, to = TO) {
    await add(p, "VARCAP", 1);
    const r = await ship(p, 800, to);
    if (!r.ok) throw new Error(r.errors.join(" "));
    return { id: r.orderId, ref: (await row(r.orderId)).providerRef! };
  }
  const refusedWhole = async (orders = 1) => {
    expect((await db.select().from(storeOrder)).map((o) => o.state)).toEqual(Array(orders).fill("cancelled"));
    expect(await db.select().from(storeOrderAddress)).toEqual([]);
    expect(await db.select().from(squarePaymentLink)).toEqual([]);
    expect(stub.links.size).toBe(0);
    expect((await myBag(a.identity.familyId, await storeWhere())).lines).toHaveLength(1);
  };

  it("can be turned on, and Store settings says what Square doesn't do, on or off", async () => {
    await seedSquareConnected();
    const words = "Square doesn&#x27;t change tax by address. Check with Square before shipping to other states.";
    asStaff(admin);
    expect(await renderPage(StoreSettingsPage as Page)).toContain(words);
    expect(await saveShipping({ on: true, flat: "8", heavy: "3" }, op())).toMatchObject({ ok: true });
    expect(await renderPage(StoreSettingsPage as Page)).toContain(words);
  });

  it.each([["light", [["VARCAP", 2]], 3000, 800], ["heavy", [["VARYM", 2]], 3600, 1400], ["mixed", [["VARCAP", 1], ["VARYM", 1]], 3300, 1100]] as const)(
    "asks Square for the shipping of a %s bag as one charge, and tells it no address", async (_name, pieces, items, cents) => {
      await shipping();
      for (const [id, n] of pieces) await add(a, id, n);
      const r = await ship(a, cents);
      if (!r.ok) return expect.fail(r.errors.join(" "));
      expect(sentOrder().service_charges).toEqual([{ uid: "shipping", name: "Shipping", amount_money: { amount: cents, currency: "USD" }, calculation_phase: "SUBTOTAL_PHASE", treatment_type: "LINE_ITEM_TREATMENT", scope: "ORDER", taxable: false }]);
      expect(sentOrder()).not.toHaveProperty("taxes");
      expect(linkCalls().at(-1)!.body).toMatchObject({ checkout_options: { ask_for_shipping_address: false } });
      const sent = JSON.stringify(stub.calls.map((c) => c.body));
      for (const part of [TO.name, TO.line1, TO.city, TO.zip]) expect(sent).not.toContain(part);
      const o = await row(r.orderId);
      expect(o).toMatchObject({ state: "waiting", totalCents: items + cents, shipCents: cents });
      expect(stub.dueOn(o.providerRef!)).toBe(items + cents);
    });

  it("sends a pickup order as before, reading no catalog, and a free shipping as no shipping at all", async () => {
    await shipping();
    taxed();
    stub.calls.length = 0;
    await add(a, "VARCAP", 1);
    expect((await checkoutBag(who(a), (await myBag(a.identity.familyId, await storeWhere())).stamp)).ok).toBe(true);
    await seedShipping({ on: true, flatCents: 0, heavyCents: 300 });
    await add(a, "VARCAP", 1);
    expect((await ship(a, 0)).ok).toBe(true);
    expect(linkCalls()).toHaveLength(2);
    for (const c of linkCalls()) expect(Object.keys((c.body as { order: object }).order)).toEqual(["location_id", "reference_id", "line_items", "pricing_options"]);
    expect(stub.calls.filter((c) => c.path.startsWith("/v2/catalog"))).toEqual([]);
  });

  it("puts a tax that is on every item on the shipping too, no item taxed twice, and the order's page shows it all once paid", async () => {
    await shipping();
    taxed();
    const o = await shipped();
    expect(sentOrder()).toMatchObject({ taxes: [{ catalog_object_id: "TAXSTATE", scope: "LINE_ITEM" }], service_charges: [{ taxable: true, applied_taxes: [{ tax_uid: "shipping-tax-1" }] }] });
    // $15.00 and $1.50, $8.00 and $0.80.
    expect(stub.dueOn(o.ref)).toBe(2530);
    stub.pay(o.ref, 2530);
    await readBackOrders();
    expect(await row(o.id)).toMatchObject({ state: "paid", totalCents: 2300, takenCents: 2530, taxCents: 230 });
    asParent(a.identity);
    const page = await renderPage(StoreOrderPage as Page, { params: { orderId: o.id } });
    for (const words of ["$15.00", "$8.00", "Sales tax", "$2.30", "$25.30"]) expect(page).toContain(words);
    asStaff(admin);
    expect(await renderPage(StoreOrdersPage as Page, { searchParams: { show: "all" } })).toContain("$2.30 sales tax");
  });

  it("leaves a tax only some items have off the shipping", async () => {
    await shipping();
    taxed("10", "ITEMSHIRT");
    const o = await shipped();
    expect(sentOrder()).not.toHaveProperty("taxes");
    expect(stub.dueOn(o.ref)).toBe(2450);
  });

  it.each([["missing", []], ["different", [700]], ["there twice", [800, 800]]] as const)("closes a page whose shipping is %s, even when the tax added covers it, and gives the bag back with no address kept", async (_name, made) => {
    await shipping();
    taxed("60"); // $9.00 on the cap: more than the $8.00 of shipping, so the total alone would look paid
    await add(a, "VARCAP", 1);
    stub.shippingOverride = [...made];
    expect(await ship(a, 800)).toEqual(NOT_NOW);
    await refusedWhole();
  });

  it("closes a page whose shipping or items lack the tax asked for, and still says when a price changed", async () => {
    await shipping();
    taxed();
    await add(a, "VARCAP", 1);
    stub.dropShippingTax = true;
    expect(await ship(a, 800)).toEqual(NOT_NOW);
    await refusedWhole();
    stub.dropShippingTax = false; stub.dropItemTax = true;
    expect(await ship(a, 800)).toEqual(NOT_NOW);
    await refusedWhole(2);
    stub.dropItemTax = false; stub.priceDrift = 800; stub.shippingOverride = [];
    expect(await ship(a, 800)).toMatchObject({ ok: false, errors: [expect.stringContaining("A price just changed in Square.")] });
  });

  it.each([["at all", () => { stub.failNext = 500; }], ["whole", () => { stub.failSecondPage = true; }]] as const)("isn't sold when the catalog can't be read %s", async (_name, breakIt) => {
    await shipping();
    taxed();
    await add(a, "VARCAP", 1);
    breakIt();
    expect(await ship(a, 800)).toEqual(NOT_NOW);
    expect(linkCalls()).toEqual([]);
    await refusedWhole();
  });

  it("reads Paid and is in To ship once paid in full, never when short by the shipping, and leaves it when refunded", async () => {
    await shipping();
    const o = await shipped();
    const toShip = async () => (await storeOrdersForStaff("ship")).map((x) => x.id);
    const body = notice({ orderId: o.ref });
    const first = stub.pay(o.ref, 1500);
    await post(body, { "x-square-hmacsha256-signature": signSquare(body) });
    expect(await stateOf(o.id)).toBe("waiting");
    expect(await toShip()).toEqual([]);
    const second = stub.pay(o.ref, 800);
    // A forged notice changes nothing, though Square would now say paid.
    expect((await post(body, { "x-square-hmacsha256-signature": signSquare(body, "another-key") })).status).toBe(404);
    expect(await stateOf(o.id)).toBe("waiting");
    await post(body, { "x-square-hmacsha256-signature": signSquare(body) });
    expect(await row(o.id)).toMatchObject({ state: "paid", takenCents: 2300 });
    expect(await toShip()).toEqual([o.id]);
    stub.refund(first, 1500); stub.refund(second, 800);
    await readBackOrders();
    expect(await stateOf(o.id)).toBe("refunded");
    expect(await toShip()).toEqual([]);
  });

  it("makes one order and one page for two presses at once", async () => {
    await shipping();
    await add(a, "VARCAP", 1);
    const stamp = (await myBag(a.identity.familyId, await storeWhere())).stampToShip(800);
    const r = await Promise.all([checkoutBag(who(a), stamp, TO), checkoutBag(who(a), stamp, TO)]);
    expect(r.filter((x) => x.ok)).toHaveLength(1);
    expect(await db.select().from(storeOrder)).toHaveLength(1);
    expect(stub.links.size).toBe(1);
  });

  it("shows each family its own order and address alone", async () => {
    await shipping();
    const mine = await shipped(), theirs = await shipped(b, { ...TO, line1: "9 Other Road" });
    expect(await myOrderAddress(a.identity.familyId, mine.id)).toEqual(TO);
    expect(await myOrderAddress(a.identity.familyId, theirs.id)).toBeNull();
    expect(await myOrder(a.identity.familyId, theirs.id)).toBeNull();
  });

  it("lets Square be disconnected while a paid order waits to be sent, and sees a refund once the same seller is connected again", async () => {
    await shipping();
    const o = await shipped();
    const payment = stub.pay(o.ref, 2300);
    await readBackOrders();
    asStaff(admin);
    const before = await conn();
    expect((await disconnectSquareAction()).ok).toBe(true);
    stub.refund(payment, 2300);
    await db.update(storeOrder).set({ paidAt: new Date(Date.now() - 200 * 86_400_000) }).where(eq(storeOrder.id, o.id));
    expect(await readBackOrders()).toEqual({ asked: 1, changed: 0, failed: 0 });
    expect((await storeOrdersForStaff("ship")).map((x) => x.id)).toEqual([o.id]);
    await db.update(squareConnection).set(before);
    expect(await readBackOrders()).toEqual({ asked: 1, changed: 1, failed: 0 });
    expect(await stateOf(o.id)).toBe("refunded");
  });
});

describe("disconnect", () => {
  it("is refused while an order waits on Square, then clears the tokens and revokes them", async () => {
    await twoWaiting();
    asStaff(admin);
    expect(await disconnectSquareAction()).toEqual({ ok: false, errors: ["2 orders are waiting for payment on Square. You can disconnect once they are paid or closed."] });
    await db.update(storeOrder).set({ state: "expired", closedAt: new Date() }).where(eq(storeOrder.payPlugin, "square"));
    expect((await disconnectSquareAction()).ok).toBe(true);
    expect(await conn()).toMatchObject({ tokenMode: null, merchantId: null, accessTokenCiphertext: null, refreshTokenCiphertext: null });
    expect(stub.calls.find((c) => c.path === "/oauth2/revoke")!.headers.authorization).toBe("Client sandbox-sq0csb-stub-secret-0123456789");
    expect(await audits("store.disconnected")).toHaveLength(1);
  });
});

describe("the screens, and Square off", () => {
  it("draws the Connect step on Store settings, and the connection once connected, Square's words as text", async () => {
    asStaff(admin);
    let html = await renderPage(StoreSettingsPage as Page);
    expect(html).toContain("Use the club&#x27;s Square account");
    expect(html).toContain("Set up the club&#x27;s Square app");
    expect(html).not.toContain("QuickBooks settings");
    await seedSquareConnected();
    await db.update(squareConnection).set({ merchantName: "<script>alert(1)</script> Boosters" });
    html = await renderPage(StoreSettingsPage as Page);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; Boosters");
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("Booster table");
    expect(html).toContain("Square adds the sales tax set on each item there.");
    expect(html).toContain("Disconnect Square");
    html = await renderPage(SquareSettingsPage as Page, { searchParams: { error: "currency" } });
    expect(html).toContain("doesn&#x27;t take US dollars");
    // Nothing secret reaches the page.
    expect(html).not.toContain("EAAAstub");
    expect(html).not.toContain("sq0csb");
  });

  it("while the store isn't in Square: its page, callback and webhook aren't there, it has no Health line, and Square is asked nothing", async () => {
    await seedSquareConnected();
    await storeInSquare(false);
    asStaff(admin);
    expect(await pluginOn("square")).toBe(false);
    expect(await pageOutcome(SquareSettingsPage as Page)).toEqual({ notFound: true });
    expect((await callback(new Request("http://localhost/api/square/callback?code=x&state=y"))).status).toBe(404);
    const body = notice({ orderId: "SQORDER1" });
    expect((await post(body, { "x-square-hmacsha256-signature": signSquare(body) })).status).toBe(404);
    await expect(beginSquareConnectAction()).rejects.toThrow();
    expect((await healthReport()).some((l) => l.key === "square")).toBe(false);
    expect(stub.calls).toEqual([]);
  });

  it("names Square's Health line while it is the store, and says when it isn't connected", async () => {
    const lines = await healthReport();
    expect(lines.find((l) => l.key === "square")).toMatchObject({ state: "attention", word: "Not connected" });
    await seedSquareConnected();
    expect((await healthReport()).find((l) => l.key === "square")).toMatchObject({ state: "ok", word: "Connected" });
  });

  it("refuses the presses for someone who may not change the store", async () => {
    const staff = await seedStaff({ email: "volunteer@club.org", name: "Val" });
    asStaff(staff);
    await expect(disconnectSquareAction()).rejects.toThrow();
    asParent(a.identity);
    await expect(beginSquareConnectAction()).rejects.toThrow();
  });
});

async function seedOwnApp(): Promise<void> {
  asStaff(admin);
  const way = new FormData(); way.append("mode", "own_app"); way.append("environment", "sandbox");
  await saveSquareWayAction(way);
  const keys = new FormData();
  keys.append("applicationId", "sandbox-sq0idb-stubapplication01"); keys.append("applicationSecret", "sandbox-sq0csb-stubsecret0123456789"); keys.append("webhookKey", "stub-signature-key");
  await saveSquareAppAction(keys);
}
