import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { asc, eq } from "drizzle-orm";

// Stripe, faked on one local server (tests/helpers/stripe-stub.ts), and no real mail: the sender is replaced.
const base = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/stripe/api-base", () => ({ stripeApiBase: () => base.url }));
type Msg = { to: string; subject: string; text: string; html: string };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[], refuse: new Set<string>(), down: false }));
vi.mock("@/lib/mail/senders", async () => {
  const { MailSendError } = await import("@/lib/mail/types");
  return { SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => {
    if (mail.down) throw new MailSendError("The mail server couldn't be reached. (ECONNREFUSED)");
    if (mail.refuse.has(m.to)) throw new MailSendError("The mail server refused this address. (550)", true);
    mail.outbox.push(m);
  } };
});

import { asParent, asStaff, pageOutcome, renderPage, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, duesPayment, duesPaymentLine, duesPaymentMail, emailTemplateVersion, parent, requirement, setting, storeItem, storeOrder, stripeConnection, student } from "@/lib/db/schema";
import { duesTakenOn } from "@/lib/dues/service";
import { duesToLookAt } from "@/lib/dues/looks";
import { DUES_FEE_KEY, DUES_SERVICE_KEY } from "@/lib/dues/rules";
import { runDuesJob } from "@/lib/dues/job";
import { startDuesPayment } from "@/lib/dues/mine";
import { duesOwed, duesStamp } from "@/lib/dues/my-dues";
import { sendDuesPaidMail } from "@/lib/dues/paid-mail";
import { readBackDues } from "@/lib/dues/read-back";
import { saveHowFamiliesPay } from "@/lib/dues/set-service";
import { storedDuesFee } from "@/lib/dues/stored";
import type { AppStudentId } from "@/lib/families/ids";
import { AccessDenied } from "@/lib/guards";
import { getParentSettings, putParentSettings } from "@/lib/parents/settings";
import { sendDueReminders } from "@/lib/seasons/due-reminders";
import { PAYMENTS_SETTING, paymentsByHand } from "@/lib/settings/payments";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { beginStripeDues, cancelStripeDues, stripeDuesStates } from "@/plugins/stripe/dues";
import { stripeStates } from "@/plugins/stripe/orders";
import { cancelDuesAction, checkDuesAction, startDuesAction } from "@/app/(parent)/season/pay/actions";
import Home from "@/app/(parent)/page";
import PayPage from "@/app/(parent)/season/pay/page";
import { formatMoney } from "@/lib/cents";
import PaymentPage from "@/app/(parent)/season/pay/[paymentId]/page";
import { saveHowFamiliesPayAction } from "@/app/staff/(app)/settings/integrations/actions";
import IntegrationsPage from "@/app/staff/(app)/settings/integrations/page";
import StoreSettingsPage from "@/app/staff/(app)/settings/store/page";
import { connectOwnKeyAction, disconnectStripeAction } from "@/app/staff/(app)/store/stripe/actions";
import { POST as webhook } from "@/app/api/store/webhook/[key]/route";
import { accountingOff, resetDb, seedStaff, seedWorkingMail } from "../helpers/db";
import { seedDuesPayment } from "../helpers/dues";
import { FAMILY_A, FAMILY_B, seedParentIn, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedSeason, type SeededSeason } from "../helpers/season";
import { seedStoreItem, seedStoreOrder, seedStoreWhere } from "../helpers/store";
import { startStripeStub, type StripeStub, type StubSession } from "../helpers/stripe-stub";

/**
 * Dues on Stripe, slice D2 (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, docs/agents/dues.md): the
 * real plugin against a stub that answers as Stripe's documentation says, the question on Integrations with its fee, and
 * the one email. Only what Stripe says, asked by the portal, makes a payment paid.
 */
vi.setConfig({ testTimeout: 30_000 });

// Of Stripe's shape, made up and joined at run time, so no scanner takes the source for a real key.
const KEY = ["sk", "live", "FAKEDuesClubKeyAbcdefghij0123456789"].join("_"), TEST_KEY = ["sk", "test", "FAKEDuesClubKeyAbcdefghij0123456789"].join("_");
const CAMP = "Band camp fee", FAMILY_FEE = "Family membership", DUE = "2027-03-24", WAKE = new Date("2027-03-10T09:30:00Z");
let stub: StripeStub, admin: Awaited<ReturnType<typeof seedStaff>>, a: SeededParent, b: SeededParent, season: SeededSeason;
beforeAll(async () => { stub = await startStripeStub(); base.url = stub.base; });
afterAll(async () => { await stub.close(); });

const how = (o: Partial<{ tracking: string; service: string; fee: string; ticked: boolean }> = {}) => ({ tracking: "byHand", service: "stripe", fee: "", ticked: false, ...o });
const save = (o: Parameters<typeof how>[0] = {}) => { asStaff(admin); return saveHowFamiliesPayAction(how(o)); };
const connect = (key = KEY) => { asStaff(admin); return connectOwnKeyAction(key); };
const stored = async (key: string) => (await db.select().from(setting).where(eq(setting.key, key)))[0]?.value;
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const owedBy = async (p: SeededParent) => (await duesOwed(p.identity.familyId))!;
const stampOf = async (p: SeededParent) => duesStamp("stripe", await owedBy(p), await storedDuesFee());
const keyOf = async (p: SeededParent, title: string, n = 0) => (await owedBy(p)).filter((l) => l.title === title)[n]!.key;
const payments = () => db.select().from(duesPayment).orderBy(asc(duesPayment.createdAt));
const now = async (id: string) => (await db.select().from(duesPayment).where(eq(duesPayment.id, id)))[0]!;
const mails = () => db.select().from(duesPaymentMail).orderBy(asc(duesPaymentMail.createdAt));
const who = (i: SeededParent["identity"]) => ({ familyId: i.familyId, parentId: i.parentId, email: i.email, ip: null });
const page = (p: SeededParent, id: string) => { asParent(p.identity); return renderPage(PaymentPage, { params: { paymentId: id } }); };
const check = (p: SeededParent, id: string) => { asParent(p.identity); return checkDuesAction(id); };

/** Starts a payment as the person signed in, and answers its row with its Session. */
async function started(p: SeededParent, ticks: { key: string; amount: string }[]) {
  asParent(p.identity);
  const r = await startDuesAction(ticks, await stampOf(p));
  if (!r.ok) throw new Error(r.errors.join(" "));
  const row = (await payments()).at(-1)!, session = stub.sessions.get(row.providerRef!)!;
  expect(r.go).toBe(session.url);
  return { ...row, ref: row.providerRef!, session };
}
const camp = async (amount = "150") => [{ key: await keyOf(a, CAMP), amount }];
const notice = (type: string, object: Record<string, unknown>, o: { secret?: string; livemode?: boolean } = {}) => {
  const body = JSON.stringify({ id: "evt_1", object: "event", type, livemode: o.livemode ?? true, data: { object } });
  const secret = o.secret ?? [...stub.webhooks.values()][0]!.secret;
  return webhook(new Request("http://localhost/api/store/webhook/stripe", { method: "POST", body, headers: { "stripe-signature": stub.signed(body, secret) } }), { params: Promise.resolve({ key: "stripe" }) });
};

beforeEach(async () => {
  await resetDb();
  signedOut();
  stub.reset();
  mail.outbox.length = 0; mail.refuse.clear(); mail.down = false;
  stub.keys.set(KEY, { accountId: "acct_1ClubOwn", name: "Marching Band Boosters", livemode: true });
  stub.keys.set(TEST_KEY, { accountId: "acct_1ClubOwn", name: "Marching Band Boosters", livemode: false });
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  admin = await seedStaff({ email: "admin@club.example", name: "Admin", admin: true });
  season = await seedSeason({ name: "Fall 2026", steps: [{ name: "Fees", requirements: [
    { title: CAMP, kind: "payment", appliesTo: "student", owedCents: 15000, dueOn: DUE },
    { title: FAMILY_FEE, kind: "payment", appliesTo: "family", owedCents: 900 },
    { title: "Handbook read", appliesTo: "family", dueOn: DUE },
  ] }] });
  await accountingOff();
  await seedWorkingMail();
});
/** Families pay on Stripe, connected, with this fee. */
async function onStripe(fee = "") {
  expect(await save({ fee, ticked: fee !== "" })).toMatchObject({ ok: true });
  expect(await connect()).toMatchObject({ ok: true });
}

describe("the question on Integrations", () => {
  it("offers No and the installed services that take dues, only while payments are tracked by hand and no books are on", async () => {
    asStaff(admin);
    const html = await renderPage(IntegrationsPage);
    for (const words of ["Can families pay online?", "Families pay the club directly, and staff mark it.", "Not connected. You connect it next.", "Save how families pay"]) expect(html).toContain(words);
    for (const not of ["Online payment fee", "Before you charge a fee", "Use the club&#x27;s own Stripe key"]) expect(html).not.toContain(not);
    await save({ tracking: "none", service: "none" });
    expect(await renderPage(IntegrationsPage)).not.toContain("Can families pay online?");
    await db.update(setting).set({ value: ["quickbooks"] }).where(eq(setting.key, PLUGINS_ON_KEY));
    expect(await renderPage(IntegrationsPage)).not.toContain("Save how families pay");
    expect(await save()).toMatchObject({ ok: false });
  });

  it("saves tracking, service and fee at once, each with its own audit row, and draws the Connect step in words for dues", async () => {
    expect(await save({ fee: "$4", ticked: true })).toEqual({ ok: true, message: "Saved. Connect Stripe below, and families can pay their dues there." });
    expect([await stored(PLUGINS_ON_KEY), await stored(DUES_SERVICE_KEY), await stored(DUES_FEE_KEY), await stored(PAYMENTS_SETTING)]).toEqual([["stripe"], { service: "stripe" }, { cents: 400 }, { byHand: true }]);
    const by = { actorId: admin.id, permission: "Settings.Integrations.ReadWrite" };
    expect(await audits("dues.service.changed")).toMatchObject([{ ...by, before: { service: "none" }, after: { service: "stripe" } }]);
    expect(await audits("dues.fee.changed")).toMatchObject([{ ...by, before: { cents: 0 }, after: { cents: 400, ticked: true } }]);
    expect(await audits("settings.payments.save")).toMatchObject([{ ...by, after: { byHand: true } }]);
    const step = await renderPage(IntegrationsPage);
    expect(step).toContain("Use the club&#x27;s own Stripe key");
    expect(step).toContain('value="$4.00"');
    expect(step).not.toContain("Before you charge a fee"); // asked only of a fee that is new
    // The same again writes nothing, and asks for no tick.
    expect(await save({ fee: "4.00" })).toMatchObject({ ok: true });
    for (const action of ["dues.service.changed", "dues.fee.changed", "settings.payments.save"]) expect(await audits(action)).toHaveLength(1);
  });

  it("connects for dues alone: it names no product or stock and reads no catalog, and Disconnect says what families lose", async () => {
    await save();
    expect(await connect()).toEqual({ ok: true, message: "Stripe is connected to Marching Band Boosters. Families can pay their dues now." });
    expect(stub.calls.filter((c) => /products|prices/.test(c.path))).toEqual([]);
    expect(await db.select().from(storeItem)).toEqual([]);
    const html = await renderPage(IntegrationsPage);
    expect(html).toContain("Connected. Families pay on Stripe&#x27;s own page.");
    expect(html).toContain("If you disconnect Stripe, families can&#x27;t pay their dues online until it&#x27;s connected again.");
    for (const not of ["stock", "Store items", "new orders", KEY, "acct_1ClubOwn", "whsec_"]) expect(html).not.toContain(not);
  });

  it("uses the account the store is connected to as it is, in words for both", async () => {
    await db.update(setting).set({ value: ["stripe"] }).where(eq(setting.key, PLUGINS_ON_KEY));
    await seedStoreWhere("stripe");
    await connect();
    asStaff(admin);
    expect(await renderPage(StoreSettingsPage)).toContain("If you disconnect Stripe, families can&#x27;t pay for new orders until it&#x27;s connected again.");
    expect(await renderPage(IntegrationsPage)).toContain("Connected for the club&#x27;s store. Dues use the same account.");
    expect(await save()).toEqual({ ok: true, message: "Saved. Families can pay their dues on Stripe." });
    for (const p of [StoreSettingsPage, IntegrationsPage]) {
      const html = await renderPage(p);
      expect(html).toContain("If you disconnect Stripe, families can&#x27;t pay for new orders or pay their dues online until it&#x27;s connected again.");
      expect(html).toContain("Set stock for Stripe products");
    }
  });

  it("refuses what can't be, and a refusal changes none of it", async () => {
    const TICK = { ok: false, errors: ["Tick the box before you charge a fee."], field: "tick" }, FEE = { ok: false, errors: ["Enter a fee of $10.00 or less, such as 4.00, or leave it empty."], field: "fee" };
    expect(await save({ fee: "4" })).toEqual(TICK);
    for (const fee of ["10.01", "-1", "four", "4.005"]) expect(await save({ fee, ticked: true }), fee).toEqual(FEE);
    for (const service of ["quickbooks", "documenso", "nothing", ""]) expect(await save({ service }), service).toMatchObject({ ok: false });
    for (const odd of [null, "byHand", { ...how(), tracking: "maybe" }, { ...how(), fee: 4 }, { ...how(), ticked: "yes" }, { ...how(), service: ["stripe"] }]) {
      asStaff(admin);
      expect(await saveHowFamiliesPayAction(odd)).toMatchObject({ ok: false });
    }
    expect([await stored(DUES_SERVICE_KEY), await stored(DUES_FEE_KEY), await stored(PAYMENTS_SETTING)]).toEqual([undefined, undefined, undefined]);
    expect(await save({ fee: "10", ticked: true })).toMatchObject({ ok: true });
    // Changing it asks again; taking it off doesn't, and No keeps it.
    expect(await save({ fee: "5" })).toEqual(TICK);
    expect(await save({ service: "none", fee: "5" })).toMatchObject({ ok: true });
    expect([await stored(PLUGINS_ON_KEY), await storedDuesFee()]).toEqual([[], 1000]);
    expect(await save({ fee: "10.00" })).toMatchObject({ ok: true });
    expect(await save({ fee: "" })).toMatchObject({ ok: true });
    expect(await storedDuesFee()).toBe(0);
    asStaff(await seedStaff({ email: "clerk@club.example" }));
    await expect(saveHowFamiliesPayAction(how())).rejects.toBeInstanceOf(AccessDenied);
  });

  it("waits for a payment under way before the service changes, payments stop being tracked or Stripe is disconnected; the fee needn't wait", async () => {
    await onStripe();
    const p = await started(a, await camp());
    const refused = { ok: false, errors: ["1 dues payment is not finished on Stripe. You can change this once it is paid or closed."] };
    expect(await save({ service: "none" })).toEqual(refused);
    expect(await save({ tracking: "none", service: "none" })).toEqual(refused);
    expect(await disconnectStripeAction()).toEqual({ ok: false, errors: ["1 dues payment is not finished on Stripe. You can disconnect once it is paid or closed."] });
    expect(await paymentsByHand()).toBe(true);
    expect((await duesTakenOn())?.key).toBe("stripe");
    expect(await save({ fee: "4", ticked: true })).toMatchObject({ ok: true });
    stub.pay(p.ref);
    await check(a, p.id);
    expect(await now(p.id)).toMatchObject({ state: "paid", feeCents: 0, totalCents: 15000 });
    expect(await save({ service: "none" })).toMatchObject({ ok: true });
  });

  it("until Stripe is connected, and once it is disconnected, no parent sees Pay your dues and a start is refused", async () => {
    await save();
    const closed = async () => {
      const stamp = await stampOf(a), ticks = await camp();
      asParent(a.identity);
      expect(await renderPage(Home)).not.toContain("Pay your dues");
      expect(await pageOutcome(PayPage)).toEqual({ notFound: true });
      expect(await startDuesAction(ticks, stamp)).toEqual({ ok: false, errors: ["You can't pay online right now. Please pay the club directly."] });
    };
    await closed();
    await connect();
    asParent(a.identity);
    expect(await renderPage(Home)).toContain("Pay your dues");
    asStaff(admin);
    expect(await disconnectStripeAction()).toMatchObject({ ok: true });
    await closed();
    expect(await payments()).toEqual([]);
  });
});

describe("paying on Stripe", () => {
  it("makes one Session with a line for each due and one for the fee, telling Stripe no name, email or id of the family", async () => {
    await onStripe("4");
    const [one, two] = [await keyOf(a, CAMP), await keyOf(a, CAMP, 1)];
    const p = await started(a, [{ key: one, amount: "150" }, { key: two, amount: "50" }]);
    expect(p).toMatchObject({ duesCents: 20000, feeCents: 400, totalCents: 20400, state: "open" });
    const { form } = p.session, names = FAMILY_A.students.map((s) => s.name.split(" ")[0]);
    const line = (n: number) => [form[`line_items[${n}][price_data][product_data][name]`], form[`line_items[${n}][price_data][unit_amount]`], form[`line_items[${n}][price_data][currency]`], form[`line_items[${n}][quantity]`]];
    expect([line(0), line(1), line(2), line(3)]).toEqual([[`${CAMP}, for ${names[0]}`, "15000", "usd", "1"], [`${CAMP}, for ${names[1]}`, "5000", "usd", "1"], ["Online payment fee", "400", "usd", "1"], [undefined, undefined, undefined, undefined]]);
    expect(form).toMatchObject({ mode: "payment", client_reference_id: p.id, "metadata[portal_dues]": p.id, "payment_intent_data[metadata][portal_dues]": p.id, success_url: `http://localhost:3000/season/pay/${p.id}` });
    expect(Object.keys(form).filter((k) => /payment_method|\[price\]|customer|email/.test(k))).toEqual([]);
    const asked = JSON.stringify(stub.calls.filter((c) => c.path.includes("checkout")));
    for (const never of [String(a.identity.familyId), a.identity.email, FAMILY_A.family.name, FAMILY_A.family.qboId, FAMILY_A.students[0]!.name]) expect(asked).not.toContain(never);

    stub.pay(p.ref);
    expect(await check(a, p.id)).toEqual({ ok: true, message: "Checked." });
    expect(await now(p.id)).toMatchObject({ state: "paid", takenCents: 20400, refundedCents: 0 });
    const html = await page(a, p.id);
    for (const words of ["Your payment of $204.00 is in.", "Online payment fee", "$4.00", "$100.00 is left"]) expect(html).toContain(words);
    for (const never of [p.ref, p.session.payment_intent!, KEY]) expect(html).not.toContain(never);
    // The fee counts for nothing owed.
    expect((await owedBy(a)).filter((l) => l.title === CAMP).map((l) => l.leftCents)).toEqual([10000]);
  });

  it("shows the fee on Pay your dues, with what it is for, and none when the club has none", async () => {
    await onStripe("4");
    asParent(a.identity);
    const html = await renderPage(PayPage);
    // Every required line starts ticked: two of $150.00 and one of $9.00.
    for (const words of ["Online payment fee", "$4.00", "Pay $313.00 on Stripe", "The $4.00 fee is for paying online. Paying the club by check or cash has no fee."]) expect(html).toContain(words);
    await db.update(requirement).set({ required: false });
    const unticked = await renderPage(PayPage);
    expect(unticked).not.toContain('aria-label="Online payment fee"');
    expect(unticked).toContain("Pay on Stripe");
    await save({ fee: "" });
    asParent(a.identity);
    expect(await renderPage(PayPage)).not.toContain("fee is for paying online");
  });

  it("refuses a fee changed since the page was opened, and a change and a start at once agree", async () => {
    await onStripe("4");
    const ticks = await camp(), old = await stampOf(a);
    await save({ fee: "5", ticked: true });
    asParent(a.identity);
    expect(await startDuesAction(ticks, old)).toEqual({ ok: false, errors: ["What you owe changed since you opened this page. Check the amounts, then pay again."] });
    const seen = await stampOf(a);
    const op = { actor: { door: "staff" as const, id: admin.id, label: admin.email }, ip: null, permission: "Settings.Integrations.ReadWrite" };
    const [r, saved] = await Promise.all([startDuesPayment(who(a.identity), ticks, seen), saveHowFamiliesPay({ tracking: "byHand", service: "stripe", fee: "6", ticked: true }, op)]);
    expect(saved.ok).toBe(true);
    // Whichever came first: paid at the fee that was seen, or nothing was made.
    expect((await payments()).map((p) => p.feeCents)).toEqual(r.ok ? [500] : []);
  });

  it("refuses, before Stripe is asked, what Stripe can't take: under $0.50, or over 100 lines with the fee", async () => {
    await onStripe();
    await db.update(requirement).set({ owedCents: 30 }).where(eq(requirement.id, season.requirementIds[FAMILY_FEE]!));
    asParent(a.identity);
    expect(await startDuesAction([{ key: await keyOf(a, FAMILY_FEE), amount: "0.30" }], await stampOf(a))).toEqual({ ok: false, errors: ["Stripe can't take less than $0.50. Please pay the club directly. Nothing was charged."] });
    expect((await payments()).map((p) => p.state)).toEqual(["closed"]);
    const many = { reference: "r", lines: Array.from({ length: 100 }, () => ({ title: "Fee", cents: 100 })), returnUrl: "https://x.example/" };
    expect(await beginStripeDues({ ...many, feeCents: 100, totalCents: 10100 })).toEqual({ ok: false, words: "Stripe can't take that many at once. Please pay the club directly." });
    expect(stub.calls.filter((c) => c.path.includes("checkout"))).toEqual([]);
    expect(await beginStripeDues({ ...many, feeCents: 0, totalCents: 10000 })).toMatchObject({ ok: true });
  });

  it("closes at once a Session that isn't what was asked for, and nothing was charged", async () => {
    await onStripe();
    const wrong: ((s: StubSession) => void)[] = [(s) => { s.amount_total += 100; }, (s) => { s.amount_subtotal -= 100; }, (s) => { s.currency = "cad"; }, (s) => { s.client_reference_id = "another"; }, (s) => { s.metadata = {}; }, (s) => { s.url = "http://checkout.stripe.com/x"; }];
    for (const tamper of wrong) {
      stub.tamper = tamper;
      asParent(a.identity);
      expect(await startDuesAction(await camp(), await stampOf(a))).toEqual({ ok: false, errors: ["Stripe couldn't open a payment page just now. Try again in a few minutes. Nothing was charged."] });
      expect([...stub.sessions.values()].at(-1)!.status).toBe("expired");
    }
    expect(new Set((await payments()).map((p) => p.state))).toEqual(new Set(["closed"]));
  });

  it("asks under a key of the reference's own, so a retry makes no second page", async () => {
    await onStripe();
    const ask = { reference: "11111111-1111-4111-8111-111111111111", lines: [{ title: CAMP, cents: 5000 }], feeCents: 0, totalCents: 5000, returnUrl: "https://x.example/" }, at = Date.now();
    const [one, two] = [await beginStripeDues(ask, at), await beginStripeDues(ask, at)];
    expect(one).toEqual(two);
    expect(stub.sessions.size).toBe(1);
  });

  it("two guardians pressing at once make one payment, and everyone reading it back at once makes one email", async () => {
    await onStripe();
    const other = await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Second Guardian", email: "second@family-a.example" });
    const ticks = await camp(), stamp = await stampOf(a);
    const both = await Promise.all([startDuesPayment(who(a.identity), ticks, stamp), startDuesPayment(who(other.identity), ticks, stamp)]);
    expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
    const [p] = await payments();
    stub.pay(p!.providerRef!);
    asParent(a.identity);
    await Promise.all([checkDuesAction(p!.id), runDuesJob(new Date()), notice("checkout.session.completed", { id: p!.providerRef! }), notice("checkout.session.completed", { id: p!.providerRef! })]);
    expect(await now(p!.id)).toMatchObject({ state: "paid" });
    expect(await audits("dues.payment.paid")).toHaveLength(1);
    expect(await mails()).toMatchObject([{ paymentId: p!.id, toParentId: p!.startedBy, status: "queued" }]);
    expect((await Promise.all([sendDuesPaidMail(), sendDuesPaidMail()])).reduce((n, r) => n + r.sent, 0)).toBe(1);
    expect(mail.outbox).toHaveLength(1);
  });
});

describe("what Stripe says", () => {
  it("an abandoned payment closes only on Stripe's word, and its old page then takes nothing", async () => {
    await onStripe();
    const p = await started(a, await camp());
    await runDuesJob(new Date());
    expect((await now(p.id)).state).toBe("open");
    // Paid in the moment before Cancel: Stripe won't expire it, so it is paid.
    stub.pay(p.ref);
    asParent(a.identity);
    await cancelDuesAction(p.id);
    expect((await now(p.id)).state).toBe("paid");
    const q = await started(b, [{ key: await keyOf(b, FAMILY_FEE), amount: "9" }]);
    await db.update(duesPayment).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(duesPayment.id, q.id));
    await runDuesJob(new Date(Date.now() + 3_600_000));
    expect([(await now(q.id)).state, stub.sessions.get(q.ref)!.status]).toEqual(["closed", "expired"]);
    expect(await page(b, q.id)).toContain("so nothing was charged");
  });

  it("a bank payment is on its way, holds its lines, can't be cancelled, and then is in", async () => {
    await onStripe("4");
    const p = await started(a, await camp());
    stub.debit(p.ref, "processing");
    await notice("checkout.session.completed", { id: p.ref });
    expect(await now(p.id)).toMatchObject({ state: "clearing", takenCents: null });
    const onItsWay = await page(a, p.id);
    for (const w of ["Your bank payment is on its way.", ">Total<", formatMoney(p.totalCents)]) expect(onItsWay).toContain(w);
    expect(await cancelStripeDues(p.ref)).toBe(false);
    expect((await now(p.id)).state).toBe("clearing");
    expect(await mails()).toEqual([]);
    stub.settle(p.ref, "succeeded");
    await notice("checkout.session.async_payment_succeeded", { id: p.ref });
    expect(await now(p.id)).toMatchObject({ state: "paid", takenCents: 15400 });
  });

  it("a bank payment that fails is closed, and the line can be paid again", async () => {
    await onStripe();
    const p = await started(a, await camp());
    stub.debit(p.ref, "processing");
    await check(a, p.id);
    stub.settle(p.ref, "requires_payment_method");
    await notice("checkout.session.async_payment_failed", { id: p.ref });
    expect((await now(p.id)).state).toBe("closed");
    expect(await cancelStripeDues(p.ref)).toBe(true);
    expect((await started(a, await camp())).state).toBe("open");
  });

  it("a refund gives the fee back first, then the line; all of it is refunded, and one of a payment for two lines needs a look", async () => {
    await onStripe("4");
    const p = await started(a, await camp());
    stub.pay(p.ref);
    await check(a, p.id);
    const refund = async (cents?: number) => { stub.refund(p.ref, cents); await notice("charge.refunded", { payment_intent: p.session.payment_intent }); };
    const back = async () => (await db.select().from(duesPaymentLine).where(eq(duesPaymentLine.paymentId, p.id)))[0]!.refundedCents;
    await refund(400);
    expect([await now(p.id), await back()]).toMatchObject([{ state: "paid", refundedCents: 400 }, 0]);
    await refund(5000);
    expect([await now(p.id), await back()]).toMatchObject([{ state: "paid", refundedCents: 5400 }, 5000]);
    await refund();
    expect([await now(p.id), await back()]).toMatchObject([{ state: "refunded", refundedCents: 15400 }, 15000]);
    expect(await page(a, p.id)).toContain("The club refunded this payment.");

    const two = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }, { key: await keyOf(a, CAMP, 1), amount: "150" }]);
    stub.pay(two.ref);
    stub.refund(two.ref, 10400);
    await check(a, two.id);
    expect(await now(two.id)).toMatchObject({ state: "paid", refundedCents: 10400 });
    expect(JSON.stringify(await duesToLookAt())).toContain(two.id);
  });

  it("less than the total, or another currency, is never paid", async () => {
    await onStripe("4");
    const p = await started(a, await camp());
    stub.pay(p.ref, { amountTotal: 15000 });
    await check(a, p.id);
    expect(await now(p.id)).toMatchObject({ state: "open", takenCents: 15000 });
    const q = await started(b, [{ key: await keyOf(b, CAMP), amount: "150" }]);
    stub.pay(q.ref, { currency: "cad" });
    await check(b, q.id);
    expect(await now(q.id)).toMatchObject({ state: "open", takenCents: 0 });
    // Both are staff's to see.
    expect((await duesToLookAt()).map((s) => [s.payment.id, s.needs]).sort()).toEqual([[p.id, "short"], [q.id, "short"]].sort());
    expect(await mails()).toEqual([]);
    expect(await audits("dues.payment.paid_short")).toHaveLength(2);
  });

  it("answers nothing when Stripe leaves out what was refunded, so it is read again later", async () => {
    await onStripe();
    const p = await started(a, await camp());
    stub.pay(p.ref);
    stub.noRefundAmount = true;
    await check(a, p.id);
    expect((await now(p.id)).state).toBe("open");
    stub.noRefundAmount = false;
    await check(a, p.id);
    expect((await now(p.id)).state).toBe("paid");
  });

  it("once Stripe is disconnected its paid payments aren't asked about, and the job doesn't fail", async () => {
    await onStripe();
    const p = await started(a, await camp());
    stub.pay(p.ref);
    await check(a, p.id);
    asStaff(admin);
    expect(await disconnectStripeAction()).toMatchObject({ ok: true });
    stub.refund(p.ref);
    const asked = stub.calls.length;
    expect(await readBackDues()).toEqual({ asked: 0, changed: 0, failed: 0 });
    expect(stub.calls).toHaveLength(asked);
    await connect();
    await readBackDues();
    expect((await now(p.id)).state).toBe("refunded");
  });

  it("a forged notice, and one of the other mode, change nothing", async () => {
    await onStripe();
    const p = await started(a, await camp());
    stub.pay(p.ref);
    await notice("checkout.session.completed", { id: p.ref }, { secret: "whsec_forged00000000000" });
    await notice("checkout.session.completed", { id: p.ref }, { livemode: false });
    expect((await now(p.id)).state).toBe("open");
    await notice("checkout.session.completed", { id: p.ref });
    expect((await now(p.id)).state).toBe("paid");
  });

  it("a store order's Session is never read as dues, nor its notice, and a dues notice moves no order", async () => {
    await db.update(setting).set({ value: ["stripe"] }).where(eq(setting.key, PLUGINS_ON_KEY));
    await seedStoreWhere("stripe");
    await onStripe();
    const p = await started(a, await camp());
    const id = "cs_test_storeorder1";
    stub.sessions.set(id, { ...p.session, id, metadata: { portal_order: "x" }, client_reference_id: "x", amount_total: 900, amount_subtotal: 900 });
    stub.pay(id);
    expect(await stripeDuesStates([id, "not-a-session", p.ref])).toEqual(new Map([[p.ref, { state: "open" }]]));
    expect(await cancelStripeDues(id)).toBe(false);
    const tee = await seedStoreItem({ name: "Tee", source: "stripe", sourceId: "prod_X", options: [{ name: "S", priceCents: 900, sourceId: "price_X" }] });
    await seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, state: "waiting", source: "stripe", payPlugin: "stripe", providerRef: id,
      lines: [{ optionId: tee.optionIds[0]!, itemName: "Tee", optionName: "S", quantity: 1, priceCents: 900, forName: "The family" }] });
    const orderState = async () => (await db.select().from(storeOrder))[0]!.state;
    stub.pay(p.ref);
    await notice("checkout.session.completed", { id: p.ref });
    expect([(await now(p.id)).state, await orderState()]).toEqual(["paid", "waiting"]);
    expect((await stripeStates([id])).get(id)).toMatchObject({ state: "paid", paidCents: 900 });
    await notice("checkout.session.completed", { id });
    expect(await orderState()).toBe("paid");
    expect(await payments()).toHaveLength(1);
  });

  it("family A can't start, see, check or cancel anything of family B's, with B's ids in every field", async () => {
    await onStripe();
    const theirs = await started(b, [{ key: await keyOf(b, CAMP), amount: "150" }]), bKey = await keyOf(b, FAMILY_FEE), stamp = await stampOf(a);
    stub.pay(theirs.ref);
    const asked = stub.calls.length;
    asParent(a.identity);
    for (const key of [bKey.replace("family", String(b.identity.familyId)), (await keyOf(b, CAMP)), theirs.id, theirs.ref]) expect((await startDuesAction([{ key, amount: "9" }], stamp)).ok).toBe(false);
    expect(await pageOutcome(PaymentPage, { params: { paymentId: theirs.id } })).toEqual({ notFound: true });
    await checkDuesAction(theirs.id);
    await cancelDuesAction(theirs.id);
    expect(stub.calls).toHaveLength(asked);
    expect((await now(theirs.id)).state).toBe("open");
    expect(await payments()).toHaveLength(1);
  });

  it("in test mode it works the same, and the step says no real money moves", async () => {
    await save();
    expect(await connect(TEST_KEY)).toEqual({ ok: true, message: "Stripe is connected to Marching Band Boosters." });
    expect(await renderPage(IntegrationsPage)).toContain("Test mode takes no real money.");
    const p = await started(a, await camp());
    stub.pay(p.ref);
    await notice("checkout.session.completed", { id: p.ref }, { livemode: false });
    expect((await now(p.id)).state).toBe("paid");
    expect(await db.select().from(stripeConnection)).toHaveLength(1);
  });
});

describe("the email that a payment is in", () => {
  const paidOne = async (cents = "50") => { await onStripe("4"); const p = await started(a, await camp(cents)); stub.pay(p.ref); await check(a, p.id); return p; };

  it("goes once to the guardian who paid, with what it was for, the fee, the total and what is left", async () => {
    const p = await paidOne();
    await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Second Guardian", email: "second@family-a.example" });
    expect(await sendDuesPaidMail()).toEqual({ sent: 1, failed: 0, retrying: 0 });
    expect(await sendDuesPaidMail()).toEqual({ sent: 0, failed: 0, retrying: 0 });
    const [m] = mail.outbox, what = `${CAMP}, for ${FAMILY_A.students[0]!.name.split(" ")[0]}`;
    expect(m!.to).toBe(a.identity.email);
    for (const words of [`${what}: $50.00`, "Online payment fee: $4.00", "Total paid: $54.00", `Still left on ${what}: $100.00`, `http://localhost:3000/season/pay/${p.id}`]) expect(m!.text).toContain(words);
    for (const never of [p.ref, ...b.markers]) expect(m!.text + m!.html).not.toContain(never);
    expect((await audits("dues.mail.sent")).map((r) => r.after)).toEqual([{ sent: 1, failed: 0, retrying: 0 }]);
  });

  it("says nothing of what is left on a line paid in full, or of a student who moved to another family", async () => {
    await paidOne();
    await db.update(student).set({ familyId: b.identity.familyId }).where(eq(student.id, (await db.select().from(duesPaymentLine))[0]!.studentId as AppStudentId));
    await sendDuesPaidMail();
    expect(mail.outbox[0]!.text).toContain("Total paid: $54.00");
    expect(mail.outbox[0]!.text).not.toContain("Still left");
  });

  it("isn't sent to someone blocked or no longer a guardian there, nor about a payment refunded before it went", async () => {
    const p = await paidOne();
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, a.identity.parentId));
    expect(await sendDuesPaidMail()).toEqual({ sent: 0, failed: 1, retrying: 0 });
    expect(await mails()).toMatchObject([{ status: "failed", reason: "The guardian who paid can't sign in for this family now." }]);
    await db.update(parent).set({ blocked: false });
    await db.update(duesPaymentMail).set({ status: "queued", reason: null });
    stub.refund(p.ref);
    await check(a, p.id);
    await runDuesJob(new Date(Date.now() + 3_600_000));
    expect((await now(p.id)).state).toBe("refunded");
    expect(await sendDuesPaidMail()).toEqual({ sent: 0, failed: 1, retrying: 0 });
    expect(mail.outbox).toEqual([]);
  });

  it("is never queued for a payment first read as already refunded", async () => {
    await onStripe();
    const p = await started(a, await camp());
    stub.pay(p.ref); stub.refund(p.ref);
    await check(a, p.id);
    expect((await now(p.id)).state).toBe("refunded");
    expect(await mails()).toEqual([]);
  });

  it("waits while mail is down, using up no try, and gives up on an address refused three times", async () => {
    await paidOne();
    mail.down = true;
    expect(await sendDuesPaidMail()).toEqual({ sent: 0, failed: 0, retrying: 1 });
    expect(await mails()).toMatchObject([{ status: "queued", tries: 0 }]);
    expect(await sendDuesPaidMail()).toEqual({ sent: 0, failed: 0, retrying: 0 }); // put off
    mail.down = false; mail.refuse.add(a.identity.email);
    const later = new Date(Date.now() + 2 * 3_600_000);
    for (const n of [1, 2]) { expect(await sendDuesPaidMail(later)).toMatchObject({ retrying: 1 }); expect(await mails()).toMatchObject([{ tries: n, status: "queued" }]); }
    expect(await sendDuesPaidMail(later)).toMatchObject({ failed: 1 });
    expect(await mails()).toMatchObject([{ status: "failed", tries: 3 }]);
  });
});

describe("reminders before a due date", () => {
  const remind = async () => {
    const s = await getParentSettings();
    await db.transaction((tx) => putParentSettings(tx, { ...s, signin: true, welcome: true }));
    mail.outbox.length = 0;
    await sendDueReminders(WAKE);
    return mail.outbox.find((m) => m.to === a.identity.email)!;
  };
  const LINE = "You can pay online here: http://localhost:3000/season/pay";

  it("link to Pay your dues, or to the payment once all that is left is being paid, in a club's own words too", async () => {
    await db.insert(emailTemplateVersion).values({ emailKey: "requirement_due", n: 1, subject: "Our words", savedBy: admin.id, body: { type: "doc", content: [
      ...["intro", "items", "links"].map((id) => ({ type: "fixedPart", attrs: { id } })) ] } } as never);
    await onStripe();
    const m = await remind();
    expect(m.subject).toBe("Our words");
    expect(m.text).toContain(LINE);
    expect(m.text).toContain("Everything the club asks this season is here: http://localhost:3000/season");
    expect(m.text).not.toContain("/payments");
  });

  it("lead to the open payment once everything left is being paid", async () => {
    await onStripe();
    const p = await started(a, await Promise.all((await owedBy(a)).map(async (l) => ({ key: l.key, amount: String(l.leftCents / 100) }))));
    expect((await remind()).text).toContain(`${LINE}/${p.id}`);
  });

  it("have no such link with no service, or when no payment among them can be paid online", async () => {
    expect((await remind()).text).not.toContain("pay online");
  });

  it("have none when only another requirement is due", async () => {
    await onStripe();
    await db.update(requirement).set({ dueOn: null }).where(eq(requirement.id, season.requirementIds[CAMP]!));
    const m = await remind();
    expect(m.text).toContain("Handbook read");
    expect(m.text).not.toContain("pay online");
  });
});

it("a payment made before the fee was built still shows as it was", async () => {
  await onStripe("4");
  const id = await seedDuesPayment({ familyId: a.identity.familyId, startedBy: a.identity.parentId, plugin: "stripe", lines: [{ requirementId: season.requirementIds[FAMILY_FEE]!, title: FAMILY_FEE, cents: 900 }] });
  expect(await page(a, id)).not.toContain("Online payment fee");
});
