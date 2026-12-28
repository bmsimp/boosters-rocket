import { describe, it, expect, beforeEach, vi } from "vitest";
import { isValidElement, type ReactNode } from "react";
import { asc, eq } from "drizzle-orm";

// A store plugin for tests (tests/helpers/store.ts), handed to the core from outside, as in store.test.ts: here it can
// charge for shipping (`ships`), as Stripe and Square can (their own proof is in store-stripe.test.ts and square.test.ts).
const held = vi.hoisted(() => ({ store: null as null | import("../helpers/store").TestStore, on: false }));
vi.mock("@/plugins/index", async (original) => {
  const real = await original<typeof import("@/plugins/index")>();
  return {
    ...real,
    storeProvider: async () => (held.on && held.store ? held.store.plugin : null),
    installedPlugin: (key: string) => (held.store && key === held.store.plugin.key ? held.store.plugin : real.installedPlugin(key)),
    get INSTALLED() { return held.store ? [...real.INSTALLED, held.store.plugin] : real.INSTALLED; },
  };
});

import { asParent, asStaff, pageOutcome, renderPage, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { AccessDenied } from "@/lib/guards";
import { auditLog, parent, role, roleAssignment, roleRule, setting, storeBagLine, storeBagCode, storeItem, storeOption, storeOrder, storeOrderAddress } from "@/lib/db/schema";
import { cleanUp, describeCleanup, SHIP_ADDRESS_DAYS } from "@/lib/jobs/cleanup";
import { INSTALLED } from "@/plugins/index";
import { checkoutBag, type Shopper } from "@/lib/store/bag";
import { myBag, myOrder, myOrderAddress, readyToPickUp } from "@/lib/store/my-store";
import { readBackOrders } from "@/lib/store/read-back";
import { applyOne } from "@/lib/store/apply";
import { saveShipping } from "@/lib/store/shipping-staff";
import { bagShipping, shippingSetting } from "@/lib/store/shipping";
import type { ShipAddress } from "@/lib/store/shipping-rules";
import { markPickedUp, ordersToHandOut, setStoreWhere, storeOrdersForStaff } from "@/lib/store/staff";
import { cancelIn } from "@/lib/store/table";
import { storeWhere } from "@/lib/store/where";
import { checkoutAction, shipStartAction } from "@/app/(parent)/store/actions";
import { changeShippingAction } from "@/app/staff/(app)/store/actions";
import { saveShippingAction } from "@/app/staff/(app)/settings/store/actions";
import BagPage from "@/app/(parent)/store/bag/page";
import StorePage from "@/app/(parent)/store/page";
import OrderPage from "@/app/(parent)/store/orders/[orderId]/page";
import StoreSettingsPage from "@/app/staff/(app)/settings/store/page";
import StoreItemsPage from "@/app/staff/(app)/store/items/page";
import StoreOrdersPage from "@/app/staff/(app)/store/orders/page";
import { GET as downloadRoute } from "@/app/staff/(app)/store/orders/download/route";
import { accountingOff, resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { makeTestStore, seedBagCode, seedBagLine, seedShipping, seedStoreCode, seedStoreItem, seedStoreOrder, seedStoreWhere } from "../helpers/store";

/**
 * Shipping store orders, slice H1 (docs/superpowers/specs/2026-12-22-store-shipping-design.md): the club's choice and
 * its amounts, which items can go, the family's choice and address at checkout, who sees an address, and when it goes.
 */
const TO: ShipAddress = { name: "Ana Rivera", line1: "12 Example Street", line2: "", city: "Springfield", state: "IL", zip: "62701" };
const who = (p: SeededParent): Shopper => ({ familyId: p.identity.familyId, parentId: p.identity.parentId, email: p.identity.email, ip: null });
const bagNow = async (p: SeededParent) => myBag(p.identity.familyId, await storeWhere());
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const addresses = () => db.select().from(storeOrderAddress);
const add = (p: SeededParent, optionId: string, quantity: number) => seedBagLine({ familyId: p.identity.familyId, optionId, quantity, addedBy: p.identity.parentId });
const op = (id: string) => ({ actor: { door: "staff" as const, id, label: "admin" }, ip: null, permission: "Settings.Store.ReadWrite" });

async function staffWith(email: string, ...patterns: string[]) {
  const s = await seedStaff({ email, name: email.split("@")[0] });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}
const item = (name: string, priceCents: number, ships: "no" | "yes" | "heavy") =>
  seedStoreItem({ name, source: "teststore", ships, options: [{ name: "One size", priceCents, stock: 50 }] });

let a: SeededParent, b: SeededParent;
let sticker: string, hoodie: string, cushion: string;

beforeEach(async () => {
  await resetDb();
  signedOut();
  held.store = makeTestStore();
  held.store.ships = true;
  held.on = true;
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  await seedStoreWhere("teststore");
  await seedShipping({ on: true, flatCents: 800, heavyCents: 300 });
  sticker = (await item("Window sticker", 400, "yes")).optionIds[0]!;
  hoodie = (await item("Band hoodie", 3800, "heavy")).optionIds[0]!;
  cushion = (await item("Seat cushion", 1200, "no")).optionIds[0]!;
});

describe("shipping a bag", () => {
  it.each([["light", [["sticker", 3]], 800, 1200], ["heavy", [["hoodie", 2]], 1400, 7600], ["mixed", [["sticker", 1], ["hoodie", 2]], 1400, 8000]] as const)(
    "charges the right amount for a %s bag, in the order's total and to the plugin", async (_name, pieces, ship, items) => {
      for (const [k, n] of pieces) await add(a, k === "sticker" ? sticker : hoodie, n);
      const r = await checkoutBag(who(a), (await bagNow(a)).stampToShip(ship), TO);
      expect(r.ok).toBe(true);
      const [order] = await db.select().from(storeOrder);
      expect(order).toMatchObject({ state: "waiting", shipCents: ship, totalCents: items + ship, sentAt: null });
      expect(held.store!.begun).toHaveLength(1);
      expect(held.store!.begun[0]).toMatchObject({ shipCents: ship, totalCents: items + ship });
      expect(await addresses()).toMatchObject([{ orderId: order!.id, name: "Ana Rivera", line1: "12 Example Street", line2: null, city: "Springfield", state: "IL", zip: "62701" }]);
    });

  it("keeps the address with the order alone: not in the audit log, the family's details, nor what the plugin is told", async () => {
    await add(a, sticker, 1);
    const before = await db.select().from(parent).where(eq(parent.id, a.identity.parentId));
    await checkoutBag(who(a), (await bagNow(a)).stampToShip(800), TO);
    expect((await audits("store.order.placed"))[0]!.after).toMatchObject({ shipCents: 800, totalCents: 1200 });
    const elsewhere = JSON.stringify([await db.select().from(auditLog), held.store!.begun, await db.select().from(storeOrder)]);
    for (const part of [TO.line1, TO.city, TO.zip]) expect(elsewhere).not.toContain(part);
    expect(await db.select().from(parent).where(eq(parent.id, a.identity.parentId))).toEqual(before);
  });

  it("still picks up as before: no shipping, no address", async () => {
    await add(a, hoodie, 1);
    expect((await checkoutBag(who(a), (await bagNow(a)).stamp)).ok).toBe(true);
    expect((await db.select().from(storeOrder))[0]).toMatchObject({ shipCents: null, totalCents: 3800 });
    expect(held.store!.begun[0]!.shipCents).toBeNull();
    expect(await addresses()).toEqual([]);
  });

  it("refuses an amount or a choice the family wasn't shown, naming the new total", async () => {
    await add(a, hoodie, 2);
    const seen = await bagNow(a);
    // Shipping asked for with pickup's stamp, and the other way round: neither goes.
    expect((await checkoutBag(who(a), seen.stamp, TO)).ok).toBe(false);
    expect((await checkoutBag(who(a), seen.stampToShip(1400))).ok).toBe(false);
    await seedShipping({ on: true, flatCents: 900, heavyCents: 300 });
    expect(await checkoutBag(who(a), seen.stampToShip(1400), TO)).toEqual({ ok: false, errors: ["Your bag changed since you opened it. The total is now $91.00. Check it, then check out again."] });
    await db.update(storeItem).set({ ships: "yes" }).where(eq(storeItem.name, "Band hoodie"));
    expect((await checkoutBag(who(a), seen.stampToShip(1500), TO)).ok).toBe(false);
    expect(await db.select().from(storeOrder)).toEqual([]);
    expect(await addresses()).toEqual([]);
  });

  it("refuses to ship an item that can only be picked up, or when the club doesn't ship", async () => {
    await add(a, sticker, 1);
    await add(a, cushion, 1);
    expect(await checkoutBag(who(a), (await bagNow(a)).stampToShip(800), TO)).toEqual({ ok: false, errors: ["Seat cushion can only be picked up. To ship the rest, order it on its own."] });
    await db.delete(storeBagLine).where(eq(storeBagLine.optionId, cushion));
    const no = { ok: false, errors: ["This order can't be shipped now. You can still pick it up."] };
    await seedShipping({ on: false, flatCents: 800, heavyCents: 300 });
    expect(await checkoutBag(who(a), (await bagNow(a)).stampToShip(800), TO)).toEqual(no);
    await seedShipping({ on: true, flatCents: 800, heavyCents: 300 });
    held.store!.ships = false;
    expect(await checkoutBag(who(a), (await bagNow(a)).stampToShip(800), TO)).toEqual(no);
    expect(await db.select().from(storeOrder)).toEqual([]);
  });

  it("never ships an order paid at the booster table", async () => {
    held.on = false;
    await seedStoreWhere("portal");
    const mug = await seedStoreItem({ name: "Mug", ships: "yes", options: [{ name: "One size", priceCents: 900 }] });
    await add(a, mug.optionIds[0]!, 1);
    expect(await checkoutBag(who(a), (await bagNow(a)).stampToShip(800), TO)).toEqual({ ok: false, errors: ["This order can't be shipped now. You can still pick it up."] });
  });

  it("checks the address again on the server, and takes only what the page sends", async () => {
    await add(a, sticker, 1);
    asParent(a.identity);
    const stamp = (await bagNow(a)).stampToShip(800);
    expect(await checkoutAction(stamp, { ...TO, zip: "627", state: "ON" })).toEqual({ ok: false, errors: ["Choose the state.", "A ZIP code has 5 digits."] });
    const refused = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
    for (const bad of ["12 Example Street", [TO], { ...TO, familyId: String(b.identity.familyId) }, { name: "Ana" }, { ...TO, city: 7 }, { ...TO, name: "x".repeat(401) }, false]) {
      expect(await checkoutAction(stamp, bad)).toEqual(refused);
    }
    expect(await db.select().from(storeOrder)).toEqual([]);
    expect((await checkoutAction(stamp, { ...TO, name: "Ana\u202E\nRivera" })).ok).toBe(true);
    expect((await addresses())[0]!.name).toBe("Ana Rivera");
  });
});

describe("who sees an address", () => {
  const shipped = (p: SeededParent, address: ShipAddress) => seedStoreOrder({ familyId: p.identity.familyId, placedBy: p.identity.parentId, source: "teststore", payPlugin: "teststore", providerRef: `r-${address.line1}`,
    ship: { cents: 800, address }, lines: [{ optionId: sticker, itemName: "Window sticker", optionName: "One size", quantity: 1, priceCents: 400, forName: "The family" }] });

  it("the family that placed the order, never another, by any id", async () => {
    const mine = await shipped(a, TO), theirs = await shipped(b, { ...TO, name: "Kim Lee", line1: "9 Other Road" });
    expect(await myOrderAddress(a.identity.familyId, mine)).toEqual(TO);
    expect(await myOrderAddress(a.identity.familyId, theirs)).toBeNull();
    asParent(a.identity);
    const page = await pageOutcome(OrderPage, { params: { orderId: mine } });
    if (!("html" in page)) return expect.fail("the family's own order must render");
    for (const words of ["Shipping to", "12 Example Street", "Springfield, IL 62701", "$8.00", "$12.00", "To be sent", "email you when it"]) expect(page.html).toContain(words);
    for (const words of ["Pick it up", "Ready to pick up", "9 Other Road"]) expect(page.html).not.toContain(words);
    expect("html" in (await pageOutcome(OrderPage, { params: { orderId: theirs } }))).toBe(false);
  });

  it("an order to ship is never one to pick up", async () => {
    const id = await shipped(a, TO);
    const staff = await seedStaff({ email: "table@club.org" });
    expect(await readyToPickUp(a.identity.familyId)).toBe(0);
    expect(await ordersToHandOut()).toBe(0);
    expect(await storeOrdersForStaff("ready")).toEqual([]);
    expect((await storeOrdersForStaff("all")).map((o) => o.ship)).toEqual([{ sent: false }]);
    expect((await markPickedUp(id, staff.id, op(staff.id))).ok).toBe(false);
    await expect(db.update(storeOrder).set({ pickedUpAt: new Date(), pickedUpBy: staff.id }).where(eq(storeOrder.id, id))).rejects.toThrow();
  });
});

describe("when an address goes", () => {
  it("at once when the order closes unpaid, whichever way, with its audit row and no address in it", async () => {
    await add(a, sticker, 1);
    held.store!.answer = { ok: false, words: "Test Store is down." };
    expect((await checkoutBag(who(a), (await bagNow(a)).stampToShip(800), TO)).ok).toBe(false);
    expect((await db.select().from(storeOrder)).map((o) => o.state)).toEqual(["cancelled"]);
    expect(await addresses()).toEqual([]);
    held.store!.answer = null;
    const r = await checkoutBag(who(a), (await bagNow(a)).stampToShip(800), TO);
    if (!r.ok) return expect.fail(r.errors.join(" "));
    expect(await addresses()).toHaveLength(1);
    held.store!.states.set(`ref-${r.orderId}`, { state: "expired", paidCents: null });
    await readBackOrders();
    expect((await myOrder(a.identity.familyId, r.orderId))!.state).toBe("expired");
    expect(await addresses()).toEqual([]);
    const rows = await audits("store.order.address_removed");
    expect(rows.map((x) => x.after)).toEqual([{ why: "closed_unpaid" }, { why: "closed_unpaid" }]);
    expect(rows[1]!.targetId).toBe(r.orderId);
  });

  it("at once when staff cancel the order", async () => {
    const staff = await seedStaff({ email: "table@club.org" });
    const id = await seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, source: "teststore", payPlugin: "teststore", providerRef: "stuck", state: "waiting", ship: { cents: 800, address: TO },
      lines: [{ optionId: sticker, itemName: "Window sticker", optionName: "One size", quantity: 1, priceCents: 400, forName: "The family" }] });
    const [o] = await db.select().from(storeOrder).where(eq(storeOrder.id, id));
    expect((await db.transaction((tx) => cancelIn(tx, o!, staff.id, op(staff.id)))).ok).toBe(true);
    expect(await addresses()).toEqual([]);
    expect((await audits("store.order.address_removed")).map((x) => [x.targetId, x.after])).toEqual([[id, { why: "closed_unpaid" }]]);
  });

  it("stays when it is paid, short of its shipping or in full", async () => {
    await add(a, sticker, 1);
    const r = await checkoutBag(who(a), (await bagNow(a)).stampToShip(800), TO);
    if (!r.ok) return expect.fail(r.errors.join(" "));
    // Paid for the items and not the shipping: never marked paid.
    held.store!.states.set(`ref-${r.orderId}`, { state: "paid", paidCents: 400 });
    await readBackOrders();
    expect((await myOrder(a.identity.familyId, r.orderId))!.state).toBe("waiting");
    held.store!.states.set(`ref-${r.orderId}`, { state: "paid", paidCents: 1200 });
    await readBackOrders();
    expect((await myOrder(a.identity.familyId, r.orderId))!.state).toBe("paid");
    expect(await addresses()).toHaveLength(1);
  });

  it("90 days after the order was sent or refunded, and not a moment before; one not sent stays", async () => {
    const now = new Date("2027-06-01T12:00:00Z"), DAY = 86_400_000;
    const staff = await seedStaff({ email: "post@club.org" });
    const make = async (ref: string, set: Partial<typeof storeOrder.$inferInsert>) => {
      const id = await seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, source: "teststore", payPlugin: "teststore", providerRef: ref, ship: { cents: 800, address: TO },
        lines: [{ optionId: sticker, itemName: "Window sticker", optionName: "One size", quantity: 1, priceCents: 400, forName: "The family" }] });
      await db.update(storeOrder).set(set).where(eq(storeOrder.id, id));
      return id;
    };
    const due = new Date(now.getTime() - SHIP_ADDRESS_DAYS * DAY), late = new Date(due.getTime() - 1000);
    const sent = await make("sent", { sentAt: late, sentBy: staff.id });
    const refunded = await make("refunded", { state: "refunded", closedAt: late });
    const kept = [await make("edge", { sentAt: due, sentBy: staff.id }), await make("refund-edge", { state: "refunded", closedAt: due }), await make("not-sent", { createdAt: new Date(now.getTime() - 400 * DAY) })];
    const counts = await db.transaction((tx) => cleanUp(tx, now));
    expect(counts.shipAddresses).toBe(2);
    expect(describeCleanup({ ...counts, rateLimitEvents: 0 })).toContain("2 shipped store orders' addresses");
    expect((await addresses()).map((x) => x.orderId).sort()).toEqual([...kept].sort());
    const rows = await audits("store.order.address_removed");
    expect(rows.map((x) => x.targetId).sort()).toEqual([sent, refunded].sort());
    expect(rows[0]!.after).toEqual({ why: "past_its_time" });
    expect(await myOrder(a.identity.familyId, sent)).toMatchObject({ ship: { sent: true }, shipCents: 800 });
  });
});

describe("the pages", () => {
  it("offer the choice, starting from the guardian's own address, only when the whole bag can go", async () => {
    await db.update(parent).set({ addressLine1: "5 Held Lane", addressCity: "Springfield", addressRegion: "IL", addressPostalCode: "62701" }).where(eq(parent.id, a.identity.parentId));
    await add(a, hoodie, 2);
    asParent(a.identity);
    const offered = await pageOutcome(BagPage);
    if (!("html" in offered)) return expect.fail("the bag must render");
    for (const words of ["How do you want it?", "Pick it up", "Free, at the booster table", "Ship it", "$14.00", "Pay $76.00 on Test Store"]) expect(offered.html).toContain(words);
    // The address isn't sent until Ship it is chosen, and then only the signed-in guardian's own.
    expect(offered.html).not.toContain("5 Held Lane");
    expect(await shipStartAction()).toMatchObject({ line1: "5 Held Lane", city: "Springfield", state: "IL", zip: "62701" });
    asParent(b.identity);
    expect(JSON.stringify(await shipStartAction())).not.toContain("5 Held Lane");
    asParent(a.identity);
    await add(a, cushion, 1);
    const mixed = await pageOutcome(BagPage);
    if (!("html" in mixed)) return expect.fail("the bag must render");
    expect(mixed.html).toContain("Seat cushion can only be picked up. To ship the rest, order it on its own.");
    expect(mixed.html).not.toContain("How do you want it?");
  });

  it("say nothing of shipping to a club that doesn't ship", async () => {
    await seedShipping({ on: false, flatCents: 800, heavyCents: 300 });
    await add(a, hoodie, 1);
    await add(a, cushion, 1);
    asParent(a.identity);
    for (const page of [BagPage, StorePage]) {
      const o = await pageOutcome(page);
      if (!("html" in o)) return expect.fail("the page must render");
      expect(o.html).not.toMatch(/ship/i);
    }
    asStaff(await staffWith("items@club.org", "Store.Items.ReadWrite"));
    const o = await pageOutcome(StoreItemsPage, { searchParams: {} });
    if (!("html" in o)) return expect.fail("the page must render");
    expect(o.html).not.toContain("Pickup only");
  });
});

describe("staff", () => {
  it("move the store, and shipping is off until it is turned on again there", async () => {
    const admin = await seedStaff({ email: "admin@club.org", admin: true });
    expect(await setStoreWhere("none", op(admin.id))).toEqual({ ok: true, message: "The store is off. Families don't see it. Shipping is off." });
    expect(await shippingSetting()).toEqual({ on: false, flatCents: 800, heavyCents: 300 });
    expect((await audits("store.shipping.changed")).map((x) => (x.after as { on: boolean }).on)).toEqual([false]);
  });

  it("change which items can ship, many at once, with the items permission alone", async () => {
    const rows = await db.select().from(storeItem).orderBy(asc(storeItem.name));
    const ids = rows.map((r) => r.id);
    asStaff(await staffWith("orders@club.org", "Store.Orders.ReadWrite"));
    await expect(changeShippingAction(ids, { ships: "yes" })).rejects.toBeInstanceOf(AccessDenied);
    asStaff(await staffWith("items@club.org", "Store.Items.ReadWrite"));
    const refused = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
    expect(await changeShippingAction(ids, { ships: "" })).toEqual({ ok: false, errors: ["Choose Pickup only, Can ship or Heavy."] });
    expect(await changeShippingAction(ids, { ships: "free" })).toEqual(refused);
    expect(await changeShippingAction(ids, { ships: "yes", more: 1 })).toEqual(refused);
    expect(await changeShippingAction(["x"], { ships: "yes" })).toEqual(refused);
    const r = await changeShippingAction(ids, { ships: "heavy" });
    if (!r.ok) return expect.fail(r.errors.join(" "));
    // The hoodie was heavy already.
    expect(r.rows.map((x) => x.outcome)).toEqual(["skipped", "done", "done"]);
    expect((await db.select().from(storeItem)).map((i) => i.ships)).toEqual(["heavy", "heavy", "heavy"]);
    expect((await audits("store.item.shipping_changed")).map((x) => [x.before, x.after])).toEqual(expect.arrayContaining([[{ ships: "no" }, { ships: "heavy" }], [{ ships: "yes" }, { ships: "heavy" }]]));
    const page = await pageOutcome(StoreItemsPage, { searchParams: {} });
    if (!("html" in page)) return expect.fail("the page must render");
    expect(page.html).toContain("Heavy");
  });

  it("an Admin alone sets the amounts, each from $0.00 to $100.00, audited", async () => {
    await db.delete(setting).where(eq(setting.key, "store.shipping"));
    asStaff(await staffWith("treasurer@club.org", "Store.Items.ReadWrite", "Store.Orders.ReadWrite"));
    await expect(saveShippingAction(true, "8.00", "3.00")).rejects.toBeInstanceOf(AccessDenied);
    const admin = await seedStaff({ email: "admin@club.org", admin: true });
    asStaff(admin);
    for (const [flat, heavy] of [["", "3"], ["100.01", "3"], ["-1", "3"], ["8", "3.005"], ["8", "abc"]] as const) expect((await saveShippingAction(true, flat, heavy)).ok).toBe(false);
    expect(await saveShippingAction(true, "8", "abc")).toMatchObject({ field: "heavy" });
    expect(await saveShippingAction("yes", "8", "3")).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect(await shippingSetting()).toEqual({ on: false, flatCents: 0, heavyCents: 0 });
    expect(await saveShippingAction(true, "$8", "0.00")).toEqual({ ok: true, message: "Shipping is on. Next, choose which items can ship." });
    expect(await shippingSetting()).toEqual({ on: true, flatCents: 800, heavyCents: 0 });
    expect(await saveShippingAction(true, "100.00", "100")).toMatchObject({ ok: true });
    expect((await audits("store.shipping.changed")).map((x) => [x.before, x.after])[0]).toEqual([{ on: false, flatCents: 0, heavyCents: 0 }, { on: true, flatCents: 800, heavyCents: 0 }]);
    const page = await pageOutcome(StoreSettingsPage);
    if (!("html" in page)) return expect.fail("the page must render");
    expect(page.html).toContain("Flat amount an order");
  });

  it("can't turn it on, nor see its settings, with a store that can't charge for it, nor with the booster table; the three installed can", async () => {
    expect(INSTALLED.filter((p) => p.key !== "teststore" && p.slots["store.checkout"]?.ships).map((p) => p.key).sort()).toEqual(["quickbooks", "square", "stripe"]);
    await seedShipping({ on: false, flatCents: 0, heavyCents: 0 });
    held.store!.ships = false;
    const admin = await seedStaff({ email: "admin@club.org", admin: true });
    expect(await saveShipping({ on: true, flat: "8", heavy: "3" }, op(admin.id))).toEqual({ ok: false, errors: ["The club's store can't ship orders now. Reload the page."] });
    asStaff(admin);
    const page = await pageOutcome(StoreSettingsPage);
    if (!("html" in page)) return expect.fail("the page must render");
    expect(page.html).not.toContain("Flat amount an order");
    held.on = false;
    await accountingOff();
    await seedStoreWhere("portal");
    expect((await saveShipping({ on: true, flat: "8", heavy: "3" }, op(admin.id))).ok).toBe(false);
    const table = await pageOutcome(StoreSettingsPage);
    if (!("html" in table)) return expect.fail("the page must render");
    expect(table.html).not.toContain("Flat amount an order");
    expect((await db.select().from(storeOption)).length).toBeGreaterThan(0);
  });
});

/** The words and amounts the Bag page hands its form for the choice to ship, which it draws only once Ship it is chosen. */
type BagProps = { totalLabel: string; button: string; line: string; code: unknown; takesCode: boolean; shipping: { kind: string; cents: number; totalLabel: string; button: string; line: string } | null };
function bagProps(node: ReactNode): BagProps | null {
  if (Array.isArray(node)) return node.map(bagProps).find(Boolean) ?? null;
  if (!isValidElement<Record<string, unknown>>(node)) return null;
  return "takesCode" in node.props ? (node.props as unknown as BagProps) : bagProps(node.props.children as ReactNode);
}
const propsNow = async () => bagProps(await BagPage())!;

describe("shipping beside sales tax", () => {
  it("is in the total before tax on the bag, and the button names no amount while tax may be added", async () => {
    await add(a, hoodie, 2);
    asParent(a.identity);
    expect((await propsNow()).shipping).toMatchObject({ cents: 1400, totalLabel: "Total", button: "Pay $90.00 on Test Store" });
    held.store!.taxes = true;
    const taxed = await propsNow();
    expect(taxed.shipping).toMatchObject({ cents: 1400, totalLabel: "Total before tax", button: "Pay on Test Store" });
    expect(taxed.shipping!.line).toBe(taxed.line);
  });

  it("is never offered or checked out with a store that can't charge for it: the booster table, and QuickBooks with no product to bill it as; Stripe and Square can", async () => {
    await add(a, sticker, 1);
    asParent(a.identity);
    held.store!.ships = false;
    expect((await propsNow()).shipping).toBeNull();
    held.on = false;
    // The real plugins, as installed. QuickBooks can (slice H4), but not with no product chosen to bill it as
    // (tests/integration/store-quickbooks-shipping.test.ts).
    const offered: Record<string, string> = {};
    const line = [{ itemName: "Window sticker", ships: "yes" as const, quantity: 1 }];
    for (const p of INSTALLED.filter((x) => x.key !== "teststore" && x.slots["store.checkout"])) {
      offered[p.key] = (await bagShipping(line, { kind: p.kind === "accounting" ? "accounting" : "provider", plugin: p })).kind;
    }
    expect(offered).toEqual({ quickbooks: "none", square: "offered", stripe: "offered" });
    expect(await bagShipping(line, { kind: "table" })).toEqual({ kind: "none" });
  });
});

describe("shipping beside a discount code", () => {
  it("can't be on one order today: a code kept from the booster table takes nothing off an order to ship", async () => {
    await accountingOff();
    const code = await seedStoreCode({ words: "HOODIE5" });
    await add(a, hoodie, 2);
    await seedBagCode({ familyId: a.identity.familyId, codeId: code, addedBy: a.identity.parentId });
    asParent(a.identity);
    expect(await propsNow()).toMatchObject({ code: null, takesCode: false, shipping: { kind: "offered", cents: 1400 } });
    expect((await checkoutBag(who(a), (await bagNow(a)).stampToShip(1400), TO)).ok).toBe(true);
    expect((await db.select().from(storeOrder))[0]).toMatchObject({ totalCents: 9000, shipCents: 1400, codeId: null, discountCents: null });
  });

  it("nor at the booster table, where the code works and nothing ships", async () => {
    await accountingOff();
    held.on = false;
    await seedStoreWhere("portal");
    const mug = await seedStoreItem({ name: "Mug", ships: "yes", options: [{ name: "One size", priceCents: 900 }] });
    await add(a, mug.optionIds[0]!, 1);
    await seedBagCode({ familyId: a.identity.familyId, codeId: await seedStoreCode({ words: "ALLOFIT", percent: 100 }), addedBy: a.identity.parentId });
    asParent(a.identity);
    expect(await propsNow()).toMatchObject({ button: "Place your order", shipping: null });
    expect(await checkoutBag(who(a), (await bagNow(a)).stampToShip(0), TO)).toEqual({ ok: false, errors: ["This order can't be shipped now. You can still pick it up."] });
    expect(await db.select().from(storeOrder)).toEqual([]);
    expect(await db.select().from(storeBagCode)).toHaveLength(1);
  });
});

/**
 * An order with a code, shipping and sales tax (tests/integration/store-codes-shipping-tax.test.ts has the checkouts that
 * make one). These are written straight to the table, so what reads one is right whatever the service was: a
 * checkout can make it: two hoodies ($76.00), less HOODIE5's $5.00, with $5.00 shipping, $76.00 in all.
 */
describe("an order with a discount code, shipping and sales tax", () => {
  const now = new Date();
  const waiting = async (codeCents = 500) => seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, state: "waiting", source: "teststore", payPlugin: "teststore", providerRef: "ALL3",
    ...(codeCents ? { code: { id: await seedStoreCode({ words: "HOODIE5" }), words: "HOODIE5", cents: codeCents } } : {}), ship: { cents: 500, address: TO },
    lines: [{ optionId: hoodie, itemName: "Band hoodie", optionName: "One size", quantity: 2, priceCents: 3800, forName: "Test" }] });
  const orderNow = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
  const familyPage = async (id: string) => { asParent(a.identity); return renderPage(OrderPage, { params: { orderId: id } }); };
  const inOrder = (page: string, words: string[]) => {
    // Each looked for after the one before it, so an amount that shows twice is found where it belongs.
    let from = 0;
    for (const w of words) {
      const at = page.indexOf(w, from);
      expect(at, w).toBeGreaterThanOrEqual(0);
      from = at + w.length;
    }
  };

  it("shows the code, the shipping, the tax and what was taken, in that order, to the family; and staff read what was taken", async () => {
    const id = await waiting();
    expect((await orderNow(id)).totalCents).toBe(7600);
    expect(await applyOne(id, { state: "paid", paidCents: 8166, taxCents: 566 }, now)).toBe(true);
    inOrder(await familyPage(id), ["We&#x27;ll email you when it&#x27;s sent", "$76.00", "HOODIE5", "−$5.00", ">Shipping<", "$5.00", "Sales tax", "$5.66", "Total paid", "$81.66", "Shipping to"]);
    asStaff(await staffWith("orders@club.org", "Store.Orders.Read"));
    inOrder(await renderPage(StoreOrdersPage, { searchParams: { show: "all" } }), ["$81.66", "HOODIE5, −", "$5.66", "To be sent"]);
    const csv = await (await downloadRoute(new Request("http://localhost/staff/store/orders/download?show=all"))).text();
    expect(csv.trim().split(/\r?\n/)[1]!.replace(/"/g, "").split(",").slice(-8, -2)).toEqual(["HOODIE5", "$5.00", "$5.66", "$81.66", "$5.00", ""]);
    expect(csv).not.toContain(TO.line1);
  });

  it.each([["added to a total with the shipping in it", 8666, true], ["already in the prices", 8100, false]] as const)("reads tax as %s", async (_name, taken, added) => {
    const id = await waiting(0);
    expect((await orderNow(id)).totalCents).toBe(8100);
    expect(await applyOne(id, { state: "paid", paidCents: taken, taxCents: 566 }, now)).toBe(true);
    expect((await myOrder(a.identity.familyId, id))!.tax).toEqual({ takenCents: taken, taxCents: 566, added });
  });

  it("a cent short of its total with the shipping: never paid", async () => {
    const id = await waiting(0);
    expect(await applyOne(id, { state: "paid", paidCents: 8099, taxCents: 566 }, now)).toBe(false);
    expect(await orderNow(id)).toMatchObject({ state: "waiting", takenCents: null, paidAt: null });
    expect((await audits("store.order.paid_short"))[0]!.after).toMatchObject({ paidCents: 8099, totalCents: 8100 });
  });

  it("still owes its shipping when a code made its items free, and isn't paid until that is", async () => {
    const id = await waiting(7600);
    expect(await orderNow(id)).toMatchObject({ state: "waiting", totalCents: 500 });
    expect(await applyOne(id, { state: "paid", paidCents: 0 }, now)).toBe(false);
    expect((await orderNow(id)).state).toBe("waiting");
    expect(await applyOne(id, { state: "paid", paidCents: 500 }, now)).toBe(true);
    const page = await familyPage(id);
    expect(page).toContain("Total paid");
    expect(page).not.toContain("There was nothing to pay");
  });
});
