import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { asc, eq } from "drizzle-orm";

// Stripe and Square, each faked on a local server (tests/helpers/stripe-stub.ts, square-stub.ts). Nothing here reaches
// either, nor Boosters Rocket Connect.
const base = vi.hoisted(() => ({ stripe: "", square: "" }));
vi.mock("@/plugins/stripe/api-base", () => ({ stripeApiBase: () => base.stripe }));
vi.mock("@/plugins/square/hosts", () => ({ squareHosts: () => ({ api: base.square, authorize: `${base.square}/oauth2/authorize` }) }));
vi.mock("@/lib/connect/address", () => ({ connectRelayUrl: () => base.square }));

import { asParent, asStaff, pageOutcome, renderPage, signedOut, type Page } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, setting, storeBagCode, storeCode, storeItem, storeOption, storeOrder, student } from "@/lib/db/schema";
import type { AppStudentId } from "@/lib/families/ids";
import { NO_CODE } from "@/lib/store/code-words";
import { myBag } from "@/lib/store/my-store";
import { readBackOrders } from "@/lib/store/read-back";
import { syncCatalog } from "@/lib/store/sync";
import { storeWhere } from "@/lib/store/where";
import { installedPlugin } from "@/plugins";
import { checkoutAction, putCodeInBagAction, removeCodeAction } from "@/app/(parent)/store/actions";
import { connectOwnKeyAction } from "@/app/staff/(app)/store/stripe/actions";
import { beginStripeCheckout } from "@/plugins/stripe/checkout";
import { POST as webhook } from "@/app/api/store/webhook/[key]/route";
import BagPage from "@/app/(parent)/store/bag/page";
import StoreOrderPage from "@/app/(parent)/store/orders/[orderId]/page";
import DiscountCodesPage from "@/app/staff/(app)/store/codes/page";
import StoreOrdersPage from "@/app/staff/(app)/store/orders/page";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedBagCode, seedBagLine, seedStoreCode, seedStoreWhere } from "../helpers/store";
import { seedSquareConnected, startSquareStub, type SquareStub } from "../helpers/square-stub";
import { startStripeStub, type StripeStub } from "../helpers/stripe-stub";

/**
 * Discount codes, slice C2 (docs/superpowers/specs/2026-12-22-store-discount-codes-design.md): a code works when the
 * club's store is in Stripe or Square. The family pays the lower total on the service's page, the page is used only when
 * the service took off exactly the code's cents, and otherwise it is closed and the bag and its code come back.
 */
let stripe: StripeStub, square: SquareStub;
beforeAll(async () => { stripe = await startStripeStub(); square = await startSquareStub(); base.stripe = stripe.base; base.square = square.base; });
afterAll(async () => { await stripe.close(); await square.close(); });

let a: SeededParent, b: SeededParent, admin: Awaited<ReturnType<typeof seedStaff>>;
const orderOf = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
const orders = () => db.select().from(storeOrder).orderBy(asc(storeOrder.createdAt));
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const bagOf = async (p: SeededParent) => myBag(p.identity.familyId, await storeWhere());
const optionAt = async (sourceId: string) => (await db.select().from(storeOption).where(eq(storeOption.sourceId, sourceId)))[0]!;
const itemAt = async (sourceId: string) => (await db.select().from(storeItem).where(eq(storeItem.sourceId, sourceId)))[0]!;
const studentsOf = async (p: SeededParent) => db.select({ id: student.id }).from(student).where(eq(student.familyId, p.identity.familyId)).orderBy(asc(student.name));
/** Puts pieces of a size in this family's bag, for the family or for its first or second student. */
const put = async (p: SeededParent, sourceId: string, quantity = 1, nth?: number) =>
  seedBagLine({ familyId: p.identity.familyId, optionId: (await optionAt(sourceId)).id, quantity, addedBy: p.identity.parentId, forStudentId: nth === undefined ? null : (await studentsOf(p))[nth]!.id as AppStudentId });
const type = async (p: SeededParent, words: string) => { asParent(p.identity); return putCodeInBagAction(words); };
const press = async (p: SeededParent) => { asParent(p.identity); return checkoutAction((await bagOf(p)).stamp); };
/** Checks out what this parent's bag shows, and answers its order. */
async function checkOut(p: SeededParent) {
  const r = await press(p);
  if (!r.ok) throw new Error(r.errors.join(" "));
  return (await db.select().from(storeOrder).where(eq(storeOrder.familyId, p.identity.familyId)).orderBy(asc(storeOrder.createdAt))).at(-1)!;
}
const orderPage = (id: string) => renderPage(StoreOrderPage as Page, { params: { orderId: id } });

/** One service: a tee in two sizes ($18.00 and $20.00) and a second item, with what its own stub is asked and told. */
type Service = {
  key: "stripe" | "square"; name: string; small: string; large: string; tee: string; other: string; otherCents: number; sorry: string;
  connect(): Promise<void>; stub(): { discountOverride: number | null };
  pay(ref: string, cents: number): void; expire(ref: string): void; dueOn(ref: string): number;
  /** Payment pages a family could still pay on. */
  open(): number;
  forged(ref: string): Request;
  /** Everything the service was sent while a page was made. */
  sent(): string;
};
const NOTHING = "Nothing was charged; your bag is as it was.";
const SERVICES: Service[] = [
  { key: "stripe", name: "Stripe", small: "price_TeeS", large: "price_TeeL", tee: "prod_Tee", other: "price_Pin", otherCents: 500,
    sorry: `Stripe couldn't open a payment page just now. Your bag is as it was: try again in a few minutes. ${NOTHING}`,
    connect: async () => {
      const key = ["sk", "live", "FAKEClubOwnKeyAbcdefghij0123456789"].join("_");
      stripe.keys.set(key, { accountId: "acct_1ClubOwn", name: "Test club", livemode: true });
      stripe.products.push({ id: "prod_Tee", name: "Band T-shirt", description: null }, { id: "prod_Pin", name: "Spirit pin", description: null });
      stripe.prices.push({ id: "price_TeeS", product: "prod_Tee", nickname: "Youth S", unit_amount: 1800, created: 1 }, { id: "price_TeeL", product: "prod_Tee", nickname: "Adult L", unit_amount: 2000, created: 2 },
        { id: "price_Pin", product: "prod_Pin", nickname: null, unit_amount: 500, created: 3 });
      asStaff(admin);
      expect((await connectOwnKeyAction(key)).ok).toBe(true);
    },
    stub: () => stripe,
    pay: (ref, cents) => stripe.pay(ref, { amountTotal: cents }), expire: (ref) => { stripe.sessions.get(ref)!.status = "expired"; }, dueOn: (ref) => stripe.sessions.get(ref)!.amount_total,
    open: () => [...stripe.sessions.values()].filter((s) => s.status === "open").length,
    forged: (ref) => new Request("http://localhost/api/store/webhook/stripe", { method: "POST", headers: { "stripe-signature": `t=${Math.floor(Date.now() / 1000)},v1=${"0".repeat(64)}` },
      body: JSON.stringify({ id: "evt_1", type: "checkout.session.completed", livemode: true, data: { object: { id: ref, object: "checkout.session" } } }) }),
    sent: () => JSON.stringify([...stripe.coupons.values()].map((c) => c.form).concat([...stripe.sessions.values()].map((s) => s.form))),
  },
  { key: "square", name: "Square", small: "VARYM", large: "VARAL", tee: "ITEMSHIRT", other: "VARCAP", otherCents: 1500,
    sorry: `Square isn't taking orders just now. Try again in a few minutes. ${NOTHING}`,
    connect: async () => {
      // Its larger size is on sale here too, not sold out.
      const shirt = square.objects[0] as { item_data: { variations: { item_variation_data: { location_overrides: unknown[] } }[] } };
      shirt.item_data.variations[1]!.item_variation_data.location_overrides = [];
      await seedSquareConnected();
      expect((await syncCatalog(installedPlugin("square")!)).ok).toBe(true);
    },
    stub: () => square,
    pay: (ref, cents) => { square.pay(ref, cents); },
    expire: (ref) => { square.orders.get(ref)!.state = "CANCELED"; }, dueOn: (ref) => square.dueOn(ref),
    open: () => square.links.size,
    forged: (ref) => new Request("http://localhost/api/store/webhook/square", { method: "POST", headers: { "x-square-hmacsha256-signature": "bm90LWEtc2lnbmF0dXJl" },
      body: JSON.stringify({ merchant_id: "MLSTUBMERCHANT1", type: "payment.updated", data: { type: "payment", id: "PAYX", object: { payment: { id: "PAYX", order_id: ref } } } }) }),
    sent: () => JSON.stringify(square.calls.filter((c) => c.path === "/v2/online-checkout/payment-links").map((c) => c.body)),
  },
];

async function storeIn(s: Service) {
  await db.insert(setting).values({ key: "plugins.on", value: [s.key] }).onConflictDoUpdate({ target: setting.key, set: { value: [s.key] } });
  await seedStoreWhere(s.key);
  await s.connect();
  await db.update(storeItem).set({ shown: true }).where(eq(storeItem.source, s.key));
}

beforeEach(async () => {
  await resetDb();
  signedOut();
  stripe.reset(); square.reset();
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  admin = await seedStaff({ email: "admin@club.example", name: "Admin", admin: true });
});

describe.each(SERVICES)("a discount code with the store in $name", (s) => {
  beforeEach(() => storeIn(s));

  it("takes a code for everything off the bag, the payment page and the order, which reads paid at the lower total", async () => {
    await seedStoreCode({ words: "BAND5" });
    await put(a, s.small, 2);
    await put(a, s.other);
    asParent(a.identity);
    expect(await renderPage(BagPage as Page)).toContain("Discount code");
    expect(await type(a, " band5 ")).toEqual({ ok: true, message: "BAND5 takes $5.00 off." });
    const total = 3600 + s.otherCents - 500;
    expect(await bagOf(a)).toMatchObject({ totalCents: total, discount: { words: "BAND5", cents: 500 } });
    const o = await checkOut(a);
    expect(o).toMatchObject({ state: "waiting", payPlugin: s.key, totalCents: total, codeWords: "BAND5", discountCents: 500 });
    expect(await db.select().from(storeBagCode)).toEqual([]);
    expect(s.dueOn(o.providerRef!)).toBe(total);
    s.pay(o.providerRef!, total);
    await readBackOrders();
    expect(await orderOf(o.id)).toMatchObject({ state: "paid", totalCents: total, discountCents: 500 });
    asParent(a.identity);
    const html = await orderPage(o.id);
    expect(html).toContain("BAND5");
    expect(html).toContain("−$5.00");
    asStaff(admin);
    expect(await renderPage(StoreOrdersPage as Page, { searchParams: { show: "all" } })).toContain("BAND5, −");
    expect(await pageOutcome(DiscountCodesPage as Page)).not.toEqual({ notFound: true });
  });

  it("takes an uneven percentage off chosen items only: two sizes of one, one of them for two students", async () => {
    await seedStoreCode({ words: "TEE7", percent: 7, itemIds: [(await itemAt(s.tee)).id] });
    await put(a, s.small, 1, 0);
    await put(a, s.small, 1, 1);
    await put(a, s.large, 1);
    await put(a, s.other, 2);
    await type(a, "TEE7");
    // 7% of $56.00 is $3.92.
    const total = 5600 + 2 * s.otherCents - 392;
    const o = await checkOut(a);
    expect(o).toMatchObject({ totalCents: total, discountCents: 392 });
    expect(s.dueOn(o.providerRef!)).toBe(total);
    s.pay(o.providerRef!, total);
    await readBackOrders();
    expect((await orderOf(o.id)).state).toBe("paid");
  });

  it.each([["none of it", 0], ["a cent too little", 499], ["a cent too much", 501]])("refuses a page that took off %s, closes it, and gives the bag back with its code and its use", async (_what, off) => {
    const codeId = await seedStoreCode({ words: "ONCE", usesMax: 1 });
    await put(a, s.small, 2);
    await type(a, "ONCE");
    s.stub().discountOverride = off;
    expect(await press(a)).toEqual({ ok: false, errors: [s.sorry] });
    expect(s.open()).toBe(0);
    expect((await orders()).map((o) => o.state)).toEqual(["cancelled"]);
    expect(await db.select({ c: storeBagCode.codeId, f: storeBagCode.familyId }).from(storeBagCode)).toEqual([{ c: codeId, f: a.identity.familyId }]);
    expect(await bagOf(a)).toMatchObject({ totalCents: 3100, discount: { words: "ONCE" } });
    expect((await optionAt(s.small)).held).toBe(0);
    // Its one use is still there to take.
    s.stub().discountOverride = null;
    expect((await checkOut(a)).discountCents).toBe(500);
  });

  it("refuses a page that took money off an order with no code", async () => {
    await put(a, s.small);
    s.stub().discountOverride = 100;
    expect(await press(a)).toEqual({ ok: false, errors: [s.sorry] });
    expect(s.open()).toBe(0);
    expect(await db.select().from(storeBagCode)).toEqual([]);
  });

  it("holds a code's last use while its payment page is open, and gives it back when the page expires", async () => {
    await seedStoreCode({ words: "LAST", usesMax: 1 });
    await put(a, s.small); await put(b, s.small);
    expect((await type(a, "LAST")).ok).toBe(true);
    expect((await type(b, "LAST")).ok).toBe(true);
    const seen = (await bagOf(b)).stamp;
    const first = await checkOut(a);
    // B presses with the lower total its page still shows: refused, with nothing ordered and no page made.
    asParent(b.identity);
    expect(await checkoutAction(seen)).toEqual({ ok: false, errors: ["Your bag changed since you opened it. The total is now $18.00. Check it, then check out again."] });
    expect(await orders()).toHaveLength(1);
    expect(s.open()).toBe(1);
    expect(await bagOf(b)).toMatchObject({ discount: null, totalCents: 1800 });
    asParent(b.identity);
    await removeCodeAction();
    expect(await type(b, "LAST")).toEqual({ ok: false, errors: [NO_CODE] });
    s.expire(first.providerRef!);
    await readBackOrders();
    expect((await orderOf(first.id)).state).toBe("expired");
    expect((await type(b, "LAST")).ok).toBe(true);
    expect((await checkOut(b)).totalCents).toBe(1300);
  });

  it("never reads an order paid a cent under its lower total, nor for a forged notice", async () => {
    await seedStoreCode({ words: "BAND5" });
    await put(a, s.small);
    await type(a, "BAND5");
    const o = await checkOut(a);
    s.pay(o.providerRef!, 1299);
    await readBackOrders();
    expect((await orderOf(o.id)).state).toBe("waiting");
    s.pay(o.providerRef!, 1300);
    expect((await webhook(s.forged(o.providerRef!), { params: Promise.resolve({ key: s.key }) })).status).toBe(404);
    expect(await orderOf(o.id)).toMatchObject({ state: "waiting", totalCents: 1300, discountCents: 500 });
  });

  it("gives the price shown to a family already on the payment page when staff end the code", async () => {
    const codeId = await seedStoreCode({ words: "BAND5" });
    await put(a, s.small);
    await type(a, "BAND5");
    const o = await checkOut(a);
    await db.update(storeCode).set({ endedAt: new Date() }).where(eq(storeCode.id, codeId));
    s.pay(o.providerRef!, 1300);
    await readBackOrders();
    expect(await orderOf(o.id)).toMatchObject({ state: "paid", totalCents: 1300, discountCents: 500 });
  });

  it("keeps one family's code, order and discount from another, whatever id it sends", async () => {
    await seedStoreCode({ words: "FORB", amountCents: 111 });
    await put(b, s.small); await put(a, s.small);
    await type(b, "FORB");
    asParent(a.identity);
    await removeCodeAction();
    expect(await bagOf(b)).toMatchObject({ discount: { words: "FORB", cents: 111 } });
    // A sends the stamp of B's bag: its own is checked, and nothing is ordered.
    expect((await checkoutAction((await bagOf(b)).stamp)).ok).toBe(false);
    expect(await orders()).toEqual([]);
    const theirs = await checkOut(b);
    asParent(a.identity);
    expect(await pageOutcome(StoreOrderPage as Page, { params: { orderId: theirs.id } })).toEqual({ notFound: true });
    const mine = await renderPage(BagPage as Page);
    expect(mine).not.toContain("FORB");
    expect(mine).not.toContain("$1.11");
    expect(await bagOf(a)).toMatchObject({ totalCents: 1800, discount: null });
  });

  it("tells the service the code's word, its items and its cents, and nothing else of the code or the family", async () => {
    const codeId = await seedStoreCode({ words: "TEE5", itemIds: [(await itemAt(s.tee)).id], usesMax: 7, endsOn: "2099-12-31" });
    await put(a, s.small, 1, 0);
    await put(a, s.other);
    await type(a, "TEE5");
    await checkOut(a);
    const sent = s.sent();
    expect(sent).toContain("TEE5");
    for (const no of [codeId, "2099", String(a.identity.familyId), a.identity.parentId, a.identity.email, "Alderquist"]) expect(sent).not.toContain(no);
  });

  it("places a free order paid at once, holding its stock and asking the service nothing", async () => {
    const code = await seedStoreCode({ words: "ALLOFIT", percent: 100, usesMax: 1 });
    await put(a, s.other, 2);
    await db.update(storeOption).set({ stock: s.key === "stripe" ? 5 : null }).where(eq(storeOption.sourceId, s.other));
    await type(a, "ALLOFIT");
    const page = await renderPage(BagPage as Page);
    expect(page).toContain("Place your order");
    expect(page).toContain("There&#x27;s nothing to pay.");
    expect(page).not.toContain("before tax");
    expect(page).not.toContain("can&#x27;t be free");
    const calls = [stripe.calls.length, square.calls.length];
    const r = await press(a);
    const [o] = await orders();
    expect(r).toEqual({ ok: true, go: `/store/orders/${o!.id}` });
    expect([stripe.calls.length, square.calls.length]).toEqual(calls);
    expect(o).toMatchObject({ state: "paid", totalCents: 0, discountCents: 2 * s.otherCents, payPlugin: null, providerRef: null, codeId: code });
    if (s.key === "stripe") expect((await optionAt(s.other)).stock! - (await optionAt(s.other)).held).toBe(3);
    expect(await orderPage(o!.id)).toContain("There was nothing to pay.");
    // Its use is taken: the code has none left.
    await put(b, s.other);
    expect((await type(b, "ALLOFIT")).ok).toBe(false);
  });
});

describe("on Stripe alone", () => {
  const s = SERVICES[0]!;
  beforeEach(() => storeIn(s));
  const coupons = () => stripe.calls.filter((c) => c.path.startsWith("/v1/coupons"));

  it("makes one coupon for the order alone, tied to the chosen products, and gives it to the one Session", async () => {
    await seedStoreCode({ words: "TEE5", itemIds: [(await itemAt(s.tee)).id] });
    await put(a, s.small); await put(a, s.large); await put(a, s.other);
    await type(a, "TEE5");
    const o = await checkOut(a);
    expect([...stripe.coupons.values()].map((c) => c.form)).toEqual([{ id: `br-order-${o.id}`, amount_off: "500", currency: "usd", duration: "once", max_redemptions: "1", name: "TEE5", "applies_to[products][0]": "prod_Tee" }]);
    const form = stripe.sessions.get(o.providerRef!)!.form;
    expect(form["discounts[0][coupon]"]).toBe(`br-order-${o.id}`);
    expect(Object.keys(form).some((k) => k.startsWith("allow_promotion_codes"))).toBe(false);
  });

  it("ties a coupon for the whole bag to no product, and makes none with no code, whose Session is asked for as before", async () => {
    await seedStoreCode({ words: "BAND5" });
    await put(a, s.small);
    const plain = await checkOut(a);
    expect(coupons()).toEqual([]);
    expect(Object.keys(stripe.sessions.get(plain.providerRef!)!.form).sort()).toEqual(["cancel_url", "client_reference_id", "expires_at", "line_items[0][price]", "line_items[0][quantity]", "metadata[for]", "metadata[portal_order]",
      "mode", "payment_intent_data[metadata][portal_order]", "submit_type", "success_url"]);
    await put(a, s.small);
    await type(a, "BAND5");
    await checkOut(a);
    expect([...stripe.coupons.values()].map((c) => c.products)).toEqual([null]);
  });

  it("makes no page, never one at full price, for a key that can't make coupons, and the log says why", async () => {
    await seedStoreCode({ words: "BAND5" });
    await put(a, s.small);
    await type(a, "BAND5");
    stripe.refuseCoupons = true;
    // Exactly this: trying again won't help until the club changes its key.
    expect(await press(a)).toEqual({ ok: false, errors: ["This code can't be used right now. Remove it to pay, or ask the club."] });
    expect(stripe.sessions.size).toBe(0);
    expect((await audits("store.order.cancelled")).map((x) => x.after)).toEqual([{ why: "no_payment_page", because: "key_cannot_make_discounts" }]);
    expect(await bagOf(a)).toMatchObject({ totalCents: 1300, discount: { words: "BAND5" } });
    // With no code the same key still sells.
    asParent(a.identity);
    await removeCodeAction();
    expect((await checkOut(a)).totalCents).toBe(1800);
  });

  it.each([[400, undefined], [403, "key_cannot_make_discounts"]])("never says the prices moved when Stripe refuses the coupon on the page (%i)", async (status, because) => {
    await seedStoreCode({ words: "BAND5" });
    await put(a, s.small);
    await type(a, "BAND5");
    stripe.refuseDiscounts = status;
    expect(await press(a)).toEqual({ ok: false, errors: [because ? "This code can't be used right now. Remove it to pay, or ask the club." : s.sorry] });
    expect((await audits("store.order.cancelled")).map((x) => x.after)).toEqual([{ why: "no_payment_page", ...(because ? { because } : {}) }]);
    expect(stripe.coupons.size).toBe(0);
    expect(await bagOf(a)).toMatchObject({ discount: { words: "BAND5" } });
  });

  it("makes no page for an order whose total isn't its lines less its code with its shipping", async () => {
    const line = { optionSourceId: "price_TeeS", itemName: "Band T-shirt", optionName: "Youth S", quantity: 1, priceCents: 1800, forName: "The family" };
    const order = { reference: "0a0a0a0a-0000-4000-8000-000000000001", lines: [line], totalCents: 2300, shipCents: null, shipTo: null, discount: null, holdMs: null, returnUrl: "http://localhost:3000/store" };
    for (const wrong of [order, { ...order, shipCents: 400 }, { ...order, shipCents: 500, discount: { words: "BAND5", cents: 100, on: [{ line: 0, itemSourceId: "prod_Tee", cents: 100 }] } }]) {
      expect((await beginStripeCheckout(wrong)).ok).toBe(false);
    }
    expect(stripe.sessions.size).toBe(0);
  });

  it("deletes the coupon once the order is paid, expired, or given no page, and never fails for one it can't delete", async () => {
    await seedStoreCode({ words: "BAND5" });
    const go = async () => { await put(a, s.small); await type(a, "BAND5"); return checkOut(a); };
    const paid = await go();
    expect(stripe.coupons.size).toBe(1);
    await readBackOrders();
    expect(stripe.coupons.size).toBe(1);
    stripe.pay(paid.providerRef!);
    await readBackOrders();
    expect((await orderOf(paid.id)).state).toBe("paid");
    expect(stripe.coupons.size).toBe(0);
    const expired = await go();
    s.expire(expired.providerRef!);
    await readBackOrders();
    expect(stripe.coupons.size).toBe(0);
    // Not paid in a day: the page closed by the worker, then the coupon.
    const old = await go();
    await db.update(storeOrder).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(storeOrder.id, old.id));
    await readBackOrders();
    expect((await orderOf(old.id)).state).toBe("expired");
    expect(stripe.coupons.size).toBe(0);
    await put(a, s.small); await type(a, "BAND5");
    stripe.discountOverride = 0;
    expect((await press(a)).ok).toBe(false);
    expect(stripe.coupons.size).toBe(0);
    stripe.discountOverride = null; stripe.failCouponDelete = true;
    const left = await checkOut(a);
    stripe.pay(left.providerRef!);
    await readBackOrders();
    expect((await orderOf(left.id)).state).toBe("paid");
    expect(stripe.coupons.size).toBe(1);
    const tries = coupons().filter((c) => c.verb === "DELETE").length;
    await readBackOrders();
    expect(coupons().filter((c) => c.verb === "DELETE")).toHaveLength(tries);
  });

  it("never puts a code back over one the family put in while the page was being made", async () => {
    await seedStoreCode({ words: "FIRST" });
    const second = await seedStoreCode({ words: "SECOND", amountCents: 200 });
    await put(a, s.small);
    await type(a, "FIRST");
    stripe.discountOverride = 0;
    stripe.beforeSession = () => seedBagCode({ familyId: a.identity.familyId, codeId: second, addedBy: a.identity.parentId });
    expect((await press(a)).ok).toBe(false);
    expect(await bagOf(a)).toMatchObject({ totalCents: 1600, discount: { words: "SECOND" } });
  });
});

describe("on Square alone", () => {
  const s = SERVICES[1]!;
  beforeEach(() => storeIn(s));
  const body = () => square.calls.filter((c) => c.path === "/v2/online-checkout/payment-links").at(-1)!.body as { order: Record<string, unknown> & { line_items: Record<string, unknown>[] }; checkout_options: Record<string, unknown> };

  it("puts the code's cents on the lines it is for, a line that gets none named on none, and turns Square's own coupons off", async () => {
    await seedStoreCode({ words: "PENNY", amountCents: 2, itemIds: [(await itemAt(s.tee)).id] });
    await put(a, s.small, 1, 0); await put(a, s.small, 1, 1); await put(a, s.large); await put(a, s.other);
    await type(a, "PENNY");
    await checkOut(a);
    const { order, checkout_options } = body();
    const discounts = order.discounts as { uid: string; amount_money: { amount: number } }[];
    expect(discounts.reduce((n, d) => n + d.amount_money.amount, 0)).toBe(2);
    expect(discounts).toHaveLength(2);
    for (const d of discounts) expect(d).toMatchObject({ name: "PENNY", type: "FIXED_AMOUNT", scope: "LINE_ITEM", amount_money: { amount: 1, currency: "USD" } });
    expect(order.line_items.flatMap((l) => (l.applied_discounts as { discount_uid: string }[] | undefined ?? []).map((x) => x.discount_uid)).sort()).toEqual(discounts.map((d) => d.uid).sort());
    expect(order.line_items.find((l) => l.catalog_object_id === s.other)).not.toHaveProperty("applied_discounts");
    expect(order.pricing_options).toEqual({ auto_apply_taxes: true });
    expect(checkout_options).toMatchObject({ enable_coupon: false, enable_loyalty: false });
  });

  it("adds tax to the lower total: before tax in the bag, and on the paid order the total, the tax and what was taken", async () => {
    square.taxes.set(s.small, { percent: 7.5 });
    await seedStoreCode({ words: "BAND5" });
    await put(a, s.small, 2);
    await type(a, "BAND5");
    const bag = await renderPage(BagPage as Page);
    expect(bag).toContain("Total before tax");
    expect(bag).toContain("$31.00");
    const o = await checkOut(a);
    // $36.00 less $5.00 is $31.00, and 7.5% of that $2.33: not of $36.00.
    expect(square.dueOn(o.providerRef!)).toBe(3333);
    square.pay(o.providerRef!, 3333);
    await readBackOrders();
    expect(await orderOf(o.id)).toMatchObject({ state: "paid", totalCents: 3100, discountCents: 500, takenCents: 3333, taxCents: 233 });
    asParent(a.identity);
    const html = await orderPage(o.id);
    for (const words of ["BAND5", "−$5.00", "$2.33", "$33.33"]) expect(html).toContain(words);
  });

  it("takes the lower total and no more when the tax is already in the price", async () => {
    square.taxes.set(s.small, { percent: 7.5, included: true });
    await seedStoreCode({ words: "BAND5" });
    await put(a, s.small, 2);
    await type(a, "BAND5");
    const o = await checkOut(a);
    square.pay(o.providerRef!, square.dueOn(o.providerRef!));
    await readBackOrders();
    expect(await orderOf(o.id)).toMatchObject({ state: "paid", totalCents: 3100, takenCents: 3100, taxCents: 216 });
    asParent(a.identity);
    expect(await orderPage(o.id)).toContain("Includes $2.16 sales tax.");
  });

  it("refuses a free order of a size Square counts, which would never hear of it, and leaves the bag and the code", async () => {
    await seedStoreCode({ words: "ALLOFIT", percent: 100 });
    await put(a, s.small); await put(a, s.other);
    await type(a, "ALLOFIT");
    const calls = square.calls.length;
    // Said in the bag, before anything is pressed.
    const words = "Band <b>T-shirt</b>, Youth M can't be free. Remove the code to pay for it, or ask the club.";
    expect((await bagOf(a)).cantBeFree).toBe(words);
    const page = await renderPage(BagPage as Page);
    expect(page).toContain("Youth M can&#x27;t be free. Remove the code to pay for it, or ask the club.");
    expect(page).not.toContain("There&#x27;s nothing to pay.");
    expect(page).toMatch(/<button[^>]*aria-disabled="true"[^>]*>(<[^>]+>)*Place your order/);
    // And refused by the server for a press that comes anyway.
    expect(await press(a)).toEqual({ ok: false, errors: [words] });
    expect(square.calls).toHaveLength(calls);
    expect(await orders()).toEqual([]);
    expect(await bagOf(a)).toMatchObject({ totalCents: 0, discount: { words: "ALLOFIT" } });
    expect((await optionAt(s.small)).held).toBe(0);
  });
});
