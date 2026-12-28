import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

// QuickBooks, Stripe and Square, each faked on a local server: nothing here reaches any of them.
const base = vi.hoisted(() => ({ books: "", stripe: "", square: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${base.books}/authorize`, token: `${base.books}/token`, revoke: `${base.books}/revoke`, api: { sandbox: base.books, production: base.books } }) };
});
vi.mock("@/plugins/stripe/api-base", () => ({ stripeApiBase: () => base.stripe }));
vi.mock("@/plugins/square/hosts", () => ({ squareHosts: () => ({ api: base.square, authorize: `${base.square}/oauth2/authorize` }) }));
vi.mock("@/lib/connect/address", () => ({ connectRelayUrl: () => base.square }));

import { eq } from "drizzle-orm";
import { asStaff, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { familyMoney, qboItem, qboStoreInvoice, setting, storeBagLine, storeItem, storeOption, storeOrder, writeQueue } from "@/lib/db/schema";
import { checkoutBag } from "@/lib/store/bag";
import { bagToPay } from "@/lib/store/my-store";
import { openShop } from "@/lib/store/public-shop";
import { readBackOrders } from "@/lib/store/read-back";
import type { ShipAddress } from "@/lib/store/shipping-rules";
import { checkoutShop, priceShopBag } from "@/lib/store/shop-checkout";
import { setStoreWhere } from "@/lib/store/staff";
import { syncCatalog } from "@/lib/store/sync";
import { storeWhere } from "@/lib/store/where";
import { turnOffAccounting } from "@/lib/settings/turn-off";
import { installedPlugin, pluginsOn } from "@/plugins";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { BOOKS_KEY } from "@/plugins/quickbooks/store/discounts";
import { connectOwnKeyAction, disconnectStripeAction } from "@/app/staff/(app)/store/stripe/actions";
import { resetDb, seedStaff } from "../helpers/db";
import { RIVERA, connectCompany } from "../helpers/money";
import { MONEY_REALM, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { openPublicShop } from "../helpers/public-shop";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { seedBagCode, seedBagLine, seedShipping, seedStoreCode, seedStoreItem, seedStoreWhere } from "../helpers/store";
import { seedSquareConnected, startSquareStub, type SquareStub } from "../helpers/square-stub";
import { startStripeStub, type StripeStub } from "../helpers/stripe-stub";

/**
 * One bag, wherever the club's store is: the booster table, QuickBooks, Stripe and Square price the same code and the
 * same shipping alike, and each is asked for exactly what the family saw. Then what a store in Stripe or Square does
 * beside books that are on: the public shop's buyers are never in them, and each is turned off by its own orders alone.
 */
const KEY = ["sk", "live", "FAKEFourPlacesKeyAbcdefgh0123456789"].join("_"), SHIRT = "71", POSTAGE = "90";
const TO: ShipAddress = { name: "Pat Parcel", line1: "12 Example Street", line2: "", city: "Springfield", state: "IL", zip: "62701" };
let books: QboStub, stripe: StripeStub, square: SquareStub, a: SeededParent, admin: Awaited<ReturnType<typeof seedStaff>>;
beforeAll(async () => { books = await startQboStub(); stripe = await startStripeStub(); square = await startSquareStub(); Object.assign(base, { books: books.base, stripe: stripe.base, square: square.base }); });
afterAll(async () => { await books.close(); await stripe.close(); await square.close(); });

const on = (...keys: string[]) => db.insert(setting).values({ key: PLUGINS_ON_KEY, value: keys }).onConflictDoUpdate({ target: setting.key, set: { value: keys } });
const order = async () => (await db.select().from(storeOrder))[0]!;
const op = () => ({ actor: { door: "staff" as const, id: admin.id, label: admin.email }, permission: "Settings.Store.ReadWrite" as const, ip: null });

type Where = "portal" | "quickbooks" | "stripe" | "square";
/** The store there, with one shirt at $18.00 (and, where the service has it, another item), each able to ship. Answers the shirt's size. */
async function storeIn(where: Where, beside: string[] = []): Promise<string> {
  await on(...(where === "portal" ? [] : [where]), ...beside);
  await seedStoreWhere(where);
  if (where === "portal") return (await seedStoreItem({ name: "Band T-shirt", options: [{ name: "Youth M", priceCents: 1800, stock: 50 }] })).optionIds[0]!;
  if (where === "quickbooks") {
    await db.insert(setting).values({ key: BOOKS_KEY, value: { realmId: MONEY_REALM, readAt: new Date().toISOString(), accounts: [], tracksQuantity: false, salesTax: false, allowsDiscounts: true } });
    await db.insert(qboItem).values([[SHIRT, "Band T-shirt", "NonInventory"], [POSTAGE, "Postage", "Service"]].map(([qboId, name, type]) => ({ qboId: qboId!, name: name!, type: type!, active: true, unitPriceCents: 1800, taxable: false, realmId: MONEY_REALM })));
    books.items = [SHIRT, POSTAGE].map((Id) => ({ Id, Name: `Item ${Id}`, Type: "Service", Active: true, Taxable: false, SyncToken: "0" }));
    await seedShipping({ on: true, flatCents: 800, heavyCents: 0, product: { id: POSTAGE, scope: MONEY_REALM } });
    return (await seedStoreItem({ name: "Band T-shirt", source: "quickbooks", sourceId: SHIRT, ownSizes: true, ships: "yes", options: [{ name: "Youth M", priceCents: 1800, stock: 50, sourceId: null }] })).optionIds[0]!;
  }
  if (where === "stripe") {
    stripe.keys.set(KEY, { accountId: "acct_1ClubOwn", name: "Test club", livemode: true });
    stripe.products.push({ id: "prod_Tee", name: "Band T-shirt", description: null });
    stripe.prices.push({ id: "price_Tee", product: "prod_Tee", nickname: "Youth M", unit_amount: 1800, created: 1 });
    asStaff(admin);
    expect((await connectOwnKeyAction(KEY)).ok).toBe(true);
  } else {
    await seedSquareConnected();
    expect((await syncCatalog(installedPlugin("square")!)).ok).toBe(true);
  }
  await db.update(storeItem).set({ shown: true, ships: "yes" }).where(eq(storeItem.source, where));
  await db.update(storeOption).set({ stock: where === "stripe" ? 20 : null });
  await seedShipping({ on: true, flatCents: 800, heavyCents: 0 });
  return (await db.select().from(storeOption).where(eq(storeOption.sourceId, where === "stripe" ? "price_Tee" : "VARYM")))[0]!.id;
}
/** What the service was asked to charge, as it holds it: null for an order it was never told of. */
function charged(where: Where, ref: string | null): number | null {
  if (where === "stripe") return ref ? stripe.sessions.get(ref)!.amount_total : null;
  if (where === "square") return ref ? (square.orders.get(ref)! as unknown as { total_money: { amount: number } }).total_money.amount : null;
  return where === "quickbooks" && books.invoices[0] ? Math.round(Number(books.invoices[0].TotalAmt) * 100) : null;
}
const asked = () => [books.apiCalls().filter((c) => c.method === "POST").length, stripe.sessions.size, square.orders.size];

beforeEach(async () => {
  await resetDb();
  signedOut();
  books.reset(); stripe.reset(); square.reset();
  a = await seedSignedInParent(RIVERA);
  await connectCompany(books);
  admin = await seedStaff({ email: "admin@club.example", name: "Admin", admin: true });
});

const CODES = { "no code": null, "$5.00 off": { words: "BAND5" }, "15% off": { words: "BAND15", percent: 15 }, "more off than the shirts cost": { words: "BAND99", amountCents: 9900 }, "everything free": { words: "FREE", percent: 100 } } as const;
/** Cents off three shirts, $54.00: a code never takes off the shipping, nor more than the shirts. */
const OFF: Record<keyof typeof CODES, number> = { "no code": 0, "$5.00 off": 500, "15% off": 810, "more off than the shirts cost": 5400, "everything free": 5400 };
const PLACES: Where[] = ["portal", "quickbooks", "stripe", "square"];
const EVERY = PLACES.flatMap((where) => (Object.keys(CODES) as (keyof typeof CODES)[]).flatMap((code) => (where === "portal" ? [false] : [false, true]).map((ship) => ({ where, code, how: ship ? "shipped for $8.00" : "to pick up", ship }))));

it.each(EVERY)("in $where, three shirts with $code, $how, cost what they do anywhere, and that is what is asked for", async ({ where, code, ship }) => {
  const optionId = await storeIn(where), who = { familyId: a.identity.familyId, parentId: a.identity.parentId, email: a.identity.email, ip: null };
  await seedBagLine({ familyId: who.familyId, optionId, quantity: 3, addedBy: who.parentId });
  if (CODES[code]) await seedBagCode({ familyId: who.familyId, codeId: await seedStoreCode(CODES[code]), addedBy: who.parentId });
  const { bag } = (await bagToPay(who.familyId, await storeWhere()))!;
  const total = 5400 - OFF[code] + (ship ? 800 : 0), before = asked();
  expect(bag).toMatchObject({ pieces: 3, totalCents: 5400 - OFF[code] });
  const r = await checkoutBag(who, ship ? bag.stampToShip(800) : bag.stamp, ship ? TO : null);
  expect(r).toMatchObject({ ok: true });
  const o = await order();
  expect(o).toMatchObject({ totalCents: total, discountCents: OFF[code] || null, shipCents: ship ? 800 : null, state: total === 0 ? "paid" : where === "portal" ? "table" : "waiting" });
  if (total === 0 || where === "portal") expect(asked()).toEqual(before);
  else expect(charged(where, o.providerRef)).toBe(total);
});

describe.each(["stripe", "square"] as const)("a store in %s with QuickBooks on", (where) => {
  /** Buys two shirts in the public shop, signed in to nothing. */
  async function buy(optionId: string) {
    await openPublicShop();
    await db.update(storeItem).set({ publicShop: true });
    signedOut();
    const picks = [{ optionId, quantity: 2 }], priced = await priceShopBag(picks);
    if (!priced.open) throw new Error("the shop is closed");
    expect((await checkoutShop({ picks, seenStamp: priced.stamp, buyer: { name: "Dana Buyer", email: "dana@example.org", pickupName: null }, pressId: crypto.randomUUID(), ip: null })).ok).toBe(true);
    return order();
  }
  const pay = (ref: string) => (where === "stripe" ? stripe.pay(ref) : square.pay(ref, square.dueOn(ref)));

  it("sells to a buyer with no sign-in there alone: QuickBooks is asked nothing, and no invoice, write or family figure is made", async () => {
    const optionId = await storeIn(where, ["quickbooks"]), money = await db.select().from(familyMoney);
    const o = await buy(optionId);
    expect(o).toMatchObject({ familyId: null, payPlugin: where, state: "waiting", totalCents: 3600 });
    expect(charged(where, o.providerRef)).toBe(3600);
    pay(o.providerRef!);
    await readBackOrders();
    expect(await order()).toMatchObject({ state: "paid", takenCents: 3600 });
    expect(books.apiCalls()).toEqual([]);
    expect([await db.select().from(qboStoreInvoice), await db.select().from(writeQueue)]).toEqual([[], []]);
    expect(await db.select().from(familyMoney)).toEqual(money);
  });

  it("is closed to the public by moving into QuickBooks, which waits for the buyer's order and then sells to families alone", async () => {
    const o = await buy(await storeIn(where, ["quickbooks"]));
    const w = await setStoreWhere("quickbooks", op());
    expect(w).toEqual({ ok: false, errors: ["1 order is waiting for payment. The store can move once it is paid or closed."] });
    expect(await openShop()).not.toBeNull();
    pay(o.providerRef!);
    await readBackOrders();
    expect(await setStoreWhere("quickbooks", op())).toEqual({ ok: true, message: "The club's store is in QuickBooks Online. Shipping is off. The public shop is closed." });
    expect((await pluginsOn()).map((p) => p.key)).toEqual(["quickbooks"]);
    // Nor does a setting left open sell anything from the books.
    await openPublicShop();
    expect(await openShop()).toBeNull();
    expect(await priceShopBag([{ optionId: (await db.select().from(storeOption))[0]!.id, quantity: 1 }])).toMatchObject({ open: false });
  });

  it("its buyer's waiting order doesn't hold QuickBooks, which goes off with the order still paid there", async () => {
    const o = await buy(await storeIn(where, ["quickbooks"]));
    if (where === "stripe") { asStaff(admin); expect(await disconnectStripeAction()).toMatchObject({ ok: false }); }
    expect(await turnOffAccounting("quickbooks", { payments: "byHand", acknowledged: false, drawnFor: "own_app" }, { actor: op().actor, ip: null })).toMatchObject({ ok: true });
    expect((await pluginsOn()).map((p) => p.key)).toEqual([where]);
    pay(o.providerRef!);
    await readBackOrders();
    expect(await order()).toMatchObject({ state: "paid", takenCents: 3600 });
  });
});

it("a coded order to ship, waiting on its QuickBooks invoice, holds both QuickBooks and the store until it is paid", async () => {
  const optionId = await storeIn("quickbooks"), who = { familyId: a.identity.familyId, parentId: a.identity.parentId, email: a.identity.email, ip: null };
  await seedBagLine({ familyId: who.familyId, optionId, quantity: 2, addedBy: who.parentId });
  await seedBagCode({ familyId: who.familyId, codeId: await seedStoreCode({ words: "BAND5" }), addedBy: who.parentId });
  const { bag } = (await bagToPay(who.familyId, await storeWhere()))!;
  expect((await checkoutBag(who, bag.stampToShip(800), TO)).ok).toBe(true);
  const off = () => turnOffAccounting("quickbooks", { payments: "byHand", acknowledged: false, drawnFor: "own_app" }, { actor: op().actor, ip: null });
  expect(await off()).toMatchObject({ ok: false, errors: [expect.stringContaining("1 store order is waiting to be paid through QuickBooks.")] });
  expect(await setStoreWhere("stripe", op())).toMatchObject({ ok: false });
  expect((await pluginsOn()).map((p) => p.key)).toEqual(["quickbooks"]);
  books.invoices[0]!.Balance = 0;
  await readBackOrders();
  expect(await order()).toMatchObject({ state: "paid", takenCents: 3900 });
  expect(await setStoreWhere("stripe", op())).toMatchObject({ ok: true });
  expect(await off()).toMatchObject({ ok: true });
  expect(await db.select().from(storeBagLine)).toEqual([]);
});
