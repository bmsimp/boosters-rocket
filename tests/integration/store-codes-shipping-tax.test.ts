import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { asc, eq } from "drizzle-orm";

// Stripe and Square, each faked on a local server (tests/helpers/stripe-stub.ts, square-stub.ts): nothing here reaches either.
const base = vi.hoisted(() => ({ stripe: "", square: "" }));
vi.mock("@/plugins/stripe/api-base", () => ({ stripeApiBase: () => base.stripe }));
vi.mock("@/plugins/square/hosts", () => ({ squareHosts: () => ({ api: base.square, authorize: `${base.square}/oauth2/authorize` }) }));
vi.mock("@/lib/connect/address", () => ({ connectRelayUrl: () => base.square }));

import { asStaff, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, setting, storeBagCode, storeItem, storeOption, storeOrder, storeOrderAddress, stripeConnection } from "@/lib/db/schema";
import { checkoutBag, type Shopper } from "@/lib/store/bag";
import { myBag } from "@/lib/store/my-store";
import { readBackOrders } from "@/lib/store/read-back";
import { NO_ADDRESS, type ShipAddress } from "@/lib/store/shipping-rules";
import { checkoutShop, priceShopBag } from "@/lib/store/shop-checkout";
import { syncCatalog } from "@/lib/store/sync";
import { storeWhere } from "@/lib/store/where";
import { installedPlugin } from "@/plugins";
import { beginStripeCheckout } from "@/plugins/stripe/checkout";
import { connectOwnKeyAction } from "@/app/staff/(app)/store/stripe/actions";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { openPublicShop } from "../helpers/public-shop";
import { seedBagCode, seedBagLine, seedShipping, seedStoreCode, seedStoreWhere } from "../helpers/store";
import { seedSquareConnected, startSquareStub, stubTax, type SquareStub } from "../helpers/square-stub";
import { startStripeStub, type StripeStub } from "../helpers/stripe-stub";

/**
 * A discount code, shipping and sales tax on one order, on Stripe and on Square: the three were built apart, so each
 * pairing is proved here. The service's page charges the items less the code, and the shipping; it adds the tax; and it
 * is used only when each part is the portal's own, so no wrong part can hide behind another. On Stripe a shipped order's
 * tax goes by the parcel's address (docs/superpowers/specs/2026-12-22-store-shipping-design.md, section 6).
 */
let stripe: StripeStub, square: SquareStub;
beforeAll(async () => { stripe = await startStripeStub(); square = await startSquareStub(); base.stripe = stripe.base; base.square = square.base; });
afterAll(async () => { await stripe.close(); await square.close(); });

const TO: ShipAddress = { name: "Parcel Person", line1: "12 Example Street", line2: "Apt 4", city: "Springfield", state: "IL", zip: "62701" };
const TOLD = [TO.name, TO.line1, TO.line2, TO.city, TO.zip];
const AS_IT_WAS = "Nothing was charged; your bag is as it was.";
const KEY = ["sk", "live", "FAKEClubOwnKeyAbcdefghij0123456789"].join("_");
let a: SeededParent, admin: Awaited<ReturnType<typeof seedStaff>>;

const who = (): Shopper => ({ familyId: a.identity.familyId, parentId: a.identity.parentId, email: a.identity.email, ip: null });
const bagNow = async () => myBag(a.identity.familyId, await storeWhere());
const orders = () => db.select().from(storeOrder).orderBy(asc(storeOrder.createdAt));
const orderNow = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
const optionAt = async (sourceId: string) => (await db.select().from(storeOption).where(eq(storeOption.sourceId, sourceId)))[0]!;
const itemAt = async (sourceId: string) => (await db.select().from(storeItem).where(eq(storeItem.sourceId, sourceId)))[0]!;

type Tax = "off" | "added" | "included";
type Service = {
  key: "stripe" | "square"; tee: string; teeItem: string; other: string; otherCents: number; sorry: string; moved: string;
  connect(): Promise<void>;
  /** Sales tax at the service: 10% where the parcel goes. On Stripe, 5% where the card is. */
  tax(how: Tax): Promise<void>;
  /** What the page comes to before the tax it adds. */
  beforeTax(ref: string): number;
  /** Paid by a card from Texas: all of it, or this many cents. */
  pay(ref: string, cents?: number): void;
  open(): number;
  /** The service passes over some of what was asked: cents that come off, and shipping charged. */
  off(cents: number): void; shipping(cents: number): void; price(more: number): void;
  sent(): string;
};
const SERVICES: Service[] = [
  { key: "stripe", tee: "price_TeeS", teeItem: "prod_Tee", other: "price_Pin", otherCents: 500,
    sorry: `Stripe couldn't open a payment page just now. Your bag is as it was: try again in a few minutes. ${AS_IT_WAS}`,
    moved: `Stripe's prices have changed since this page was drawn. Your bag is as it was: try again in a few minutes. ${AS_IT_WAS}`,
    connect: async () => {
      stripe.keys.set(KEY, { accountId: "acct_1ClubOwn", name: "Test club", livemode: true });
      stripe.products.push({ id: "prod_Tee", name: "Band T-shirt", description: null }, { id: "prod_Pin", name: "Spirit pin", description: null });
      stripe.prices.push({ id: "price_TeeS", product: "prod_Tee", nickname: "Youth S", unit_amount: 1800, created: 1 }, { id: "price_Pin", product: "prod_Pin", nickname: null, unit_amount: 500, created: 2 });
      asStaff(admin);
      expect((await connectOwnKeyAction(KEY)).ok).toBe(true);
    },
    tax: async (how) => {
      Object.assign(stripe.tax, { status: "active", places: 1, byState: { IL: 10, TX: 5 }, included: how === "included" });
      await db.update(stripeConnection).set({ salesTax: how !== "off" });
    },
    beforeTax: (ref) => stripe.sessions.get(ref)!.amount_total,
    pay: (ref, cents) => stripe.pay(ref, { cardState: "TX", ...(cents === undefined ? {} : { amountTotal: cents }) }),
    open: () => [...stripe.sessions.values()].filter((s) => s.status === "open").length,
    off: (cents) => { stripe.discountOverride = cents; }, shipping: (cents) => { stripe.shippingOverride = [cents]; }, price: (more) => { stripe.subtotalOverride = 4100 + more; },
    sent: () => JSON.stringify(stripe.calls),
  },
  { key: "square", tee: "VARYM", teeItem: "ITEMSHIRT", other: "VARCAP", otherCents: 1500,
    sorry: `Square isn't taking orders just now. Try again in a few minutes. ${AS_IT_WAS}`,
    moved: `A price just changed in Square. Try again in a few minutes. ${AS_IT_WAS}`,
    connect: async () => { await seedSquareConnected(); expect((await syncCatalog(installedPlugin("square")!)).ok).toBe(true); },
    tax: async (how) => {
      if (how === "off") return;
      square.objects.push(stubTax("TAXSTATE", "10", { inclusive: how === "included" }));
      for (const o of square.objects) if (o.type === "ITEM") (o.item_data as { tax_ids?: string[] }).tax_ids = ["TAXSTATE"];
    },
    beforeTax: (ref) => {
      const o = square.orders.get(ref)! as unknown as { total_money: { amount: number }; total_tax_money: { amount: number } };
      const included = square.objects.some((x) => (x.tax_data as { inclusion_type?: string } | undefined)?.inclusion_type === "INCLUSIVE");
      return o.total_money.amount - (included ? 0 : o.total_tax_money.amount);
    },
    pay: (ref, cents) => { square.pay(ref, cents ?? square.dueOn(ref)); },
    open: () => square.links.size,
    off: (cents) => { square.discountOverride = cents; }, shipping: (cents) => { square.shippingOverride = [cents]; }, price: (more) => { square.priceDrift = more; },
    sent: () => JSON.stringify(square.calls),
  },
];

async function storeIn(s: Service) {
  await db.insert(setting).values({ key: "plugins.on", value: [s.key] }).onConflictDoUpdate({ target: setting.key, set: { value: [s.key] } });
  await seedStoreWhere(s.key);
  await s.connect();
  await db.update(storeItem).set({ shown: true, ships: "yes" }).where(eq(storeItem.source, s.key));
  // Square's sizes aren't counted here: one Square counts can't be free, which store-codes.test.ts has.
  await db.update(storeOption).set({ stock: s.key === "stripe" ? 20 : null });
  await seedShipping({ on: true, flatCents: 800, heavyCents: 0 });
}
/** Two shirts ($36.00) and one other thing, with this code. */
async function fill(s: Service, code: Parameters<typeof seedStoreCode>[0] | null) {
  for (const [id, quantity] of [[s.tee, 2], [s.other, 1]] as const) await seedBagLine({ familyId: a.identity.familyId, optionId: (await optionAt(id)).id, quantity, addedBy: a.identity.parentId });
  if (code) await seedBagCode({ familyId: a.identity.familyId, codeId: await seedStoreCode(code), addedBy: a.identity.parentId });
}
/** Checks out, to ship at this many cents, or to pick up. */
const press = async (shipCents: number | null) => { const bag = await bagNow(); return shipCents === null ? checkoutBag(who(), bag.stamp) : checkoutBag(who(), bag.stampToShip(shipCents), TO); };
async function checkOut(shipCents: number | null) {
  const r = await press(shipCents);
  if (!r.ok) throw new Error(r.errors.join(" "));
  return orderNow(r.orderId);
}
async function givenBack(code = true) {
  expect((await orders()).map((o) => o.state)).toEqual(["cancelled"]);
  expect(await db.select().from(storeOrderAddress)).toEqual([]);
  expect((await bagNow()).lines.map((l) => l.quantity).sort()).toEqual([1, 2]);
  expect(await db.select().from(storeBagCode)).toHaveLength(code ? 1 : 0);
}

beforeEach(async () => {
  await resetDb();
  signedOut();
  stripe.reset(); square.reset();
  a = await seedSignedInParent(FAMILY_A);
  admin = await seedStaff({ email: "admin@club.example", name: "Admin", admin: true });
});

const CODES = ["no code", "$5.00 off", "half off the shirts", "everything free"] as const;
const SHIPS = [["to pick up", null], ["shipped free", 0], ["shipped for $8.00", 800]] as const;
const TAXES = ["off", "added", "included"] as const;
const EVERY = CODES.flatMap((code) => SHIPS.flatMap(([how, ship]) => TAXES.map((tax) => ({ code, how, ship, tax }))));

describe.each(SERVICES)("on $key", (s) => {
  beforeEach(() => storeIn(s));

  it.each(EVERY)("charges $code, $how, tax $tax, to the cent, and reads paid only in full", async ({ code, ship, tax }) => {
    await s.tax(tax);
    if (ship === 0) await seedShipping({ on: true, flatCents: 0, heavyCents: 0 });
    const items = 3600 + s.otherCents;
    const off = code === "no code" ? 0 : code === "$5.00 off" ? 500 : code === "half off the shirts" ? 1800 : items;
    await fill(s, off === 0 ? null : off === 500 ? { words: "BAND5" } : off === 1800 ? { words: "TEEHALF", percent: 50, itemIds: [(await itemAt(s.teeItem)).id] } : { words: "ALLFREE", percent: 100 });
    const due = items - off + (ship ?? 0);
    if (due === 0) {
      // Nothing to pay: no page, and the service is asked nothing.
      const before = s.sent();
      // Free shipping is offered for it too, or the family picks it up.
      const o = await checkOut(ship);
      expect(o).toMatchObject({ state: "paid", totalCents: 0, shipCents: ship, payPlugin: null, providerRef: null });
      expect(s.sent()).toBe(before);
      return;
    }
    const o = await checkOut(ship), ref = o.providerRef!;
    expect(o).toMatchObject({ state: "waiting", totalCents: due, shipCents: ship, discountCents: off || null });
    expect(s.beforeTax(ref)).toBe(due);
    s.pay(ref, due - 1);
    await readBackOrders();
    expect((await orderNow(o.id)).state).toBe("waiting");
    if (s.key === "square") { square.payments.clear(); square.orders.get(ref)!.tenders = []; }
    s.pay(ref, tax === "off" ? due : undefined);
    await readBackOrders();
    // On Stripe a shipped order is taxed where the parcel goes (10%), one to pick up where the card is (5%).
    const percent = s.key === "stripe" && ship === null ? 5 : 10;
    const after = await orderNow(o.id);
    if (tax === "included") expect(after).toMatchObject({ state: "paid", takenCents: due + (s.key === "stripe" ? (ship ?? 0) / 10 : 0) });
    else expect(after).toMatchObject({ state: "paid", takenCents: due + (tax === "off" ? 0 : Math.round((due * percent) / 100)) });
    // Square is never told an address; Stripe only to work out the tax of a shipped order.
    const told = s.key === "stripe" && ship !== null && tax !== "off";
    for (const part of TOLD) expect(s.sent().includes(part)).toBe(told);
    expect(JSON.stringify(await db.select().from(auditLog))).not.toContain(TO.line1);
  });

  it.each([
    ["none of the code's money off", () => s.off(0), "sorry"], ["another shipping", () => s.shipping(700), "sorry"], ["another price", () => s.price(100), "moved"],
    // The total is right, and two of its parts are wrong.
    ["less off and as much less shipping", () => { s.off(400); s.shipping(700); }, "sorry"],
    ["prices up by what it left off the shipping", () => { s.price(100); s.shipping(700); }, "moved"],
  ] as const)("closes a page with %s, and gives the bag back with its code", async (_what, wrong, words) => {
    await s.tax("added");
    await fill(s, { words: "BAND5" });
    wrong();
    expect(await press(800)).toEqual({ ok: false, errors: [s[words]] });
    expect(s.open()).toBe(0);
    await givenBack();
    expect([stripe.customers.size, stripe.coupons.size]).toEqual([0, 0]);
  });

  it("gives a buyer in the public shop no code, shipping or address, whatever the club has on", async () => {
    await s.tax("added");
    await seedStoreCode({ words: "BAND5" });
    await openPublicShop();
    await db.update(storeItem).set({ publicShop: true }).where(eq(storeItem.source, s.key));
    const picks = [{ optionId: (await optionAt(s.tee)).id, quantity: 2 }];
    const priced = await priceShopBag(picks);
    if (!priced.open) throw new Error("the shop is closed");
    const r = await checkoutShop({ picks, seenStamp: priced.stamp, buyer: { name: "Dana Buyer", email: "dana@example.org", pickupName: null }, pressId: "0b0b0b0b-0000-4000-8000-000000000001", ip: null });
    expect(r.ok).toBe(true);
    const [o] = await orders();
    expect(o).toMatchObject({ familyId: null, totalCents: 3600, shipCents: null, discountCents: null, codeId: null });
    expect(s.beforeTax(o!.providerRef!)).toBe(3600);
    const sent = s.key === "stripe" ? stripe.sessions.get(o!.providerRef!)!.form : JSON.stringify(square.calls.at(-1)!.body);
    expect(typeof sent === "string" ? sent : Object.keys(sent).join(" ")).not.toMatch(/service_charge|discounts|shipping_options|customer/);
    expect([stripe.customers.size, stripe.coupons.size]).toEqual([0, 0]);
    for (const v of ["Dana", "dana@example.org"]) expect(s.sent()).not.toContain(v);
    s.pay(o!.providerRef!);
    await readBackOrders();
    // Stripe goes by the card's address, as for any order to pick up.
    expect(await orderNow(o!.id)).toMatchObject({ state: "paid", takenCents: s.key === "stripe" ? 3780 : 3960 });
  });
});

it("ships on Square an order whose items a code made free, though Square lists no tax on them", async () => {
  const s = SERVICES[1]!;
  await storeIn(s);
  await s.tax("added");
  await fill(s, { words: "ALLFREE", percent: 100 });
  square.dropFreeLineTax = true;
  const o = await checkOut(800);
  expect(o).toMatchObject({ state: "waiting", totalCents: 800 });
  s.pay(o.providerRef!);
  await readBackOrders();
  expect(await orderNow(o.id)).toMatchObject({ state: "paid", takenCents: 880, taxCents: 80 });
});

describe("Stripe Tax on a shipped order", () => {
  const s = SERVICES[0]!;
  beforeEach(() => storeIn(s));
  const made = () => stripe.calls.filter((c) => c.path.startsWith("/v1/customers"));
  const sessionsAsked = () => stripe.calls.filter((c) => c.verb === "POST" && c.path === "/v1/checkout/sessions");

  it("makes one customer with the parcel's name and address and nothing else of the family, and gives it to the Session", async () => {
    await s.tax("added");
    await fill(s, null);
    const o = await checkOut(800);
    expect(made().map((c) => c.form)).toEqual([{ "shipping[name]": TO.name, "shipping[address][line1]": TO.line1, "shipping[address][line2]": TO.line2, "shipping[address][city]": TO.city, "shipping[address][state]": "IL",
      "shipping[address][postal_code]": TO.zip, "shipping[address][country]": "US", "tax[validate_location]": "immediately", "metadata[portal_order]": o.id }]);
    const form = stripe.sessions.get(o.providerRef!)!.form;
    expect(form).toMatchObject({ customer: [...stripe.customers.keys()][0], "automatic_tax[enabled]": "true" });
    expect(Object.keys(form).filter((k) => /shipping_address_collection|customer_update|customer_email/.test(k))).toEqual([]);
    for (const no of [a.identity.email, String(a.identity.familyId), a.identity.parentId]) expect(s.sent()).not.toContain(no);
    expect(await db.select().from(storeOrderAddress)).toHaveLength(1);
  });

  it("makes none to pick up, nor with the choice off, though Stripe's own setup is finished", async () => {
    await s.tax("added");
    await fill(s, null);
    await checkOut(null);
    await s.tax("off");
    await fill(s, null);
    await checkOut(800);
    expect(made()).toEqual([]);
    for (const x of stripe.sessions.values()) expect(x.form).not.toHaveProperty("customer");
  });

  it.each([["its key may not make customers", () => { stripe.refuseCustomers = true; }, { because: "key_cannot_make_customers" }], ["it can't place the address", () => { stripe.tax.unplaced = [TO.zip]; }, {}]] as const)(
    "makes no page, never one taxed by the card's address, when %s", async (_why, wrong, because) => {
      await s.tax("added");
      await fill(s, { words: "BAND5" });
      wrong();
      // Never that the prices moved.
      expect(await press(800)).toEqual({ ok: false, errors: [s.sorry] });
      expect(sessionsAsked()).toEqual([]);
      expect(stripe.coupons.size).toBe(0);
      await givenBack();
      const [closed] = await db.select().from(auditLog).where(eq(auditLog.action, "store.order.cancelled"));
      expect(closed!.after).toEqual({ why: "no_payment_page", ...because });
      expect(JSON.stringify(await db.select().from(auditLog))).not.toContain(TO.line1);
    });

  it("says the club can't take payments while its tax setup isn't finished", async () => {
    await s.tax("added");
    stripe.tax.status = "pending";
    await fill(s, null);
    expect(await press(800)).toEqual({ ok: false, errors: [`The club's store can't take payments right now. Please check back later. ${AS_IT_WAS}`] });
    expect(sessionsAsked()).toEqual([]);
    await givenBack(false);
  });

  it("closes a page Stripe made without the customer, and deletes the customer with it or when Stripe refuses the page", async () => {
    await s.tax("added");
    await fill(s, null);
    stripe.tamper = (x) => { x.customer = null; };
    expect(await press(800)).toEqual({ ok: false, errors: [s.sorry] });
    expect(s.open()).toBe(0);
    expect(stripe.customers.size).toBe(0);
    stripe.tamper = null;
    stripe.prices[0]!.active = false;
    expect(await press(800)).toEqual({ ok: false, errors: [s.moved] });
    expect(stripe.customers.size).toBe(0);
    expect(made().filter((c) => c.verb === "DELETE")).toHaveLength(2);
  });

  it("makes no page for a shipped order it wasn't given the address of, as when the choice is turned on as it begins", async () => {
    await s.tax("added");
    const order = { reference: "0a0a0a0a-0000-4000-8000-000000000001", totalCents: 2600, shipCents: 800, shipTo: null, discount: null, holdMs: null, returnUrl: "http://localhost:3000/store",
      lines: [{ optionSourceId: "price_TeeS", itemName: "Band T-shirt", optionName: "Youth S", quantity: 1, priceCents: 1800, forName: "The family" }] };
    expect((await beginStripeCheckout(order)).ok).toBe(false);
    expect([sessionsAsked(), made()]).toEqual([[], []]);
    // The other way round, the address it was given goes nowhere.
    await s.tax("off");
    expect((await beginStripeCheckout({ ...order, shipTo: { ...NO_ADDRESS, ...TO } })).ok).toBe(true);
    expect(made()).toEqual([]);
    expect(s.sent()).not.toContain(TO.line1);
  });
});

it("only Stripe asks for a shipped order's address, and only while its tax is on", async () => {
  await storeIn(SERVICES[0]!);
  const asks = async (key: string) => (await installedPlugin(key)!.slots["store.checkout"]!.taxesByAddress?.()) ?? false;
  expect([await asks("stripe"), await asks("square"), await asks("quickbooks")]).toEqual([false, false, false]);
  await SERVICES[0]!.tax("added");
  expect([await asks("stripe"), await asks("square"), await asks("quickbooks")]).toEqual([true, false, false]);
});
