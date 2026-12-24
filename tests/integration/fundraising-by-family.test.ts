import { beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq, like } from "drizzle-orm";
import { asParent, asStaff, renderPage, signedOut, withoutIds, type Page } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, family, fundraiser, fundraisingCredit, fundraisingUse, role, roleAssignment, roleRule } from "@/lib/db/schema";
import { familyBalances, loadCreditsPage, loadFundraiser, loadGivePage } from "@/lib/fundraising/fundraisers";
import { myFundraisingCredit } from "@/lib/fundraising/my-credit";
import { TAX_TICK, TAX_WARNING } from "@/lib/fundraising/rules";
import { creditSetting, NOT_BY_HAND, NOT_TICKED, NOTHING_NEW, OTHER_WAY } from "@/lib/fundraising/setting";
import { AccessDenied } from "@/lib/guards";
import { setPaymentsByHand } from "@/lib/settings/payments";
import { changeFundraiserAction, giveCreditsAction, giveSameShareAction, giveSharesAction, takeBackAction } from "@/app/staff/(app)/fundraising/actions";
import FundraiserPage from "@/app/staff/(app)/fundraising/[id]/page";
import GivePage from "@/app/staff/(app)/fundraising/[id]/give/page";
import FundraisingPage from "@/app/staff/(app)/fundraising/page";
import FundraisingSettingsPage from "@/app/staff/(app)/settings/fundraising/page";
import { saveFundraisingAction } from "@/app/staff/(app)/settings/fundraising/actions";
import { RAIL_STATUS } from "@/app/staff/(app)/settings/statuses";
import Home from "@/app/(parent)/page";
import SeasonPage from "@/app/(parent)/season/page";
import { accountingOff, resetDb, seedStaff } from "../helpers/db";
import { fundraisingCreditSet, seedCredit, seedFundraiser, seedUse } from "../helpers/fundraising";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedSeason } from "../helpers/season";

/**
 * Fundraising credit, slice F2, By family (issue #445; the spec's sections 1 to 3; docs/agents/fundraising.md): it can't
 * be chosen without the tax line's tick, the credits typed never pass what was raised, all of a press's credits are given
 * or none, and a parent reads the same words as with equal shares.
 */
vi.setConfig({ testTimeout: 30_000 });

const CHANGED = /Something changed since you opened this page/;
let a: SeededParent, b: SeededParent, admin: Awaited<ReturnType<typeof seedStaff>>;
const audits = (action: string) => db.select().from(auditLog).where(like(auditLog.action, action)).orderBy(asc(auditLog.id));
const credits = () => db.select().from(fundraisingCredit).orderBy(asc(fundraisingCredit.cents));
const wash = (raisedCents = 40_000) => seedFundraiser({ name: "Car wash", raisedCents, by: admin.id });
const op = () => ({ actor: { door: "staff" as const, id: admin.id, label: admin.email }, ip: null });
const errorsOf = (r: { ok: boolean; errors?: string[] }) => { if (r.ok) throw new Error("it went through"); return r.errors!.join(" "); };
const fam = (p: SeededParent) => String(p.identity.familyId);
const to = (p: SeededParent, amount: string) => ({ familyId: fam(p), amount });
const stampNow = async (id: string) => (await loadCreditsPage(id))!.stamp;
/** Types these credits and gives them, as the page's press does. */
const give = async (id: string, ...typed: { familyId: string; amount: string }[]) => giveCreditsAction(id, typed, await stampNow(id));
const wayOf = async (id: string) => (await db.select({ way: fundraiser.way }).from(fundraiser).where(eq(fundraiser.id, id)))[0]!.way;
const page = (id: string, query?: Record<string, string>) => renderPage(FundraiserPage as Page, { params: { id }, searchParams: query });

beforeEach(async () => {
  await resetDb();
  signedOut();
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  admin = await seedStaff({ email: "admin@club.example", admin: true });
  await accountingOff();
  await fundraisingCreditSet("family");
  asStaff(admin);
});

describe("choosing By family", () => {
  it("is refused on the server without the tick, from Off and from Equal shares, changing and recording nothing", async () => {
    for (const from of ["off", "equal"] as const) {
      await fundraisingCreditSet(from);
      for (const asked of [undefined, false, "true", 1, null]) expect(errorsOf(await saveFundraisingAction("family", asked))).toBe(NOT_TICKED);
      expect(await creditSetting()).toBe(from);
    }
    expect(await audits("fundraising.setting.%")).toEqual([]);
  });

  it("is saved with the tick, whose line the audit row keeps with who and when, and asks again after every other choice", async () => {
    await fundraisingCreditSet("off");
    expect(await saveFundraisingAction("family", true)).toMatchObject({ ok: true });
    expect(await creditSetting()).toBe("family");
    const [row] = await audits("fundraising.setting.%");
    expect(row).toMatchObject({ actorId: admin.id, permission: "Settings.Fundraising.ReadWrite", before: { way: "off" }, after: { way: "family", ticked: TAX_TICK } });
    // Saved again with nothing changed, it asks for no tick and records nothing.
    expect(await saveFundraisingAction("family")).toMatchObject({ ok: true });
    expect(await audits("fundraising.setting.%")).toHaveLength(1);
    // Equal shares in between needs no tick, and the way back does, though it was ticked before.
    expect(await saveFundraisingAction("equal", true)).toMatchObject({ ok: true });
    expect((await audits("fundraising.setting.%"))[1]!.after).toEqual({ way: "equal" });
    expect(errorsOf(await saveFundraisingAction("family"))).toBe(NOT_TICKED);
  });

  it("is refused while payments aren't tracked by hand, ticked or not, and credit can still be turned off", async () => {
    await fundraisingCreditSet("equal");
    await setPaymentsByHand(false, op());
    expect(errorsOf(await saveFundraisingAction("family", true))).toBe(NOT_BY_HAND);
    await fundraisingCreditSet("family");
    expect(await saveFundraisingAction("off")).toMatchObject({ ok: true });
  });

  it("shows the warning while it is on, with no tick, and says By family in the Settings list", async () => {
    const html = await renderPage(FundraisingSettingsPage as Page);
    expect(html).toContain(TAX_WARNING);
    expect(html).not.toContain('type="checkbox"');
    expect(await RAIL_STATUS.fundraising([])).toEqual({ tone: "done", words: "By family" });
  });

  it("is an Admin's alone", async () => {
    await fundraisingCreditSet("equal");
    const s = await seedStaff({ email: "treasurer@club.example", name: "Tess" });
    const [r] = await db.insert(role).values({ key: "treasurer", name: "Treasurer" }).returning();
    await db.insert(roleRule).values({ roleId: r!.id, kind: "include" as const, pattern: "Finance.Credit.ReadWrite" });
    await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
    asStaff(s);
    await expect(saveFundraisingAction("family", true)).rejects.toBeInstanceOf(AccessDenied);
    expect(await creditSetting()).toBe("equal");
    // The same person may give credits once an Admin has chosen it.
    await fundraisingCreditSet("family");
    expect(await give(await wash(), to(a, "10"))).toMatchObject({ ok: true });
  });

  it("changes nothing already given", async () => {
    const id = await wash();
    expect(await give(id, to(a, "150"))).toMatchObject({ ok: true });
    const before = await credits();
    for (const [way, asked] of [["equal", false], ["family", true], ["off", false]] as const) {
      expect(await saveFundraisingAction(way, asked)).toMatchObject({ ok: true });
      expect(await credits()).toEqual(before);
      expect(await loadFundraiser(id)).toMatchObject({ given: { way: "family" }, givenCents: 15_000 });
    }
  });
});

describe("Give credits", () => {
  it("gives each family the amount typed for it, an empty box nothing, with an audit row for each and the way kept", async () => {
    const id = await wash();
    expect(await wayOf(id)).toBe("equal"); // as every fundraiser starts
    expect(await page(id)).toMatch(/href="\/staff\/fundraising\/[^"]+\/give"[^>]*>Give credits</);
    const html = await renderPage(GivePage as Page, { params: { id } });
    for (const words of ["Give credits from Car wash", "$400.00 raised.", a.spec.family.name, b.spec.family.name]) expect(html).toContain(words);
    expect(html.split('inputMode="decimal"').length - 1).toBe(2);
    expect(await give(id, to(a, "$250.50"), to(b, " "))).toEqual({ ok: true, message: "1 credit given, $250.50 in all." });
    expect(await credits()).toMatchObject([{ familyId: a.identity.familyId, studentId: null, cents: 25_050, givenBy: admin.id }]);
    expect(await wayOf(id)).toBe("family");
    expect(await audits("fundraising.credit.given")).toMatchObject([{ targetType: "family", targetId: fam(a), permission: "Finance.Credit.ReadWrite", after: { fundraiser: "Car wash", way: "family", cents: 25_050 } }]);
    // Someone left out can be given one later, while money is left; whoever has one isn't listed again.
    expect((await loadCreditsPage(id))!.families.map((f) => f.id)).toEqual([fam(b)]);
    expect(await renderPage(GivePage as Page, { params: { id } })).toContain("$400.00 raised, $250.50 already given.");
    expect(await give(id, to(b, "149.50"))).toMatchObject({ ok: true });
    expect(await audits("fundraising.credit.given")).toHaveLength(2);
    // With everyone given one, the page says so, and never answers a refused press with a success.
    expect(await renderPage(GivePage as Page, { params: { id } })).toContain("Every family has a credit from this fundraiser.");
    expect(await page(id, { was: "given" })).toContain("Credits given: $400.00 to 2 families so far.");
  });

  it("never passes what was raised, with what was given before counted, and gives none of a press that would", async () => {
    const id = await wash();
    expect(errorsOf(await give(id, to(a, "200"), to(b, "200.01")))).toBe("These credits come to $400.01, and only $400.00 of Car wash is left to give.");
    expect(await credits()).toEqual([]);
    expect(await audits("fundraising.%")).toEqual([]);
    expect(await give(id, to(a, "300"))).toMatchObject({ ok: true });
    expect(errorsOf(await give(id, to(b, "100.01")))).toContain("only $100.00 of Car wash is left");
    expect(await give(id, to(b, "100"))).toMatchObject({ ok: true });
  });

  it("says which amount is wrong, and refuses nothing typed, a repeated, unknown or inactive family, and anything the page doesn't send", async () => {
    const id = await wash(), stamp = await stampNow(id);
    for (const bad of ["-1", "1.005", "abc", "1,2"]) {
      const said = errorsOf(await giveCreditsAction(id, [to(a, "10"), to(b, bad)], stamp));
      expect(said, bad).toContain(`Enter ${b.spec.family.name}'s credit`);
      expect(said, bad).not.toContain(a.spec.family.name);
    }
    for (const none of [[], [to(a, "")], [to(a, "0"), to(b, "0.00")]]) expect(errorsOf(await giveCreditsAction(id, none, stamp))).toContain("at least one family");
    expect(errorsOf(await giveCreditsAction(id, [to(a, "1"), to(a, "2")], stamp))).toMatch(CHANGED);
    expect(errorsOf(await giveCreditsAction(id, [to(a, "1"), { familyId: "00000000-0000-4000-8000-000000000000", amount: "2" }], stamp))).toMatch(CHANGED);
    for (const args of [["x", [to(a, "1")], stamp], [id, "x", stamp], [id, [null], stamp], [id, [{ familyId: "x", amount: "1" }], stamp], [id, [{ familyId: fam(a), amount: 1 }], stamp], [id, [to(a, "1".repeat(21))], stamp], [id, [to(a, "1")], ""]] as [string, unknown, string][]) expect(await giveCreditsAction(...args)).toMatchObject({ ok: false });
    await db.update(family).set({ active: false }).where(eq(family.id, b.identity.familyId));
    expect((await loadCreditsPage(id))!.families.map((f) => f.id)).toEqual([fam(a)]);
    expect(errorsOf(await give(id, to(a, "1"), to(b, "1")))).toMatch(CHANGED);
    expect(await credits()).toEqual([]);
  });

  it("gives each family one credit when two people press at once, and never more than was raised between them", async () => {
    const id = await wash(), stamp = await stampNow(id);
    const same = await Promise.all([1, 2].map(() => giveCreditsAction(id, [to(a, "100"), to(b, "100")], stamp)));
    expect(same.filter((r) => r.ok)).toHaveLength(1);
    expect(errorsOf(same.find((r) => !r.ok)!)).toMatch(CHANGED);
    expect(await credits()).toHaveLength(2);
    // Different families, each alone within what was raised, together above it.
    const other = await seedFundraiser({ name: "Raffle", raisedCents: 10_000, by: admin.id }), at = await stampNow(other);
    const both = await Promise.all([giveCreditsAction(other, [to(a, "80")], at), giveCreditsAction(other, [to(b, "80")], at)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await loadFundraiser(other)).toMatchObject({ givenCents: 8000 });
  });

  it("is refused when the total, the families or the credits given changed since the page was opened", async () => {
    const id = await wash();
    let stamp = await stampNow(id);
    await db.update(fundraiser).set({ raisedCents: 50_000 }).where(eq(fundraiser.id, id));
    expect(errorsOf(await giveCreditsAction(id, [to(a, "1")], stamp))).toMatch(CHANGED);
    stamp = await stampNow(id);
    await db.insert(family).values({ name: "Newcomer Family", active: true });
    expect(errorsOf(await giveCreditsAction(id, [to(a, "1")], stamp))).toMatch(CHANGED);
    stamp = await stampNow(id);
    await seedCredit({ fundraiserId: id, familyId: b.identity.familyId, cents: 100, by: admin.id });
    await db.update(fundraiser).set({ way: "family" }).where(eq(fundraiser.id, id));
    expect(errorsOf(await giveCreditsAction(id, [to(a, "1")], stamp))).toMatch(CHANGED);
    expect(await credits()).toHaveLength(1);
  });

  it("is refused with the setting Off or Equal shares, while payments aren't tracked by hand, and without the permission", async () => {
    const id = await wash(), stamp = await stampNow(id), press = () => giveCreditsAction(id, [to(a, "1")], stamp);
    await fundraisingCreditSet("off");
    expect(errorsOf(await press())).toBe(NOTHING_NEW);
    await fundraisingCreditSet("equal");
    expect(errorsOf(await press())).toBe(OTHER_WAY);
    await fundraisingCreditSet("family");
    await setPaymentsByHand(false, op());
    expect(errorsOf(await press())).toBe(NOT_BY_HAND);
    await setPaymentsByHand(true, op());
    // Only a page whose figures are old is drawn again; any other refusal leaves what was typed where it is.
    expect(await giveCreditsAction(id, [to(a, "1")], "old")).toMatchObject({ ok: false, redraw: true });
    await fundraisingCreditSet("equal");
    expect(await press()).toMatchObject({ ok: false, redraw: false });
    await fundraisingCreditSet("family");
    const other = await seedStaff({ email: "other@club.example", name: "Ola" });
    for (const become of [() => asStaff(other), () => asParent(a.identity), signedOut]) { become(); await expect(press()).rejects.toBeInstanceOf(AccessDenied); }
    expect(await credits()).toEqual([]);
  });

  it("tells two families of one name apart by their students, and no other", async () => {
    const id = await wash();
    expect((await loadCreditsPage(id))!.families.map((f) => f.students)).toEqual(["", ""]);
    await db.update(family).set({ name: a.spec.family.name }).where(eq(family.id, b.identity.familyId));
    const students = (await loadCreditsPage(id))!.families.map((f) => f.students);
    expect(students.every((s) => s !== "")).toBe(true);
    expect(new Set(students).size).toBe(2);
  });
});

describe("the two ways, on one fundraiser", () => {
  it("shares can't be given from one given by family, nor credits from one given as shares", async () => {
    const byFamily = await wash(), equal = await seedFundraiser({ name: "Raffle", raisedCents: 10_000, by: admin.id });
    const stale = (await loadGivePage(byFamily))!.splits.student.stamp, staleCredits = await stampNow(equal);
    expect(errorsOf(await giveSharesAction(byFamily, "student", "1", stale))).toBe(OTHER_WAY);
    expect(await give(byFamily, to(a, "10"))).toMatchObject({ ok: true });
    await fundraisingCreditSet("equal");
    expect(errorsOf(await giveSharesAction(byFamily, "student", "1", stale))).toBe("Credits from Car wash were already given. Reload the page.");
    expect(errorsOf(await giveSameShareAction(byFamily, fam(b), stale))).toMatch(CHANGED);
    // It says nothing of giving more of it: credit by family is given only while the setting is By family.
    expect(await page(byFamily)).not.toMatch(/Give credits|Give shares|Give the same share|give it again/);
    const split = (await loadGivePage(equal))!.splits.family;
    expect(await giveSharesAction(equal, "family", "40", split.stamp)).toMatchObject({ ok: true });
    await fundraisingCreditSet("family");
    expect(errorsOf(await giveCreditsAction(equal, [to(a, "1")], staleCredits))).toBe("Shares of Raffle were already given. Reload the page.");
    expect(await loadCreditsPage(equal)).toBeNull();
    // The same share is the same for everyone, so it goes on in either setting.
    await db.insert(family).values({ name: "Newcomer Family", active: true });
    await db.update(fundraiser).set({ raisedCents: 20_000 }).where(eq(fundraiser.id, equal));
    const [one] = (await loadFundraiser(equal))!.without;
    expect(await page(equal)).toContain("Give the same share");
    expect(await giveSameShareAction(equal, one!.id, one!.stamp)).toMatchObject({ ok: true });
  });

  it("follows the setting again once all its credit is taken back", async () => {
    const id = await wash();
    expect(await give(id, to(a, "10"))).toMatchObject({ ok: true });
    const [c] = (await loadFundraiser(id))!.credits;
    expect(await takeBackAction(c!.id, c!.stamp)).toMatchObject({ ok: true });
    await fundraisingCreditSet("equal");
    expect(await page(id)).toContain("Give shares");
    expect(await giveSharesAction(id, "family", "200", (await loadGivePage(id))!.splits.family.stamp)).toMatchObject({ ok: true });
    expect(await wayOf(id)).toBe("equal");
    expect(await loadFundraiser(id)).toMatchObject({ given: { way: "equal", kind: "family", shareCents: 20_000 } });
  });
});

describe("one given by family", () => {
  it("shows each family's own credit with Take back, never says share, and keeps its total above what was given", async () => {
    const id = await wash();
    await give(id, to(a, "250"), to(b, "50"));
    const html = await page(id);
    for (const words of ["$250.00", "$50.00", "Take back this credit", "To change a credit, put back any of it that was used, take it back, then give it again."]) expect(html).toContain(words);
    expect(html.replace(/<[^>]+>/g, " ")).not.toMatch(/\bshares?\b/i);
    const { stamp } = (await loadFundraiser(id))!, fields = { name: "Car wash", heldOn: "2026-09-12" };
    expect(errorsOf(await changeFundraiserAction(id, stamp, { ...fields, raised: "299.99" }))).toContain("$300.00 of it was given");
    expect(await changeFundraiserAction(id, stamp, { ...fields, raised: "300" })).toMatchObject({ ok: true });
    for (const each of [await renderPage(FundraisingPage as Page), html]) expect(each).not.toMatch(/donat|\bgift|deductible|famil(y|ies)(&#x27;|')s? (own )?money/i);
  });

  it("gives a family a second credit only once the first is taken back in full", async () => {
    const id = await wash(), s = await seedSeason({ name: "Fall 2026", steps: [{ name: "Fees", requirements: [{ title: "Band fee", kind: "payment", appliesTo: "family", owedCents: 12_000 }] }] });
    await give(id, to(a, "100"));
    const use = await seedUse({ familyId: a.identity.familyId, requirementId: s.requirementIds["Band fee"]!, cents: 4000, by: admin.id });
    const take = async () => { const c = (await loadFundraiser(id))!.credits[0]!; return takeBackAction(c.id, c.stamp); };
    expect(await take()).toMatchObject({ ok: true });
    // Taken back in part, it still counts as given.
    expect((await loadCreditsPage(id))!.families.map((f) => f.id)).toEqual([fam(b)]);
    expect(errorsOf(await give(id, to(a, "120")))).toMatch(CHANGED);
    await db.update(fundraisingUse).set({ state: "put_back", putBackAt: new Date(), putBackBy: admin.id }).where(eq(fundraisingUse.id, use));
    expect(await take()).toMatchObject({ ok: true });
    expect(await give(id, to(a, "120"))).toMatchObject({ ok: true });
    expect(await familyBalances()).toMatchObject([{ cents: 12_000 }]);
  });
});

describe("what a parent reads", () => {
  it("is the same in both settings for the same balance, and never another family's, the fundraiser's or the club's", async () => {
    const s = await seedSeason({ name: "Fall 2026", steps: [{ name: "Fees", requirements: [{ title: "Band fee", kind: "payment", appliesTo: "family", owedCents: 12_000 }] }] });
    const read = async () => {
      await seedUse({ familyId: a.identity.familyId, requirementId: s.requirementIds["Band fee"]!, cents: 3000, by: admin.id });
      asParent(a.identity);
      const html = [await renderPage(Home as Page), await renderPage(SeasonPage as Page)].map(withoutIds).join(" ");
      asStaff(admin);
      return html;
    };
    const one = await wash();
    expect(await give(one, to(a, "123.45"), to(b, "67.89"))).toMatchObject({ ok: true });
    expect([await myFundraisingCredit(a.identity.familyId), await myFundraisingCredit(b.identity.familyId)]).toEqual([12_345, 6789]);
    const byFamily = await read();
    expect(byFamily).toContain("Your family has $93.45 of fundraising credit. The club puts it toward your dues.");
    expect(byFamily).toContain("Fundraising credit: $30.00 off.");
    for (const never of ["$67.89", "$123.45", "Car wash", "$400.00", "raised"]) expect(byFamily).not.toContain(never);

    await db.delete(fundraisingUse);
    await db.delete(fundraisingCredit);
    await fundraisingCreditSet("equal");
    const two = await wash();
    expect(await giveSharesAction(two, "family", "123.45", (await loadGivePage(two))!.splits.family.stamp)).toMatchObject({ ok: true });
    expect(await read()).toBe(byFamily);
  });
});
