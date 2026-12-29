import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { asc, eq } from "drizzle-orm";

// Stripe, faked on one local server (tests/helpers/stripe-stub.ts): nothing here calls Stripe.
const base = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/stripe/api-base", () => ({ stripeApiBase: () => base.url }));
vi.mock("@/lib/connect/address", () => ({ connectRelayUrl: () => base.url }));

import { asParent, asStaff, pageOutcome, renderPage, signedOut, type Page } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { AccessDenied } from "@/lib/guards";
import { auditLog, setting, storeItem, storeOption, storeOrder, stripeConnection } from "@/lib/db/schema";
import { addToBag, checkoutBag, type Shopper } from "@/lib/store/bag";
import { myBag } from "@/lib/store/my-store";
import { readBackOrders } from "@/lib/store/read-back";
import { ordersCsv } from "@/lib/store/table";
import { mayAddTax, storeWhere } from "@/lib/store/where";
import { healthReport } from "@/lib/health/report";
import { installedPlugin, PLUGINS_ON_KEY } from "@/plugins/index";
import { standingOf } from "@/plugins/stripe/orders";
import { connectOwnKeyAction, disconnectStripeAction, turnOffStripeTaxAction, turnOnStripeTaxAction } from "@/app/staff/(app)/store/stripe/actions";
import { POST as webhook } from "@/app/api/store/webhook/[key]/route";
import { checkOrderAction } from "@/app/(parent)/store/actions";
import BagPage from "@/app/(parent)/store/bag/page";
import StoreOrderPage from "@/app/(parent)/store/orders/[orderId]/page";
import StoreOrdersPage from "@/app/staff/(app)/store/orders/page";
import StoreSettingsPage from "@/app/staff/(app)/settings/store/page";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedStoreWhere } from "../helpers/store";
import { startStripeStub, type StripeStub } from "../helpers/stripe-stub";

/**
 * Stripe Tax, slice T2 of docs/superpowers/specs/2026-12-22-store-sales-tax-design.md: an Admin's choice, the states of
 * Stripe's card, the tax asked for at checkout and read back once paid, the refusals while Stripe isn't ready, and the
 * Health line. With the choice off, what Stripe is sent is what it always was.
 */
// Keys of Stripe's shape, made up and joined at run time, so no scanner takes the source for a real key.
const fakeKey = (body: string) => ["sk", "live", `FAKE${body}`].join("_");
const KEY = fakeKey("ClubOwnKeyAbcdefghij0123456789"), OTHER_KEY = fakeKey("AnotherAccountsKeyXyz98765432");
// The core ends every refusal of a payment page with this.
const AS_IT_WAS = " Nothing was charged; your bag is as it was.";
const NOT_NOW = "The club's store can't take payments right now. Please check back later." + AS_IT_WAS;
const PRICES = "Stripe's prices have changed since this page was drawn. Your bag is as it was: try again in a few minutes." + AS_IT_WAS;
const SORRY = "Stripe couldn't open a payment page just now. Your bag is as it was: try again in a few minutes." + AS_IT_WAS;
const NOT_FINISHED = "Stripe's tax setup isn't finished. Finish it in Stripe, then check again.";

let stub: StripeStub, admin: Awaited<ReturnType<typeof seedStaff>>, a: SeededParent, b: SeededParent, sizeId: string, teeId: string;
beforeAll(async () => { stub = await startStripeStub(); base.url = stub.base; });
afterAll(async () => { await stub.close(); });

const who = (p: SeededParent): Shopper => ({ familyId: p.identity.familyId, parentId: p.identity.parentId, email: p.identity.email, ip: null });
const connection = async () => (await db.select().from(stripeConnection))[0]!;
const order = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
const held = async () => (await db.select().from(storeOption).where(eq(storeOption.id, sizeId)))[0]!.held;
const changes = () => db.select().from(auditLog).where(eq(auditLog.action, "store.tax.changed")).orderBy(asc(auditLog.id));
const taxCalls = () => stub.calls.filter((c) => c.path.startsWith("/v1/tax/"));
const made = () => stub.calls.filter((c) => c.verb === "POST" && c.path === "/v1/checkout/sessions");
const orderPage = (id: string) => renderPage(StoreOrderPage as Page, { params: { orderId: id } });
const card = async () => { asStaff(admin); return renderPage(StoreSettingsPage as Page); };
const said = (words: string) => words.replaceAll("'", "&#x27;");
const ready = () => Object.assign(stub.tax, { status: "active", places: 1 });

/** The club's choice as an Admin left it, with Stripe ready. */
async function taxOn(): Promise<void> {
  ready();
  asStaff(admin);
  expect(await turnOnStripeTaxAction()).toEqual({ ok: true, message: "Stripe Tax is on." });
  stub.calls.length = 0;
}

/** Two $18.00 shirts in a family's bag, checked out. */
async function checkout(p: SeededParent = a) {
  await addToBag(who(p), teeId, [{ optionId: sizeId, quantity: 2 }], "family");
  return checkoutBag(who(p), (await myBag(p.identity.familyId, await storeWhere())).stamp);
}
async function waiting(p: SeededParent = a): Promise<{ id: string; ref: string }> {
  const r = await checkout(p);
  if (!r.ok) throw new Error(`checkout: ${JSON.stringify(r)}`);
  return { id: r.orderId, ref: (await order(r.orderId)).providerRef! };
}

/** A refused checkout left nothing behind: no order waiting, no piece held, the bag as it was. */
async function nothingTaken(): Promise<void> {
  expect((await db.select().from(storeOrder)).filter((o) => o.state === "waiting")).toEqual([]);
  expect(await held()).toBe(0);
  expect((await myBag(a.identity.familyId, await storeWhere())).lines.map((l) => l.quantity)).toEqual([2]);
}

beforeEach(async () => {
  await resetDb();
  signedOut();
  stub.reset();
  stub.keys.set(KEY, { accountId: "acct_1ClubOwn", name: "Marching Band Boosters", livemode: true });
  stub.keys.set(OTHER_KEY, { accountId: "acct_1Another", name: "Another club", livemode: true });
  stub.products.push({ id: "prod_Tee", name: "Band T-shirt", description: null });
  stub.prices.push({ id: "price_TeeYS", product: "prod_Tee", nickname: "Youth S", unit_amount: 1800, created: 1 });
  admin = await seedStaff({ email: "admin@club.test", name: "Admin", admin: true });
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  await db.insert(setting).values({ key: PLUGINS_ON_KEY, value: ["stripe"] }).onConflictDoUpdate({ target: setting.key, set: { value: ["stripe"] } });
  await seedStoreWhere("stripe");
  asStaff(admin);
  expect((await connectOwnKeyAction(KEY)).ok).toBe(true);
  await db.update(storeItem).set({ shown: true });
  await db.update(storeOption).set({ stock: 20 });
  teeId = (await db.select().from(storeItem))[0]!.id;
  sizeId = (await db.select().from(storeOption))[0]!.id;
  stub.calls.length = 0;
});

describe("the choice", () => {
  it("is off once connected, and turned on only after Stripe says its setup is finished, with one audit row", async () => {
    expect((await connection()).salesTax).toBe(false);
    expect(await turnOnStripeTaxAction()).toEqual({ ok: false, errors: [NOT_FINISHED] });
    stub.keys.get(KEY)!.noTaxRead = true;
    expect(await turnOnStripeTaxAction()).toEqual({ ok: false, errors: ["This Stripe key can't read the club's tax setup. Connect a key that can."] });
    delete stub.keys.get(KEY)!.noTaxRead;
    stub.tax.fail = 500;
    expect(await turnOnStripeTaxAction()).toEqual({ ok: false, errors: ["Couldn't reach Stripe just now, so its tax setup isn't known."] });
    stub.tax.fail = null;
    expect((await connection()).salesTax).toBe(false);
    expect(await changes()).toEqual([]);
    await taxOn();
    expect((await connection()).salesTax).toBe(true);
    expect((await changes()).map((r) => [r.actorId, r.permission, r.before, r.after])).toEqual([[admin.id, "Settings.Store.ReadWrite",
      { plugin: "stripe", account: "acct_1ClubOwn", salesTax: false }, { plugin: "stripe", account: "acct_1ClubOwn", salesTax: true }]]);
    // Off again asks Stripe nothing.
    expect(await turnOffStripeTaxAction()).toEqual({ ok: true, message: "Stripe Tax is off." });
    expect(stub.calls).toEqual([]);
    expect((await changes()).map((r) => (r.after as { salesTax: boolean }).salesTax)).toEqual([true, false]);
  });

  it("isn't stopped by having no place where the club collects tax, and says so", async () => {
    stub.tax.status = "active";
    expect(await turnOnStripeTaxAction()).toEqual({ ok: true, message: "Stripe Tax is on. It adds no tax until Stripe has a place where the club collects it." });
    expect((await connection()).salesTax).toBe(true);
  });

  it("changes once for two presses at once", async () => {
    ready();
    expect((await Promise.all([turnOnStripeTaxAction(), turnOnStripeTaxAction()])).map((r) => r.ok)).toEqual([true, true]);
    expect(await changes()).toHaveLength(1);
    expect((await Promise.all([turnOffStripeTaxAction(), turnOffStripeTaxAction()])).map((r) => r.ok)).toEqual([true, true]);
    expect(await changes()).toHaveLength(2);
  });

  it("isn't turned on for anything connected while Stripe was asked: another account, or the same one's other mode", async () => {
    ready();
    for (const now of [{ accountId: "acct_1Another" }, { livemode: false, connectedAt: new Date(Date.now() + 1000) }]) {
      stub.tax.meanwhile = async () => { await db.update(stripeConnection).set(now); };
      expect((await turnOnStripeTaxAction()).ok, JSON.stringify(now)).toBe(false);
      expect((await connection()).salesTax).toBe(false);
    }
    expect(await changes()).toEqual([]);
  });

  it("is an Admin's alone, and refused while Stripe isn't the store", async () => {
    ready();
    asStaff(await seedStaff({ email: "clerk@club.test" }));
    for (const press of [turnOnStripeTaxAction, turnOffStripeTaxAction]) await expect(press()).rejects.toBeInstanceOf(AccessDenied);
    asStaff(admin);
    // On for dues alone: the store is elsewhere.
    await seedStoreWhere("portal");
    await db.insert(setting).values({ key: "dues.service", value: { service: "stripe" } }).onConflictDoUpdate({ target: setting.key, set: { value: { service: "stripe" } } });
    for (const press of [turnOnStripeTaxAction, turnOffStripeTaxAction]) {
      const r = await press().catch((e: unknown) => e);
      expect(r instanceof AccessDenied || (r as { ok: boolean }).ok === false).toBe(true);
    }
    expect((await connection()).salesTax).toBe(false);
    expect(await changes()).toEqual([]);
  });

  it("goes off with the account: Disconnect, and connecting another", async () => {
    await taxOn();
    expect((await disconnectStripeAction()).ok).toBe(true);
    expect((await connection()).salesTax).toBe(false);
    // Even a row left on by something else starts off with the next account.
    await db.update(stripeConnection).set({ salesTax: true });
    expect((await connectOwnKeyAction(OTHER_KEY)).ok).toBe(true);
    expect((await connection()).salesTax).toBe(false);
  });
});

describe("Stripe's card on Store settings", () => {
  it("draws each state from what Stripe says as the page is drawn, and keeps nothing of it", async () => {
    let html = await card();
    expect(html).toContain(said(NOT_FINISHED));
    for (const w of ["Open tax setup in Stripe", "Check again", 'href="https://dashboard.stripe.com/settings/tax"']) expect(html).toContain(w);
    expect(html).not.toContain("Turn on Stripe Tax<");
    ready();
    html = await card();
    expect(html).toContain("Not added to orders.");
    expect(html).toContain("Turn on Stripe Tax<");
    expect(html).not.toContain("Check again");
    const kept = JSON.stringify(await connection());
    await taxOn();
    html = await card();
    for (const w of ["Added by Stripe Tax.", "Turn off Stripe Tax<", said("Stripe goes by the buyer's address. For pickup, you can set a pickup place on each product in Stripe.")]) expect(html).toContain(w);
    expect(taxCalls().map((c) => [c.path, c.query])).toEqual(expect.arrayContaining([["/v1/tax/settings", {}], ["/v1/tax/registrations", { status: "active", limit: "1" }]]));
    stub.tax.places = 0;
    html = await card();
    expect(html).toContain("Stripe has no place where the club collects tax, so it adds none. Add one in Stripe.");
    expect(html).toContain('href="https://dashboard.stripe.com/tax/locations"');
    stub.tax.status = "pending";
    html = await card();
    expect(html).toContain(said("Stripe's tax setup isn't finished, so families can't check out. Finish it in Stripe, then check again."));
    for (const w of ["Open tax setup in Stripe", "Check again", "Turn off Stripe Tax<"]) expect(html).toContain(w);
    stub.tax.fail = 500;
    expect(await card()).toContain(said("Couldn't reach Stripe just now, so its tax setup isn't known."));
    stub.tax.fail = null;
    stub.keys.get(KEY)!.noTaxRead = true;
    html = await card();
    expect(html).toContain(said("This Stripe key can't read the club's tax setup. Connect a key that can."));
    expect(html).toContain("Turn off Stripe Tax<");
    expect(html).not.toContain("Check again");
    // Only the choice differs from what was kept before Stripe was asked.
    const now = await connection();
    expect({ ...now, salesTax: false, updatedAt: null }).toEqual({ ...JSON.parse(kept, (k, v) => (k === "connectedAt" ? new Date(v as string) : v)), updatedAt: null });
  });

  it("shows no key, address or registration", async () => {
    await taxOn();
    const html = await card();
    for (const secret of [KEY, "Stub Street", "78701", "taxreg_"]) expect(html).not.toContain(secret);
  });
});

describe("checking out", () => {
  it("sends Stripe exactly what it always did while the choice is off, even with Stripe ready", async () => {
    ready();
    const o = await waiting();
    expect(Object.keys(made()[0]!.form).sort()).toEqual(["cancel_url", "client_reference_id", "expires_at", "line_items[0][price]", "line_items[0][quantity]", "metadata[for]",
      "metadata[portal_order]", "mode", "payment_intent_data[metadata][portal_order]", "submit_type", "success_url"].sort());
    expect(taxCalls()).toEqual([]);
    asParent(a.identity);
    expect(await orderPage(o.id)).not.toContain("Total before tax");
    // Stripe says 0 for it once paid, so the page says nothing of tax.
    stub.pay(o.ref);
    await readBackOrders();
    expect(await order(o.id)).toMatchObject({ state: "paid", takenCents: 3600, taxCents: 0 });
    expect((await orderPage(o.id)).toLowerCase()).not.toContain("sales tax");
  });

  it("asks for tax and nothing else new with it on, and says so before paying without asking Stripe", async () => {
    const off = await waiting(b);
    const before = Object.keys(stub.sessions.get(off.ref)!.form);
    await taxOn();
    await addToBag(who(a), teeId, [{ optionId: sizeId, quantity: 1 }], "family");
    asParent(a.identity);
    const bag = await renderPage(BagPage as Page);
    for (const w of ["Total before tax", ">Pay on Stripe<", "Stripe adds any sales tax before you pay."]) expect(bag).toContain(w);
    expect(await mayAddTax(installedPlugin("stripe"))).toBe(true);
    expect(stub.calls).toEqual([]);
    await waiting();
    const form = made()[0]!.form;
    expect(form["automatic_tax[enabled]"]).toBe("true");
    expect(Object.keys(form).filter((k) => !before.includes(k))).toEqual(["automatic_tax[enabled]"]);
    for (const m of [String(a.identity.familyId), a.identity.email, FAMILY_A.family.name]) expect(JSON.stringify(form)).not.toContain(m);
    expect(taxCalls()).toEqual([]);
  });

  it("closes a page that wouldn't add tax at once, and one whose subtotal isn't the order's", async () => {
    await taxOn();
    stub.tax.ignored = true;
    expect(await checkout()).toMatchObject({ ok: false, errors: [SORRY] });
    expect([...stub.sessions.values()].map((s) => s.status)).toEqual(["expired"]);
    await nothingTaken();
    stub.tax.ignored = false;
    stub.subtotalOverride = 3000;
    expect(await checkoutBag(who(a), (await myBag(a.identity.familyId, await storeWhere())).stamp)).toMatchObject({ ok: false, errors: [PRICES] });
    expect([...stub.sessions.values()].map((s) => s.status)).toEqual(["expired", "expired"]);
    await nothingTaken();
  });

  it("is refused in plain words while Stripe's setup isn't finished, with no page and never a try without tax", async () => {
    await taxOn();
    stub.tax.status = "pending";
    expect(await checkout()).toMatchObject({ ok: false, errors: [NOT_NOW] });
    expect(made().map((c) => c.form["automatic_tax[enabled]"])).toEqual(["true"]);
    expect(stub.sessions.size).toBe(0);
    await nothingTaken();
  });

  it("blames the prices only when Stripe says its tax setup is ready, and nothing in particular when it can't say", async () => {
    await taxOn();
    stub.prices[0]!.active = false;
    expect(await checkout()).toMatchObject({ ok: false, errors: [PRICES] });
    await nothingTaken();
    stub.tax.fail = 500;
    expect(await checkoutBag(who(a), (await myBag(a.identity.familyId, await storeWhere())).stamp)).toMatchObject({ ok: false, errors: [SORRY] });
    await nothingTaken();
    expect(made()).toHaveLength(2);
    // Off, a refusal is the prices', as before, and the settings aren't asked for.
    stub.tax.fail = null;
    await turnOffStripeTaxAction();
    stub.calls.length = 0;
    expect(await checkoutBag(who(a), (await myBag(a.identity.familyId, await storeWhere())).stamp)).toMatchObject({ ok: false, errors: [PRICES] });
    expect(taxCalls()).toEqual([]);
  });
});

describe("once paid", () => {
  it("shows the tax Stripe added to that family alone, and to staff", async () => {
    await taxOn();
    const o = await waiting();
    asParent(a.identity);
    expect(await orderPage(o.id)).toContain("Total before tax");
    stub.pay(o.ref);
    await readBackOrders();
    expect(await order(o.id)).toMatchObject({ state: "paid", totalCents: 3600, takenCents: 3870, taxCents: 270 });
    const html = await orderPage(o.id);
    for (const w of ["Sales tax", "$2.70", "Total paid", "$38.70"]) expect(html).toContain(w);
    expect(html).not.toContain("Any sales tax was added");
    asParent(b.identity);
    expect(await pageOutcome(StoreOrderPage as Page, { params: { orderId: o.id } })).toEqual({ notFound: true });
    const before = await order(o.id);
    await checkOrderAction(o.id);
    expect(await order(o.id)).toEqual(before);
    asStaff(admin);
    const staff = await renderPage(StoreOrdersPage as Page);
    for (const w of ["$38.70", "$2.70 sales tax"]) expect(staff).toContain(w);
    expect((await ordersCsv("ready")).lines[0]).toMatch(/\$2\.70"?,"?\$38\.70/);
  });

  it("says a tax already in the price is included", async () => {
    await taxOn();
    stub.tax.included = true;
    const o = await waiting();
    stub.pay(o.ref);
    await readBackOrders();
    expect(await order(o.id)).toMatchObject({ state: "paid", takenCents: 3600, taxCents: 251 });
    asParent(a.identity);
    const html = await orderPage(o.id);
    expect(html).toContain("Includes $2.51 sales tax.");
    expect(html).toContain("$36.00");
  });

  it("keeps a tax Stripe couldn't work out as not known, never 0", async () => {
    await taxOn();
    stub.tax.outcome = "failed";
    const o = await waiting();
    stub.pay(o.ref);
    await readBackOrders();
    expect(await order(o.id)).toMatchObject({ state: "paid", takenCents: 3600, taxCents: null });
    asParent(a.identity);
    expect(await orderPage(o.id)).toContain("Any sales tax was added on the payment page; your receipt has it.");
  });

  it("reads only a whole amount in US dollars as tax", () => {
    const s = (o: object) => standingOf({ status: "complete", payment_status: "paid", currency: "usd", amount_total: 3870, automatic_tax: { enabled: true, status: "complete" }, total_details: { amount_tax: 270 }, ...o });
    expect(s({}).taxCents).toBe(270);
    expect(s({ total_details: { amount_tax: 0 } }).taxCents).toBe(0);
    for (const odd of [{ total_details: null }, { total_details: {} }, { total_details: { amount_tax: 2.5 } }, { total_details: { amount_tax: "270" } }, { total_details: { amount_tax: -1 } }, { currency: "cad" },
      { automatic_tax: { enabled: true, status: null } }, { automatic_tax: { enabled: true, status: "requires_location_inputs" } }]) expect(s(odd).taxCents, JSON.stringify(odd)).toBeNull();
    // Tax Stripe reports on a page the portal didn't ask it for is still read back.
    expect(s({ automatic_tax: { enabled: false, status: null } }).taxCents).toBe(270);
  });

  it("never marks paid a payment below the order's total, whatever its tax, and keeps the tax as charged through a refund", async () => {
    await taxOn();
    const o = await waiting();
    stub.pay(o.ref, { amountTotal: 3599 });
    await readBackOrders();
    expect(await order(o.id)).toMatchObject({ state: "waiting", takenCents: null, taxCents: null });
    stub.sessions.get(o.ref)!.amount_total = 3870;
    await readBackOrders();
    expect((await order(o.id)).state).toBe("paid");
    stub.refund(o.ref);
    stub.sessions.get(o.ref)!.amountTax = 0;
    await readBackOrders();
    expect(await order(o.id)).toMatchObject({ state: "refunded", takenCents: 3870, taxCents: 270 });
  });

  it("reads a page back as it was paid when the choice changed after it was made, and never fills in an older order", async () => {
    await taxOn();
    const taxed = await waiting();
    expect((await turnOffStripeTaxAction()).ok).toBe(true);
    const plain = await waiting(b);
    await taxOn();
    stub.pay(taxed.ref);
    stub.pay(plain.ref);
    await readBackOrders();
    expect(await order(taxed.id)).toMatchObject({ takenCents: 3870, taxCents: 270 });
    expect(await order(plain.id)).toMatchObject({ takenCents: 3600, taxCents: 0 });
    await db.update(storeOrder).set({ takenCents: null, taxCents: null }).where(eq(storeOrder.id, taxed.id));
    await readBackOrders();
    expect(await order(taxed.id)).toMatchObject({ state: "paid", takenCents: null, taxCents: null });
  });

  it("changes nothing for a forged notice, or one for a Session the portal didn't make", async () => {
    await taxOn();
    const o = await waiting();
    stub.pay(o.ref);
    stub.sessions.set("cs_test_tablesale", { ...stub.sessions.get(o.ref)!, id: "cs_test_tablesale" });
    const send = (id: string, secret: string) => {
      const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed", livemode: true, data: { object: { id } } });
      return webhook(new Request("http://localhost/api/store/webhook/stripe", { method: "POST", body, headers: { "stripe-signature": stub.signed(body, secret) } }), { params: Promise.resolve({ key: "stripe" }) });
    };
    const secret = [...stub.webhooks.values()][0]!.secret;
    expect((await send(o.ref, "whsec_someoneelse000000")).status).toBe(404);
    expect((await send("cs_test_tablesale", secret)).status).toBe(200);
    expect(await order(o.id)).toMatchObject({ state: "waiting", takenCents: null, taxCents: null });
    expect((await send(o.ref, secret)).status).toBe(200);
    expect(await order(o.id)).toMatchObject({ state: "paid", taxCents: 270 });
  });
});

describe("Health", () => {
  const line = async () => (await healthReport()).find((l) => l.key === "stripe");

  it("has a line only while tax is on and Stripe says its setup isn't finished", async () => {
    expect(await line()).toBeUndefined();
    expect(taxCalls()).toEqual([]);
    await taxOn();
    expect(await line()).toBeUndefined();
    expect(taxCalls().map((c) => c.path)).toEqual(["/v1/tax/settings"]);
    stub.tax.status = "pending";
    expect(await line()).toMatchObject({ state: "attention", word: "Needs attention", says: "Stripe can't work out sales tax, so families can't check out.",
      fix: { href: "/staff/settings/store", label: "Open Settings, Store" } });
    stub.keys.get(KEY)!.noTaxRead = true;
    expect(await line()).toBeUndefined();
    delete stub.keys.get(KEY)!.noTaxRead;
    // The store elsewhere, Stripe on for something else: nothing is asked.
    stub.calls.length = 0;
    await seedStoreWhere("portal");
    expect(await installedPlugin("stripe")!.health(new Date())).toEqual([]);
    expect(stub.calls).toEqual([]);
  });

  it("gives up after 3 seconds, with no line, when Stripe doesn't answer", async () => {
    await taxOn();
    stub.tax.status = "pending";
    stub.tax.fail = "hang";
    const from = Date.now();
    expect(await installedPlugin("stripe")!.health(new Date())).toEqual([]);
    expect(Date.now() - from).toBeLessThan(6000);
  });
});
