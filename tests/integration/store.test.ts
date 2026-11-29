import { describe, it, expect, beforeEach, vi } from "vitest";
import { and, asc, eq } from "drizzle-orm";

// A store plugin for tests (tests/helpers/store.ts), handed to the core from outside: while `on` names it, the core's
// storeProvider() answers it and installedPlugin() finds it, as an installed and turned-on store plugin would be.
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

import { asParent, asStaff, pageOutcome, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { AccessDenied } from "@/lib/guards";
import { auditLog, role, roleAssignment, roleRule, setting, storeBagLine, storeItem, storeOption, storeOrder, storeOrderLine, student } from "@/lib/db/schema";
import type { AppStudentId } from "@/lib/families/ids";
import { addToBag, checkoutBag, setBagQuantity, type Shopper } from "@/lib/store/bag";
import { myBag, myOrder, myOrders } from "@/lib/store/my-store";
import { readBackOrders } from "@/lib/store/read-back";
import { syncCatalog } from "@/lib/store/sync";
import { markPickedUp, setItemShown, setStoreWhere } from "@/lib/store/staff";
import { storeWhere } from "@/lib/store/where";
import { addToBagAction, checkOrderAction, checkoutAction, setBagQuantityAction } from "@/app/(parent)/store/actions";
import { markPickedUpAction, showItemsAction } from "@/app/staff/(app)/store/actions";
import StorePage from "@/app/(parent)/store/page";
import { POST as webhook } from "@/app/api/store/webhook/[key]/route";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { makeTestStore, seedBagLine, seedStoreItem, seedStoreOrder, seedStoreWhere } from "../helpers/store";

/**
 * The store core, slice C1 (docs/superpowers/specs/2026-11-29-store-plugin-design.md): a family's bag and its checkout
 * as one order, the hand-off to a store plugin and its way back, the webhook route that only names orders to read again,
 * the worker's read-back, the catalog's copy, and the staff presses. Every family-facing step takes the family from the
 * session, and a family's bag and orders are its own.
 */
const stampOf = async (p: SeededParent) => (await myBag(p.identity.familyId, await storeWhere())).stamp;
const who = (p: SeededParent): Shopper => ({ familyId: p.identity.familyId, parentId: p.identity.parentId, email: p.identity.email, ip: null });
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const optionOf = async (id: string) => (await db.select().from(storeOption).where(eq(storeOption.id, id)))[0]!;
const bagOf = (p: SeededParent) => db.select().from(storeBagLine).where(eq(storeBagLine.familyId, p.identity.familyId));
const firstStudent = async (p: SeededParent) => (await db.select({ id: student.id }).from(student).where(eq(student.familyId, p.identity.familyId)).orderBy(asc(student.name)))[0]!.id as AppStudentId;

async function staffWith(email: string, ...patterns: string[]) {
  const s = await seedStaff({ email, name: email.split("@")[0] });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}

let a: SeededParent, b: SeededParent;
let shirt: { itemId: string; optionIds: string[] };

beforeEach(async () => {
  await resetDb();
  signedOut();
  held.store = makeTestStore();
  held.on = false;
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  await seedStoreWhere("portal");
  shirt = await seedStoreItem({ name: "Band T-shirt", options: [{ name: "Youth M", priceCents: 1800, stock: 5 }, { name: "Adult L", priceCents: 2000, stock: null }] });
});

describe("a family's bag", () => {
  it("adds sizes for a student of the family, and adds to a line it already has", async () => {
    const maya = await firstStudent(a);
    expect(await addToBag(who(a), shirt.itemId, [{ optionId: shirt.optionIds[0]!, quantity: 2 }], String(maya))).toMatchObject({ ok: true, added: 2 });
    expect(await addToBag(who(a), shirt.itemId, [{ optionId: shirt.optionIds[0]!, quantity: 1 }, { optionId: shirt.optionIds[1]!, quantity: 1 }], String(maya))).toMatchObject({ ok: true, added: 2 });
    const bag = await myBag(a.identity.familyId, await storeWhere());
    expect(bag.lines.map((l) => [l.optionName, l.quantity])).toEqual([["Youth M", 3], ["Adult L", 1]]);
    expect(bag.totalCents).toBe(3 * 1800 + 2000);
    expect(await bagOf(b)).toEqual([]);
  });

  it("refuses another family's student as For, and more than is left", async () => {
    const theirs = await firstStudent(b);
    expect(await addToBag(who(a), shirt.itemId, [{ optionId: shirt.optionIds[0]!, quantity: 1 }], String(theirs))).toEqual({ ok: false, errors: ["Choose who it's for."] });
    expect(await addToBag(who(a), shirt.itemId, [{ optionId: shirt.optionIds[0]!, quantity: 6 }], "family")).toEqual({ ok: false, errors: ["Only 5 of Youth M are left."] });
    expect(await bagOf(a)).toEqual([]);
  });

  it("refuses a size of another item, a hidden item, and with no store", async () => {
    const cap = await seedStoreItem({ name: "Cap", options: [{ name: "One size", priceCents: 1000 }] });
    expect((await addToBag(who(a), shirt.itemId, [{ optionId: cap.optionIds[0]!, quantity: 1 }], "family")).ok).toBe(false);
    await db.update(storeItem).set({ shown: false }).where(eq(storeItem.id, cap.itemId));
    expect((await addToBag(who(a), cap.itemId, [{ optionId: cap.optionIds[0]!, quantity: 1 }], "family")).ok).toBe(false);
    await seedStoreWhere("none");
    expect(await addToBag(who(a), shirt.itemId, [{ optionId: shirt.optionIds[0]!, quantity: 1 }], "family")).toEqual({ ok: false, errors: ["The store isn't open right now."] });
    expect(await bagOf(a)).toEqual([]);
  });

  it("never lets family A change or take out family B's line, by its id or through the action", async () => {
    const line = await seedBagLine({ familyId: b.identity.familyId, optionId: shirt.optionIds[0]!, quantity: 2, addedBy: b.identity.parentId });
    expect(await setBagQuantity(who(a), line, 0)).toEqual({ ok: false, errors: ["That isn't in your bag any more."] });
    asParent(a.identity);
    expect(await setBagQuantityAction(line, 5)).toEqual({ ok: false, errors: ["That isn't in your bag any more."] });
    expect(await setBagQuantityAction(line, 0)).toEqual({ ok: false, errors: ["That isn't in your bag any more."] });
    expect((await bagOf(b)).map((l) => l.quantity)).toEqual([2]);
    // A's own line changes and goes.
    const mine = await seedBagLine({ familyId: a.identity.familyId, optionId: shirt.optionIds[1]!, quantity: 1, addedBy: a.identity.parentId });
    expect((await setBagQuantityAction(mine, 3)).ok).toBe(true);
    expect((await setBagQuantityAction(mine, 0)).ok).toBe(true);
    expect(await bagOf(a)).toEqual([]);
  });

  it("refuses what no page sends", async () => {
    asParent(a.identity);
    const refused = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
    expect(await addToBagAction("not-an-id", [{ optionId: shirt.optionIds[0], quantity: 1 }], "family")).toEqual(refused);
    expect(await addToBagAction(shirt.itemId, [{ optionId: shirt.optionIds[0], quantity: 21 }], "family")).toEqual(refused);
    expect(await addToBagAction(shirt.itemId, [{ optionId: shirt.optionIds[0], quantity: 1 }, { optionId: shirt.optionIds[0], quantity: 1 }], "family")).toEqual(refused);
    expect(await setBagQuantityAction(shirt.optionIds[0], -1)).toEqual(refused);
    expect(await checkoutAction(100)).toEqual(refused);
    expect(await checkoutAction("not a stamp!")).toEqual(refused);
    expect(await checkOrderAction(42)).toEqual(refused);
  });
});

describe("checking out the bag", () => {
  it("at the booster table: one order with a line for each, stock held, the bag emptied, audited", async () => {
    const maya = await firstStudent(a);
    await addToBag(who(a), shirt.itemId, [{ optionId: shirt.optionIds[0]!, quantity: 2 }], String(maya));
    await addToBag(who(a), shirt.itemId, [{ optionId: shirt.optionIds[1]!, quantity: 1 }], "family");
    const r = await checkoutBag(who(a), await stampOf(a));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.go).toBe(`/store/orders/${r.orderId}`);
    const [order] = await db.select().from(storeOrder).where(eq(storeOrder.id, r.orderId));
    expect(order).toMatchObject({ familyId: a.identity.familyId, state: "table", payPlugin: null, totalCents: 5600, source: "portal" });
    const lines = await db.select().from(storeOrderLine).where(eq(storeOrderLine.orderId, r.orderId)).orderBy(asc(storeOrderLine.optionName));
    expect(lines.map((l) => [l.optionName, l.quantity, l.forStudentId === null ? "family" : "student"])).toEqual([["Adult L", 1, "family"], ["Youth M", 2, "student"]]);
    expect((await optionOf(shirt.optionIds[0]!)).held).toBe(2);
    expect(await bagOf(a)).toEqual([]);
    expect((await audits("store.order.placed")).map((x) => x.targetId)).toEqual([r.orderId]);
    // The family's own orders, and nobody else's.
    expect((await myOrders(a.identity.familyId)).map((o) => o.id)).toEqual([r.orderId]);
    expect(await myOrders(b.identity.familyId)).toEqual([]);
    expect(await myOrder(b.identity.familyId, r.orderId)).toBeNull();
  });

  it("refuses a bag the page didn't show (a price, or a line changed for the same total), and anything sold out since, changing nothing", async () => {
    await addToBag(who(a), shirt.itemId, [{ optionId: shirt.optionIds[0]!, quantity: 3 }], "family");
    const seen = await stampOf(a);
    await db.update(storeOption).set({ priceCents: 1900 }).where(eq(storeOption.id, shirt.optionIds[0]!));
    expect(await checkoutBag(who(a), seen)).toEqual({ ok: false, errors: ["Your bag changed since you opened it. The total is now $57.00. Check it, then check out again."] });
    // The other guardian changes whom a line is for, keeping the same total: still refused.
    const maya = await firstStudent(a);
    const line = (await bagOf(a))[0]!;
    const before = await stampOf(a);
    await db.update(storeBagLine).set({ forStudentId: maya }).where(eq(storeBagLine.id, line.id));
    expect((await checkoutBag(who(a), before)).ok).toBe(false);
    await db.update(storeBagLine).set({ forStudentId: null }).where(eq(storeBagLine.id, line.id));
    await db.update(storeOption).set({ held: 3 }).where(eq(storeOption.id, shirt.optionIds[0]!));
    const sold = await checkoutBag(who(a), await stampOf(a));
    expect(sold).toEqual({ ok: false, errors: ["Only 2 of Band T-shirt, Youth M are left.", "Change your bag, then check out again."] });
    expect(await db.select().from(storeOrder)).toEqual([]);
    expect((await bagOf(a)).map((l) => l.quantity)).toEqual([3]);
  });

  it("checks out only the session's own family's bag, through the action", async () => {
    await seedBagLine({ familyId: b.identity.familyId, optionId: shirt.optionIds[1]!, quantity: 2, addedBy: b.identity.parentId });
    asParent(a.identity);
    expect(await checkoutAction(await stampOf(b))).toEqual({ ok: false, errors: ["Your bag is empty."] });
    expect((await bagOf(b)).map((l) => l.quantity)).toEqual([2]);
    expect(await db.select().from(storeOrder)).toEqual([]);
  });

  it("with a store plugin: hands it the whole order, with no family named, and sends the family to its page", async () => {
    const t = held.store!;
    held.on = true;
    await db.insert(setting).values({ key: "store.where", value: { where: "teststore" } }).onConflictDoUpdate({ target: setting.key, set: { value: { where: "teststore" } } });
    const tee = await seedStoreItem({ name: "Tee", source: "teststore", sourceId: "sq-tee", options: [{ name: "S", priceCents: 1500, stock: 4, sourceId: "sq-tee-s" }] });
    await addToBag(who(a), tee.itemId, [{ optionId: tee.optionIds[0]!, quantity: 2 }], "family");
    const r = await checkoutBag(who(a), await stampOf(a));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.go).toBe(`https://store.example/pay/${r.orderId}`);
    expect(t.begun).toHaveLength(1);
    expect(t.begun[0]).toMatchObject({ reference: r.orderId, totalCents: 3000, lines: [{ optionSourceId: "sq-tee-s", itemName: "Tee", optionName: "S", quantity: 2, priceCents: 1500, forName: "The family" }] });
    const sent = JSON.stringify(t.begun[0]);
    for (const m of [String(a.identity.familyId), a.identity.email, FAMILY_A.family.name]) expect(sent).not.toContain(m);
    const [order] = await db.select().from(storeOrder).where(eq(storeOrder.id, r.orderId));
    expect(order).toMatchObject({ state: "waiting", payPlugin: "teststore", providerRef: `ref-${r.orderId}`, payUrl: `https://store.example/pay/${r.orderId}` });
  });

  it("with a store plugin that can't make a page: the order is cancelled, its stock given back, the bag as it was", async () => {
    const t = held.store!;
    held.on = true;
    t.answer = { ok: false, words: "Test Store is down." };
    await db.insert(setting).values({ key: "store.where", value: { where: "teststore" } }).onConflictDoUpdate({ target: setting.key, set: { value: { where: "teststore" } } });
    const tee = await seedStoreItem({ name: "Tee", source: "teststore", sourceId: "sq-tee", options: [{ name: "S", priceCents: 1500, stock: 4, sourceId: "sq-tee-s" }] });
    await addToBag(who(a), tee.itemId, [{ optionId: tee.optionIds[0]!, quantity: 2 }], "family");
    expect(await checkoutBag(who(a), await stampOf(a))).toEqual({ ok: false, errors: ["Test Store is down. Nothing was charged; your bag is as it was."] });
    expect((await db.select().from(storeOrder)).map((o) => o.state)).toEqual(["cancelled"]);
    expect((await optionOf(tee.optionIds[0]!)).held).toBe(0);
    expect((await bagOf(a)).map((l) => l.quantity)).toEqual([2]);
    // A page address that isn't https is never sent to the browser.
    t.answer = { ok: true, url: "http://store.example/pay", providerRef: "x-plain" };
    t.cancels.set("x-plain", true);
    expect((await checkoutBag(who(a), await stampOf(a))).ok).toBe(false);
    expect((await bagOf(a)).map((l) => l.quantity)).toEqual([2]);
    // A plugin that throws: the same, in words, and nothing held.
    t.plugin.slots["store.checkout"] = { begin: async () => { throw new Error("down"); } };
    expect(await checkoutBag(who(a), await stampOf(a))).toEqual({ ok: false, errors: ["We couldn't reach Test Store just now. Nothing was charged; your bag is as it was."] });
    expect((await optionOf(tee.optionIds[0]!)).held).toBe(0);
  });
});

describe("the way back: webhook, Check again and the worker", () => {
  async function waiting(p: SeededParent, ref: string, createdAt?: Date) {
    held.on = true;
    await db.insert(setting).values({ key: "store.where", value: { where: "teststore" } }).onConflictDoUpdate({ target: setting.key, set: { value: { where: "teststore" } } });
    const tee = await seedStoreItem({ name: `Tee ${ref}`, source: "teststore", sourceId: `id-${ref}`, options: [{ name: "S", priceCents: 1500, stock: 4, held: 2, sourceId: `s-${ref}` }] });
    const id = await seedStoreOrder({ familyId: p.identity.familyId, placedBy: p.identity.parentId, state: "waiting", source: "teststore", payPlugin: "teststore", providerRef: ref,
      lines: [{ optionId: tee.optionIds[0]!, itemName: "Tee", optionName: "S", quantity: 2, priceCents: 1500, forName: "The family" }] });
    if (createdAt) await db.update(storeOrder).set({ createdAt }).where(eq(storeOrder.id, id));
    return { id, optionId: tee.optionIds[0]! };
  }
  const notice = (key: string, signature: string | null) => new Request(`http://localhost/api/store/webhook/${key}`, {
    method: "POST", body: "{}", headers: { "content-type": "application/json", ...(signature ? { "x-test-signature": signature } : {}) },
  });

  it("a forged notice changes nothing, and another store's key is a bare 404", async () => {
    const o = await waiting(a, "ref-1");
    held.store!.states.set("ref-1", { state: "paid", paidCents: null });
    held.store!.webhook.refs = ["ref-1"];
    const forged = await webhook(notice("teststore", "wrong"), { params: Promise.resolve({ key: "teststore" }) });
    expect(forged.status).toBe(404);
    expect(forged.headers.get("cache-control")).toBe("no-store");
    const other = await webhook(notice("square", "test-store-secret"), { params: Promise.resolve({ key: "square" }) });
    expect(other.status).toBe(404);
    expect((await db.select().from(storeOrder).where(eq(storeOrder.id, o.id)))[0]!.state).toBe("waiting");
  });

  it("a signed notice only names orders: each is read back before it changes, then paid takes the stock", async () => {
    const o = await waiting(a, "ref-2");
    held.store!.webhook.refs = ["ref-2"];
    // The plugin still says open: nothing changes, whatever the notice said.
    expect((await webhook(notice("teststore", "test-store-secret"), { params: Promise.resolve({ key: "teststore" }) })).status).toBe(200);
    expect((await db.select().from(storeOrder).where(eq(storeOrder.id, o.id)))[0]!.state).toBe("waiting");
    held.store!.states.set("ref-2", { state: "paid", paidCents: null });
    expect((await webhook(notice("teststore", "test-store-secret"), { params: Promise.resolve({ key: "teststore" }) })).status).toBe(200);
    const [order] = await db.select().from(storeOrder).where(eq(storeOrder.id, o.id));
    expect(order!.state).toBe("paid");
    expect(order!.paidAt).not.toBeNull();
    expect(await optionOf(o.optionId)).toMatchObject({ stock: 2, held: 0 });
    expect((await audits("store.order.paid")).map((x) => x.targetId)).toEqual([o.id]);
    // Told again, nothing moves twice.
    await webhook(notice("teststore", "test-store-secret"), { params: Promise.resolve({ key: "teststore" }) });
    expect(await optionOf(o.optionId)).toMatchObject({ stock: 2, held: 0 });
  });

  it("Check again reads only the family's own waiting order", async () => {
    const theirs = await waiting(b, "ref-b");
    held.store!.states.set("ref-b", { state: "paid", paidCents: null });
    asParent(a.identity);
    expect(await checkOrderAction(theirs.id)).toEqual({ ok: true, message: "Checked." });
    expect((await db.select().from(storeOrder).where(eq(storeOrder.id, theirs.id)))[0]!.state).toBe("waiting");
    asParent(b.identity);
    await checkOrderAction(theirs.id);
    expect((await db.select().from(storeOrder).where(eq(storeOrder.id, theirs.id)))[0]!.state).toBe("paid");
  });

  it("never marks paid an order whose payment came in below its total", async () => {
    const o = await waiting(a, "ref-short");
    held.store!.states.set("ref-short", { state: "paid", paidCents: 100 });
    await readBackOrders();
    expect((await db.select().from(storeOrder).where(eq(storeOrder.id, o.id)))[0]!.state).toBe("waiting");
    expect((await audits("store.order.paid_short")).map((x) => x.targetId)).toEqual([o.id]);
  });

  it("refuses a notice bigger than it reads, however it is sent", async () => {
    await waiting(a, "ref-big");
    held.store!.webhook.refs = ["ref-big"];
    const big = new Request("http://localhost/api/store/webhook/teststore", { method: "POST", body: "x".repeat(70 * 1024), headers: { "x-test-signature": "test-store-secret" } });
    expect((await webhook(big, { params: Promise.resolve({ key: "teststore" }) })).status).toBe(404);
  });

  it("reads back an order still waiting after the store was turned off, and closes it once paid", async () => {
    const o = await waiting(a, "ref-off");
    await seedStoreWhere("none");
    held.on = false;
    held.store!.states.set("ref-off", { state: "paid", paidCents: 3000 });
    await readBackOrders();
    expect((await db.select().from(storeOrder).where(eq(storeOrder.id, o.id)))[0]!.state).toBe("paid");
  });

  it("the worker closes an old waiting order only once its plugin cancelled the page", async () => {
    const old = new Date(Date.now() - 25 * 3_600_000);
    const kept = await waiting(a, "ref-k", old);
    const gone = await waiting(b, "ref-g", old);
    held.store!.cancels.set("ref-g", true);
    await readBackOrders();
    expect((await db.select().from(storeOrder).where(eq(storeOrder.id, kept.id)))[0]!.state).toBe("waiting");
    expect((await db.select().from(storeOrder).where(eq(storeOrder.id, gone.id)))[0]!.state).toBe("expired");
    expect((await optionOf(gone.optionId)).held).toBe(0);
    expect((await optionOf(kept.optionId)).held).toBe(2);
  });
});

describe("the catalog's copy", () => {
  it("keeps a plugin's items as text, new ones hidden, and marks what it no longer sells", async () => {
    const t = held.store!;
    t.catalog = [
      { sourceId: "i1", name: "  Hoodie \u0007 ", description: "<b>Warm</b>", options: [{ sourceId: "o1", name: "M", priceCents: 3200, stock: 3 }, { sourceId: "o2", name: "L", priceCents: -5, stock: 1 }] },
      { sourceId: "i2", name: "Ticket", description: "", options: [{ sourceId: "o3", name: "", priceCents: 800, stock: null }] },
      { sourceId: "", name: "No id", description: "", options: [{ sourceId: "o4", name: "x", priceCents: 1, stock: null }] },
    ];
    expect(await syncCatalog(t.plugin)).toEqual({ ok: true, items: 2, added: 2, gone: 0, skipped: 1 });
    const items = await db.select().from(storeItem).where(eq(storeItem.source, "teststore")).orderBy(asc(storeItem.sourceId));
    expect(items.map((i) => [i.name, i.description, i.shown])).toEqual([["Hoodie", "<b>Warm</b>", false], ["Ticket", "", false]]);
    const options = await db.select().from(storeOption).where(eq(storeOption.itemId, items[1]!.id));
    expect(options.map((o) => o.name)).toEqual(["One size"]);
    // An answer with nothing, while items are kept, changes nothing; one without i2 marks it gone.
    t.catalog = [];
    expect(await syncCatalog(t.plugin)).toEqual({ ok: false, why: "empty_answer" });
    t.catalog = [{ sourceId: "i1", name: "Hoodie", description: "", options: [{ sourceId: "o1", name: "M", priceCents: 3300, stock: 3 }] }];
    expect(await syncCatalog(t.plugin)).toMatchObject({ ok: true, gone: 1 });
    expect((await db.select().from(storeItem).where(and(eq(storeItem.source, "teststore"), eq(storeItem.sourceId, "i2"))))[0]!.goneAt).not.toBeNull();
  });

  it("leaves an item it couldn't read this time as it was, shown or not, and keeps the portal's stock when the source keeps none", async () => {
    const t = held.store!;
    t.catalog = [{ sourceId: "i1", name: "Hoodie", description: "", options: [{ sourceId: "o1", name: "M", priceCents: 3200 }] }, { sourceId: "i2", name: "Cap", description: "", options: [{ sourceId: "o2", name: "One", priceCents: 900, stock: 4 }] }];
    await syncCatalog(t.plugin);
    await db.update(storeItem).set({ shown: true }).where(eq(storeItem.source, "teststore"));
    const [hoodieM] = await db.select().from(storeOption).where(eq(storeOption.sourceId, "o1"));
    await db.update(storeOption).set({ stock: 7 }).where(eq(storeOption.id, hoodieM!.id));
    // i2's only price can't be read this time; i1's source keeps no stock.
    t.catalog = [{ sourceId: "i1", name: "Hoodie", description: "", options: [{ sourceId: "o1", name: "M", priceCents: 3300 }] }, { sourceId: "i2", name: "Cap", description: "", options: [{ sourceId: "o2", name: "One", priceCents: -1, stock: 4 }] }];
    expect(await syncCatalog(t.plugin)).toMatchObject({ ok: true, gone: 0, skipped: 1 });
    const cap = (await db.select().from(storeItem).where(eq(storeItem.sourceId, "i2")))[0]!;
    expect([cap.shown, cap.goneAt]).toEqual([true, null]);
    expect(await optionOf(hoodieM!.id)).toMatchObject({ stock: 7, priceCents: 3300 });
  });
});

describe("staff", () => {
  it("show items and mark orders picked up, one row at a time, each audited", async () => {
    const keeper = await staffWith("keeper@club.example", "Store.Items.ReadWrite", "Store.Orders.ReadWrite");
    const hidden = await seedStoreItem({ name: "Mug", shown: false, options: [{ name: "One size", priceCents: 900 }] });
    asStaff(keeper);
    expect(await showItemsAction([hidden.itemId, shirt.itemId])).toMatchObject({ ok: true, rows: [{ id: hidden.itemId, outcome: "done" }, { id: shirt.itemId, outcome: "skipped" }] });
    expect((await audits("store.item.shown")).map((x) => x.targetId)).toEqual([hidden.itemId]);
    const paid = await seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, lines: [{ optionId: shirt.optionIds[1]!, itemName: "Band T-shirt", optionName: "Adult L", quantity: 1, priceCents: 2000, forName: "The family" }] });
    expect(await markPickedUpAction([paid])).toMatchObject({ ok: true, rows: [{ id: paid, outcome: "done" }] });
    expect(await markPickedUp(paid, keeper.id, { actor: { door: "staff", id: keeper.id, label: keeper.email }, ip: null, permission: "Store.Orders.ReadWrite" }))
      .toEqual({ ok: false, errors: ["It isn't waiting to be picked up any more."] });
    expect((await myOrder(a.identity.familyId, paid))!.pickedUp).toBe(true);
  });

  it("refuse a staff member without the permission", async () => {
    const reader = await staffWith("reader@club.example", "Store.Orders.Read");
    asStaff(reader);
    await expect(showItemsAction([shirt.itemId])).rejects.toBeInstanceOf(AccessDenied);
    await expect(markPickedUpAction([shirt.itemId])).rejects.toBeInstanceOf(AccessDenied);
  });

  it("can't move the store while an order waits for payment", async () => {
    const op = { actor: { door: "staff" as const, id: null, label: "admin" }, ip: null, permission: "Settings.Store.ReadWrite" };
    await seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, state: "table", lines: [{ optionId: shirt.optionIds[0]!, itemName: "Band T-shirt", optionName: "Youth M", quantity: 1, priceCents: 1800, forName: "The family" }] });
    expect(await setStoreWhere("none", op)).toEqual({ ok: false, errors: ["1 order is waiting for payment. The store can move once it is paid or closed."] });
    expect((await storeWhere()).kind).toBe("portal");
    expect(await setItemShown(shirt.itemId, true, op)).toEqual({ ok: false, errors: ["It is already shown."] });
  });
});

describe("the Store page", () => {
  it("is Not found while the club has no store", async () => {
    await seedStoreWhere("none");
    asParent(a.identity);
    expect(await pageOutcome(StorePage, {})).toEqual({ notFound: true });
  });
});
