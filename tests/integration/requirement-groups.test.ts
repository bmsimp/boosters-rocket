import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

type Msg = { to: string; subject: string; text: string; html: string };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[] }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => { mail.outbox.push(m); } }));
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, buyout, clubGroup, family, requirement, requirementCover, requirementCoverGroup, requirementProgress, role, roleAssignment, roleRule, season, seasonStep, signatureRequest, student, type RequirementKind } from "@/lib/db/schema";
import { loadCovers, loadFacts, toRequirement } from "@/lib/seasons/recorded";
import { everyCover } from "@/lib/seasons/everyone";
import { isCovered, type SubjectsAsked } from "@/lib/seasons/progress";
import { candidatesFor, coveredBy, loadSeasonFamilies } from "@/lib/seasons/subjects";
import { currentRosterTag } from "@/lib/seasons/roster-lock";
import { createSeason, getRequirementSetup, getSeasonSetup, setCoverage } from "@/lib/seasons/setup";
import { loadProgressOverview, loadRequirementProgress } from "@/lib/seasons/staff-progress";
import { sendDueReminders } from "@/lib/seasons/due-reminders";
import { loadMySeason } from "@/lib/seasons/my-season";
import { pairKey } from "@/lib/seasons/kinds";
import { turnOffAccounting } from "@/lib/settings/turn-off";
import { loadMatrix } from "@/lib/signed-forms/matrix";
import { remindNow } from "@/lib/signed-forms/reminders";
import { allocateFamilies, confirmedAmounts } from "@/lib/volunteer/credit";
import { loadShiftForMe } from "@/lib/volunteer/my-volunteer";
import { sendVolunteerReminders } from "@/lib/volunteer/reminders";
import { addOutsideCredit, familyCreditDetail } from "@/lib/volunteer/staff-credit";
import { getParentSettings, putParentSettings } from "@/lib/parents/settings";
import { BUYOUT_COPY } from "@/plugins/quickbooks/buyouts/writes";
import { ROSTER_LOCK } from "@/plugins/quickbooks/books/shape";
import { confirmBuyoutAction, switchBackAction } from "@/app/(parent)/volunteer/pay-instead/actions";
import { groupChoices } from "@/lib/groups/groups";
import { loadMyBuyouts } from "@/plugins/quickbooks/buyouts/my-buyouts";
import { makeGroupInactiveAction } from "@/app/staff/(app)/groups/actions";
import { setCoverageAction } from "@/app/staff/(app)/seasons/actions";
import RequirementPage from "@/app/staff/(app)/seasons/[id]/requirements/[requirementId]/page";
import PayInsteadPage from "@/app/(parent)/volunteer/pay-instead/[requirementId]/[choice]/page";
import SeasonSetupPage from "@/app/staff/(app)/seasons/[id]/page";
import { resetDb, seedStaff, seedWorkingMail } from "../helpers/db";
import { FAMILY_A, FAMILY_B, MONEY_REALM, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { lending } from "../helpers/lent";
import { seedClubGroup } from "../helpers/calendar";
import { askGroups, join, leave } from "../helpers/groups";
import { recordOfCustomer, subjectColumns } from "../helpers/app-records";
import { connectForms, formSetting, seedRequest } from "../helpers/forms";
import { buyoutFamily, seedBuyout, seedBuyoutRequirement } from "../helpers/buyouts";
import { seedEvent, seedOutsideCredit } from "../helpers/volunteer";
import { RIVERA } from "../helpers/money";
import { TRIP_DEPOSIT_ITEM } from "../helpers/season";
import { seedConnected, startQboStub, type QboStub } from "../helpers/qbo-stub";

/**
 * Requirements asked of groups of students (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md, slice G1):
 * the one rule (src/lib/groups/rule.ts), every caller of loadCovers() and everyCover(), what leaving a group keeps, and
 * that a requirement saved before groups asks exactly the people it did.
 */
vi.setConfig({ testTimeout: 60_000 });
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const [AURELIO, AZALEA] = FAMILY_A.students as [typeof FAMILY_A.students[0], typeof FAMILY_A.students[0]];
const [BARNABY, BRISEIS] = FAMILY_B.students as [typeof FAMILY_B.students[0], typeof FAMILY_B.students[0]];
const S = (qboId: string) => recordOfCustomer(qboId, "student"), F = (qboId: string) => recordOfCustomer(qboId, "family");
let a: SeededParent, b: SeededParent, admin: Awaited<ReturnType<typeof seedStaff>>, brass: string, stepId: string, seasonId: string;
const op = () => ({ actor: { door: "staff" as const, id: admin.id, label: admin.email }, ip: null, permission: "Season.Steps.ReadWrite" as const });
const rowOf = async (id: string) => (await db.select().from(requirement).where(eq(requirement.id, id)))[0]!;
/** A requirement of the current season asked of Brass (Aurelio, of family A), or of the groups given. */
async function ask(kind: RequirementKind, o: Partial<typeof requirement.$inferInsert> = {}, groups: string[] = [brass]): Promise<string> {
  const [r] = await db.insert(requirement).values({ stepId, kind, title: `Brass ${kind}`, required: true, appliesTo: "student", position: 70, ...o }).returning();
  await askGroups(r!.id, groups);
  return r!.id;
}
const audits = async (action: string) => (await db.select().from(auditLog).orderBy(auditLog.id)).filter((r) => r.action === action);

beforeEach(async () => {
  await resetDb(); stub.reset(); mail.outbox.length = 0;
  ({ a, b } = await seedTwoFamilies());
  await lending(false); // its loans, dated from the real today, could fall on the reminders' fixed days
  admin = await seedStaff({ email: "admin@club.org", admin: true });
  brass = await seedClubGroup("Brass", [AURELIO.qboId]);
  const [s] = await db.select().from(season).where(eq(season.isCurrent, true));
  seasonId = s!.id;
  stepId = (await db.select().from(seasonStep).where(eq(seasonStep.seasonId, seasonId)))[0]!.id;
});

describe("who a requirement asked of groups asks", () => {
  const idsAsked = async (id: string) => [...(await everyCover([await rowOf(id)])).get(id)!].map(String).sort();
  const sorted = async (...of: Promise<unknown>[]) => (await Promise.all(of)).map(String).sort();

  it("asks each active student in one of its groups, once, and each active family with one, once", async () => {
    const woodwinds = await seedClubGroup("Woodwinds", [AURELIO.qboId, AZALEA.qboId, BARNABY.qboId]);
    const each = await ask("checklist", {}, [brass, woodwinds]), family = await ask("checklist", { appliesTo: "family" }, [brass, woodwinds]);
    expect(await idsAsked(each)).toEqual(await sorted(S(AURELIO.qboId), S(AZALEA.qboId), S(BARNABY.qboId)));
    expect(await idsAsked(family)).toEqual(await sorted(F(FAMILY_A.family.qboId), F(FAMILY_B.family.qboId)));
  });

  it("follows the group as students join and leave, and leaves out an inactive student and an inactive family", async () => {
    const each = await ask("checklist"), perFamily = await ask("checklist", { appliesTo: "family" });
    await join(brass, BARNABY.qboId);
    expect(await idsAsked(each)).toEqual(await sorted(S(AURELIO.qboId), S(BARNABY.qboId)));
    await leave(brass, AURELIO.qboId);
    expect(await idsAsked(each)).toEqual(await sorted(S(BARNABY.qboId)));
    await db.update(student).set({ active: false }).where(eq(student.id, await S(BARNABY.qboId)));
    expect([await idsAsked(each), await idsAsked(perFamily)]).toEqual([[], []]);
    await db.update(student).set({ active: true }).where(eq(student.id, await S(BARNABY.qboId)));
    await db.update(family).set({ active: false }).where(eq(family.id, await F(FAMILY_B.family.qboId)));
    expect([await idsAsked(each), await idsAsked(perFamily)]).toEqual([[], []]);
  });

  it("keeps asking an inactive group's students", async () => {
    const each = await ask("checklist");
    asStaff(admin);
    expect((await makeGroupInactiveAction(brass)).ok).toBe(true);
    expect(await idsAsked(each)).toEqual(await sorted(S(AURELIO.qboId)));
  });

  it("tells a family only of its own, and says nothing of another's even when asked beside it", async () => {
    await join(brass, BARNABY.qboId);
    const rows = [await rowOf(await ask("checklist")), await rowOf(await ask("checklist", { appliesTo: "family" }))];
    const own: SubjectsAsked = { families: [await F(FAMILY_B.family.qboId)], students: [await S(BARNABY.qboId), await S(BRISEIS.qboId)] };
    const covers = await loadCovers(rows, own);
    expect([...covers.values()].flat().map(String).sort()).toEqual(await sorted(S(BARNABY.qboId), F(FAMILY_B.family.qboId)));
    // Asked about nobody, there is still an entry for each requirement, holding nobody.
    expect([...(await loadCovers(rows, { families: [], students: [] })).values()]).toEqual([[], []]);
  });

  it("refuses a requirement whose groups or list were never loaded, rather than asking nobody", async () => {
    const one = await rowOf(await ask("checklist")), covers = await everyCover([await rowOf(await ask("checklist"))]);
    expect(() => toRequirement(one, covers)).toThrow(/never loaded/);
  });
});

describe("requirements saved before groups", () => {
  it("ask exactly the same people as before, for everyone and for a hand-picked list, with groups beside them", async () => {
    // Every requirement seedTwoFamilies() saves, of everyone and of a list, less the groups' own.
    const rows = (await db.select().from(requirement)).filter((r) => r.covers !== "groups");
    expect(new Set(rows.map((r) => r.covers))).toEqual(new Set(["everyone", "chosen"]));
    await seedClubGroup("Everybody", [AURELIO, AZALEA, BARNABY, BRISEIS].map((x) => x.qboId));
    // The rule as it stood before this slice, written out here on its own: everyone, or whoever the list names.
    const lists = await db.select().from(requirementCover);
    const before = (r: (typeof rows)[number], id: string) => r.covers === "everyone" || lists.some((c) => c.requirementId === r.id && String(c.familyId ?? c.studentId) === id);
    const families = await loadSeasonFamilies(), staff = await everyCover(rows);
    let asked = 0, left = 0;
    for (const r of rows) {
      const expected = candidatesFor(r.appliesTo, families).map((c) => String(c.id)).filter((id) => before(r, id));
      expect(coveredBy(toRequirement(r, staff), families).map((s) => String(s.id)), r.title).toEqual(expected);
      for (const f of families) {
        const mine = toRequirement(r, await loadCovers([r], { families: [f.id], students: f.students.map((s) => s.id) }));
        for (const id of r.appliesTo === "family" ? [f.id] : f.students.map((s) => s.id)) {
          expect(isCovered(mine, id), `${r.title}: ${String(id)}`).toBe(before(r, String(id)));
          if (before(r, String(id))) asked++; else left++;
        }
      }
    }
    expect(Math.min(asked, left)).toBeGreaterThan(0);
  });
});

describe("every caller asks a group's students and nobody else", () => {
  const titles = async (p: SeededParent) => { const s = (await loadMySeason(p.identity))!; return JSON.stringify(s); };

  it("a parent's season (loadFamilyStanding)", async () => {
    await ask("checklist", { title: "Mouthpiece bought" });
    expect(await titles(a)).toContain("Mouthpiece bought");
    expect(await titles(b)).not.toContain("Mouthpiece bought");
  });

  it("the set-up pages (getSeasonSetup, getRequirementSetup) and who has done it", async () => {
    const id = await ask("checklist"), only = [String(await S(AURELIO.qboId))];
    const inSeason = (await getSeasonSetup(seasonId))!.steps.flatMap((s) => s.requirements).find((r) => r.id === id)!;
    expect([inSeason.covers, inSeason.coveredIds.map(String)]).toEqual(["groups", only]);
    expect((await getRequirementSetup(id))!.requirement.coveredIds.map(String)).toEqual(only);
    const progress = JSON.stringify(await loadRequirementProgress(id, "none"));
    expect(progress).toContain(AURELIO.name);
    for (const other of [AZALEA, BARNABY, BRISEIS]) expect(progress).not.toContain(other.name);
  });

  it("the progress overview", async () => {
    const id = await ask("checklist");
    const line = (await loadProgressOverview(seasonId))!.steps.flatMap((s) => s.requirements).find((r) => r.id === id)!;
    expect(line.counts).toEqual({ asked: 1, done: 0, waived: 0, todo: 1 });
  });

  it("the reminders before a due date", async () => {
    await seedWorkingMail();
    const s = await getParentSettings();
    await db.transaction((tx) => putParentSettings(tx, { ...s, welcome: true }));
    await ask("checklist", { title: "Valve oil bought", dueOn: "2027-03-13" });
    await sendDueReminders(new Date("2027-03-10T09:30:00Z"));
    expect(mail.outbox.filter((m) => m.text.includes("Valve oil bought") || m.subject.includes("Valve oil bought")).map((m) => m.to)).toEqual([FAMILY_A.parent.email]);
  });

  it("the nudges before a volunteer requirement is due", async () => {
    await seedWorkingMail();
    const s = await getParentSettings();
    await db.transaction((tx) => putParentSettings(tx, { ...s, welcome: true }));
    await ask("volunteer", { title: "Brass breakfast shifts", amount: 2, amountUnit: "shifts", dueOn: "2027-03-24" });
    await sendVolunteerReminders(new Date("2027-03-10T09:30:00Z"));
    expect(mail.outbox.filter((m) => m.text.includes("Brass breakfast shifts")).map((m) => m.to)).toEqual([FAMILY_A.parent.email]);
  });

  it("the signed forms matrix, and its reminders", async () => {
    await seedWorkingMail();
    await connectForms({ origin: "http://127.0.0.1:9", token: "not-asked" });
    const s = await getParentSettings();
    await db.transaction((tx) => putParentSettings(tx, { ...s, welcome: true }));
    const id = await ask("form", { title: "Brass travel form", form: formSetting({ id: "envelope_brass" }) });
    const m = (await loadMatrix({ formId: id, state: null, search: "" }))!;
    const at = m.forms.findIndex((f) => f.id === id);
    const askedRows = m.families.flatMap((f) => f.rows).filter((r) => r.cells[at] && r.cells[at]!.state !== "not_asked");
    expect(askedRows.map((r) => r.name)).toEqual([AURELIO.name]);
    expect(await remindNow({ kind: "form", requirementId: id }, op())).toMatchObject({ ok: true });
    expect(mail.outbox.map((x) => x.to)).toEqual([FAMILY_A.parent.email]);
  });

  it("volunteer credit: how it is spent, what a shift counts toward, and what staff credit", async () => {
    const id = await ask("volunteer", { title: "Brass shifts", amount: 2, amountUnit: "shifts" });
    const { shifts: [shift] } = await seedEvent({ inDays: 10, shifts: [{ requirementIds: [id] }] });
    // Spent only on the student asked (credit.ts, allocateFamilies).
    await seedOutsideCredit({ familyQboId: FAMILY_A.family.qboId, studentQboId: AURELIO.qboId, requirementId: id, shifts: 1 });
    await seedOutsideCredit({ familyQboId: FAMILY_B.family.qboId, studentQboId: BARNABY.qboId, requirementId: id, shifts: 1 });
    const spent = await confirmedAmounts([toRequirement(await rowOf(id), await everyCover([await rowOf(id)]))], null, pairKey);
    expect([...spent]).toEqual([[pairKey(id, await S(AURELIO.qboId)), 1]]);
    const slots = [...(await allocateFamilies(null, [id])).values()].flatMap((f) => f.slots).filter((x) => x.requirement.id === id);
    expect(slots.map((x) => String(x.subjectId))).toEqual([String(await S(AURELIO.qboId))]);
    // What the shift counts toward for each person who could take it (my-volunteer.ts).
    const counts = async (p: SeededParent) => (await loadShiftForMe({ ...p.identity }, shift!.id))!.choices.filter((c) => c.countsToward.some((t) => t.title === "Brass shifts")).map((c) => c.label);
    expect([await counts(a), await counts(b)]).toEqual([[AURELIO.name], []]);
    // Staff: the family's credit page, and credit added toward it (staff-credit.ts).
    const tag = await currentRosterTag(), staffOp = { ...op(), permission: "Volunteer.Credit.ReadWrite" as const };
    const on = async (qboId: string) => (await familyCreditDetail(await F(qboId), tag, staffOp))!.requirements.filter((r) => r.id === id).flatMap((r) => r.subjects.map((x) => x.who));
    expect([await on(FAMILY_A.family.qboId), await on(FAMILY_B.family.qboId)]).toEqual([[AURELIO.name], []]);
    const credit = async (family: string, who: string) => addOutsideCredit({ familyId: String(await F(family)), requirementId: id, who: String(await S(who)), amount: "1", note: "Helped load the truck" }, tag, staffOp);
    expect(await credit(FAMILY_A.family.qboId, AURELIO.qboId)).toMatchObject({ ok: true });
    expect(await credit(FAMILY_B.family.qboId, BARNABY.qboId)).toEqual({ ok: false, errors: [`Brass shifts isn't asked of ${BARNABY.name}, so credit can't count toward it.`] });
  });

  it("the buy-outs offered", async () => {
    await seedConnected(stub, { realmId: MONEY_REALM });
    const id = await seedBuyoutRequirement({ title: "Brass stand shifts", appliesTo: "family" });
    await askGroups(id, [brass]);
    const offered = async (p: SeededParent) => (await loadMyBuyouts(p.identity)).filter((x) => x.requirementId === id).map((x) => x.may);
    expect([await offered(a), await offered(b)]).toEqual([["choose"], []]);
  });

  it("turning the books off marks paid only who is asked", async () => {
    await seedConnected(stub, { realmId: MONEY_REALM });
    // A has paid the trip deposit's item; the same item asked of a group only B's student is in marks nobody.
    const theirs = await seedClubGroup("Tubas", [BARNABY.qboId]);
    const ofA = await ask("payment", { title: "Brass deposit", appliesTo: "family", itemQboId: TRIP_DEPOSIT_ITEM });
    const ofB = await ask("payment", { title: "Tuba deposit", appliesTo: "family", itemQboId: TRIP_DEPOSIT_ITEM }, [theirs]);
    expect((await turnOffAccounting("quickbooks", { payments: "byHand", acknowledged: false, drawnFor: "own_app" }, { actor: op().actor, ip: null })).ok).toBe(true);
    const marks = await db.select().from(requirementProgress).where(inArray(requirementProgress.requirementId, [ofA, ofB]));
    expect(marks.map((m) => [m.requirementId, String(m.familyId)])).toEqual([[ofA, String(await F(FAMILY_A.family.qboId))]]);
  });
});

describe("leaving a group and coming back", () => {
  it("undoes no tick, waiver, payment mark, signed form or form out for signing, and each counts again", async () => {
    const tick = await ask("checklist", { title: "Mouthpiece bought" }), waived = await ask("checklist", { title: "Mute bought" });
    const paid = await ask("payment", { title: "Brass fee", owedCents: 2500 }), signed = await ask("form", { title: "Signed form", form: formSetting({ id: "envelope_one" }) });
    const out = await ask("form", { title: "Form out", form: formSetting({ id: "envelope_two" }) });
    const who = await subjectColumns(AURELIO.qboId, "student");
    await db.insert(requirementProgress).values([
      { requirementId: tick, ...who, metAt: new Date() }, { requirementId: waived, ...who, waivedAt: new Date(), waivedReason: "Lent one by the club" },
      { requirementId: paid, ...who, metAt: new Date(), paidCents: 2500, paidOn: "2026-10-01" }]);
    await seedRequest({ requirementId: signed, familyQboId: FAMILY_A.family.qboId, subjectQboId: AURELIO.qboId, state: "complete", evidenceOwed: false });
    await seedRequest({ requirementId: out, familyQboId: FAMILY_A.family.qboId, subjectQboId: AURELIO.qboId, state: "waiting" });
    const ids = [tick, waived, paid, signed, out];
    const kept = async () => JSON.stringify([await db.select().from(requirementProgress).where(inArray(requirementProgress.requirementId, ids)).orderBy(requirementProgress.id),
      await db.select().from(signatureRequest).where(inArray(signatureRequest.requirementId, ids)).orderBy(signatureRequest.id)]);
    const stands = async () => {
      const rows = await db.select().from(requirement).where(inArray(requirement.id, ids)), asked: SubjectsAsked = { families: [], students: [who.studentId!] };
      const requirements = [...rows].sort((x, y) => ids.indexOf(x.id) - ids.indexOf(y.id));
      const covers = await loadCovers(requirements, asked), all = requirements.map((r) => toRequirement(r, covers));
      const { facts } = await loadFacts(all, asked, { amounts: "none", parentId: null });
      return all.map((r) => (isCovered(r, who.studentId!) ? `${facts.standing(r, who.studentId!).words}${facts.waived(r.id, who.studentId!) ? " (waived)" : ""}` : "not asked"));
    };
    const before = { rows: await kept(), stands: await stands() };
    expect(before.stands).not.toContain("not asked");
    await leave(brass, AURELIO.qboId);
    expect(await kept()).toBe(before.rows);
    expect(await stands()).toEqual(ids.map(() => "not asked"));
    await join(brass, AURELIO.qboId);
    expect({ rows: await kept(), stands: await stands() }).toEqual(before);
  });

  it("keeps a buy-out under way on the Volunteer page until it is paid or switched back, for a group and for a list alike", async () => {
    await seedConnected(stub, { realmId: MONEY_REALM });
    const inGroup = await seedBuyoutRequirement({ title: "Brass stand shifts", appliesTo: "student" }), onList = await seedBuyoutRequirement({ title: "Picked shifts", appliesTo: "student", chosen: [AURELIO.qboId] });
    await askGroups(inGroup, [brass]);
    const bought = [];
    for (const [i, requirementId] of [inGroup, onList].entries()) {
      bought.push(await seedBuyout({ requirementId, familyQboId: FAMILY_A.family.qboId, subjectQboId: AURELIO.qboId, chosenBy: a.identity.parentId, invoiceQboId: String(5801 + i) }));
    }
    const shown = async (p = a) => (await loadMyBuyouts(p.identity)).filter((x) => [inGroup, onList].includes(x.requirementId)).map((x) => [x.title, x.who, x.buyout?.state ?? null, x.may, x.quote.ok]);
    const both = [["Brass stand shifts", AURELIO.name, "invoiced", "switch_back", false], ["Picked shifts", AURELIO.name, "invoiced", "switch_back", false]];
    await leave(brass, AURELIO.qboId);
    await db.delete(requirementCover).where(eq(requirementCover.requirementId, onList));
    await db.insert(requirementCover).values({ requirementId: onList, ...(await subjectColumns(BARNABY.qboId, "student")) });
    expect((await shown()).sort()).toEqual(both);
    // Nothing of it for the other family, whose student is on the list now: only their own choice.
    expect(await shown(b)).toEqual([["Picked shifts", BARNABY.name, null, "choose", true]]);
    const { key } = (await loadMyBuyouts(a.identity)).find((x) => x.requirementId === onList)!;
    // Paid, or ended by a switch back: it leaves the page, and nothing new is offered in its place.
    await db.update(buyout).set({ state: "paid" }).where(eq(buyout.id, bought[0]!.id));
    await db.update(buyout).set({ state: "voided", endReason: "switched_back" }).where(eq(buyout.id, bought[1]!.id));
    expect(await shown()).toEqual([]);
    // Its own page still answers for a choice that was made (a switch back can end it at once), and offers nothing new.
    asParent(a.identity);
    const own = await pageOutcome(PayInsteadPage, { params: { requirementId: onList, choice: key } });
    expect(own).toHaveProperty("html");
    expect((own as { html: string }).html).toContain("Not asked for now");
    expect((own as { html: string }).html).toContain("The club isn&#x27;t asking you for this now, so there&#x27;s nothing to pay.");
    // Back in the group, the paid one counts again.
    await join(brass, AURELIO.qboId);
    expect(await shown()).toEqual([["Brass stand shifts", AURELIO.name, "paid", "nothing", false]]);
  });
});

describe("a buy-out of someone who has left the group", () => {
  const shownTo = async (requirementId: string) => (await loadMyBuyouts(a.identity)).find((x) => x.requirementId === requirementId);

  it("never bills a family that stopped being asked while its confirm was on the way", async () => {
    await seedConnected(stub, { realmId: MONEY_REALM });
    const id = await seedBuyoutRequirement({ title: "Brass stand shifts", appliesTo: "student" });
    await askGroups(id, [brass]);
    const choice = (await shownTo(id))!;
    expect(choice.may).toBe("choose");
    asParent(a.identity);
    // The roster lock holds the confirm between its first look and its write, and the student leaves meanwhile.
    let confirm!: ReturnType<typeof confirmBuyoutAction>;
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${ROSTER_LOCK})`);
      confirm = confirmBuyoutAction(id, choice.key, choice.subjectStamp, choice.stamp);
      await expect.poll(async () => (await db.execute(sql`select 1 from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`)).length, { timeout: 8000 }).toBeGreaterThan(0);
      await leave(brass, AURELIO.qboId);
    });
    expect(await confirm).toEqual({ ok: false, errors: [BUYOUT_COPY.notOffered] });
    expect(await db.select().from(buyout).where(eq(buyout.requirementId, id))).toEqual([]);
    // Pressed again from the same page, it is refused before any write.
    expect((await confirmBuyoutAction(id, choice.key, choice.subjectStamp, choice.stamp)).ok).toBe(false);
    expect(stub.apiCalls().filter((c) => c.method === "POST")).toEqual([]);
  });

  it("can still be switched back, for a family's requirement as for a student's", async () => {
    // A family whose customers' ids are QuickBooks' own (digits), so its invoice is really made and voided at the stub.
    await resetDb(); stub.reset();
    const p = await buyoutFamily(stub), pupil = RIVERA.students[0]!;
    const drums = await seedClubGroup("Drums", [pupil.qboId]);
    for (const appliesTo of ["student", "family"] as const) {
      const id = await seedBuyoutRequirement({ title: `Stand shifts by ${appliesTo}`, appliesTo });
      const shown = async () => (await loadMyBuyouts(p.identity)).find((x) => x.requirementId === id);
      await askGroups(id, [drums]);
      asParent(p.identity);
      const choice = (await shown())!;
      expect(await confirmBuyoutAction(id, choice.key, choice.subjectStamp, choice.stamp), appliesTo).toMatchObject({ ok: true });
      await leave(drums, pupil.qboId);
      const left = (await shown())!;
      expect([left.may, left.buyout?.state], appliesTo).toEqual(["switch_back", "invoiced"]);
      expect(await renderPage(PayInsteadPage, { params: { requirementId: id, choice: left.key } }), appliesTo).toContain("The club isn&#x27;t asking you for this now. Until the invoice is paid, you can switch back");
      expect(await switchBackAction(id, left.key, left.subjectStamp), appliesTo).toEqual({ ok: true, message: BUYOUT_COPY.switched });
      expect(await shown(), appliesTo).toBeUndefined();
      await join(drums, pupil.qboId);
    }
  });

  it("stays in view in every state before it is settled", async () => {
    await seedConnected(stub, { realmId: MONEY_REALM });
    const id = await seedBuyoutRequirement({ title: "Brass stand shifts", appliesTo: "student" });
    await askGroups(id, [brass]);
    const b = await seedBuyout({ requirementId: id, familyQboId: FAMILY_A.family.qboId, subjectQboId: AURELIO.qboId, chosenBy: a.identity.parentId, invoiceQboId: "5801" });
    await leave(brass, AURELIO.qboId);
    for (const state of ["being_invoiced", "being_voided", "stuck"] as const) {
      await db.update(buyout).set({ state }).where(eq(buyout.id, b.id));
      const v = await shownTo(id);
      expect([v?.buyout?.state, v?.may === "choose", v?.quote.ok], state).toEqual([state, false, false]);
    }
  });
});

describe("changing who a requirement is asked of", () => {
  const save = async (id: string, covers: "everyone" | "groups" | "chosen", ids: string[]) => { asStaff(admin); return setCoverageAction(id, await currentRosterTag(), covers, ids); };
  const groupsOn = async (id: string) => (await db.select().from(requirementCoverGroup).where(eq(requirementCoverGroup.requirementId, id))).map((g) => g.groupId).sort();

  it("saves the groups ticked, clears the list it had, and keeps both in the audit row", async () => {
    const [chosen] = await db.select().from(requirement).where(eq(requirement.covers, "chosen"));
    const had = (await db.select().from(requirementCover).where(eq(requirementCover.requirementId, chosen!.id))).map((c) => String(c.familyId ?? c.studentId));
    expect(await save(chosen!.id, "groups", [brass, brass])).toEqual({ ok: true, message: "Saved. It is asked of the groups you ticked." });
    expect([(await rowOf(chosen!.id)).covers, await groupsOn(chosen!.id)]).toEqual(["groups", [brass]]);
    expect(await db.select().from(requirementCover).where(eq(requirementCover.requirementId, chosen!.id))).toEqual([]);
    expect(await save(chosen!.id, "everyone", [])).toEqual({ ok: true, message: "Saved. It is asked of everyone." });
    expect(await groupsOn(chosen!.id)).toEqual([]);
    expect((await audits("season.requirement.cover")).map((r) => [r.before, r.after])).toEqual([
      [{ covers: "chosen", subjectIds: had }, { covers: "groups", subjectIds: [], groupIds: [brass] }],
      [{ covers: "groups", subjectIds: [], groupIds: [brass] }, { covers: "everyone", subjectIds: [] }]]);
  });

  it("refuses no group, one that isn't there and an inactive one, but keeps an inactive one it is on already", async () => {
    const id = await ask("checklist"), other = await ask("checklist"), old = await seedClubGroup("Jazz band", [BARNABY.qboId], { active: false });
    const before = await groupsOn(id);
    expect(await save(id, "groups", [])).toMatchObject({ ok: false });
    for (const bad of [crypto.randomUUID(), String(await S(BARNABY.qboId)), old]) expect((await save(id, "groups", [brass, bad])).ok, bad).toBe(false);
    expect(await save(id, "groups", ["not-an-id"])).toMatchObject({ ok: false });
    expect(await groupsOn(id)).toEqual(before);
    await db.update(clubGroup).set({ active: false, inactiveSince: "2026-12-01" }).where(eq(clubGroup.id, brass));
    const tubas = await seedClubGroup("Tubas", [BARNABY.qboId]);
    expect((await save(id, "groups", [brass, tubas])).ok).toBe(true);
    expect(await groupsOn(id)).toEqual([brass, tubas].sort());
    expect((await save(other, "groups", [tubas])).ok).toBe(true);
    expect((await save(other, "groups", [tubas, brass])).ok).toBe(false);
  });

  it("offers the three choices with each group's count, and says who it is asked of now", async () => {
    const id = await ask("checklist");
    await join(brass, BARNABY.qboId);
    asStaff(admin);
    const page = await renderPage(() => RequirementPage({ params: Promise.resolve({ id: seasonId, requirementId: id }) }));
    for (const words of ["Everyone", "Every student in the club.", "Chosen groups", "Students in a group you tick. It follows the group as students join and leave.",
      "Only the students I choose", "A list you tick by name.", "Brass (2 students)", "Brass: 2 students.", "Save who it is asked of"]) expect(page).toContain(words);
    expect(page.replace(/<!-- -->/g, "")).toContain("Asks 2 students.");
    expect(page).not.toContain("Asked of no one yet");
    // Asked of each family, it counts families.
    const perFamily = await ask("checklist", { appliesTo: "family", title: "Brass families" });
    await join(brass, AZALEA.qboId);
    const families = await renderPage(() => RequirementPage({ params: Promise.resolve({ id: seasonId, requirementId: perFamily }) }));
    expect(families.replace(/<!-- -->/g, "")).toContain("Asks 2 families.");
  });

  it("numbers whom each group reaches in no order an id gives away", async () => {
    // Everyone in one group and one student alone in another: numbered by id, the lone one's number would always be the same.
    await seedClubGroup("Everybody", [AURELIO.qboId, AZALEA.qboId, BARNABY.qboId, BRISEIS.qboId]);
    const numbers = new Set<number>();
    for (let i = 0; i < 40; i++) {
      const offered = await groupChoices({ reach: "student" }), of = (name: string) => offered.find((g) => g.name === name)!.reaches;
      const all = of("Everybody"), [lone] = of("Brass");
      expect(all).toEqual([...all].sort((x, y) => x - y));
      expect(all).toContain(lone);
      numbers.add(lone!);
    }
    expect(numbers.size).toBeGreaterThan(1);
  });

  it("copies active groups with a season, and says when one is asked of no one", async () => {
    const old = await seedClubGroup("Jazz band", [BARNABY.qboId]);
    await ask("checklist", { title: "Both groups" }, [brass, old]);
    await ask("checklist", { title: "Old group" }, [old]);
    await db.update(clubGroup).set({ active: false, inactiveSince: "2026-12-01" }).where(eq(clubGroup.id, old));
    const made = await createSeason("Next year", "last", op());
    if (!made.ok) throw new Error(made.errors.join());
    const copy = (await getSeasonSetup(made.seasonId))!.steps.flatMap((s) => s.requirements);
    const by = (title: string) => copy.find((r) => r.title === title)!;
    expect(await groupsOn(by("Both groups").id)).toEqual([brass]);
    expect([by("Old group").covers, await groupsOn(by("Old group").id)]).toEqual(["groups", []]);
    asStaff(admin);
    const page = await renderPage(() => SeasonSetupPage({ params: Promise.resolve({ id: made.seasonId }) }));
    expect(page.split("Asked of no one yet. Choose who it is asked of.").length - 1).toBe(1);
    expect(page.replace(/<!-- -->/g, "")).toContain("Brass: 1 student");
    // Someone who may only see the season isn't told to choose.
    const reader = await seedStaff({ email: "reader@club.org" });
    const [r] = await db.insert(role).values({ key: "reader", name: "Reader" }).returning();
    await db.insert(roleRule).values({ roleId: r!.id, kind: "include", pattern: "Season.Steps.Read" });
    await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: reader.id });
    asStaff(reader);
    const seen = await renderPage(() => SeasonSetupPage({ params: Promise.resolve({ id: made.seasonId }) }));
    expect(seen).toContain("Asked of no one yet.");
    expect(seen).not.toContain("Choose who it is asked of.");
  });

  it("is refused with nothing written when the roster is another company's now", async () => {
    const id = await ask("checklist");
    expect(await setCoverage(id, "another-company", "groups", [brass], op())).toMatchObject({ ok: false });
    expect(await audits("season.requirement.cover")).toEqual([]);
  });
});
