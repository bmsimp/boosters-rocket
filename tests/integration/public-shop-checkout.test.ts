import { describe, it, expect, beforeEach, vi } from "vitest";

// A store plugin for tests (tests/helpers/store.ts), put in the place of Square's and Stripe's from outside.
const held = vi.hoisted(() => ({ store: null as null | import("../helpers/store").TestStore }));
vi.mock("@/plugins/index", async (original) => {
  const real = await original<typeof import("@/plugins/index")>();
  return {
    ...real,
    storeProvider: async () => held.store?.plugin ?? null,
    installedPlugin: (key: string) => (held.store && key === held.store.plugin.key ? held.store.plugin : real.installedPlugin(key)),
    get INSTALLED() { return held.store ? [...real.INSTALLED, held.store.plugin] : real.INSTALLED; },
  };
});

import { asc, eq, isNull, sql } from "drizzle-orm";
import { asParent, asStaff, cookiesSet, fromIp, pageOutcome, renderPage, revalidatedPaths, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, rateLimitEvent, setting, storeBuyer, storeItem, storeOption, storeOrder, storeOrderLine, storeReceiptMail } from "@/lib/db/schema";
import { addToBag, checkoutBag, type Shopper } from "@/lib/store/bag";
import { myBag } from "@/lib/store/my-store";
import { closePublicShop } from "@/lib/store/public-shop-staff";
import { readBackOrders } from "@/lib/store/read-back";
import { orderOfLink, shopOrderPath } from "@/lib/store/shop-link";
import { storeWhere } from "@/lib/store/where";
import { checkoutShopAction, checkShopOrderAction, priceShopBagAction } from "@/app/shop/actions";
import BagPage from "@/app/shop/bag/page";
import OrderPage from "@/app/shop/order/[link]/page";
import FamilyOrderPage from "@/app/(parent)/store/orders/[orderId]/page";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, seedSignedInParent } from "../helpers/parent";
import { openPublicShop } from "../helpers/public-shop";
import { makeTestStore, seedStoreItem, seedStoreOrder, seedStoreWhere, type TestStore } from "../helpers/store";

/**
 * Buying from the public shop with no sign-in, slice S2 of docs/superpowers/specs/2026-12-22-public-shop-design.md: the
 * bag priced by the server, the checkout and its limits, the order's signed link and page, and Check again. The
 * payment service is the helpers' own; Stripe's and Square's sides are in store-stripe.test.ts and square.test.ts.
 */
const DANA = { name: "Dana Ortiz", email: "dana.ortiz@example.net", pickupName: "Uncle Fennimore" };
const TYPED = Object.values(DANA);
const press = () => crypto.randomUUID();
let t: TestStore;
let hoodie: { itemId: string; optionIds: string[] };
type Pick = { optionId: string; quantity: number };

async function bagOf(picks: Pick[]) {
  const r = await priceShopBagAction(picks);
  if (!r.ok || !r.bag.open) throw new Error(`not priced: ${JSON.stringify(r)}`);
  return r.bag;
}
const buy = async (o: { picks?: Pick[]; about?: unknown; id?: string; stamp?: string } = {}) => {
  const picks = o.picks ?? [{ optionId: hoodie.optionIds[0]!, quantity: 1 }];
  return checkoutShopAction(picks, o.stamp ?? (await bagOf(picks)).stamp, o.about ?? DANA, o.id ?? press());
};
const orders = () => db.select().from(storeOrder).orderBy(asc(storeOrder.createdAt), asc(storeOrder.id));
const theOrder = async () => { const all = await orders(); expect(all).toHaveLength(1); return all[0]!; };
const option = async (id = hoodie.optionIds[0]!) => (await db.select().from(storeOption).where(eq(storeOption.id, id)))[0]!;
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const linkOf = (id: string) => shopOrderPath(id).split("/").pop()!;
const page = (link: string) => pageOutcome(OrderPage, { params: { link } });
/** Every row of every table that could be written here, to see that something wrote nothing. */
const written = async () => JSON.stringify([await orders(), await db.select().from(storeOrderLine), await db.select().from(storeBuyer), await db.select().from(auditLog), await db.select().from(rateLimitEvent), await db.select().from(storeOption).orderBy(asc(storeOption.id)), await db.select().from(setting).orderBy(asc(setting.key))]);
/** Buyers' orders waiting, straight into the table, each with its buyer. */
async function seedWaiting(n: number) {
  const rows = await db.insert(storeOrder).values(Array.from({ length: n }, () => ({ familyId: null, placedBy: null, source: "teststore", state: "waiting" as const, totalCents: 100, payPlugin: "teststore" }))).returning({ id: storeOrder.id });
  await db.insert(storeBuyer).values(rows.map((r) => ({ orderId: r.id, name: "Someone", email: "someone@example.net", pressId: press() })));
}

beforeEach(async () => {
  await resetDb();
  signedOut();
  t = makeTestStore();
  held.store = t;
  await seedStoreWhere("teststore");
  await openPublicShop();
  hoodie = await seedStoreItem({ name: "Band hoodie", source: "teststore", place: 1, options: [{ name: "Medium", priceCents: 3800, stock: 5 }, { name: "Large", priceCents: 4000 }] });
  await db.update(storeItem).set({ publicShop: true });
});

describe("the bag", () => {
  it("is priced by the server at every look, drops what isn't sold there without a word of it, and writes nothing", async () => {
    const mug = await seedStoreItem({ name: "Members mug", source: "teststore", options: [{ name: "One size", priceCents: 900 }] });
    const hidden = await seedStoreItem({ name: "Secret scarf", source: "teststore", shown: false, options: [{ name: "One size", priceCents: 900 }] });
    await db.update(storeItem).set({ publicShop: true }).where(eq(storeItem.id, hidden.itemId));
    const before = await written();
    const bag = await bagOf([{ optionId: hoodie.optionIds[0]!, quantity: 6 }, { optionId: hoodie.optionIds[1]!, quantity: 2 }, ...[mug, hidden].map((i) => ({ optionId: i.optionIds[0]!, quantity: 1 })), { optionId: press(), quantity: 1 }]);
    expect(bag).toMatchObject({ dropped: 3, totalCents: 6 * 3800 + 2 * 4000, ready: false, totalLabel: "Total",
      lines: [{ itemName: "Band hoodie", optionName: "Medium", quantity: 6, left: 5 }, { optionName: "Large", quantity: 2, left: null, upTo: 10 }] });
    expect(JSON.stringify(bag)).not.toMatch(/mug|scarf/);
    t.taxes = true;
    expect((await bagOf([{ optionId: hoodie.optionIds[0]!, quantity: 1 }])).totalLabel).toBe("Total before tax");
    expect(await written()).toBe(before);
    expect(t.begun).toEqual([]);
    await openPublicShop({ open: false });
    expect(await priceShopBagAction([{ optionId: hoodie.optionIds[0]!, quantity: 1 }])).toEqual({ ok: true, bag: { open: false } });
  });

  it("refuses arguments that aren't the page's, reading nothing", async () => {
    const id = hoodie.optionIds[0]!;
    const asked = "That didn't go through. Reload the page and try again.";
    const bad: unknown[] = [null, "x", {}, [null], [{ optionId: id }], [{ optionId: "nope", quantity: 1 }], [{ optionId: id, quantity: 0 }], [{ optionId: id, quantity: 11 }], [{ optionId: id, quantity: 1.5 }],
      [{ optionId: id, quantity: "1" }], [{ optionId: id, quantity: 1, priceCents: 1 }], [{ optionId: id, quantity: 1 }, { optionId: id, quantity: 1 }], Array.from({ length: 31 }, () => ({ optionId: press(), quantity: 1 }))];
    for (const b of bad) {
      expect(await priceShopBagAction(b), JSON.stringify(b)).toMatchObject({ ok: false });
      expect(await checkoutShopAction(b, "stamp", DANA, press()), JSON.stringify(b)).toEqual({ ok: false, errors: [asked] });
    }
    const picks = [{ optionId: id, quantity: 1 }], { stamp } = await bagOf(picks);
    for (const [s, about, p] of [[1, DANA, press()], ["a b", DANA, press()], [stamp, null, press()], [stamp, { ...DANA, familyId: "x" }, press()], [stamp, { name: "A", email: "a@b.co" }, press()],
      [stamp, { ...DANA, name: "n".repeat(401) }, press()], [stamp, { ...DANA, email: 5 }, press()], [stamp, DANA, "again"], [stamp, DANA, null]] as const) {
      expect(await checkoutShopAction(picks, s, about, p)).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    }
    expect(await checkoutShopAction([], stamp, DANA, press())).toMatchObject({ ok: false });
    expect(await orders()).toEqual([]);
    expect(await db.select().from(rateLimitEvent)).toEqual([]);
  });
});

describe("checking out", () => {
  it("places one order with no family, keeps what the buyer typed in one row, and tells the service none of it", async () => {
    const r = await buy({ picks: [{ optionId: hoodie.optionIds[0]!, quantity: 2 }], about: { name: "  Dana\n Ortiz ", email: " Dana.Ortiz@Example.net ", pickupName: DANA.pickupName } });
    const o = await theOrder();
    expect(r).toEqual({ ok: true, go: `https://store.example/pay/${o.id}` });
    expect(o).toMatchObject({ familyId: null, placedBy: null, state: "waiting", totalCents: 7600, shipCents: null, codeId: null, payPlugin: "teststore" });
    expect(await option()).toMatchObject({ stock: 5, held: 2 });
    expect(await db.select().from(storeBuyer)).toMatchObject([{ orderId: o.id, ...DANA, removedAt: null }]);
    expect(await db.$count(storeReceiptMail)).toBe(0);
    expect(await db.select().from(storeOrderLine)).toMatchObject([{ orderId: o.id, forName: "", forStudentId: null, quantity: 2, priceCents: 3800 }]);
    expect(t.begun).toEqual([{ reference: o.id, totalCents: 7600, discount: null, shipCents: null, shipTo: null, holdMs: 35 * 60_000, returnUrl: expect.stringMatching(new RegExp(`${shopOrderPath(o.id).replaceAll(".", "\\.")}$`)),
      lines: [{ optionSourceId: "Band hoodie-Medium", itemName: "Band hoodie", optionName: "Medium", quantity: 2, priceCents: 3800, forName: null }] }]);
    // Neither what was typed nor the order's link is in any audit row or count.
    const kept = JSON.stringify([await db.select().from(auditLog), await db.select().from(rateLimitEvent)]);
    for (const v of [...TYPED, linkOf(o.id).split(".")[1]!, '"null"']) expect(kept).not.toContain(v);
    expect(await audits("store.order.placed")).toMatchObject([{ door: "system", actorId: null, targetId: o.id }]);
    expect(cookiesSet().size).toBe(0);
    expect(revalidatedPaths()).toEqual([]);
  });

  it("says what is wrong with each field, and orders nothing", async () => {
    expect(await buy({ about: { name: " ", email: "nope", pickupName: "p".repeat(101) } })).toMatchObject({ ok: false, fields: { name: "Enter your name.", email: expect.stringContaining("Enter an email address"), pickupName: expect.any(String) } });
    expect(await buy({ about: { name: "n".repeat(101), email: "a@example.net\nbcc: b@example.net", pickupName: "" } })).toMatchObject({ ok: false, fields: { name: expect.any(String), email: expect.any(String) } });
    expect(await orders()).toEqual([]);
    expect(await buy({ about: { ...DANA, pickupName: "" } })).toMatchObject({ ok: true });
    expect((await db.select().from(storeBuyer))[0]!.pickupName).toBeNull();
  });

  it("refuses a price or a bag that changed with the new total, and more than is left", async () => {
    const picks = [{ optionId: hoodie.optionIds[0]!, quantity: 1 }], { stamp } = await bagOf(picks);
    await db.update(storeOption).set({ priceCents: 3900 }).where(eq(storeOption.id, hoodie.optionIds[0]!));
    expect(await buy({ picks, stamp })).toEqual({ ok: false, errors: ["Your bag changed since you opened it. The total is now $39.00. Check it, then check out again."] });
    await db.update(storeOption).set({ stock: 0 }).where(eq(storeOption.id, hoodie.optionIds[0]!));
    expect(await buy({ picks, stamp })).toMatchObject({ ok: false, errors: ["Band hoodie, Medium is sold out.", expect.any(String)] });
    expect(await orders()).toEqual([]);
    expect(t.begun).toEqual([]);
  });

  it("never sells or names an item that isn't the shop's", async () => {
    const mug = await seedStoreItem({ name: "Members mug", source: "teststore", options: [{ name: "One size", priceCents: 900 }] });
    for (const optionId of [mug.optionIds[0]!, press()]) {
      const r = await buy({ picks: [{ optionId, quantity: 1 }], stamp: "x" });
      expect(r).toEqual({ ok: false, errors: ["An item isn't available now.", "Change your bag, then check out again."] });
    }
    await db.update(storeItem).set({ shown: false }).where(eq(storeItem.id, hoodie.itemId));
    expect(JSON.stringify(await buy({ stamp: "x" }))).not.toContain("hoodie");
    expect(await orders()).toEqual([]);
  });

  it("gives the hold back when there is no payment page, and one it can't use is closed", async () => {
    t.answer = { ok: false, words: "Test Store isn't taking orders just now." };
    expect(await buy()).toEqual({ ok: false, errors: ["Test Store isn't taking orders just now. Nothing was charged; your bag is as it was."] });
    expect(await theOrder()).toMatchObject({ state: "cancelled" });
    expect(await option()).toMatchObject({ held: 0, stock: 5 });
    t.answer = { ok: true, url: "http://plain.example/pay", providerRef: "ref-x" };
    expect(await buy()).toMatchObject({ ok: false });
    expect(await option()).toMatchObject({ held: 0 });
  });

  it("makes one order of a press sent twice, at once or after, with the first one's answer", async () => {
    const id = press(), picks = [{ optionId: hoodie.optionIds[0]!, quantity: 1 }], { stamp } = await bagOf(picks);
    const both = await Promise.all([buy({ picks, stamp, id }), buy({ picks, stamp, id })]);
    const o = await theOrder();
    const answers = [`https://store.example/pay/${o.id}`];
    // The second may come before the first has its page: it is told to press again, and loses nothing.
    const opening = { ok: false, errors: ["We're still opening the payment page. Wait a moment, then press again."], again: true };
    for (const r of both) expect([{ ok: true, go: answers[0] }, opening]).toContainEqual(r);
    expect(both).toContainEqual({ ok: true, go: answers[0] });
    expect(await buy({ picks, stamp, id })).toEqual({ ok: true, go: answers[0] });
    expect(await option()).toMatchObject({ held: 1 });
    // Closed since: the press still finds its own order, not a new one.
    await closePublicShop({ actor: { door: "staff", id: null, label: "x" }, ip: null, permission: "Settings.Store.ReadWrite" });
    expect(await buy({ picks, stamp, id })).toEqual({ ok: true, go: answers[0] });
    expect(await orders()).toHaveLength(1);
  });

  it("gives the last one to one of two, whoever they are: a buyer and a family", async () => {
    const a = await seedSignedInParent(FAMILY_A);
    const who: Shopper = { familyId: a.identity.familyId, parentId: a.identity.parentId, email: a.identity.email, ip: null };
    await db.update(storeOption).set({ stock: 1 }).where(eq(storeOption.id, hoodie.optionIds[0]!));
    await addToBag(who, hoodie.itemId, [{ optionId: hoodie.optionIds[0]!, quantity: 1 }], "family");
    const picks = [{ optionId: hoodie.optionIds[0]!, quantity: 1 }], { stamp } = await bagOf(picks), theirs = (await myBag(who.familyId, await storeWhere())).stamp;
    const all = await Promise.all([buy({ picks, stamp }), buy({ picks, stamp }), checkoutBag(who, theirs)]);
    expect(all.filter((r) => r.ok)).toHaveLength(1);
    expect(await orders()).toHaveLength(1);
    expect(await option()).toMatchObject({ stock: 1, held: 1 });
  });

  it("takes no order once the shop is closed or the store has moved, and those waiting carry on", async () => {
    const picks = [{ optionId: hoodie.optionIds[0]!, quantity: 1 }], { stamp } = await bagOf(picks);
    await buy({ picks, stamp });
    const o = await theOrder();
    // A close under way: the checkout waits for it, then is refused.
    let going: ReturnType<typeof buy>;
    await db.transaction(async (tx) => {
      await tx.execute(sql`select key from setting where key = 'store.public' for update`);
      going = buy({ picks, stamp });
      await new Promise((r) => setTimeout(r, 300));
      await tx.execute(sql`update setting set value = jsonb_set(value, '{open}', 'false') where key = 'store.public'`);
    });
    expect(await going!).toEqual({ ok: false, errors: ["The shop isn't open right now. Nothing was ordered."] });
    expect(await orders()).toHaveLength(1);
    t.states.set(o.providerRef!, { state: "paid", paidCents: 3800 });
    expect(await page(linkOf(o.id))).toMatchObject({ html: expect.stringContaining("checking with Test Store") });
    await readBackOrders();
    expect(await theOrder()).toMatchObject({ state: "paid" });
    await openPublicShop();
    await seedStoreWhere("portal");
    held.store = null;
    expect(await buy({ picks, stamp })).toMatchObject({ ok: false });
  });

  it("lets 30 buyers' orders wait at once: of two at the last place, one is told the shop is busy", async () => {
    await seedWaiting(29);
    const picks = [{ optionId: hoodie.optionIds[0]!, quantity: 1 }], { stamp } = await bagOf(picks);
    const two = await Promise.all([buy({ picks, stamp }), buy({ picks, stamp })]);
    expect(two.filter((r) => r.ok)).toHaveLength(1);
    expect(two.find((r) => !r.ok)).toEqual({ ok: false, errors: ["The shop is busy. Try again in a few minutes."] });
    // A family's own orders aren't counted, and its checkout isn't held up.
    const a = await seedSignedInParent(FAMILY_A);
    const who: Shopper = { familyId: a.identity.familyId, parentId: a.identity.parentId, email: a.identity.email, ip: null };
    await addToBag(who, hoodie.itemId, [{ optionId: hoodie.optionIds[1]!, quantity: 1 }], "family");
    expect(await checkoutBag(who, (await myBag(who.familyId, await storeWhere())).stamp)).toMatchObject({ ok: true });
  });

  it("allows 5 checkouts an hour from one address, audited once, and doesn't count when there is none", async () => {
    fromIp("198.51.100.7");
    for (let i = 0; i < 5; i++) await buy({ stamp: "old" });
    expect(await buy()).toEqual({ ok: false, errors: ["There have been several tries to check out from your connection. Try again in an hour."] });
    expect(await buy()).toMatchObject({ ok: false });
    expect(await audits("store.checkout.limited")).toMatchObject([{ door: "system", actorId: null, ip: "198.51.100.7" }]);
    expect(await orders()).toEqual([]);
    fromIp("198.51.100.8");
    expect(await buy()).toMatchObject({ ok: true });
    fromIp("");
    for (let i = 0; i < 7; i++) expect(await buy({ stamp: "old" })).toMatchObject({ errors: [expect.stringContaining("Your bag changed")] });
  });

  it("gives a press whose answer was lost its own order, even over the limit", async () => {
    fromIp("198.51.100.8");
    const id = press(), first = await buy({ id });
    expect(first).toMatchObject({ ok: true });
    // Over the limit since, the press whose answer was lost still gets its own order, and no other is made.
    for (let i = 0; i < 4; i++) await buy({ stamp: "old" });
    expect(await buy()).toMatchObject({ errors: [expect.stringContaining("several tries")] });
    expect(await buy({ id })).toEqual(first);
    expect(await orders()).toHaveLength(1);
  });

  it("counts one IPv6 connection as one, wherever in its /64 it asks from", async () => {
    // One IPv6 connection holds a whole /64: moving about in it is still one.
    for (let i = 1; i <= 5; i++) { fromIp(`2001:db8:7:9::${i}`); await buy({ stamp: "old" }); }
    fromIp("2001:db8:7:9:aaaa::6");
    expect(await buy()).toMatchObject({ errors: [expect.stringContaining("several tries")] });
    fromIp("2001:db8:7:a::1");
    expect(await buy({ stamp: "old" })).toMatchObject({ errors: [expect.stringContaining("Your bag changed")] });
  });

  it("does the same for a parent's address as for a stranger's, signed in or not, and links the order to no family", async () => {
    const a = await seedSignedInParent(FAMILY_A);
    const shape = async (email: string) => {
      const from = (await db.select().from(auditLog)).length, begun = t.begun.length;
      const r = await buy({ about: { ...DANA, email } });
      return { ok: r.ok, begun: t.begun.length - begun, actions: (await db.select().from(auditLog).orderBy(asc(auditLog.id))).slice(from).map((x) => [x.action, x.actorId, Object.keys((x.after ?? {}) as object).sort()]) };
    };
    const stranger = await shape("nobody@example.net");
    expect(await shape(a.identity.email)).toEqual(stranger);
    asParent(a.identity);
    expect(await shape(a.identity.email)).toEqual(stranger);
    asStaff(await seedStaff({ email: "admin@club.test", admin: true }));
    expect(await shape("nobody@example.net")).toEqual(stranger);
    for (const o of await orders()) {
      expect(o).toMatchObject({ familyId: null, placedBy: null });
      asParent(a.identity);
      expect(await pageOutcome(FamilyOrderPage, { params: { orderId: o.id } })).toEqual({ notFound: true });
    }
  });

  it("keeps an order's family and guardian together, and a buyer's row beside every order with neither", async () => {
    const a = await seedSignedInParent(FAMILY_A);
    const row = { source: "teststore", state: "waiting" as const, totalCents: 100, payPlugin: "teststore" };
    await expect(db.insert(storeOrder).values({ ...row, familyId: null, placedBy: a.identity.parentId })).rejects.toThrow();
    await expect(db.insert(storeOrder).values({ ...row, familyId: a.identity.familyId, placedBy: null })).rejects.toThrow();
    await buy();
    const alone = await db.select({ id: storeOrder.id }).from(storeOrder).leftJoin(storeBuyer, eq(storeBuyer.orderId, storeOrder.id)).where(isNull(storeOrder.familyId));
    expect(alone).toHaveLength(1);
    expect(await db.$count(storeBuyer)).toBe(1);
  });

  it("names nothing the buyer typed when their details can't be saved, and leaves no order", async () => {
    await db.execute(sql`create or replace function refuse_buyer() returns trigger language plpgsql as $$ begin raise exception 'no'; end $$`);
    await db.execute(sql`create trigger refuse_buyer before insert on store_buyer for each row execute function refuse_buyer()`);
    try {
      const e = await buy().then(() => null, (x: unknown) => x as Error);
      expect(e).toBeInstanceOf(Error);
      const said = `${e!.message} ${String(e!.cause ?? "")} ${e!.stack}`;
      for (const v of TYPED) expect(said).not.toContain(v);
      expect(await orders()).toEqual([]);
      expect(await option()).toMatchObject({ held: 0 });
    } finally { await db.execute(sql`drop trigger refuse_buyer on store_buyer`); await db.execute(sql`drop function refuse_buyer()`); }
  });
});

describe("the order's page", () => {
  it("opens by its own signed link alone: every other link is the same Not found", async () => {
    await buy();
    const o = await theOrder(), link = linkOf(o.id);
    expect(orderOfLink(link)).toBe(o.id);
    expect(await page(link)).toHaveProperty("html");
    const a = await seedSignedInParent(FAMILY_A);
    const familys = await seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, source: "teststore", lines: [{ optionId: hoodie.optionIds[0]!, itemName: "Band hoodie", optionName: "Medium", quantity: 1, priceCents: 3800, forName: "The family" }] });
    const [id, sig] = link.split(".") as [string, string];
    const other = `${sig[0] === "A" ? "B" : "A"}${sig.slice(1)}`;
    const bad = [id, `${id}.`, `${id}.${other}`, `${press()}.${sig}`, `${id.toUpperCase()}.${sig}`, `${link}=`, `${link} `, "x", "", linkOf(press()), linkOf(familys)];
    for (const l of bad) {
      expect(await page(l), l).toEqual({ notFound: true });
      expect(await checkShopOrderAction(l), l).toEqual({ ok: false, errors: ["We couldn't check that order. Reload the page and try again."] });
    }
    for (const l of [null, 5, {}, [link]]) expect(await checkShopOrderAction(l)).toMatchObject({ ok: false });
    await db.update(storeBuyer).set({ name: null, email: null, pickupName: null, removedAt: new Date() });
    expect(await page(link)).toEqual({ notFound: true });
    expect(await checkShopOrderAction(link)).toMatchObject({ ok: false });
  });

  it("shows each state, its number, items, total and how to pick up, and never who bought it", async () => {
    await buy({ picks: [{ optionId: hoodie.optionIds[0]!, quantity: 2 }] });
    const o = await theOrder(), link = linkOf(o.id);
    const html = async () => { const h = await renderPage(OrderPage, { params: { link } }); for (const v of TYPED) expect(h).not.toContain(v); return h; };
    const before = await written();
    let h = await html();
    for (const w of [`Order <span class="num">${o.id.slice(0, 8)}`, "We&#x27;re checking with Test Store.", "Check again", "Go back to the payment page", `https://store.example/pay/${o.id}`, "Band hoodie, Medium", "$76.00"]) expect(h).toContain(w);
    expect(h).not.toContain("How to pick up");
    expect(await written()).toBe(before); // opening it writes nothing
    const set = async (v: Partial<typeof storeOrder.$inferInsert>) => { await db.update(storeOrder).set(v).where(eq(storeOrder.id, o.id)); return html(); };
    h = await set({ state: "paid", paidAt: new Date(), takenCents: 8000, taxCents: 400 });
    for (const w of ["Back to the shop", "Thank you. Your order is paid.", "How to pick up", "At the booster table, any home game", "Total paid", "$80.00", "Sales tax"]) expect(h).toContain(w);
    expect(h).not.toContain("store.example/pay");
    const staff = await seedStaff({ email: "hands@club.test" });
    h = await set({ pickedUpAt: new Date("2026-12-22T18:00:00Z"), pickedUpBy: staff.id });
    expect(h).toMatch(/Picked up .*Enjoy!/);
    h = await set({ pickedUpAt: null, pickedUpBy: null, state: "refunded", closedAt: new Date() });
    expect(h).toContain("This order was refunded.");
    h = await set({ state: "expired", paidAt: null, takenCents: null, taxCents: null });
    expect(h).toContain("This order wasn&#x27;t paid, so nothing was charged.");
    expect(h).toContain("Go to the shop");
    // Open while the shop is closed, and while the store has moved.
    await openPublicShop({ open: false });
    expect(await html()).toContain("Your order");
  });

  it("marks nothing paid on coming back, and Check again asks the service about that one order", async () => {
    await buy();
    const o = await theOrder(), link = linkOf(o.id);
    await renderPage(OrderPage, { params: { link }, searchParams: { paid: "true", transactionId: "x", session_id: "cs_1" } });
    expect(await theOrder()).toMatchObject({ state: "waiting" });
    expect(await checkShopOrderAction(link)).toEqual({ ok: true, message: expect.stringContaining("hasn't told us it's paid yet. Try again in a minute."), waiting: true });
    expect(await theOrder()).toMatchObject({ state: "waiting" });
    t.states.set(o.providerRef!, { state: "paid", paidCents: 3700 });
    await checkShopOrderAction(link);
    expect(await theOrder()).toMatchObject({ state: "waiting" }); // short: never paid
    t.states.set(o.providerRef!, { state: "paid", paidCents: 3800 });
    await checkShopOrderAction(link);
    expect(await theOrder()).toMatchObject({ state: "paid" });
    expect(await option()).toMatchObject({ stock: 4, held: 0 });
  });

  it("allows 30 checks in 15 minutes for one order, counted under no id of it and audited once", async () => {
    await buy();
    const o = await theOrder(), link = linkOf(o.id);
    for (let i = 0; i < 30; i++) expect(await checkShopOrderAction(link)).toMatchObject({ ok: true });
    for (let i = 0; i < 2; i++) expect(await checkShopOrderAction(link)).toEqual({ ok: false, errors: ["You've checked a lot just now. Try again in a few minutes."] });
    expect(await audits("store.check.limited")).toMatchObject([{ actorId: null }]);
    const counted = JSON.stringify([await db.select().from(rateLimitEvent), await audits("store.check.limited")]);
    for (const v of [o.id, link]) expect(counted).not.toContain(v);
  }, 30_000);

  it("the bag's page is the same for everyone, and says so while the shop is closed", async () => {
    const drawn = await renderPage(BagPage);
    asParent((await seedSignedInParent(FAMILY_A)).identity);
    expect(await renderPage(BagPage)).toBe(drawn);
    await openPublicShop({ open: false });
    expect(await renderPage(BagPage)).toContain("The shop isn&#x27;t open right now.");
  });
});

describe("an order left unpaid", () => {
  it("closes after 30 minutes, once the service says it can't be paid, and gives its stock back; a family's keeps its day", async () => {
    await buy();
    const o = await theOrder();
    const a = await seedSignedInParent(FAMILY_A);
    const familys = await seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, state: "waiting", source: "teststore", payPlugin: "teststore", providerRef: "ref-family",
      lines: [{ optionId: hoodie.optionIds[1]!, itemName: "Band hoodie", optionName: "Large", quantity: 1, priceCents: 4000, forName: "The family" }] });
    t.cancels.set("ref-family", true);
    const at = (min: number) => new Date(o.createdAt.getTime() + min * 60_000);
    const state = async (id: string) => (await orders()).find((x) => x.id === id)!.state;
    t.cancels.set(o.providerRef!, true);
    await readBackOrders(at(29));
    expect(await state(o.id)).toBe("waiting");
    t.cancels.set(o.providerRef!, false);
    await readBackOrders(at(31));
    expect(await state(o.id)).toBe("waiting");
    expect(await option()).toMatchObject({ held: 1 });
    t.cancels.set(o.providerRef!, true);
    await readBackOrders(at(46));
    expect([await state(o.id), await state(familys)]).toEqual(["expired", "waiting"]);
    expect(await option()).toMatchObject({ held: 0, stock: 5 });
  });
});
