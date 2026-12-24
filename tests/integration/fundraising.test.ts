import { beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq, like } from "drizzle-orm";
import { asParent, asStaff, pageOutcome, renderPage, signedOut, type Page } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, family, fundraiser, fundraisingCredit, fundraisingUse, role, roleAssignment, roleRule, setting, student } from "@/lib/db/schema";
import { familyBalances, listFundraisers, loadFundraiser, loadGivePage } from "@/lib/fundraising/fundraisers";
import { creditSetting, FUNDRAISING_SETTING, NOT_BY_HAND, NOTHING_NEW, saveCreditSetting } from "@/lib/fundraising/setting";
import { AccessDenied } from "@/lib/guards";
import type { AppStudentId } from "@/lib/families/ids";
import { setPaymentsByHand } from "@/lib/settings/payments";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { addFundraiserAction, applyCreditAction, changeFundraiserAction, giveSameShareAction, giveSharesAction, putBackAction, takeBackAction } from "@/app/staff/(app)/fundraising/actions";
import FundraisingPage from "@/app/staff/(app)/fundraising/page";
import FundraiserPage from "@/app/staff/(app)/fundraising/[id]/page";
import GivePage from "@/app/staff/(app)/fundraising/[id]/give/page";
import UseCreditPage from "@/app/staff/(app)/fundraising/use/page";
import FundraisingSettingsPage from "@/app/staff/(app)/settings/fundraising/page";
import { saveFundraisingAction } from "@/app/staff/(app)/settings/fundraising/actions";
import { accountingOff, resetDb, seedStaff } from "../helpers/db";
import { fundraisingCreditSet, seedCredit, seedFundraiser, seedUse } from "../helpers/fundraising";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedSeason } from "../helpers/season";

/**
 * Fundraising credit, slice F1 (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, docs/agents/fundraising.md):
 * the setting, a fundraiser, the shares given from it and what is taken back. Everyone counts in the split, no more is
 * given than was raised, two presses give one share, and what the page showed is checked again. Families A and B have
 * two students each. tests/integration/fundraising-use.test.ts has using it, and fundraising-by-family.test.ts By family.
 */
vi.setConfig({ testTimeout: 30_000 });

const CREDIT = "Finance.Credit.ReadWrite", CHANGED = /Something changed since you opened this page/;
let a: SeededParent, b: SeededParent, admin: Awaited<ReturnType<typeof seedStaff>>;
const audits = (action: string) => db.select().from(auditLog).where(like(auditLog.action, action)).orderBy(asc(auditLog.id));
const credits = () => db.select().from(fundraisingCredit).orderBy(asc(fundraisingCredit.createdAt), asc(fundraisingCredit.id));
const wash = (raisedCents = 40_000) => seedFundraiser({ name: "Car wash", raisedCents, by: admin.id });
const op = () => ({ actor: { door: "staff" as const, id: admin.id, label: admin.email }, ip: null });
const errorsOf = (r: { ok: boolean; errors?: string[] }) => { if (r.ok) throw new Error("it went through"); return r.errors!.join(" "); };
async function staffWith(...patterns: string[]) {
  const s = await seedStaff({ email: "treasurer@club.example", name: "Tess" });
  const [r] = await db.insert(role).values({ key: "treasurer", name: "Treasurer" }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}
/** Gives everyone the even share (or the one typed), as the page's press does. */
async function give(id: string, kind: "student" | "family" = "student", share?: string) {
  const page = (await loadGivePage(id))!, s = page.splits[kind];
  return giveSharesAction(id, kind, share ?? String(s.evenCents / 100), s.stamp);
}
const joined = async (p: SeededParent, name: string) => (await db.insert(student).values({ familyId: p.identity.familyId, name, active: true }).returning({ id: student.id }))[0]!.id as AppStudentId;

beforeEach(async () => {
  await resetDb();
  signedOut();
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  admin = await seedStaff({ email: "admin@club.example", admin: true });
  await accountingOff();
  await fundraisingCreditSet("equal");
  asStaff(admin);
});

describe("the setting", () => {
  it("is Off until an Admin turns on Equal shares, audited with before and after", async () => {
    await db.delete(setting).where(eq(setting.key, FUNDRAISING_SETTING));
    expect(await creditSetting()).toBe("off");
    expect(await pageOutcome(FundraisingPage as Page)).toEqual({ notFound: true });
    expect(await saveFundraisingAction("equal")).toMatchObject({ ok: true });
    expect(await creditSetting()).toBe("equal");
    expect(await saveFundraisingAction("equal")).toMatchObject({ ok: true }); // the same again writes nothing
    const rows = await audits("fundraising.setting.%");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "fundraising.setting.changed", permission: "Settings.Fundraising.ReadWrite", before: { way: "off" }, after: { way: "equal" }, actorId: admin.id });
  });

  it("draws Off, Equal shares and By family in that order, with no tax warning until By family is picked, and refuses anything else sent", async () => {
    const html = await renderPage(FundraisingSettingsPage as Page);
    expect([...html.matchAll(/<input type="radio"[^>]*value="([a-z]+)"/g)].map((m) => m[1])).toEqual(["off", "equal", "family"]);
    expect(html).not.toMatch(/501\(c\)\(3\)|type="checkbox"/);
    for (const way of ["", "EQUAL", null, 1, {}, ["equal"]]) expect(await saveFundraisingAction(way as never)).toMatchObject({ ok: false });
    expect(await creditSetting()).toBe("equal");
  });

  it("can't be turned on while payments aren't tracked by hand, with the books on or with none, and can be turned off", async () => {
    await fundraisingCreditSet("off");
    await setPaymentsByHand(false, op());
    expect(errorsOf(await saveFundraisingAction("equal"))).toBe(NOT_BY_HAND);
    await setPaymentsByHand(true, op());
    await db.update(setting).set({ value: ["quickbooks"] }).where(eq(setting.key, PLUGINS_ON_KEY));
    expect(errorsOf(await saveFundraisingAction("equal"))).toBe(NOT_BY_HAND);
    expect(await renderPage(FundraisingSettingsPage as Page)).toContain("Fundraising credit works only while payments are tracked by hand.");
    await fundraisingCreditSet("equal");
    expect(await saveCreditSetting("off", false, op())).toEqual({ ok: true, changed: true });
  });

  it("Off gives nothing new, and the pages stay once any credit was given", async () => {
    const id = await wash(), page = (await loadGivePage(id))!;
    await fundraisingCreditSet("off");
    expect(await pageOutcome(FundraisingPage as Page)).toEqual({ notFound: true });
    expect(errorsOf(await giveSharesAction(id, "student", "100", page.splits.student.stamp))).toBe(NOTHING_NEW);
    expect(errorsOf(await addFundraiserAction({ name: "Bake sale", heldOn: "2026-10-01", raised: "50" }))).toBe(NOTHING_NEW);
    expect(await credits()).toEqual([]);
    await seedCredit({ fundraiserId: id, familyId: a.identity.familyId, cents: 5000, by: admin.id });
    const html = await renderPage(FundraisingPage as Page);
    expect(html).toContain("$50.00");
    expect(html).toContain("Use credit on a payment");
    expect(html).not.toContain("Add a fundraiser");
  });
});

describe("a fundraiser", () => {
  it("is added with its name, date and total, audited", async () => {
    const r = await addFundraiserAction({ name: "  Car   wash ", heldOn: "2026-09-12", raised: "$4,200.00" });
    expect(r).toMatchObject({ ok: true });
    const [f] = await listFundraisers();
    expect(f).toMatchObject({ name: "Car wash", heldOn: "2026-09-12", raisedCents: 420_000, givenCents: 0 });
    expect(await audits("fundraising.fundraiser.%")).toMatchObject([{ action: "fundraising.fundraiser.added", permission: CREDIT, targetType: "fundraiser", targetId: f!.id, after: { name: "Car wash", heldOn: "2026-09-12", raisedCents: 420_000 } }]);
  });

  it("is refused with no name, a day that isn't one or is to come, or no amount, and with anything the page doesn't send", async () => {
    const good = { name: "Car wash", heldOn: "2026-09-12", raised: "10" };
    for (const [over, words] of [[{ name: " " }, "name"], [{ name: "x".repeat(61) }, "too long"], [{ heldOn: "2026-02-30" }, "calendar"], [{ heldOn: "2999-01-01" }, "future"], [{ raised: "0" }, "total"], [{ raised: "-5" }, "total"], [{ raised: "1000000.01" }, "total"]] as const) {
      expect(errorsOf(await addFundraiserAction({ ...good, ...over })), JSON.stringify(over)).toContain(words);
    }
    for (const bad of [null, "x", { ...good, name: 1 }, { ...good, raised: ["1"] }, { name: "Car wash" }]) expect(await addFundraiserAction(bad)).toMatchObject({ ok: false });
    expect(await listFundraisers()).toEqual([]);
  });

  it("can have its total changed, never to less than was given, which changes no share", async () => {
    const id = await wash();
    expect(await give(id)).toMatchObject({ ok: true });
    const page = (await loadFundraiser(id))!, fields = { name: "Car wash", heldOn: "2026-09-12" };
    expect(errorsOf(await changeFundraiserAction(id, page.stamp, { ...fields, raised: "399.99" }))).toContain("$400.00 of it was given");
    expect(await changeFundraiserAction(id, page.stamp, { ...fields, raised: "500" })).toMatchObject({ ok: true });
    expect(errorsOf(await changeFundraiserAction(id, page.stamp, { ...fields, raised: "600" }))).toMatch(CHANGED); // the page showed 400
    expect((await credits()).map((c) => c.cents)).toEqual([10_000, 10_000, 10_000, 10_000]);
    expect(await loadFundraiser(id)).toMatchObject({ raisedCents: 50_000, givenCents: 40_000 });
    expect(await audits("fundraising.fundraiser.changed")).toMatchObject([{ before: { raisedCents: 40_000 }, after: { raisedCents: 50_000 } }]);
  });
});

describe("Give shares", () => {
  it("counts every active student in the split, and writes a credit for each and one audit row for each family", async () => {
    const id = await wash(40_003);
    // Someone inactive isn't counted.
    await db.insert(student).values({ familyId: a.identity.familyId, name: "Gone Student", active: false });
    expect((await loadGivePage(id))!.splits.student).toMatchObject({ count: 4, families: 2, evenCents: 10_000 });
    expect(await give(id)).toEqual({ ok: true, message: "4 shares given, $400.00 in all." });
    expect((await credits()).map((c) => [c.cents, c.studentId !== null])).toEqual(Array.from({ length: 4 }, () => [10_000, true]));
    const rows = await audits("fundraising.credit.given");
    expect(rows.map((r) => r.targetId).sort()).toEqual([a, b].map((p) => String(p.identity.familyId)).sort());
    for (const r of rows) expect(r).toMatchObject({ targetType: "family", permission: CREDIT, after: { fundraiser: "Car wash", cents: 20_000, shareCents: 10_000 } });
    expect(await familyBalances()).toMatchObject([{ cents: 20_000 }, { cents: 20_000 }]);
    // The three cents over stay with the club.
    expect(await loadFundraiser(id)).toMatchObject({ raisedCents: 40_003, givenCents: 40_000, given: { kind: "student", shareCents: 10_000 } });
  });

  it("counts every active family for a share each", async () => {
    const id = await wash();
    expect((await loadGivePage(id))!.splits.family).toMatchObject({ count: 2, families: 2, evenCents: 20_000 });
    expect(await give(id, "family")).toMatchObject({ ok: true });
    expect((await credits()).map((c) => [c.cents, c.studentId])).toEqual([[20_000, null], [20_000, null]]);
  });

  it("may be lowered, and is refused above an even split, at nothing, or for something the page doesn't offer", async () => {
    const id = await wash(), { stamp } = (await loadGivePage(id))!.splits.student;
    expect(errorsOf(await giveSharesAction(id, "student", "100.01", stamp))).toContain("An even split is $100.00");
    for (const share of ["0", "", "-1", "abc"]) expect(errorsOf(await giveSharesAction(id, "student", share, stamp)), share).toContain("Enter the share");
    for (const args of [["x", "student", "1", stamp], [id, "everyone", "1", stamp], [id, "student", 1, stamp], [id, "student", "1", ""]] as [string, string, unknown, string][]) expect(await giveSharesAction(...args)).toMatchObject({ ok: false });
    expect(await credits()).toEqual([]);
    expect(await give(id, "student", "90")).toMatchObject({ ok: true });
    expect(await loadFundraiser(id)).toMatchObject({ givenCents: 36_000 });
  });

  it("gives one share when two people press at once", async () => {
    const id = await wash(), { stamp } = (await loadGivePage(id))!.splits.student;
    const both = await Promise.all([1, 2].map(() => giveSharesAction(id, "student", "100", stamp)));
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(errorsOf(both.find((r) => !r.ok)!)).toContain("already given");
    expect(await credits()).toHaveLength(4);
  });

  it("is refused when who it counts or the total changed since the page was opened", async () => {
    const id = await wash(), { stamp } = (await loadGivePage(id))!.splits.student;
    await joined(a, "New Student");
    expect(errorsOf(await giveSharesAction(id, "student", "50", stamp))).toMatch(CHANGED);
    const now = (await loadGivePage(id))!.splits.student.stamp;
    await db.update(fundraiser).set({ raisedCents: 30_000 }).where(eq(fundraiser.id, id));
    expect(errorsOf(await giveSharesAction(id, "student", "50", now))).toMatch(CHANGED);
    expect(await credits()).toEqual([]);
  });

  it("is refused outside payments by hand, in one plain sentence", async () => {
    const id = await wash(), { stamp } = (await loadGivePage(id))!.splits.student;
    await setPaymentsByHand(false, op());
    expect(errorsOf(await giveSharesAction(id, "student", "100", stamp))).toBe(NOT_BY_HAND);
    expect(await credits()).toEqual([]);
  });
});

describe("Give the same share", () => {
  it("is offered to someone who joined since, once, while a whole share is left", async () => {
    const id = await wash(50_000);
    expect(await give(id, "student", "100")).toMatchObject({ ok: true });
    const mia = await joined(a, "Mia New"), nel = await joined(b, "Nel New");
    let page = (await loadFundraiser(id))!;
    expect(page.without.map((w) => w.name).sort()).toEqual(["Mia New", "Nel New"]);
    const forMia = page.without.find((w) => w.id === String(mia))!, forNel = page.without.find((w) => w.id === String(nel))!;
    // Two presses at once, on the last share there is.
    const both = await Promise.all([giveSameShareAction(id, forMia.id, forMia.stamp), giveSameShareAction(id, forNel.id, forNel.stamp)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(errorsOf(both.find((r) => !r.ok)!)).toContain("which is less than a share");
    page = (await loadFundraiser(id))!;
    expect(page).toMatchObject({ raisedCents: 50_000, givenCents: 50_000 });
    expect(page.without).toHaveLength(1);
    // Not offered any more: the page says what is left.
    const html = await renderPage(FundraiserPage as Page, { params: { id } });
    expect(html).toContain("$0.00 is left with the club, which is less than a share.");
    expect(html).not.toContain("Give the same share");
  });

  it("gives a student already counted no second share after they move, and refuses one who has a share", async () => {
    const id = await wash(50_000);
    expect(await give(id, "student", "100")).toMatchObject({ ok: true });
    const [c] = await credits();
    const to = c!.familyId === a.identity.familyId ? b : a;
    await db.update(student).set({ familyId: to.identity.familyId }).where(eq(student.id, c!.studentId!));
    const page = (await loadFundraiser(id))!;
    expect(page.without).toEqual([]);
    expect(errorsOf(await giveSameShareAction(id, String(c!.studentId), page.stamp))).toMatch(CHANGED);
    expect(await credits()).toHaveLength(4);
  });
});

describe("Take back this credit", () => {
  const only = async (cents = 10_000) => { const id = await wash(); return { id, creditId: await seedCredit({ fundraiserId: id, familyId: a.identity.familyId, cents, by: admin.id }) }; };

  it("returns what hasn't been used, audited, and one taken back in full may be given again", async () => {
    const { id, creditId } = await only();
    const [shown] = (await loadFundraiser(id))!.credits;
    expect(shown).toMatchObject({ id: creditId, unusedCents: 10_000 });
    // Twice at once takes it back once.
    const both = await Promise.all([1, 2].map(() => takeBackAction(creditId, shown!.stamp)));
    expect(both.filter((r) => r.ok)).toEqual([{ ok: true, message: "$100.00 is back with the club." }]);
    expect(await familyBalances()).toEqual([]);
    expect(await audits("fundraising.credit.taken_back")).toMatchObject([{ targetType: "family", targetId: String(a.identity.familyId), permission: CREDIT, before: { takenBackCents: 0 }, after: { cents: 10_000, takenBackCents: 10_000 } }]);
    expect(await loadFundraiser(id)).toMatchObject({ given: null, givenCents: 0 });
    expect(await give(id, "family")).toMatchObject({ ok: true });
  });

  it("never takes what was used: the smaller of the credit and the family's balance, which stays at zero", async () => {
    const { id, creditId } = await only();
    const other = await seedFundraiser({ name: "Raffle", raisedCents: 5000, by: admin.id });
    const second = await seedCredit({ fundraiserId: other, familyId: a.identity.familyId, cents: 5000, by: admin.id });
    const season = await seedSeason({ name: "Fall 2026", steps: [{ name: "Fees", requirements: [{ title: "Band fee", kind: "payment", appliesTo: "family", owedCents: 12_000 }] }] });
    const stale = (await loadFundraiser(id))!.credits[0]!.stamp;
    await seedUse({ familyId: a.identity.familyId, requirementId: season.requirementIds["Band fee"]!, cents: 12_000, by: admin.id });
    expect(errorsOf(await takeBackAction(creditId, stale))).toMatch(CHANGED);
    const [shown] = (await loadFundraiser(id))!.credits;
    expect(shown).toMatchObject({ unusedCents: 3000 });
    expect(await takeBackAction(creditId, shown!.stamp)).toMatchObject({ ok: true });
    expect(await familyBalances()).toEqual([]);
    // Taken back in part, it still counts as given; and there is nothing left to take of the other.
    expect(await loadFundraiser(id)).toMatchObject({ givenCents: 7000, given: { kind: "family", shareCents: 10_000 } });
    const [last] = (await loadFundraiser(other))!.credits;
    expect(last).toMatchObject({ id: second, unusedCents: 0 });
    expect(errorsOf(await takeBackAction(second, last!.stamp))).toContain("nothing to take back");
    // The same sum is there to take again once a use is put back: the first page's press takes nothing more.
    await db.update(fundraisingUse).set({ state: "put_back", putBackAt: new Date(), putBackBy: admin.id }).where(eq(fundraisingUse.familyId, a.identity.familyId));
    await seedUse({ familyId: a.identity.familyId, requirementId: season.requirementIds["Band fee"]!, cents: 9000, by: admin.id });
    expect((await loadFundraiser(id))!.credits[0]).toMatchObject({ unusedCents: 3000 });
    expect(errorsOf(await takeBackAction(creditId, shown!.stamp))).toMatch(CHANGED);
  });

  it("returns an inactive family's balance, which is marked in Balances, and works with the setting Off and payments not tracked", async () => {
    const { id, creditId } = await only();
    await db.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId));
    expect(await familyBalances()).toMatchObject([{ active: false, cents: 10_000 }]);
    expect(await renderPage(FundraisingPage as Page)).toContain("Inactive");
    await fundraisingCreditSet("off");
    await setPaymentsByHand(false, op());
    expect(await takeBackAction(creditId, (await loadFundraiser(id))!.credits[0]!.stamp)).toMatchObject({ ok: true });
    expect(await familyBalances()).toEqual([]);
  });
});

describe("who may", () => {
  it("each action refuses someone without its permission, a parent and nobody, and changes nothing", async () => {
    const id = await wash(), creditId = await seedCredit({ fundraiserId: id, familyId: a.identity.familyId, cents: 5000, by: admin.id });
    const { stamp } = (await loadFundraiser(id))!;
    const presses: [string, () => Promise<unknown>][] = [
      ["add", () => addFundraiserAction({ name: "Bake sale", heldOn: "2026-09-12", raised: "50" })], ["change", () => changeFundraiserAction(id, stamp, { name: "X", heldOn: "2026-09-12", raised: "400" })],
      ["give", () => giveSharesAction(id, "student", "1", stamp)], ["same", () => giveSameShareAction(id, id, stamp)], ["take back", () => takeBackAction(creditId, stamp)],
      ["use", () => applyCreditAction(id, [id], stamp)], ["put back", () => putBackAction(id, stamp)], ["setting", () => saveFundraisingAction("off")],
    ];
    const others = await staffWith("Season.Progress.Read", "Season.Steps.ReadWrite", "Finance.Balance.Read", "Roster.Read");
    for (const [who, become] of [["other staff", () => asStaff(others)], ["a parent", () => asParent(a.identity)], ["nobody", signedOut]] as const) {
      become();
      for (const [name, press] of presses) await expect(press(), `${who}: ${name}`).rejects.toBeInstanceOf(AccessDenied);
    }
    expect(await audits("fundraising.%")).toEqual([]);
    expect(await creditSetting()).toBe("equal");
    expect(await credits()).toHaveLength(1);
  });

  it("a role given Finance.Credit.ReadWrite works with credit, and can't open or change the setting", async () => {
    asStaff(await staffWith(CREDIT));
    const id = await wash();
    expect(await give(id)).toMatchObject({ ok: true });
    for (const page of [FundraisingPage, UseCreditPage]) expect(await pageOutcome(page as Page)).toHaveProperty("html");
    expect(await pageOutcome(FundraisingSettingsPage as Page)).toEqual({ redirect: "/refused" });
    await expect(saveFundraisingAction("off")).rejects.toBeInstanceOf(AccessDenied);
  });
});

describe("the pages", () => {
  it("list fundraisers with what each raised, gave and left with the club, and lead to the next step", async () => {
    const id = await wash(40_003);
    expect(await renderPage(FundraiserPage as Page, { params: { id } })).toContain(`href="/staff/fundraising/${id}/give"`);
    const giving = await renderPage(GivePage as Page, { params: { id } });
    expect(giving).toContain("$400.03 raised, 4 students. $100.00 is an even split.");
    expect(giving).toContain("Give 4 shares");
    await give(id);
    // Its shares are given: the page to give them is gone, and the fundraiser's lists each with Take back.
    expect(await pageOutcome(GivePage as Page, { params: { id } })).toEqual({ redirect: `/staff/fundraising/${id}?was=given` });
    expect(await renderPage(FundraiserPage as Page, { params: { id }, searchParams: { was: "given" } })).toContain("4 shares given, $400.00 in all.");
    const html = await renderPage(FundraisingPage as Page);
    for (const words of ["Car wash", "$400.03", "$400.00", "$0.03", a.spec.family.name, "$200.00"]) expect(html).toContain(words);
    const one = await renderPage(FundraiserPage as Page, { params: { id } });
    expect(one.split("Take back this credit").length - 1).toBeGreaterThanOrEqual(4);
    for (const bad of ["nope", "00000000-0000-4000-8000-000000000000"]) expect(await pageOutcome(FundraiserPage as Page, { params: { id: bad } })).toEqual({ notFound: true });
  });

  it("never call it a donation, a gift, tax-deductible or the family's money", async () => {
    const id = await wash();
    await give(id);
    const all = [await renderPage(FundraisingPage as Page), await renderPage(FundraiserPage as Page, { params: { id } }), await renderPage(UseCreditPage as Page), await renderPage(FundraisingSettingsPage as Page)].join(" ");
    expect(all).not.toMatch(/donat|\bgift|deductible|famil(y|ies)(&#x27;|')s? (own )?money/i);
  });
});
