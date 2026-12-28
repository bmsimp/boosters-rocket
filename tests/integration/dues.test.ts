import { describe, it, expect, beforeEach, vi } from "vitest";
import { and, asc, eq } from "drizzle-orm";

// A payment service for tests (tests/helpers/dues.ts), handed to the core from outside: duesProvider() answers it by
// `dues.service` alone, as the core's own does, and installedPlugin() finds it.
const held = vi.hoisted(() => ({ dues: null as null | import("../helpers/dues").TestDues }));
vi.mock("@/plugins/index", async (original) => {
  const real = await original<typeof import("@/plugins/index")>();
  return {
    ...real,
    duesProvider: async () => (await import("../helpers/dues")).testDuesProvider(held.dues),
    installedPlugin: (key: string) => (held.dues && key === held.dues.plugin.key ? held.dues.plugin : real.installedPlugin(key)),
  };
});

// Runs once, right after the read or count it stands behind, so a test can put another person's press in that gap.
const between = vi.hoisted(() => ({ afterPaid: null as null | (() => Promise<unknown>), afterCount: null as null | (() => Promise<unknown>) }));
vi.mock("@/lib/dues/standings", async (original) => {
  const real = await original<typeof import("@/lib/dues/standings")>();
  return { ...real, paidOnline: async (...args: Parameters<typeof real.paidOnline>) => {
    const r = await real.paidOnline(...args), go = between.afterPaid;
    between.afterPaid = null;
    await go?.();
    return r;
  } };
});
vi.mock("@/lib/parents/rate-limit", async (original) => {
  const real = await original<typeof import("@/lib/parents/rate-limit")>();
  return { ...real, takeRateLimit: async (...args: Parameters<typeof real.takeRateLimit>) => {
    const r = await real.takeRateLimit(...args), go = between.afterCount;
    between.afterCount = null;
    await go?.();
    return r;
  } };
});

import { asParent, asStaff, pageOutcome, renderPage, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, duesPayment, duesPaymentLine, requirement, requirementProgress, seasonStep, setting, squareConnection, stripeConnection, student } from "@/lib/db/schema";
import { runDuesJob } from "@/lib/dues/job";
import { duesOwed, duesStamp } from "@/lib/dues/my-dues";
import { amountWrong, typedCents } from "@/lib/dues/rules";
import { setDuesService } from "@/lib/dues/set-service";
import type { AppStudentId } from "@/lib/families/ids";
import { AccessDenied } from "@/lib/guards";
import { loadMySeason } from "@/lib/seasons/my-season";
import { loadRequirementProgress } from "@/lib/seasons/staff-progress";
import { deleteSeason, removeRequirement, removeStep } from "@/lib/seasons/setup";
import { setPaymentsByHand } from "@/lib/settings/payments";
import { setStoreWhere } from "@/lib/store/staff";
import { storeWhere } from "@/lib/store/where";
import { disconnectSquare } from "@/plugins/square/connection";
import { disconnectStripe } from "@/plugins/stripe/connection";
import { pluginsOn, storeProvider } from "@/plugins/index";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { cancelDuesAction, checkDuesAction, startDuesAction } from "@/app/(parent)/season/pay/actions";
import Home from "@/app/(parent)/page";
import PayPage from "@/app/(parent)/season/pay/page";
import PaymentPage from "@/app/(parent)/season/pay/[paymentId]/page";
import SeasonPage from "@/app/(parent)/season/page";
import { POST as webhook } from "@/app/api/store/webhook/[key]/route";
import { resetDb, seedStaff } from "../helpers/db";
import { duesOnTestService, makeTestDues, seedDuesPayment, TEST_DUES } from "../helpers/dues";
import { FAMILY_A, FAMILY_B, seedParentIn, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedSeason, type SeededSeason } from "../helpers/season";
import { seedStoreWhere } from "../helpers/store";

/**
 * Dues paid online, slice D1 (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, docs/agents/dues.md): a
 * family pays what it owes through a plugin that fills the dues slots. The family is the session's; the amounts are
 * worked out again on the server; and only what the service says, asked by the portal, makes a payment paid.
 */
vi.setConfig({ testTimeout: 30_000 });

const CAMP = "Band camp fee", FAMILY_FEE = "Family membership", SHIRT = "Show shirt";
let a: SeededParent, b: SeededParent, season: SeededSeason, staff: Awaited<ReturnType<typeof seedStaff>>;
const op = () => ({ actor: { door: "staff" as const, id: staff.id, label: staff.email }, ip: null, permission: "Season.Steps.ReadWrite" });
const dues = () => held.dues!;
const owedBy = async (p: SeededParent) => (await duesOwed(p.identity.familyId))!;
const stampOf = async (p: SeededParent) => duesStamp(TEST_DUES, await owedBy(p));
const keyOf = async (p: SeededParent, title: string, n = 0) => (await owedBy(p)).filter((l) => l.title === title)[n]!.key;
const payments = () => db.select().from(duesPayment).orderBy(asc(duesPayment.createdAt));
const linesOf = (id: string) => db.select().from(duesPaymentLine).where(eq(duesPaymentLine.paymentId, id)).orderBy(asc(duesPaymentLine.position));
const audits = async (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action));
const studentsOf = async (p: SeededParent) => (await db.select({ id: student.id }).from(student).where(eq(student.familyId, p.identity.familyId)).orderBy(asc(student.name))).map((s) => s.id as AppStudentId);
/** Every word the family's season says of a requirement, for the family and then each student. */
const wordsFor = async (p: SeededParent, title: string) => (await loadMySeason(p.identity))!.steps.flatMap((s) => [s.family, ...s.students.map((x) => x.lines)].flat()).filter((l) => l.title === title).map((l) => [l.state, l.words]);
const paid = (takenCents: number, refundedCents = 0) => ({ state: "paid" as const, takenCents, refundedCents });
/** Starts a payment as the person signed in, and answers its row. */
async function started(p: SeededParent, ticks: { key: string; amount: string }[]) {
  asParent(p.identity);
  const r = await startDuesAction(ticks, await stampOf(p));
  if (!r.ok) throw new Error(r.errors.join(" "));
  const row = (await payments()).at(-1)!;
  expect(r.go).toBe(`https://pay.example/${row.id}`);
  return row;
}
const notice = (refs: string[], signature = "test-dues-secret", key = TEST_DUES) => {
  dues().webhook.refs = refs;
  return webhook(new Request(`http://localhost/api/store/webhook/${key}`, { method: "POST", body: "{}", headers: { "x-test-signature": signature } }), { params: Promise.resolve({ key }) });
};

beforeEach(async () => {
  await resetDb();
  signedOut();
  held.dues = makeTestDues();
  between.afterPaid = between.afterCount = null;
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  staff = await seedStaff({ email: "treasurer@club.example", admin: true });
  season = await seedSeason({ name: "Fall 2026", steps: [{ name: "Fees", requirements: [
    { title: CAMP, kind: "payment", appliesTo: "student", owedCents: 15000 },
    { title: FAMILY_FEE, kind: "payment", appliesTo: "family", owedCents: 900 },
    { title: SHIRT, kind: "payment", appliesTo: "family", owedCents: 2500, required: false },
    { title: "Raffle money", kind: "payment", appliesTo: "family" },
    { title: "Handbook read", appliesTo: "family" },
  ] }] });
  await duesOnTestService();
});

describe("the amounts", () => {
  it("are read as a parent types them, and nothing else is an amount", () => {
    for (const [text, cents] of [["$150.00", 15000], ["150", 15000], ["1,200.5", 120050], [" 50.00 ", 5000], ["0.09", 9]] as const) expect(typedCents(text), text).toBe(cents);
    for (const text of ["", "abc", "-5", "1.234", "1,20", "1e3", "5 0", "$", "12345678901"]) expect(typedCents(text), text).toBeNull();
  });
  it("are $10.00 at the least, or all that is left when that is less, and never more than is left", () => {
    expect(amountWrong(15000, 1000)).toBeNull();
    expect(amountWrong(15000, 999)).toBe("The least you can pay is $10.00.");
    expect(amountWrong(900, 900)).toBeNull();
    expect(amountWrong(900, 899)).toBe("The least you can pay is $9.00.");
    expect(amountWrong(15000, 15001)).toBe("$150.00 is left. Enter that or less.");
  });
});

describe("what a family can pay", () => {
  it("is every payment with an amount it still owes, and nothing marked paid, waived or without an amount", async () => {
    const [first, second] = await studentsOf(a);
    expect((await owedBy(a)).map((l) => [l.title, l.forName, l.leftCents, l.required])).toEqual([[CAMP, "Aurelio", 15000, true], [CAMP, "Azalea", 15000, true], [FAMILY_FEE, null, 900, true], [SHIRT, null, 2500, false]]);
    await db.insert(requirementProgress).values([{ requirementId: season.requirementIds[CAMP]!, studentId: first!, metAt: new Date(), paidCents: 15000, paidOn: "2026-12-01" },
      { requirementId: season.requirementIds[CAMP]!, studentId: second!, waivedAt: new Date(), waivedReason: "Scholarship" }]);
    expect((await owedBy(a)).map((l) => l.title)).toEqual([FAMILY_FEE, SHIRT]);
    expect(await owedBy(b)).toHaveLength(4);
  });

  it("is on the page with every line; Home and Season each have the one button", async () => {
    asParent(a.identity);
    const html = await renderPage(PayPage);
    for (const words of ["Band camp fee, for Aurelio", "Band camp fee, for Azalea", "Family membership", "Show shirt", "Pay $309.00 on Test Pay", "secure page, then come back here"]) expect(html).toContain(words);
    expect(html).not.toContain("Raffle money");
    for (const page of [Home, SeasonPage]) expect((await renderPage(page)).split(">Pay your dues</a>")).toHaveLength(2);
  });

  it("is the way to the payment once everything left is being paid, and Home never says there is nothing to do above it", async () => {
    await db.update(requirement).set({ owedCents: null }).where(eq(requirement.title, CAMP));
    await db.update(requirement).set({ owedCents: null }).where(eq(requirement.title, SHIRT));
    const p = await started(a, [{ key: await keyOf(a, FAMILY_FEE), amount: "9" }]);
    for (const page of [Home, SeasonPage]) {
      const html = await renderPage(page);
      expect(html).toContain(`href="/season/pay/${p.id}"`);
      expect(html).toContain("See your payment");
      expect(html).not.toContain("Pay your dues");
    }
    // Home's own row for it says so too, and not that it is owed.
    expect((await renderPage(Home)).split("home-students")[0]).toContain("Payment started");
    expect((await renderPage(Home)).split("home-students")[0]).not.toContain("$9.00 owed");
    // The step it was asked in is behind; the next asks a fee, and once that is marked paid only the optional one is left.
    const next = await db.insert(seasonStep).values({ seasonId: season.seasonId, name: "Spring", position: 9 }).returning({ id: seasonStep.id });
    await db.insert(requirement).values({ stepId: next[0]!.id, kind: "payment", title: "Spring trip", appliesTo: "family", owedCents: 5000, position: 0 });
    await db.update(requirement).set({ required: false }).where(eq(requirement.stepId, season.stepIds.Fees!));
    const both = await renderPage(Home);
    for (const words of ["Spring trip", "$50.00 owed", "Family membership (optional)", "Payment started", ">Pay your dues</a>"]) expect(both).toContain(words);
    const [trip] = await db.select({ id: requirement.id }).from(requirement).where(eq(requirement.title, "Spring trip"));
    await db.insert(requirementProgress).values({ requirementId: trip!.id, familyId: a.identity.familyId, metAt: new Date(), metBy: staff.id });
    const home = await renderPage(Home);
    expect(home).toContain("See your payment");
    expect(home).not.toContain("Nothing to sign or do right now");
  });

  it("says so when nothing is owed, and the buttons are gone", async () => {
    await db.delete(requirement).where(eq(requirement.kind, "payment"));
    asParent(a.identity);
    expect(await renderPage(PayPage)).toContain("You&#x27;re all paid up. Thank you!");
    for (const page of [Home, SeasonPage]) expect(await renderPage(page)).not.toContain("Pay your dues");
  });

  it("is nothing with no service chosen, with books on, and with payments not tracked: the page is Not found, no button is drawn and a start is refused", async () => {
    asParent(a.identity);
    const ticks = [{ key: await keyOf(a, CAMP), amount: "150" }], stamp = await stampOf(a);
    const off = async (why: string) => {
      expect(await pageOutcome(PayPage), why).toEqual({ notFound: true });
      for (const page of [Home, SeasonPage]) expect(await renderPage(page), why).not.toContain("/season/pay");
      expect(await startDuesAction(ticks, stamp), why).toEqual({ ok: false, errors: ["You can't pay online right now. Please pay the club directly."] });
    };
    await db.delete(setting).where(eq(setting.key, "dues.service"));
    await off("no service");
    await duesOnTestService();
    await db.update(setting).set({ value: ["quickbooks", TEST_DUES] }).where(eq(setting.key, PLUGINS_ON_KEY));
    await off("books on");
    await duesOnTestService();
    await setPaymentsByHand(false, op());
    await off("not tracked");
    expect(await payments()).toEqual([]);
    expect(dues().begun).toEqual([]);
  });
});

describe("starting a payment", () => {
  it("makes one payment for every ticked line, tells the service titles, first names and amounts alone, and sends the parent to its page", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP, 0), amount: "$150.00" }, { key: await keyOf(a, CAMP, 1), amount: "50" }, { key: await keyOf(a, FAMILY_FEE), amount: "9" }]);
    expect(p).toMatchObject({ familyId: a.identity.familyId, startedBy: a.identity.parentId, duesCents: 20900, feeCents: 0, totalCents: 20900, plugin: TEST_DUES, state: "open", providerRef: `dues-${p.id}` });
    expect((await linesOf(p.id)).map((l) => [l.title, l.forName, l.cents, l.underway])).toEqual([[CAMP, "Aurelio", 15000, true], [CAMP, "Azalea", 5000, true], [FAMILY_FEE, null, 900, true]]);
    expect(dues().begun).toEqual([{ reference: p.id, returnUrl: `http://localhost:3000/season/pay/${p.id}`, feeCents: 0, totalCents: 20900,
      lines: [{ title: "Band camp fee, for Aurelio", cents: 15000 }, { title: "Band camp fee, for Azalea", cents: 5000 }, { title: FAMILY_FEE, cents: 900 }] }]);
    expect(await audits("dues.payment.started")).toHaveLength(1);
    expect(await audits("dues.payment.payment_page")).toHaveLength(1);
    // Nothing is paid by starting, and the lines have the way to the payment in place of a tick.
    expect(await wordsFor(a, CAMP)).toEqual([["todo", "$150.00 owed"], ["todo", "$150.00 owed"]]);
    const html = await renderPage(PayPage);
    expect(html.split(`href="/season/pay/${p.id}"`)).toHaveLength(4);
    expect(html).toContain("Payment started");
  });

  it("refuses an amount over what is left or under the least, a line twice, nothing ticked, and anything the page doesn't send", async () => {
    asParent(a.identity);
    const key = await keyOf(a, CAMP), stamp = await stampOf(a);
    expect(await startDuesAction([{ key, amount: "150.01" }], stamp)).toEqual({ ok: false, errors: ["Band camp fee, for Aurelio: $150.00 is left. Enter that or less."] });
    expect(await startDuesAction([{ key, amount: "9.99" }], stamp)).toEqual({ ok: false, errors: ["Band camp fee, for Aurelio: The least you can pay is $10.00."] });
    expect(await startDuesAction([{ key, amount: "ten" }], stamp)).toMatchObject({ ok: false });
    expect(await startDuesAction([], stamp)).toEqual({ ok: false, errors: ["Tick what you'd like to pay."] });
    const line = { key, amount: "20" };
    for (const bad of [null, "x", [line, line], [{ key }], [{ key: 5, amount: "5" }], [{ key: "k".repeat(81), amount: "5" }], Array.from({ length: 101 }, (_, i) => ({ key: `${i}`, amount: "5" }))]) {
      expect(await startDuesAction(bad, stamp)).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    }
    for (const bad of [null, 5, "", "a b", "x".repeat(65)]) expect((await startDuesAction([line], bad)).ok).toBe(false);
    expect(await payments()).toEqual([]);
  });

  it("refuses what changed since the page was opened: an amount, a mark by hand or another payment", async () => {
    asParent(a.identity);
    const key = await keyOf(a, CAMP), stamp = await stampOf(a);
    await db.update(requirement).set({ owedCents: 12000 }).where(eq(requirement.id, season.requirementIds[CAMP]!));
    expect(await startDuesAction([{ key, amount: "120" }], stamp)).toEqual({ ok: false, errors: ["What you owe changed since you opened this page. Check the amounts, then pay again."] });
    expect(await payments()).toEqual([]);
    const fresh = await stampOf(a), family = await keyOf(a, FAMILY_FEE);
    expect((await startDuesAction([{ key, amount: "120" }], fresh)).ok).toBe(true);
    // The other guardian's page, opened before that payment, and one opened before staff marked a line paid.
    expect((await startDuesAction([{ key: family, amount: "9" }], fresh)).ok).toBe(false);
    const before = await stampOf(a);
    await db.insert(requirementProgress).values({ requirementId: season.requirementIds[FAMILY_FEE]!, familyId: a.identity.familyId, metAt: new Date(), metBy: staff.id });
    expect((await startDuesAction([{ key: family, amount: "9" }], before)).ok).toBe(false);
    expect(await payments()).toHaveLength(1);
  });

  it("doesn't start a second payment while the first is just coming in", async () => {
    const stamp = await stampOf(a), p = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    const { applyDues } = await import("@/lib/dues/apply");
    between.afterPaid = () => applyDues(p.id, paid(15000), new Date());
    expect((await startDuesAction([{ key: `${season.requirementIds[CAMP]}|${(await studentsOf(a))[0]}`, amount: "150" }], stamp)).ok).toBe(false);
    expect((await payments()).map((x) => x.state)).toEqual(["paid"]);
  });

  it("makes one payment when two guardians press at once", async () => {
    const other = await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Second Guardian", email: "second@family-a.example" });
    await duesOnTestService();
    const ticks = [{ key: await keyOf(a, CAMP), amount: "150" }], stamp = await stampOf(a);
    const { startDuesPayment } = await import("@/lib/dues/mine");
    const who = (i: SeededParent["identity"]) => ({ familyId: i.familyId, parentId: i.parentId, email: i.email, ip: null });
    const both = await Promise.all([startDuesPayment(who(a.identity), ticks, stamp), startDuesPayment(who(other.identity), ticks, stamp)]);
    expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(await payments()).toHaveLength(1);
    expect(dues().begun).toHaveLength(1);
    // And the database itself holds one line under way for a requirement and a student.
    const [line] = await db.select().from(duesPaymentLine);
    await expect(db.insert(duesPaymentLine).values({ ...line!, id: undefined, position: 5 })).rejects.toThrow();
  });

  it("closes the payment, with nothing charged, when the service gives no page, fails, or answers one that isn't https", async () => {
    asParent(a.identity);
    const key = await keyOf(a, CAMP);
    for (const [answer, words] of [[{ ok: false, words: "Test Pay is closed for repairs." }, "Test Pay is closed for repairs. Nothing was charged."], ["throws", "We couldn't reach Test Pay just now. Nothing was charged."],
      [{ ok: true, url: "javascript:alert(1)", providerRef: "r1" }, "Test Pay didn't give us a payment page. Nothing was charged."]] as const) {
      dues().answer = answer;
      expect(await startDuesAction([{ key, amount: "150" }], await stampOf(a))).toEqual({ ok: false, errors: [words] });
    }
    expect((await payments()).map((p) => p.state)).toEqual(["closed", "closed", "closed"]);
    expect(dues().cancelled).toEqual(["r1"]);
    expect((await owedBy(a))[0]!.startedId).toBeNull();
  });

  it("is 10 an hour for one person", async () => {
    asParent(a.identity);
    const key = await keyOf(a, CAMP);
    dues().answer = { ok: false, words: "No." };
    for (let i = 0; i < 10; i += 1) await startDuesAction([{ key, amount: "150" }], await stampOf(a));
    expect(await startDuesAction([{ key, amount: "150" }], await stampOf(a))).toEqual({ ok: false, errors: ["You've started several payments in a short while. Try again in a little while."] });
    await startDuesAction([{ key, amount: "150" }], await stampOf(a));
    expect(await payments()).toHaveLength(10);
    expect(await audits("dues.start.limited")).toHaveLength(1);
  });
});

describe("one family and another", () => {
  it("family A can't start, see, check or cancel anything of family B's, with B's ids in every field", async () => {
    const theirs = await started(b, [{ key: await keyOf(b, CAMP), amount: "60" }]);
    const bKeys = (await owedBy(b)).map((l) => l.key), before = await payments();
    asParent(a.identity);
    // B's own lines as A's ticks, with A's stamp and with B's; and A's requirement with B's student and family.
    const [bStudent] = await studentsOf(b), camp = season.requirementIds[CAMP]!;
    for (const key of [...bKeys.filter((k) => !k.endsWith("|family")), `${camp}|${bStudent}`, `${camp}|${b.identity.familyId}`, `${theirs.id}|family`]) {
      for (const stamp of [await stampOf(a), await stampOf(b)]) expect((await startDuesAction([{ key, amount: "150" }], stamp)).ok, key).toBe(false);
    }
    expect(await pageOutcome(PaymentPage, { params: { paymentId: theirs.id } })).toEqual({ notFound: true });
    dues().states.set(theirs.providerRef!, paid(6000));
    dues().cancels.set(theirs.providerRef!, true);
    // The same answer as for an id that is no payment at all.
    const nobody = "00000000-0000-4000-8000-000000000000";
    expect(await checkDuesAction(theirs.id)).toEqual(await checkDuesAction(nobody));
    expect(await cancelDuesAction(theirs.id)).toEqual(await cancelDuesAction(nobody));
    expect(dues().asked).toEqual([]);
    expect(dues().cancelled).toEqual([]);
    expect(await payments()).toEqual(before);
    // B's payment, paid, changes nothing A reads.
    asParent(b.identity);
    await checkDuesAction(theirs.id);
    expect(await wordsFor(b, CAMP)).toEqual([["todo", "$90.00 left of $150.00"], ["todo", "$150.00 owed"]]);
    expect(await wordsFor(a, CAMP)).toEqual([["todo", "$150.00 owed"], ["todo", "$150.00 owed"]]);
    asParent(a.identity);
    expect(await renderPage(SeasonPage)).not.toContain("$90.00");
  });

  it("nobody signed out can press anything", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    signedOut();
    asStaff(staff);
    await expect(startDuesAction([], "x")).rejects.toThrow(AccessDenied);
    await expect(checkDuesAction(p.id)).rejects.toThrow(AccessDenied);
    await expect(cancelDuesAction(p.id)).rejects.toThrow(AccessDenied);
  });

  it("the family's other guardian sees and can finish the payment", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    const other = await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Second Guardian", email: "second@family-a.example" });
    await duesOnTestService();
    asParent(other.identity);
    expect(await renderPage(PaymentPage, { params: { paymentId: p.id } })).toContain("Go back to Test Pay");
    dues().states.set(p.providerRef!, paid(15000));
    expect((await checkDuesAction(p.id)).ok).toBe(true);
    expect((await payments())[0]!.state).toBe("paid");
  });
});

describe("what counts", () => {
  it("one part leaves the line to do, and a second that reaches the amount makes it paid", async () => {
    const one = await started(a, [{ key: await keyOf(a, CAMP), amount: "60" }]);
    dues().states.set(one.providerRef!, paid(6000));
    await checkDuesAction(one.id);
    expect(await wordsFor(a, CAMP)).toEqual([["todo", "$90.00 left of $150.00"], ["todo", "$150.00 owed"]]);
    const page = await renderPage(PaymentPage, { params: { paymentId: one.id } });
    for (const words of ["Thank you. Your payment of $60.00 is in.", "Band camp fee, for Aurelio", "$90.00 is left"]) expect(page).toContain(words);
    expect(await renderPage(SeasonPage)).toContain("$90.00 left of $150.00");
    const two = await started(a, [{ key: await keyOf(a, CAMP), amount: "90" }]);
    dues().states.set(two.providerRef!, paid(9000));
    await checkDuesAction(two.id);
    expect(await wordsFor(a, CAMP)).toEqual([["done", "Paid"], ["todo", "$150.00 owed"]]);
    expect((await owedBy(a)).filter((l) => l.title === CAMP).map((l) => l.forName)).toEqual(["Azalea"]);
    // Both stay on the season with the books on: paid in full is paid.
    await db.update(setting).set({ value: ["quickbooks"] }).where(eq(setting.key, PLUGINS_ON_KEY));
    expect((await wordsFor(a, CAMP))[0]).toEqual(["done", "Paid"]);
  });

  it("an amount raised after a payment leaves the difference to pay, and refunds take their part back", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    dues().states.set(p.providerRef!, paid(15000));
    await checkDuesAction(p.id);
    await db.update(requirement).set({ owedCents: 20000 }).where(eq(requirement.id, season.requirementIds[CAMP]!));
    expect((await wordsFor(a, CAMP))[0]).toEqual(["todo", "$50.00 left of $200.00"]);
    // The worker reads a paid payment again, so a refund made at the service is taken in: a part, then all of it.
    dues().states.set(p.providerRef!, paid(15000, 4000));
    await notice([p.providerRef!]);
    expect((await wordsFor(a, CAMP))[0]).toEqual(["todo", "$90.00 left of $200.00"]);
    dues().states.set(p.providerRef!, { state: "refunded", takenCents: 15000, refundedCents: 15000 });
    await notice([p.providerRef!]);
    expect((await payments())[0]!.state).toBe("refunded");
    expect((await wordsFor(a, CAMP))[0]).toEqual(["todo", "$200.00 owed"]);
    expect(await renderPage(PaymentPage, { params: { paymentId: p.id } })).toContain("The club refunded this payment.");
  });

  it("a refund of what was paid over the dues takes nothing off the line", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    dues().states.set(p.providerRef!, paid(16000));
    await checkDuesAction(p.id);
    dues().states.set(p.providerRef!, paid(16000, 1000));
    await notice([p.providerRef!]);
    expect((await wordsFor(a, CAMP))[0]).toEqual(["done", "Paid"]);
    dues().states.set(p.providerRef!, paid(16000, 3000));
    await notice([p.providerRef!]);
    expect((await wordsFor(a, CAMP))[0]).toEqual(["todo", "$20.00 left of $150.00"]);
  });

  it("a payment that comes in short is never paid, and stays open", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    dues().states.set(p.providerRef!, paid(14999));
    for (let i = 0; i < 2; i += 1) await checkDuesAction(p.id);
    expect((await payments())[0]).toMatchObject({ state: "open", takenCents: 14999, paidAt: null });
    expect((await wordsFor(a, CAMP))[0]).toEqual(["todo", "$150.00 owed"]);
    expect(await audits("dues.payment.paid_short")).toHaveLength(1);
    // Not even once it is old: money was taken on it, so it is a person's to settle.
    await db.update(duesPayment).set({ createdAt: new Date(Date.now() - 3 * 86_400_000) });
    dues().cancels.set(p.providerRef!, true);
    await runDuesJob(new Date());
    expect((await payments())[0]!.state).toBe("open");
    // Nor on Cancel, whatever the service answers.
    expect((await cancelDuesAction(p.id)).ok).toBe(false);
    dues().states.set(p.providerRef!, { state: "expired" });
    await checkDuesAction(p.id);
    expect((await payments())[0]!.state).toBe("open");
  });

  it("a bank payment on its way holds its lines and counts for nothing until it is in", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    dues().states.set(p.providerRef!, { state: "clearing" });
    await checkDuesAction(p.id);
    expect((await wordsFor(a, CAMP))[0]).toEqual(["todo", "$150.00 owed"]);
    expect(await renderPage(PaymentPage, { params: { paymentId: p.id } })).toContain("Your bank payment is on its way. This can take a few days.");
    expect((await owedBy(a))[0]!.startedId).toBe(p.id);
    dues().states.set(p.providerRef!, paid(15000));
    await checkDuesAction(p.id);
    expect((await wordsFor(a, CAMP))[0]).toEqual(["done", "Paid"]);
  });
});

describe("a student moves to another family", () => {
  /** Aurelio, of family A until now, is one of family B's. */
  const moved = async () => { const [id] = await studentsOf(a); await db.update(student).set({ familyId: b.identity.familyId }).where(eq(student.id, id!)); return id!; };
  const words = async (id: AppStudentId) => (await loadMySeason(b.identity))!.steps.flatMap((s) => s.students).find((s) => String(s.id) === String(id))!.lines.find((l) => l.title === CAMP)!.words;
  const HELD = "We can&#x27;t take this one online right now. Try again in a few days, or ask the club.";

  it("while a payment is open: the new family reads what is owed, can't pay that line, and reads nothing of why", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "60" }]);
    const id = await moved();
    expect(await words(id)).toBe("$150.00 owed");
    asParent(b.identity);
    const page = await renderPage(PayPage);
    expect(page).toContain(HELD);
    for (const never of [p.id, p.providerRef!, "$60.00", "Payment started"]) expect(page).not.toContain(never);
    expect((await startDuesAction([{ key: `${season.requirementIds[CAMP]}|${id}`, amount: "150" }], await stampOf(b))).ok).toBe(false);
    expect(await pageOutcome(PaymentPage, { params: { paymentId: p.id } })).toEqual({ notFound: true });
    // It is still the first family's to see and finish.
    asParent(a.identity);
    expect(await renderPage(PaymentPage, { params: { paymentId: p.id } })).toContain("Check again");
  });

  it("once part is paid: it counts, and the new family reads only what is left, also after paying some itself", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "60" }]);
    dues().states.set(p.providerRef!, paid(6000));
    await checkDuesAction(p.id);
    const id = await moved();
    expect(await words(id)).toBe("$90.00 owed");
    asParent(b.identity);
    for (const html of [await renderPage(Home), await renderPage(SeasonPage), await renderPage(PayPage)]) {
      expect(html).not.toContain("$60.00");
      expect(html).not.toContain("left of $150.00");
    }
    const mine = await started(b, [{ key: `${season.requirementIds[CAMP]}|${id}`, amount: "50" }]);
    dues().states.set(mine.providerRef!, paid(5000));
    await checkDuesAction(mine.id);
    expect(await words(id)).toBe("$40.00 owed");
    // Staff read the whole of it.
    const staffReads = await loadRequirementProgress(season.requirementIds[CAMP]!, "all");
    expect(JSON.stringify(staffReads)).toContain("$110.00 of $150.00 paid");
  });

  it("once paid in full: Paid, and with no amount set the new family reads as if nothing was paid", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    dues().states.set(p.providerRef!, paid(15000));
    await checkDuesAction(p.id);
    const id = await moved();
    expect(await words(id)).toBe("Paid");
    await db.update(requirement).set({ owedCents: null }).where(eq(requirement.id, season.requirementIds[CAMP]!));
    expect(await words(id)).toBe("Not paid yet");
  });
});

describe("coming back, checking and cancelling", () => {
  it("coming back proves nothing: the page asks nothing and says it is being checked", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    dues().states.set(p.providerRef!, paid(15000));
    const html = await renderPage(PaymentPage, { params: { paymentId: p.id } });
    for (const words of ["We&#x27;re checking with Test Pay.", "Check again", "Go back to Test Pay", "Cancel this payment", `href="https://pay.example/${p.id}"`]) expect(html).toContain(words);
    expect((await payments())[0]!.state).toBe("open");
    expect(dues().asked).toEqual([]);
  });

  it("Check again on one still open says so, and a service that can't be asked is not a payment", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    dues().states.set(p.providerRef!, { state: "open" });
    expect(await checkDuesAction(p.id)).toEqual({ ok: true, message: "We checked, and this payment isn't in yet.", status: "waiting" });
    dues().plugin.slots["dues.payments"]!.states = async () => { throw new Error("down"); };
    expect(await checkDuesAction(p.id)).toEqual({ ok: false, errors: ["We couldn't check just now. Try again in a few minutes."] });
    expect((await payments())[0]!.state).toBe("open");
    for (const bad of [null, 5, "x", { id: p.id }]) expect((await checkDuesAction(bad)).ok).toBe(false);
  });

  it("Cancel closes it only once the service says nothing can be paid on it, and one paid meanwhile is paid", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    expect((await cancelDuesAction(p.id)).ok).toBe(false);
    expect((await payments())[0]!.state).toBe("open");
    dues().cancels.set(p.providerRef!, true);
    expect(await cancelDuesAction(p.id)).toEqual({ ok: true, message: "This payment is canceled." });
    expect((await payments())[0]!.state).toBe("closed");
    const page = await renderPage(PaymentPage, { params: { paymentId: p.id } });
    expect(page).toContain("so nothing was charged.");
    expect(page).toContain('href="/season/pay"');
    expect((await owedBy(a))[0]!.startedId).toBeNull();
    const second = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    dues().states.set(second.providerRef!, paid(15000));
    await cancelDuesAction(second.id);
    expect((await payments()).map((x) => x.state).sort()).toEqual(["closed", "paid"]);
  });

  it("Cancel pressed while the page is being made asks the service when the page came meanwhile", async () => {
    asParent(a.identity);
    const id = await seedDuesPayment({ familyId: a.identity.familyId, startedBy: a.identity.parentId, state: "open", lines: [{ requirementId: season.requirementIds[FAMILY_FEE]!, title: FAMILY_FEE, cents: 900 }] });
    between.afterCount = () => db.update(duesPayment).set({ providerRef: "just-made", payUrl: "https://pay.example/just-made" }).where(eq(duesPayment.id, id));
    expect((await cancelDuesAction(id)).ok).toBe(false);
    expect(dues().cancelled).toEqual(["just-made"]);
    expect((await payments())[0]!.state).toBe("open");
  });

  it("stays readable with the service off or books on, and shows nowhere with payments not tracked", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    await db.update(setting).set({ value: ["quickbooks"] }).where(eq(setting.key, PLUGINS_ON_KEY));
    expect(await renderPage(PaymentPage, { params: { paymentId: p.id } })).toContain("We&#x27;re checking with Test Pay.");
    dues().states.set(p.providerRef!, paid(15000));
    expect((await runDuesJob(new Date()))?.ok).toBe(true);
    expect((await payments())[0]!.state).toBe("paid");
    await db.update(setting).set({ value: [] }).where(eq(setting.key, PLUGINS_ON_KEY));
    await setPaymentsByHand(false, op());
    expect(await pageOutcome(PaymentPage, { params: { paymentId: p.id } })).toEqual({ notFound: true });
  });
});

describe("notices and the worker", () => {
  it("a forged notice changes nothing, and a real one only has the payment read back", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    dues().states.set(p.providerRef!, paid(15000));
    expect((await notice([p.providerRef!], "forged")).status).toBe(404);
    expect(dues().asked).toEqual([]);
    expect((await payments())[0]!.state).toBe("open");
    // Named by a real notice while the service says it is open: nothing changes on the notice's word.
    dues().states.set(p.providerRef!, { state: "open" });
    expect((await notice([p.providerRef!])).status).toBe(200);
    expect((await payments())[0]!.state).toBe("open");
    dues().states.set(p.providerRef!, paid(15000));
    // An id that is no dues payment (a store order's) is passed over, and never asked of the dues side.
    const res = await notice(["an-order-of-the-store", p.providerRef!]);
    expect([res.status, res.headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect((await payments())[0]!.state).toBe("paid");
    expect(dues().asked).not.toContain("an-order-of-the-store");
    for (let i = 0; i < 2; i += 1) await notice([p.providerRef!]);
    expect(await audits("dues.payment.paid")).toHaveLength(1);
    // The address answers nobody once the service takes neither dues nor the store's orders.
    await db.delete(setting).where(eq(setting.key, "dues.service"));
    expect((await notice([p.providerRef!])).status).toBe(404);
  });

  it("the worker reads payments back with no store at all, every 15 minutes, and closes an old one only on the service's word", async () => {
    expect(await runDuesJob(new Date())).toBeNull();
    expect((await storeWhere()).kind).toBe("none");
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    await db.update(duesPayment).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) });
    const now = new Date();
    expect(await runDuesJob(now)).toEqual({ ok: true });
    expect((await payments())[0]!.state).toBe("open");
    expect(await runDuesJob(new Date(now.getTime() + 60_000))).toBeNull();
    dues().cancels.set(p.providerRef!, true);
    expect(await runDuesJob(new Date(now.getTime() + 16 * 60_000))).toEqual({ ok: true });
    expect((await payments())[0]!.state).toBe("closed");
  });

  it("closes a payment whose page was never kept, a day later", async () => {
    await seedDuesPayment({ familyId: a.identity.familyId, startedBy: a.identity.parentId, state: "open", createdAt: new Date(Date.now() - 25 * 3_600_000), lines: [{ requirementId: season.requirementIds[FAMILY_FEE]!, title: FAMILY_FEE, cents: 900 }] });
    await runDuesJob(new Date());
    expect((await payments())[0]!.state).toBe("closed");
  });
});

describe("which service takes dues", () => {
  const change = (service: string) => setDuesService(service, { ...op(), permission: "Settings.Integrations.ReadWrite" });
  it("is a plugin that fills both slots, chosen in one audited write", async () => {
    await db.update(setting).set({ value: [] }).where(eq(setting.key, PLUGINS_ON_KEY));
    await db.delete(setting).where(eq(setting.key, "dues.service"));
    for (const no of ["documenso", "quickbooks", "nothing-here"]) expect(await change(no)).toEqual({ ok: false, errors: ["Families can't pay their dues on that service."] });
    expect(await audits("dues.service.changed")).toEqual([]);
    expect((await change(TEST_DUES)).ok).toBe(true);
    const [on] = await db.select().from(setting).where(eq(setting.key, PLUGINS_ON_KEY));
    expect(on!.value).toEqual([TEST_DUES]);
    expect(await audits("dues.service.changed")).toMatchObject([{ actorId: staff.id, permission: "Settings.Integrations.ReadWrite", before: { service: "none" }, after: { service: TEST_DUES } }]);
    asParent(a.identity);
    expect(await renderPage(PayPage)).toContain("on Test Pay");
    expect((await change("none")).ok).toBe(true);
    expect((await db.select().from(setting).where(eq(setting.key, PLUGINS_ON_KEY)))[0]!.value).toEqual([]);
  });

  it("can't change while a payment is open or on its way", async () => {
    const p = await started(a, [{ key: await keyOf(a, CAMP), amount: "150" }]);
    const refused = { ok: false, errors: ["1 dues payment is not finished on Test Pay. You can change this once it is paid or closed."] };
    expect(await change("none")).toEqual(refused);
    dues().states.set(p.providerRef!, { state: "clearing" });
    await checkDuesAction(p.id);
    expect(await change("none")).toEqual(refused);
    dues().states.set(p.providerRef!, paid(15000));
    await checkDuesAction(p.id);
    expect((await change("none")).ok).toBe(true);
  });

  it("stands beside the store: two may be on, the store goes by where it is, and moving the store leaves the dues' on", async () => {
    await db.update(setting).set({ value: ["stripe", "square", TEST_DUES] }).where(eq(setting.key, PLUGINS_ON_KEY));
    await seedStoreWhere("square");
    expect((await pluginsOn()).map((p) => p.key).sort()).toEqual(["square", "stripe"]);
    expect((await storeProvider())?.key).toBe("square");
    await seedStoreWhere("stripe");
    expect((await storeProvider())?.key).toBe("stripe");
    await db.update(setting).set({ value: { service: "square" } }).where(eq(setting.key, "dues.service"));
    expect((await setStoreWhere("portal", { ...op(), permission: "Settings.Store.ReadWrite" })).ok).toBe(true);
    expect((await pluginsOn()).map((p) => p.key)).toEqual(["square"]);
    expect(await storeProvider()).toBeNull();
    // Dues moving elsewhere leaves the store's own service on, too.
    await db.update(setting).set({ value: ["square", TEST_DUES] }).where(eq(setting.key, PLUGINS_ON_KEY));
    await seedStoreWhere("square");
    expect((await change(TEST_DUES)).ok).toBe(true);
    expect((await db.select().from(setting).where(eq(setting.key, PLUGINS_ON_KEY)))[0]!.value).toEqual(["square", TEST_DUES]);
  });

  it("can't be disconnected while a dues payment there isn't finished", async () => {
    const line = (title: string) => [{ requirementId: season.requirementIds[title]!, title, cents: 900 }];
    await seedDuesPayment({ familyId: a.identity.familyId, startedBy: a.identity.parentId, state: "open", plugin: "stripe", providerRef: "cs_1", lines: line(FAMILY_FEE) });
    await seedDuesPayment({ familyId: b.identity.familyId, startedBy: b.identity.parentId, state: "clearing", plugin: "square", providerRef: "sq_1", lines: line(FAMILY_FEE) });
    const stripe = { way: "own", accountId: "acct_1Club", livemode: true, keyCiphertext: "x", keyKeyId: "k" };
    await db.insert(stripeConnection).values(stripe).onConflictDoUpdate({ target: stripeConnection.id, set: stripe });
    const square = { tokenMode: "own_app" as const, merchantId: "M1", accessTokenCiphertext: "x", accessTokenKeyId: "k" };
    await db.insert(squareConnection).values(square).onConflictDoUpdate({ target: squareConnection.id, set: square });
    expect(await disconnectStripe({ ...op(), permission: "Settings.Store.ReadWrite" } as never)).toEqual({ ok: false, errors: ["1 dues payment is not finished on Stripe. You can disconnect once it is paid or closed."] });
    expect(await disconnectSquare({ ...op(), permission: "Settings.Store.ReadWrite" } as never)).toEqual({ ok: false, error: "1 dues payment is not finished on Square. You can disconnect once it is paid or closed." });
  });
});

describe("the season's setup", () => {
  it("a requirement, step or season with a dues payment can't be removed, whatever became of the payment", async () => {
    await seedDuesPayment({ familyId: a.identity.familyId, startedBy: a.identity.parentId, state: "closed", lines: [{ requirementId: season.requirementIds[SHIRT]!, title: SHIRT, cents: 2500 }] });
    expect(await removeRequirement(season.requirementIds[SHIRT]!, op())).toEqual({ ok: false, errors: ["Show shirt can't be removed: an online payment is on record for it. Make it optional so it no longer holds the step open."] });
    expect(await removeStep(season.stepIds.Fees!, op())).toEqual({ ok: false, errors: ["Fees can't be removed: an online payment is on record for it. You can rename the step and keep it."] });
    const gone = await deleteSeason(season.seasonId, op());
    expect(gone.ok).toBe(false);
    expect(JSON.stringify(gone)).toContain("online payments");
    expect((await removeRequirement(season.requirementIds["Raffle money"]!, op())).ok).toBe(true);
    expect(await db.select().from(requirement).where(and(eq(requirement.id, season.requirementIds[SHIRT]!)))).toHaveLength(1);
  });
});
