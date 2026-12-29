import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

// QuickBooks and Stripe, each faked on a local server: nothing here reaches either.
const base = vi.hoisted(() => ({ books: "", stripe: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${base.books}/authorize`, token: `${base.books}/token`, revoke: `${base.books}/revoke`, api: { sandbox: base.books, production: base.books } }) };
});
vi.mock("@/plugins/stripe/api-base", () => ({ stripeApiBase: () => base.stripe }));

import { asc, eq } from "drizzle-orm";
import { asParent, asStaff, pageOutcome } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { duesPayment, duesPaymentLine, qboBill, requirement, requirementProgress, storeOrder, writeQueue } from "@/lib/db/schema";
import { duesOwed, duesStamp } from "@/lib/dues/my-dues";
import { readBackDues } from "@/lib/dues/read-back";
import { loadMySeason } from "@/lib/seasons/my-season";
import { turnOffAccounting } from "@/lib/settings/turn-off";
import { pluginsOn } from "@/plugins";
import { checkWho } from "@/plugins/quickbooks/bills/check";
import { billThem, PRESS_COPY } from "@/plugins/quickbooks/bills/press";
import { billsView } from "@/plugins/quickbooks/bills/view";
import { startDuesAction } from "@/app/(parent)/season/pay/actions";
import PayPage from "@/app/(parent)/season/pay/page";
import { saveHowFamiliesPayAction, turnOnAccountingAction } from "@/app/staff/(app)/settings/integrations/actions";
import { connectOwnKeyAction, disconnectStripeAction } from "@/app/staff/(app)/store/stripe/actions";
import { recordOfCustomer, subjectColumns } from "../helpers/app-records";
import { billsOf, checkOf, FAR_OFF, seedBill, seedPayment, seedProducts } from "../helpers/bills";
import { accountingOff, resetDb, seedStaff } from "../helpers/db";
import { seedDuesPayment } from "../helpers/dues";
import { CHENOWETH, connectCompany, RIVERA } from "../helpers/money";
import { seedSignedInParent, type SeededParent } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { startStripeStub, type StripeStub } from "../helpers/stripe-stub";

/**
 * Bill families beside dues paid online. Online dues are taken only with no accounting system on, so the two meet when a
 * club that took them turns QuickBooks on: what a family paid on Stripe is in no invoice, and nobody may be billed for it
 * again. And QuickBooks and Stripe are each turned off, or not, by their own work under way.
 */
const KEY = ["sk", "live", "FAKEBothClubKeyAbcdefghij0123456789"].join("_"), TITLE = "Season dues";
const R = RIVERA.family.qboId, C = CHENOWETH.family.qboId;
let books: QboStub, stripe: StripeStub, a: SeededParent, admin: Awaited<ReturnType<typeof seedStaff>>, payment: string, theirs: string, others: string;
beforeAll(async () => { books = await startQboStub(); stripe = await startStripeStub(); base.books = books.base; base.stripe = stripe.base; });
afterAll(async () => { await books.close(); await stripe.close(); });

const op = () => ({ actor: { door: "staff" as const, id: admin.id, label: admin.email }, staffUserId: admin.id, ip: null, permission: "Finance.Invoices.ReadWrite" });
const check = async () => expect(await checkWho(payment, { amount: "150.00", dueOn: FAR_OFF, countFrom: "2025-07-01" }, { ...op(), maySetCountFrom: true })).toEqual({ ok: true });
const press = async (...ids: string[]) => billThem(payment, (await checkOf(payment, admin.id))!.id, ids, op());
const rows = async () => Object.fromEntries((await billsView(payment, admin.id))!.rows.map((r) => [r.id, r]));
const paymentNow = async () => (await db.select().from(duesPayment).orderBy(asc(duesPayment.createdAt)))[0]!;
const said = async () => { const s = (await loadMySeason(a.identity))!.steps.flatMap((x) => x.family).find((l) => l.title === TITLE)!; return [s.state, s.words]; };
const turnOn = async () => { asStaff(admin); expect((await turnOnAccountingAction("quickbooks")).ok).toBe(true); };
const turnOff = () => turnOffAccounting("quickbooks", { payments: "byHand", acknowledged: false, drawnFor: "own_app" }, { actor: op().actor, ip: null });

/** Starts paying this much of the dues on Stripe, with no accounting system on. */
async function start(amount: string): Promise<string> {
  asParent(a.identity);
  const owed = (await duesOwed(a.identity.familyId))!;
  const r = await startDuesAction([{ key: owed.find((l) => l.title === TITLE)!.key, amount }], duesStamp("stripe", owed, 0));
  if (!r.ok) throw new Error(r.errors.join(" "));
  return (await paymentNow()).providerRef!;
}
async function paid(amount: string) { stripe.pay(await start(amount)); await readBackDues(); expect((await paymentNow()).state).toBe("paid"); }

beforeEach(async () => {
  await resetDb();
  books.reset(); stripe.reset();
  stripe.keys.set(KEY, { accountId: "acct_1ClubOwn", name: "Test club", livemode: true });
  a = await seedSignedInParent(RIVERA);
  await seedSignedInParent(CHENOWETH);
  await connectCompany(books);
  await seedProducts();
  admin = await seedStaff({ email: "admin@club.example", name: "Admin", admin: true });
  payment = await seedPayment({ title: TITLE });
  await db.update(requirement).set({ owedCents: 15_000 }).where(eq(requirement.id, payment));
  theirs = String(await recordOfCustomer(R, "family")); others = String(await recordOfCustomer(C, "family"));
  await accountingOff();
  asStaff(admin);
  expect((await saveHowFamiliesPayAction({ tracking: "byHand", service: "stripe", fee: "", ticked: false })).ok).toBe(true);
  expect((await connectOwnKeyAction(KEY)).ok).toBe(true);
});

describe("a club that took dues on Stripe turns QuickBooks on", () => {
  it("bills nobody who paid in full: they read Paid, start unticked, and a press that names them saves nothing", async () => {
    await paid("150");
    await turnOn();
    expect(await said()).toEqual(["done", "Paid"]);
    await check();
    const now = await rows();
    expect(now[theirs]).toMatchObject({ now: { tone: "done", words: "Paid" }, may: false, ticked: false });
    expect(now[others]).toMatchObject({ now: { words: "Not billed" }, may: true, ticked: true });
    expect(await press(theirs, others)).toEqual({ ok: false, errors: [PRESS_COPY.notTheirs] });
    expect([await billsOf(payment), await db.select().from(writeQueue)]).toEqual([[], []]);
    expect((await press(others)).ok).toBe(true);
    expect((await billsOf(payment)).map((b) => b.customerQboId)).toEqual([C]);
  });

  it("starts nobody who paid part of it ticked, and says how much; staff may still bill them", async () => {
    await paid("60");
    await turnOn();
    await check();
    expect((await rows())[theirs]).toMatchObject({ now: { tone: "due", words: "$60.00 of $150.00 paid" }, may: true, ticked: false });
    expect((await press(theirs)).ok).toBe(true);
  });

  it("holds the bill of one still paying until the payment is in or closed, and takes no new one", async () => {
    const ref = await start("150");
    await turnOn();
    asParent(a.identity);
    expect(await pageOutcome(PayPage)).toEqual({ notFound: true });
    await check();
    expect((await rows())[theirs]).toMatchObject({ now: { words: "Being paid on Stripe now" }, may: false, ticked: false });
    expect(await press(theirs)).toEqual({ ok: false, errors: [PRESS_COPY.notTheirs] });
    await db.update(duesPayment).set({ state: "clearing" });
    expect((await rows())[theirs]).toMatchObject({ now: { words: "Bank payment on its way" }, may: false });
    // Read to its end with QuickBooks on, it counts, on a check made before it was in too.
    stripe.pay(ref);
    await readBackDues();
    expect((await paymentNow()).state).toBe("paid");
    expect(await said()).toEqual(["done", "Paid"]);
    expect(await press(theirs)).toEqual({ ok: false, errors: [PRESS_COPY.notTheirs] });
    expect(await billsOf(payment)).toEqual([]);
  });

  it("bills one whose payment was closed or all given back", async () => {
    await seedDuesPayment({ familyId: a.identity.familyId, startedBy: a.identity.parentId, state: "closed", plugin: "stripe", lines: [{ requirementId: payment, title: TITLE, cents: 15_000 }] });
    await seedDuesPayment({ familyId: a.identity.familyId, startedBy: a.identity.parentId, state: "refunded", plugin: "stripe", lines: [{ requirementId: payment, title: TITLE, cents: 15_000 }] });
    await turnOn();
    await check();
    expect((await rows())[theirs]).toMatchObject({ now: { words: "Not billed" }, may: true, ticked: true });
    expect((await press(theirs)).ok).toBe(true);
  });

  it("bills nobody staff marked paid by hand either", async () => {
    await db.insert(requirementProgress).values({ requirementId: payment, ...(await subjectColumns(R, "family")), metAt: new Date(), metBy: admin.id, paidCents: 15_000, paidOn: "2026-12-01" });
    await turnOn();
    await check();
    expect((await rows())[theirs]).toMatchObject({ now: { words: "Paid" }, may: false, ticked: false });
    expect(await press(theirs)).toEqual({ ok: false, errors: [PRESS_COPY.notTheirs] });
  });
});

describe("turning each off with work under way", () => {
  it("a payment still open on Stripe holds Stripe alone: QuickBooks goes on and off beside it, and Stripe stays connected until it is in", async () => {
    const ref = await start("150");
    asStaff(admin);
    const held = { ok: false, errors: ["1 dues payment is not finished on Stripe. You can disconnect once it is paid or closed."] };
    expect(await disconnectStripeAction()).toEqual(held);
    await turnOn();
    expect(await disconnectStripeAction()).toEqual(held);
    expect(await turnOff()).toMatchObject({ ok: true });
    expect((await pluginsOn()).map((p) => p.key)).toEqual(["stripe"]);
    stripe.pay(ref);
    await readBackDues();
    expect(await said()).toEqual(["done", "Paid"]);
    asStaff(admin);
    expect((await disconnectStripeAction()).ok).toBe(true);
    // What was paid still counts with Stripe gone.
    expect(await said()).toEqual(["done", "Paid"]);
  });

  it("a bill being made and an order waiting for its invoice hold QuickBooks, each named, and Stripe's dues are neither", async () => {
    await seedDuesPayment({ familyId: a.identity.familyId, startedBy: a.identity.parentId, state: "open", plugin: "stripe", lines: [{ requirementId: payment, title: TITLE, cents: 15_000 }] });
    await turnOn();
    await seedBill({ requirementId: payment, familyQboId: C, state: "being_made" });
    const [order] = await db.insert(storeOrder).values({ familyId: a.identity.familyId, placedBy: a.identity.parentId, source: "quickbooks", state: "waiting", totalCents: 4400, shipCents: 800, payPlugin: "quickbooks" }).returning();
    const r = await turnOff();
    expect(r).toMatchObject({ ok: false, errors: [expect.stringContaining("1 store order is waiting to be paid through QuickBooks."), expect.stringContaining("1 bill is still being made in QuickBooks.")] });
    expect((await pluginsOn()).map((p) => p.key).sort()).toEqual(["quickbooks", "stripe"]);
    await db.update(qboBill).set({ state: "made", invoiceQboId: "6001" });
    await db.update(storeOrder).set({ state: "paid", paidAt: new Date() }).where(eq(storeOrder.id, order!.id));
    expect(await turnOff()).toMatchObject({ ok: true });
    // The bill is kept, and the family still paying on Stripe is still paying.
    expect(await billsOf(payment)).toHaveLength(1);
    expect((await db.select().from(duesPaymentLine))[0]!.underway).toBe(true);
  });
});
