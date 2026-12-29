import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { createHmac } from "node:crypto";
import { asc, eq } from "drizzle-orm";

// Dues on Square (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, slice D3; docs/agents/dues.md): the
// real plugin behind the core's own dues code, against a stand-in for Square's API and Boosters Rocket Connect's Square
// routes (tests/helpers/square-stub.ts). Nothing here reaches the real Square.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/square/hosts", () => ({ squareHosts: () => ({ api: stubBase.url, authorize: `${stubBase.url}/oauth2/authorize` }) }));
vi.mock("@/lib/connect/address", () => ({ connectRelayUrl: () => stubBase.url }));

import { asParent, asStaff, pageOutcome, renderPage, signedOut, type Page } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, duesPayment, setting, squareConnection, squarePaymentLink, storeItem, storeOption, storeOrder, student } from "@/lib/db/schema";
import { runDuesJob } from "@/lib/dues/job";
import { duesOwed, duesStamp } from "@/lib/dues/my-dues";
import { readBackDues } from "@/lib/dues/read-back";
import { setDuesService } from "@/lib/dues/set-service";
import type { AppStudentId } from "@/lib/families/ids";
import { healthReport } from "@/lib/health/report";
import { loadMySeason } from "@/lib/seasons/my-season";
import { checkoutBag } from "@/lib/store/bag";
import { runStoreJob } from "@/lib/store/job";
import { myBag } from "@/lib/store/my-store";
import { readBackOrders } from "@/lib/store/read-back";
import { syncCatalog } from "@/lib/store/sync";
import { storeWhere } from "@/lib/store/where";
import { installedPlugin } from "@/plugins";
import { beginSquareConnect, type SquareOp } from "@/plugins/square/connection";
import { cancelDuesAction, checkDuesAction, startDuesAction } from "@/app/(parent)/season/pay/actions";
import PaymentPage from "@/app/(parent)/season/pay/[paymentId]/page";
import StorePage from "@/app/(parent)/store/page";
import { GET as callback } from "@/app/api/square/callback/route";
import { POST as webhook } from "@/app/api/store/webhook/[key]/route";
import IntegrationsPage from "@/app/staff/(app)/settings/integrations/page";
import SquareSettingsPage from "@/app/staff/(app)/settings/square/page";
import { staffMenu } from "@/app/staff/(app)/staff-menu";
import { staffEntries } from "@/app/staff/(app)/staff-entries";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedParentIn, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedSeason, type SeededSeason } from "../helpers/season";
import { seedBagLine } from "../helpers/store";
import { relayForwardHeaders, seedRelayRegistered, seedSquareConnected, startSquareStub, STUB_LOCATION, STUB_MERCHANT, type SquareStub } from "../helpers/square-stub";

vi.setConfig({ testTimeout: 40_000 });
const CAMP = "Band camp fee", FAMILY_FEE = "Family membership", LINKS = "/v2/online-checkout/payment-links";
const NOT_NOW = "Square isn't taking payments just now. Try again in a few minutes. Nothing was charged.";

let stub: SquareStub;
beforeAll(async () => { stub = await startSquareStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const square = installedPlugin("square")!;
const begin = square.slots["dues.checkout"]!.begin, payments = square.slots["dues.payments"]!, orders = square.slots["store.orders"]!;
let a: SeededParent, b: SeededParent, admin: Awaited<ReturnType<typeof seedStaff>>, season: SeededSeason;
const op = (): SquareOp => ({ actor: { door: "staff", id: admin.id, label: admin.email }, ip: null, permission: "Settings.Store.ReadWrite", staffUserId: admin.id });
const put = (key: string, value: unknown) => db.insert(setting).values({ key, value }).onConflictDoUpdate({ target: setting.key, set: { value } });
/** What Square is used for: the store's place, and whether dues are paid on it. */
async function used(where: string, dues = true): Promise<void> {
  await put("store.where", { where });
  await put("dues.service", { service: dues ? "square" : "none" });
  await put("plugins.on", ["square"]);
}
const owedBy = async (p: SeededParent) => (await duesOwed(p.identity.familyId))!;
const stampOf = async (p: SeededParent) => duesStamp("square", await owedBy(p));
const keyOf = async (p: SeededParent, title: string) => (await owedBy(p)).find((l) => l.title === title)!.key;
const row = async (id: string) => (await db.select().from(duesPayment).where(eq(duesPayment.id, id)))[0]!;
const all = () => db.select().from(duesPayment).orderBy(asc(duesPayment.createdAt));
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action));
const wordsFor = async (p: SeededParent, title: string) => (await loadMySeason(p.identity))!.steps.flatMap((s) => [s.family, ...s.students.map((x) => x.lines)].flat()).filter((l) => l.title === title).map((l) => l.words);
const linkCalls = (method: string) => stub.calls.filter((c) => c.method === method && c.path.startsWith(LINKS));
/** Starts a payment as this parent, and answers its row. */
async function started(p: SeededParent, ticks: [string, string][]) {
  asParent(p.identity);
  const r = await startDuesAction(await Promise.all(ticks.map(async ([title, amount]) => ({ key: await keyOf(p, title), amount }))), await stampOf(p));
  if (!r.ok) throw new Error(r.errors.join(" "));
  expect(r.go).toMatch(/^https:\/\/square\.link\/u\/LINK\d+$/);
  return (await all()).at(-1)!;
}
const aged = (id: string) => db.update(duesPayment).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(duesPayment.id, id));

const notice = (o: { orderId: string; merchant?: string }) => JSON.stringify({ merchant_id: o.merchant ?? STUB_MERCHANT, type: "payment.updated", event_id: "e1",
  data: { type: "payment", id: "PAYX", object: { payment: { id: "PAYX", order_id: o.orderId, status: "COMPLETED", amount_money: { amount: 999999, currency: "USD" } } } } });
const signed = (body: string, key = "stub-signature-key") => ({ "x-square-hmacsha256-signature": createHmac("sha256", key).update(`http://localhost:3000/api/store/webhook/square${body}`).digest("base64") });
const post = async (body: string, headers: Record<string, string>) => (await webhook(new Request("http://localhost/api/store/webhook/square", { method: "POST", body, headers }), { params: Promise.resolve({ key: "square" }) })).status;

beforeEach(async () => {
  await resetDb();
  signedOut();
  stub.reset();
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  admin = await seedStaff({ email: "admin@club.example", name: "Dana Lee", admin: true });
  season = await seedSeason({ name: "Fall 2026", steps: [{ name: "Fees", requirements: [
    { title: CAMP, kind: "payment", appliesTo: "student", owedCents: 15000 },
    { title: FAMILY_FEE, kind: "payment", appliesTo: "family", owedCents: 900 },
  ] }] });
  await used("none");
  await seedSquareConnected();
});

describe("the payment page", () => {
  it("is one link with a named amount for each line, asking for nothing that changes the total, and tells Square no more than it needs", async () => {
    const p = await started(a, [[CAMP, "150"], [FAMILY_FEE, "9"]]);
    expect(linkCalls("POST").map((c) => c.body)).toEqual([{
      idempotency_key: `br-dues-${p.id}`,
      order: { location_id: STUB_LOCATION, reference_id: p.id, line_items: [
        { name: "Band camp fee, for Aurelio", quantity: "1", base_price_money: { amount: 15000, currency: "USD" } },
        { name: FAMILY_FEE, quantity: "1", base_price_money: { amount: 900, currency: "USD" } },
      ], pricing_options: { auto_apply_taxes: false, auto_apply_discounts: false } },
      checkout_options: { redirect_url: `http://localhost:3000/season/pay/${p.id}`, ask_for_shipping_address: false, allow_tipping: false, enable_coupon: false, enable_loyalty: false, accepted_payment_methods: { bank_account: false } },
    }]);
    const sent = JSON.stringify(linkCalls("POST")), [child] = await db.select().from(student).where(eq(student.familyId, a.identity.familyId)).orderBy(asc(student.name));
    for (const never of [a.identity.email, "Alderquist", String(a.identity.familyId), a.identity.parentId, String(child!.id)]) expect(sent).not.toContain(never);
    expect(await db.select().from(squarePaymentLink)).toEqual([expect.objectContaining({ squareOrderId: p.providerRef, orderId: null, duesPaymentId: p.id, merchantId: STUB_MERCHANT, locationId: STUB_LOCATION })]);
    expect(stub.calls.some((c) => c.path.startsWith("/v2/catalog"))).toBe(false);
  });

  it("carries the club's fee as a line of its own, and a retry of the same payment makes no second page", async () => {
    const { ask, id } = await withFee();
    const first = await begin(ask), again = await begin(ask);
    expect(first.ok).toBe(true);
    expect(again).toEqual(first);
    expect(stub.links.size).toBe(1);
    expect(linkCalls("DELETE")).toEqual([]);
    const lines = (linkCalls("POST")[0]!.body as { order: { line_items: { name: string; base_price_money: { amount: number } }[] } }).order.line_items;
    expect(lines.map((l) => [l.name, l.base_price_money.amount])).toEqual([["Band camp fee, for Aurelio", 15000], [FAMILY_FEE, 900], ["Online payment fee", 400]]);
    // Two lines and a fee, paid.
    if (!first.ok) return;
    await db.update(duesPayment).set({ providerRef: first.providerRef }).where(eq(duesPayment.id, id));
    stub.pay(first.providerRef, stub.dueOn(first.providerRef));
    await runDuesJob(new Date());
    expect(await row(id)).toMatchObject({ state: "paid", takenCents: 16300, totalCents: 16300 });
  });

  it("is refused, with the link deleted, when Square's order isn't the one asked for", async () => {
    asParent(a.identity);
    const press = async () => startDuesAction([{ key: await keyOf(a, CAMP), amount: "150" }], await stampOf(a));
    stub.priceDrift = 100;
    expect(await press()).toEqual({ ok: false, errors: [NOT_NOW] });
    stub.priceDrift = 0;
    // Each line as asked, but a tax put on top: the total alone tells.
    stub.customTax = { percent: 7.5, always: true };
    expect(await press()).toEqual({ ok: false, errors: [NOT_NOW] });
    expect(linkCalls("DELETE")).toHaveLength(2);
    expect(stub.links.size).toBe(0);
    expect((await all()).map((p) => p.state)).toEqual(["closed", "closed"]);
    expect(await db.select().from(squarePaymentLink)).toEqual([]);
    // A tax the club set for custom amounts isn't asked for, so it changes nothing.
    stub.customTax = { percent: 7.5 };
    expect((await press()).ok).toBe(true);
  });

  it("is deleted at Square when it can't be kept here", async () => {
    const { ask } = await withFee();
    // No such payment, so the database refuses the link's row.
    expect(await begin({ ...ask, reference: "00000000-0000-4000-8000-000000000000" })).toMatchObject({ ok: false });
    expect(linkCalls("DELETE")).toHaveLength(1);
    expect(stub.links.size).toBe(0);
  });

  it("asks Square nothing for amounts that don't add up", async () => {
    const { ask } = await withFee();
    expect((await begin({ ...ask, totalCents: ask.totalCents + 1 })).ok).toBe(false);
    expect((await begin({ ...ask, lines: [], totalCents: ask.feeCents })).ok).toBe(false);
    expect(stub.calls).toEqual([]);
  });

  it("says so in words about dues when Square doesn't answer or isn't connected, and nothing is charged", async () => {
    asParent(a.identity);
    const press = async () => startDuesAction([{ key: await keyOf(a, CAMP), amount: "150" }], await stampOf(a));
    stub.failNext = 500;
    expect(await press()).toEqual({ ok: false, errors: [NOT_NOW] });
    await db.delete(squareConnection);
    stub.calls = [];
    expect(await press()).toEqual({ ok: false, errors: ["You can't pay online right now. Please pay the club directly."] });
    expect(stub.calls).toEqual([]);
    // Not connected is known before a payment is started (duesTakenOn()), so there is no second one.
    expect((await all()).map((p) => p.state)).toEqual(["closed"]);
    // Disconnected just after: the slot says so itself, and asks Square nothing.
    expect(await begin((await withFee()).ask)).toEqual({ ok: false, words: "You can't pay online right now. Please pay the club directly." });
    expect(stub.calls).toEqual([]);
  });

  it("is one when two guardians press at once", async () => {
    const other = await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Second Guardian", email: "second@family-a.example" });
    await used("none");
    const { startDuesPayment } = await import("@/lib/dues/mine");
    const ticks = [{ key: await keyOf(a, CAMP), amount: "150" }], stamp = await stampOf(a);
    const both = await Promise.all([a, other].map((p) => startDuesPayment({ familyId: p.identity.familyId, parentId: p.identity.parentId, email: p.identity.email, ip: null }, ticks, stamp)));
    expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(linkCalls("POST")).toHaveLength(1);
    expect(stub.links.size).toBe(1);
  });
});

/** Family A's payment of two lines with a $4.00 fee, as D2 will start one, and what the core would hand the slot. */
async function withFee() {
  const [p] = await db.insert(duesPayment).values({ familyId: a.identity.familyId, startedBy: a.identity.parentId, duesCents: 15900, feeCents: 400, totalCents: 16300, plugin: "square" }).returning({ id: duesPayment.id });
  return { id: p!.id, ask: { reference: p!.id, returnUrl: `http://localhost:3000/season/pay/${p!.id}`, feeCents: 400, totalCents: 16300, lines: [{ title: "Band camp fee, for Aurelio", cents: 15000 }, { title: FAMILY_FEE, cents: 900 }] } };
}

describe("reading back", () => {
  it("a notice from Square, or passed on by the relay, makes a payment paid once Square says so", async () => {
    const p = await started(a, [[CAMP, "150"]]);
    const body = notice({ orderId: p.providerRef! });
    expect(await post(body, signed(body))).toBe(200);
    expect((await row(p.id)).state).toBe("open");
    stub.pay(p.providerRef!, 15000);
    expect(await post(body, signed(body))).toBe(200);
    expect(await row(p.id)).toMatchObject({ state: "paid", takenCents: 15000 });

    await db.delete(squareConnection);
    await seedRelayRegistered(stub);
    await seedSquareConnected({ mode: "relay" });
    const second = await started(b, [[CAMP, "150"]]);
    stub.pay(second.providerRef!, 15000);
    const passed = notice({ orderId: second.providerRef! });
    expect(await post(passed, signed(passed))).toBe(404);
    expect((await row(second.id)).state).toBe("open");
    expect(await post(passed, await relayForwardHeaders("/api/store/webhook/square", passed))).toBe(200);
    expect((await row(second.id)).state).toBe("paid");
  });

  it("one part leaves the line to pay, and a second makes it paid", async () => {
    const one = await started(a, [[CAMP, "60"]]);
    stub.pay(one.providerRef!, 6000);
    await checkDuesAction(one.id);
    expect((await wordsFor(a, CAMP))[0]).toBe("$90.00 left of $150.00");
    const two = await started(a, [[CAMP, "90"]]);
    stub.pay(two.providerRef!, 9000);
    await checkDuesAction(two.id);
    expect((await wordsFor(a, CAMP))[0]).toBe("Paid");
  });

  it.each(["nothing", "payment", "all"] as const)("a refund makes the line owed again, a part of it only its part, whatever it lowers at Square (%s)", async (lowers) => {
    stub.refundLowers = lowers;
    const p = await started(a, [[CAMP, "150"]]);
    const paid = stub.pay(p.providerRef!, 15000);
    await checkDuesAction(p.id);
    stub.refund(paid, 7500);
    await readBackDues();
    expect(await row(p.id)).toMatchObject({ state: "paid", takenCents: 15000, refundedCents: 7500 });
    expect((await wordsFor(a, CAMP))[0]).toBe("$75.00 left of $150.00");
    stub.refund(paid, 15000);
    await readBackDues();
    expect(await row(p.id)).toMatchObject({ state: "refunded", refundedCents: 15000 });
    expect((await wordsFor(a, CAMP))[0]).toBe("$150.00 owed");
  });

  it("a short payment is never paid, nor one in another currency", async () => {
    const p = await started(a, [[CAMP, "150"]]);
    const paid = stub.pay(p.providerRef!, 14999);
    await checkDuesAction(p.id);
    expect(await row(p.id)).toMatchObject({ state: "open", takenCents: 14999 });
    stub.payments.get(paid)!.amount_money = { amount: 15000, currency: "CAD" };
    await checkDuesAction(p.id);
    expect((await row(p.id)).state).toBe("open");
    expect(await payments.states([p.providerRef!])).toEqual(new Map());
    expect(await payments.cancel(p.providerRef!)).toBe(false);
  });

  it("finds the payment by the tender's own id when Square leaves payment_id out, and believes no other order's payment", async () => {
    const p = await started(a, [[CAMP, "150"]]);
    const paid = stub.pay(p.providerRef!, 15000), order = stub.orders.get(p.providerRef!)!;
    stub.payments.get(paid)!.order_id = "SQANOTHER";
    expect(await payments.states([p.providerRef!])).toEqual(new Map());
    stub.payments.get(paid)!.order_id = order.id;
    delete (order.tenders![0] as { payment_id?: string }).payment_id;
    expect((await payments.states([p.providerRef!])).get(p.providerRef!)).toEqual({ state: "paid", takenCents: 15000, refundedCents: 0 });
  });

  it.each((["nothing", "payment", "all"] as const).flatMap((lowers) => [[lowers, 7500], [lowers, 14999]] as const))("a short payment staff refund reads refunded, never paid (%s, %i)", async (lowers, cents) => {
    stub.refundLowers = lowers;
    const p = await started(a, [[CAMP, "150"]]);
    const paid = stub.pay(p.providerRef!, cents);
    await checkDuesAction(p.id);
    expect(await row(p.id)).toMatchObject({ state: "open", takenCents: cents });
    stub.refund(paid, cents);
    await readBackDues();
    expect(await row(p.id)).toMatchObject({ state: "refunded", takenCents: cents, refundedCents: cents });
    expect((await wordsFor(a, CAMP))[0]).toBe("$150.00 owed");
  });

  it("two halves that make the payment, both refunded, read refunded", async () => {
    const p = await started(a, [[CAMP, "150"]]);
    for (const id of [stub.pay(p.providerRef!, 7500), stub.pay(p.providerRef!, 7500)]) stub.refund(id, 7500);
    expect((await payments.states([p.providerRef!])).get(p.providerRef!)).toEqual({ state: "refunded", takenCents: 15000, refundedCents: 15000 });
  });

  it.each(["nothing", "payment", "all"] as const)("two payments that each cover it, with one refunded, are left for a person (%s)", async (lowers) => {
    stub.refundLowers = lowers;
    const p = await started(a, [[CAMP, "150"]]);
    stub.refund(stub.pay(p.providerRef!, 15000), 15000);
    stub.pay(p.providerRef!, 15000);
    expect(await payments.states([p.providerRef!])).toEqual(new Map());
  });

  it("a refund before the portal first reads the payment is still a refund of all that was paid", async () => {
    stub.refundLowers = "all";
    const p = await started(a, [[CAMP, "150"]]);
    stub.refund(stub.pay(p.providerRef!, 15000), 5000);
    await checkDuesAction(p.id);
    expect(await row(p.id)).toMatchObject({ state: "paid", takenCents: 15000, refundedCents: 5000 });
  });

  it("refunds that don't add up to the payment are left for Health to say, never guessed", async () => {
    const p = await started(a, [[CAMP, "150"]]);
    const paid = stub.pay(p.providerRef!, 15000);
    stub.refund(paid, 5000);
    stub.payments.get(paid)!.amount_money = { amount: 12000, currency: "USD" };
    expect(await payments.states([p.providerRef!])).toEqual(new Map());
    const says = async () => (await healthReport()).find((l) => l.key === "square")!.says;
    expect(await says()).toBe("The portal couldn't read a dues payment on Square. Compare Dues payments with Square.");
    expect((await healthReport()).find((l) => l.key === "square")!.fix).toEqual({ href: "/staff/payments", label: "Open Dues payments" });
    // Taken back once that payment is read; a failed renewal's words are never written over.
    stub.payments.get(paid)!.amount_money = { amount: 15000, currency: "USD" };
    expect((await payments.states([p.providerRef!])).size).toBe(1);
    expect(await says()).toMatch(/^Connected/);
    await db.update(squareConnection).set({ lastError: "refresh_unauthorized", lastErrorAt: new Date() });
    stub.payments.get(paid)!.amount_money = { amount: 12000, currency: "USD" };
    expect((await payments.states([p.providerRef!])).size).toBe(0);
    expect((await db.select().from(squareConnection))[0]!.lastError).toBe("refresh_unauthorized");
  });

  it.each([404, 400])("one payment Square won't give (%i) doesn't keep another family's from being read", async (status) => {
    const lost = await started(a, [[CAMP, "150"]]), fine = await started(b, [[CAMP, "150"]]);
    stub.withheld.set(stub.pay(lost.providerRef!, 15000), status);
    stub.pay(fine.providerRef!, 15000);
    await readBackDues();
    expect((await row(lost.id)).state).toBe("open");
    expect((await row(fine.id)).state).toBe("paid");
    expect(await payments.cancel(lost.providerRef!)).toBe(false);
  });

  it("a failure at Square is thrown, never read as unpaid or closed", async () => {
    const p = await started(a, [[CAMP, "150"]]);
    stub.pay(p.providerRef!, 15000);
    stub.failNext = 503;
    await expect(payments.states([p.providerRef!])).rejects.toThrow();
    stub.failNext = 503;
    expect(await payments.cancel(p.providerRef!)).toBe(false);
    stub.failNext = 503;
    expect(await readBackDues()).toMatchObject({ failed: 1, changed: 0 });
    expect((await row(p.id)).state).toBe("open");
    await readBackDues();
    expect((await row(p.id)).state).toBe("paid");
  });

  it("a bank transfer that turns up anyway is on its way until it is in", async () => {
    const p = await started(a, [[CAMP, "150"]]);
    const paid = stub.pay(p.providerRef!, 15000, "PENDING", "BANK_ACCOUNT");
    await checkDuesAction(p.id);
    expect((await row(p.id)).state).toBe("clearing");
    expect(await payments.cancel(p.providerRef!)).toBe(false);
    stub.payments.get(paid)!.status = "COMPLETED";
    await checkDuesAction(p.id);
    expect((await row(p.id)).state).toBe("paid");
  });

  it("changes nothing for a forged notice, another seller's, or an order the portal didn't make", async () => {
    const p = await started(a, [[CAMP, "150"]]);
    stub.pay(p.providerRef!, 15000);
    const body = notice({ orderId: p.providerRef! }), elsewhere = notice({ orderId: p.providerRef!, merchant: "MLANOTHERSELLER" });
    for (const [text, headers] of [[body, {}], [body, signed(body, "another-key")], [elsewhere, signed(elsewhere)]] as const) expect(await post(text, headers)).toBe(404);
    stub.orders.set("SQTABLESALE", { id: "SQTABLESALE", location_id: STUB_LOCATION, state: "OPEN", reference_id: p.id });
    stub.pay("SQTABLESALE", 15000);
    const table = notice({ orderId: "SQTABLESALE" });
    stub.calls = [];
    expect(await post(table, signed(table))).toBe(200);
    expect(stub.calls).toEqual([]);
    expect(await payments.states(["SQTABLESALE"])).toEqual(new Map());
    expect((await row(p.id)).state).toBe("open");
  });

  it("answers only at the seller and location the payment was made at", async () => {
    const p = await started(a, [[CAMP, "150"]]);
    stub.pay(p.providerRef!, 15000);
    for (const change of [{ merchantId: "MLOTHER" }, { locationId: "LOTHER" }]) {
      await db.update(squareConnection).set(change);
      expect(await payments.states([p.providerRef!])).toEqual(new Map());
      expect(await payments.cancel(p.providerRef!)).toBe(false);
      await db.update(squareConnection).set({ merchantId: STUB_MERCHANT, locationId: STUB_LOCATION });
    }
    expect((await payments.states([p.providerRef!])).size).toBe(1);
  });
});

describe("closing a payment", () => {
  it("one abandoned closes after a day, and only once Square closed it", async () => {
    const p = await started(a, [[CAMP, "150"]]);
    await runDuesJob(new Date());
    expect((await row(p.id)).state).toBe("open");
    await aged(p.id);
    // Square says the link is gone, but its order isn't canceled.
    const order = stub.orders.get(p.providerRef!)!, link = [...stub.links.values()][0]!;
    stub.links.delete(link.id);
    await readBackDues();
    expect((await row(p.id)).state).toBe("open");
    stub.links.set(link.id, link);
    await readBackDues();
    expect(order.state).toBe("CANCELED");
    expect((await row(p.id)).state).toBe("closed");
    expect((await payments.states([p.providerRef!])).get(p.providerRef!)).toEqual({ state: "expired" });
  });

  it("a declined card doesn't hold the family's dues, and a payment not finished does", async () => {
    const p = await started(a, [[CAMP, "150"]]);
    stub.pay(p.providerRef!, 15000, "FAILED");
    await checkDuesAction(p.id);
    expect((await row(p.id)).state).toBe("open");
    const trying = stub.pay(p.providerRef!, 15000, "APPROVED");
    expect((await cancelDuesAction(p.id)).ok).toBe(false);
    expect(linkCalls("DELETE")).toEqual([]);
    stub.payments.get(trying)!.status = "CANCELED";
    expect(await cancelDuesAction(p.id)).toEqual({ ok: true, message: "This payment is canceled." });
    expect((await row(p.id)).state).toBe("closed");
    expect((await started(a, [[CAMP, "150"]])).id).not.toBe(p.id);
  });

  it("many declined cards don't strand a payment: the next try that goes through is paid", async () => {
    const p = await started(a, [[CAMP, "150"]]);
    for (let i = 0; i < 25; i++) stub.pay(p.providerRef!, 15000, "FAILED");
    stub.pay(p.providerRef!, 15000);
    await checkDuesAction(p.id);
    expect((await row(p.id)).state).toBe("paid");
  });

  it("one paid just before Cancel is paid, not closed", async () => {
    const p = await started(a, [[CAMP, "150"]]);
    stub.pay(p.providerRef!, 15000);
    await cancelDuesAction(p.id);
    expect((await row(p.id)).state).toBe("paid");
    expect(linkCalls("DELETE")).toEqual([]);
  });
});

describe("one family and another", () => {
  it("family A can't start, see, check or cancel family B's payment, with B's ids in every field", async () => {
    const theirs = await started(b, [[CAMP, "150"]]);
    stub.pay(theirs.providerRef!, 15000);
    const [child] = await db.select({ id: student.id }).from(student).where(eq(student.familyId, b.identity.familyId)).orderBy(asc(student.name));
    const camp = season.requirementIds[CAMP]!, before = await all();
    asParent(a.identity);
    stub.calls = [];
    for (const key of [`${camp}|${child!.id as AppStudentId}`, `${camp}|${b.identity.familyId}`, `${theirs.id}|family`, theirs.providerRef!]) {
      for (const stamp of [await stampOf(a), await stampOf(b)]) expect((await startDuesAction([{ key, amount: "150" }], stamp)).ok).toBe(false);
    }
    const nobody = "00000000-0000-4000-8000-000000000000";
    for (const id of [theirs.id, theirs.providerRef!]) expect(await pageOutcome(PaymentPage as Page, { params: { paymentId: id } })).toEqual({ notFound: true });
    expect(await checkDuesAction(theirs.id)).toEqual(await checkDuesAction(nobody));
    expect(await cancelDuesAction(theirs.id)).toEqual(await cancelDuesAction(nobody));
    expect(stub.calls).toEqual([]);
    expect(await all()).toEqual(before);
    asParent(b.identity);
    await checkDuesAction(theirs.id);
    expect((await wordsFor(b, CAMP))[0]).toBe("Paid");
    expect((await wordsFor(a, CAMP))[0]).toBe("$150.00 owed");
  });
});

describe("the store and dues on one Square", () => {
  it("a notice for one changes nothing of the other, and neither slot answers for the other's", async () => {
    await used("square");
    await syncCatalog(square);
    await db.update(storeItem).set({ shown: true }).where(eq(storeItem.source, "square"));
    const [cap] = await db.select().from(storeOption).where(eq(storeOption.sourceId, "VARCAP"));
    await seedBagLine({ familyId: a.identity.familyId, optionId: cap!.id, quantity: 1, addedBy: a.identity.parentId });
    const placed = await checkoutBag({ familyId: a.identity.familyId, parentId: a.identity.parentId, email: a.identity.email, ip: null }, (await myBag(a.identity.familyId, await storeWhere())).stamp);
    if (!placed.ok) throw new Error(placed.errors.join(" "));
    const order = async () => (await db.select().from(storeOrder).where(eq(storeOrder.id, placed.orderId)))[0]!;
    const p = await started(a, [[CAMP, "150"]]), orderRef = (await order()).providerRef!;
    stub.pay(p.providerRef!, 15000);
    stub.pay(orderRef, stub.dueOn(orderRef));
    expect([...(await payments.states([p.providerRef!, orderRef])).keys()]).toEqual([p.providerRef]);
    expect([...(await orders.states([p.providerRef!, orderRef])).keys()]).toEqual([orderRef]);
    expect(await payments.cancel(orderRef)).toBe(false);
    expect(await orders.cancel(p.providerRef!)).toBe(false);
    expect(linkCalls("DELETE")).toEqual([]);

    let body = notice({ orderId: p.providerRef! });
    expect(await post(body, signed(body))).toBe(200);
    expect([(await row(p.id)).state, (await order()).state]).toEqual(["paid", "waiting"]);
    const mine = await row(p.id);
    body = notice({ orderId: orderRef });
    expect(await post(body, signed(body))).toBe(200);
    expect((await order()).state).toBe("paid");
    expect(await row(p.id)).toEqual(mine);
    expect(await audits("store.order.paid")).toHaveLength(1);
    expect(await audits("dues.payment.paid")).toHaveLength(1);
    await readBackOrders();
    expect(await row(p.id)).toEqual(mine);
  });

  it("the table takes a link for one of the two, never both or neither", async () => {
    const p = await started(a, [[CAMP, "150"]]);
    const link = { squareOrderId: "SQX", paymentLinkId: "LX", merchantId: STUB_MERCHANT, locationId: STUB_LOCATION };
    await expect(db.insert(squarePaymentLink).values(link)).rejects.toThrow();
    await expect(db.insert(squarePaymentLink).values({ ...link, duesPaymentId: p.id })).rejects.toThrow();
    await expect(db.delete(duesPayment).where(eq(duesPayment.id, p.id))).rejects.toThrow();
  });
});

describe("Square for dues alone", () => {
  it("can be chosen for dues, reads no catalog, and adds no store page or menu entry", async () => {
    await put("dues.service", { service: "none" });
    await put("plugins.on", []);
    expect(await setDuesService("square", { ...op(), permission: "Settings.Integrations.ReadWrite" })).toEqual({ ok: true, message: "Families can pay their dues on Square." });
    await runStoreJob(new Date());
    expect(stub.calls).toEqual([]);
    asParent(a.identity);
    expect(await pageOutcome(StorePage as Page)).toEqual({ notFound: true });
    expect(JSON.stringify(staffMenu(await adminCan(), await staffEntries(admin.id)))).not.toContain("/staff/store");
  });

  const pages = async () => ({ settings: await renderPage(SquareSettingsPage as Page), integrations: await renderPage(IntegrationsPage as Page), health: (await healthReport()).find((l) => l.key === "square")! });

  it("says what Square is used for: dues, both, or the store in the words it had", async () => {
    asStaff(admin);
    let now = await pages();
    expect(now.settings).toContain("Families pay their dues on Square&#x27;s own page. No card reaches the portal.");
    for (const never of ["The club&#x27;s store is in Square", "In the store", "sales tax", "new orders"]) expect(now.settings).not.toContain(never);
    expect(now.settings).toContain("families can&#x27;t pay their dues online until it is connected again");
    expect(now.integrations).toContain("Makes a payment page for each family&#x27;s dues.");
    expect(now.integrations).toContain("Online dues");
    expect(now.integrations).not.toContain("One store is used at a time");
    expect(now.health.fix).toEqual({ href: "/staff/settings/square", label: "Open Square settings" });

    await used("square");
    now = await pages();
    expect(now.settings).toContain("The club&#x27;s store and dues are on Square");
    expect(now.settings).toContain("In the store");
    expect(now.integrations).toContain("makes a payment page for each order and for dues.");

    await used("square", false);
    now = await pages();
    for (const same of ["The club&#x27;s store is in Square: its items, sizes and stock are read from Square, and families pay on Square&#x27;s own page. No card reaches the portal.",
      "families can&#x27;t pay for new orders until it is connected again. Orders already paid stay in Square and here.", "for trying the store out"]) expect(now.settings).toContain(same);
    expect(now.settings).not.toContain("dues");
    expect(now.integrations).toContain("makes a payment page for each order.");
    expect(now.health.fix).toEqual({ href: "/staff/settings/store", label: "Open Settings, Store" });

    await db.delete(squareConnection);
    const says = async (where: string, dues: boolean) => { await used(where, dues); return (await healthReport()).find((l) => l.key === "square")!.says; };
    expect(await says("square", false)).toBe("The club's store is in Square, but Square isn't connected, so families can't pay for orders.");
    expect(await says("none", true)).toBe("Families pay their dues on Square, but Square isn't connected, so they can't pay online.");
    expect(await says("square", true)).toContain("can't pay for orders or dues");
    await used("none");
    expect(await renderPage(SquareSettingsPage as Page)).not.toContain("booster table");
  });

  it("brings the Admin back to Square settings after connecting, and to Store settings while the store is Square", async () => {
    asStaff(admin);
    for (const [where, lands] of [["none", "/staff/settings/square"], ["square", "/staff/settings/store"]] as const) {
      await used(where);
      stub.codes.add("code-from-square-0001");
      const begun = await beginSquareConnect(op());
      if (!begun.ok) throw new Error(begun.reason);
      const back = await callback(new Request(`http://localhost/api/square/callback?code=code-from-square-0001&state=${encodeURIComponent(new URL(begun.url).searchParams.get("state")!)}`));
      expect(back.headers.get("location")).toBe(`http://localhost:3000${lands}`);
    }
  });
});

async function adminCan() {
  const { effectivePermissions } = await import("@/lib/permissions/effective");
  return effectivePermissions(admin.id);
}
