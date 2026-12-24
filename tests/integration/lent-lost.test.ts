import { describe, it, expect, beforeEach, vi } from "vitest";

const mail = vi.hoisted(() => ({ outbox: [] as { to: string }[] }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: { to: string }) => { mail.outbox.push(m); } }));

import { asc, count, eq } from "drizzle-orm";
import { asParent, asStaff, renderPage } from "../helpers/signed-in";
import { GET } from "@/app/api/calendar/[file]/route";
import CalendarPage from "@/app/(parent)/calendar/page";
import FamilyPage from "@/app/(parent)/family/page";
import HomePage from "@/app/(parent)/page";
import SeasonPage from "@/app/(parent)/season/page";
import { askToPayAction, markLostAction, movePieceAction, putBackInUseAction, takeBackAction, undoLendAction, undoTakeBackAction } from "@/app/staff/(app)/lent/actions";
import LentPiecePage from "@/app/staff/(app)/lent/pieces/[pieceId]/page";
import { createSeasonAction, removeRequirementAction } from "@/app/staff/(app)/seasons/actions";
import { markPaidAction } from "@/app/staff/(app)/seasons/paid-actions";
import { db } from "@/lib/db/client";
import { auditLog, family, lentItem, lentLoan, lentPiece, pushSend, requirement, requirementCover, requirementProgress, season, seasonStep, student } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { justLent, lendPieces } from "@/lib/lent/hand-out";
import { askFamilyToPay, markLost, putBackInUse } from "@/lib/lent/lost";
import { myLent } from "@/lib/lent/my-lent";
import { justTakenBack, takeBack } from "@/lib/lent/take-back";
import { currentRosterTag } from "@/lib/seasons/roster-lock";
import { loadMySeason } from "@/lib/seasons/my-season";
import { setPaymentsByHand } from "@/lib/settings/payments";
import { clubToday } from "@/lib/settings/club";
import { accountingOff, resetDb, seedWorkingMail, untilALockIsAwaited } from "../helpers/db";
import { lending, seedLentItem, seedLoan } from "../helpers/lent";
import { FAMILY_A, FAMILY_B, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { staffWith } from "../helpers/roster-writes";
import { seedSeason, type SeededSeason } from "../helpers/season";
import { studentRecord } from "../helpers/volunteer";

/**
 * Lent items, slice L6 (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 5): a piece marked as lost, put
 * back in use, and its family asked to pay in a second press. What a family is asked is on its own pages alone:
 * tests/integration/parent-isolation.test.ts.
 */
vi.setConfig({ testTimeout: 60_000 });
const WRITE = "Lent.Items.ReadWrite" as const, STEPS = "Season.Steps.ReadWrite" as const;
const [AURELIO] = FAMILY_A.students, [BARNABY] = FAMILY_B.students;
type Staff = Awaited<ReturnType<typeof staffWith>>;
const op = (s: Staff, permission: typeof WRITE | typeof STEPS = WRITE) => ({ actor: { door: "staff" as const, id: s.id, label: s.email }, ip: null, permission });
const audits = async (action: string) => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action === action);
const text = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'").replaceAll(" .", ".");
const loanOf = async (id: string) => (await db.select().from(lentLoan).where(eq(lentLoan.id, id)))[0]!;
const stateOf = async (id: string) => (await db.select().from(lentPiece).where(eq(lentPiece.id, id)))[0]!.state;
const madeFor = (loanId: string) => db.select().from(requirement).where(eq(requirement.lentLoanId, loanId));
const requirements = async () => (await db.select({ n: count() }).from(requirement))[0]!.n;

let a: SeededParent, b: SeededParent, keeper: Staff, second: Staff, helper: Staff, now: SeededSeason;
let itemId: string, p114: string, p115: string, loan: string;
beforeEach(async () => {
  await resetDb();
  ({ a, b } = await seedTwoFamilies());
  keeper = await staffWith("keeper@club.example", [WRITE, STEPS, "Season.Steps.Read", "Season.Progress.ReadWrite"]);
  second = await staffWith("second@club.example", [WRITE, STEPS]);
  helper = await staffWith("helper@club.example", [WRITE]);
  await db.update(season).set({ isCurrent: false });
  now = await seedSeason({ name: "Spring Return", steps: [{ name: "Turn in", requirements: [{ title: "Uniform in QR61", appliesTo: "student", kind: "return", returnOf: "uniform", chosen: [AURELIO!.qboId] }] }, { name: "Wrap-up" }] });
  const jacket = await seedLentItem("Marching jacket", ["114", "115"], { size: "Men's M QR62", staffNote: "Torn cuff QR63" });
  itemId = jacket.itemId; p114 = jacket.pieces["114"]!; p115 = jacket.pieces["115"]!;
  await db.update(lentItem).set({ replacementCents: 18_500 }).where(eq(lentItem.id, itemId));
  await db.update(lentLoan).set({ endedOn: await clubToday(), endedHow: "returned", endedBy: keeper.id }).where(eq(lentLoan.id, a.lent!.loanId));
  loan = await seedLoan(p114, AURELIO!.qboId, keeper.id, { backInDays: 10 });
  asStaff(keeper);
});
const byHand = () => accountingOff();
const ask = (o: Partial<{ title: string; amount: string; stepId: string }> = {}) => ({ title: "Marching jacket 114", amount: "185.00", stepId: now.stepIds["Wrap-up"]!, ...o });
const page = async (as: Staff = keeper, id = p114) => { asStaff(as); return renderPage(LentPiecePage, { params: { pieceId: id } }); };
const lend = async (qboId: string, by = keeper) => lendPieces({ studentId: String(await studentRecord(qboId)), groupId: null, backBy: null, boxes: [{ itemId, number: "114", swap: null }] }, op(by));
const mine = async (who: SeededParent, title: string) => (await loadMySeason(who.identity))!.steps.flatMap((s) => [...s.family, ...s.students.flatMap((x) => x.lines)]).find((l) => l.title === title);

describe("marking a piece as lost", () => {
  it("ends its loan and says so, audited with the student, and charges and emails nobody", async () => {
    await byHand();
    await seedWorkingMail();
    mail.outbox.length = 0;
    const before = await requirements(), covers = (await db.select().from(requirementCover)).length, pushes = (await db.select().from(pushSend)).length;
    expect(await markLostAction(loan)).toEqual({ ok: true, message: "Marching jacket 114 is marked as lost. Nothing was charged." });
    expect(await loanOf(loan)).toMatchObject({ endedHow: "lost", endedBy: keeper.id, endedOn: await clubToday() });
    expect(await stateOf(p114)).toBe("lost");
    expect(await audits("lent.loan.lost")).toEqual([expect.objectContaining({ permission: WRITE, targetType: "student", targetId: String(await studentRecord(AURELIO!.qboId)), actorId: keeper.id,
      before: expect.objectContaining({ student: AURELIO!.name, loanId: loan, item: "Marching jacket", number: "114" }) as unknown, after: { how: "lost", state: "lost" } })]);
    expect(await requirements()).toBe(before);
    expect(await db.select().from(requirementCover)).toHaveLength(covers);
    expect(await db.select().from(pushSend)).toHaveLength(pushes);
    expect(await audits("season.requirement.add")).toEqual([]);
    // Nor does asking, or putting it back.
    expect(await askToPayAction(loan, ask())).toMatchObject({ ok: true });
    expect(await putBackInUseAction(loan)).toMatchObject({ ok: true });
    expect(mail.outbox).toEqual([]);
  });

  it("happens once when two press at once", async () => {
    const both = await Promise.all([markLost(loan, op(keeper)), markLost(loan, op(second))]);
    expect(both.map((r) => r.ok && r.message).sort()).toEqual(["Marching jacket 114 is marked as lost already, so nothing changed.", "Marching jacket 114 is marked as lost. Nothing was charged."]);
    expect(await audits("lent.loan.lost")).toHaveLength(1);
  });

  it("beside a Take back of the same loan, one wins and the other says what happened", async () => {
    const [lost, back] = await Promise.all([markLost(loan, op(keeper)), takeBack([loan], op(second))]);
    const how = (await loanOf(loan)).endedHow;
    if (how === "lost") {
      expect(lost.ok).toBe(true);
      expect(back).toEqual({ ok: true, message: "Marching jacket 114 is marked as lost, so nothing changed.", already: true });
    } else {
      expect(back).toEqual({ ok: true, message: `Marching jacket 114 is back from ${AURELIO!.name}.` });
      expect(lost).toEqual({ ok: false, errors: ["Marching jacket 114 is back already, so nothing changed. Reload the page."] });
    }
    expect(await stateOf(p114)).toBe(how === "lost" ? "lost" : "ready");
    expect((await audits("lent.loan.lost")).length + (await audits("lent.loan.back")).length).toBe(1);
  });

  it("is about the loan: an old page can't lose a later one, and a student who left can be the one who lost it", async () => {
    await takeBackAction([loan]);
    expect(await markLostAction(loan)).toMatchObject({ ok: false });
    await lend(BARNABY!.qboId);
    expect(await markLostAction(loan)).toEqual({ ok: false, errors: [`Marching jacket 114 is back already and is lent to ${BARNABY!.name} now, so nothing changed. Reload the page.`] });
    expect(await stateOf(p114)).toBe("ready");
    const gone = await seedLoan(p115, AURELIO!.qboId, keeper.id);
    await db.update(student).set({ active: false }).where(eq(student.id, await studentRecord(AURELIO!.qboId)));
    expect(await markLostAction(gone)).toMatchObject({ ok: true });
    expect(await stateOf(p115)).toBe("lost");
  });

  it("can't be undone by the Undo of Hand out or of Take back", async () => {
    await takeBackAction([loan]);
    const back = (await justTakenBack(keeper.id)).find((x) => x.loanId === loan)!;
    expect(await lend(AURELIO!.qboId)).toMatchObject({ ok: true });
    const again = (await justLent(keeper.id, new Date(Date.now() - 60_000)))[0]!.loanId;
    expect(await markLostAction(again)).toMatchObject({ ok: true });
    expect(await undoLendAction(again)).toEqual({ ok: false, errors: ["Marching jacket 114 isn't with Aurelio any more, so this can't be undone."] });
    expect(await undoTakeBackAction(loan, back.moment)).toEqual({ ok: false, errors: ["Marching jacket 114 is lost now, so this can't be undone."] });
    expect(await stateOf(p114)).toBe("lost");
  });

  it("is refused to staff who may only look, to a value no page sends, and while lending is off", async () => {
    asStaff(await staffWith("reader@club.example", ["Lent.Items.Read"]));
    await expect(markLostAction(loan)).rejects.toThrow(AccessDenied);
    await expect(putBackInUseAction(loan)).rejects.toThrow(AccessDenied);
    asStaff(keeper);
    expect(await markLostAction("x")).toMatchObject({ ok: false });
    expect(await markLostAction(p114)).toEqual({ ok: false, errors: ["That loan isn't there any more. Reload the page."] });
    await lending(false);
    expect(await markLostAction(loan)).toMatchObject({ ok: false });
    expect((await loanOf(loan)).endedOn).toBeNull();
  });
});

describe("a lost piece", () => {
  it("says who had it last, and is lent again once put back in use, its loan still lost", async () => {
    expect(text(await page())).toContain(`Lent to ${AURELIO!.name}`);
    expect(await page()).toContain("Mark as lost");
    await markLostAction(loan);
    const lost = text(await page());
    expect(lost).toContain(`Lost. ${AURELIO!.name} had it last.`);
    for (const never of ["Take back", "Mark as lost", "Set aside"]) expect(lost).not.toContain(never);
    const both = await Promise.all([putBackInUse(loan, op(keeper)), putBackInUse(loan, op(second))]);
    expect(both.map((r) => r.ok && r.message).sort()).toEqual(["Marching jacket 114 is back in use already, so nothing changed.", "Number 114 is ready to lend."]);
    expect(await audits("lent.loan.found")).toEqual([expect.objectContaining({ targetType: "student", targetId: String(await studentRecord(AURELIO!.qboId)), permission: WRITE })]);
    expect((await loanOf(loan)).endedHow).toBe("lost");
    expect(await lend(BARNABY!.qboId)).toMatchObject({ ok: true });
    expect(await putBackInUseAction(loan)).toEqual({ ok: false, errors: [`Marching jacket 114 is lent to ${BARNABY!.name} now, so nothing changed. Reload the page.`] });
    // Lost again by another student: he is the one named, and a page about the first loss changes nothing.
    const [later] = (await db.select().from(lentLoan).where(eq(lentLoan.pieceId, p114))).filter((l) => l.endedOn === null);
    await markLostAction(later!.id);
    expect(text(await page())).toContain(`Lost. ${BARNABY!.name} had it last.`);
    expect(await putBackInUseAction(loan)).toMatchObject({ ok: false });
    expect(await movePieceAction(p114, "back_in_use")).toMatchObject({ ok: false });
    expect(await stateOf(p114)).toBe("lost");
  });

  it("has neither button once its item is retired", async () => {
    await byHand();
    await markLostAction(loan);
    await db.update(lentItem).set({ active: false }).where(eq(lentItem.id, itemId));
    const words = text(await page());
    for (const never of ["Put 114", "to pay for 114"]) expect(words).not.toContain(never);
    expect(await putBackInUseAction(loan)).toMatchObject({ ok: false });
    expect(await askToPayAction(loan, ask())).toMatchObject({ ok: false });
    expect(await madeFor(loan)).toEqual([]);
  });

  it("offers to ask only a club that tracks payments by hand, and warns before putting back only where a charge may stand", async () => {
    await markLostAction(loan);
    const books = text(await page());
    expect(books).toContain("Put 114 back in use");
    expect(books).toContain("If the family was billed for it, you need to void that bill yourself.");
    expect(books).not.toMatch(/pay for 114|You check the amount/);
    await byHand();
    const hand = text(await page());
    expect(hand).toContain("Ask Aurelio's family to pay for 114");
    expect(hand).toContain("You check the amount before the family is asked.");
    expect(hand).not.toMatch(/void that bill|That payment stays/);
    const only = text(await page(helper));
    expect(only).toContain("Put 114 back in use");
    expect(only).not.toMatch(/pay for 114|You check the amount/);
    await setPaymentsByHand(false, op(keeper));
    const none = text(await page());
    expect(none).toContain("Put 114 back in use");
    expect(none).not.toMatch(/pay for 114|You check the amount|void that bill|That payment stays/);
  });

  it("says why nobody can be asked, to someone who otherwise could", async () => {
    await byHand();
    await markLostAction(loan);
    const who = await studentRecord(AURELIO!.qboId);
    const refused = async (why: string) => {
      const words = text(await page());
      expect(words).toContain(`${why}, so Aurelio's family can't be asked to pay for 114.`);
      expect(words).not.toContain("Ask Aurelio's family");
      expect(text(await page(helper))).not.toContain("can't be asked");
      asStaff(keeper);
      expect(await askToPayAction(loan, ask())).toMatchObject({ ok: false });
      expect(await madeFor(loan)).toEqual([]);
    };
    await db.update(student).set({ active: false }).where(eq(student.id, who));
    await refused("Aurelio is no longer active");
    await db.update(student).set({ active: true }).where(eq(student.id, who));
    await db.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId));
    await refused("Aurelio's family is no longer active");
    await db.update(family).set({ active: true }).where(eq(family.id, a.identity.familyId));
    await db.update(season).set({ isCurrent: false });
    await refused("There's no current season");
  });
});

describe("asking the family to pay", () => {
  beforeEach(async () => { await byHand(); await markLostAction(loan); });

  it("opens filled in and writes nothing, then makes one payment asked of that student alone", async () => {
    const before = await requirements(), drawn = await page();
    expect(drawn).toContain('value="Marching jacket 114"');
    expect(drawn).toContain('value="185.00"');
    expect(drawn).toMatch(/<option value="[^"]+" selected="">Wrap-up<\/option>/);
    expect(await requirements()).toBe(before);
    expect(await askToPayAction(loan, ask({ amount: "$185" }))).toEqual({ ok: true, message: "Aurelio's family is asked to pay $185.00 for marching jacket 114, in Wrap-up." });
    const [r, ...more] = await madeFor(loan);
    expect(more).toEqual([]);
    expect(r).toMatchObject({ kind: "payment", title: "Marching jacket 114", required: true, appliesTo: "student", covers: "chosen", owedCents: 18_500, dueOn: null, stepId: now.stepIds["Wrap-up"], countInvoicesFrom: await clubToday() });
    const who = await studentRecord(AURELIO!.qboId);
    expect(await db.select({ s: requirementCover.studentId, f: requirementCover.familyId }).from(requirementCover).where(eq(requirementCover.requirementId, r!.id))).toEqual([{ s: who, f: null }]);
    expect((await audits("season.requirement.add")).at(-1)).toMatchObject({ permission: STEPS, targetType: "requirement", targetId: r!.id, after: { step: "Wrap-up", owedCents: 18_500, studentId: String(who), lentLoanId: loan } });
    const words = await page();
    expect(text(words)).toContain("Aurelio's family was asked to pay for 114.");
    expect(words).toContain(`href="/staff/seasons/${now.seasonId}/requirements/${r!.id}"`);
    expect(text(words)).toContain("Aurelio's family was asked to pay for it. That payment stays until you remove it from the season.");
    expect(text(words)).not.toMatch(/Ask Aurelio's family|You check the amount|\bpaid\b/i);
  });

  it("asks once when two press at once or an old page presses again, and again only after staff remove the payment", async () => {
    const both = await Promise.all([askFamilyToPay(loan, ask(), op(keeper, STEPS)), askFamilyToPay(loan, ask({ amount: "90" }), op(second, STEPS))]);
    expect(both.filter((r) => r.ok && r.message.includes("was asked to pay for 114 already"))).toHaveLength(1);
    const [r, ...more] = await madeFor(loan);
    expect(more).toEqual([]);
    expect(await audits("season.requirement.add")).toHaveLength(1);
    // Whatever season is current by then.
    await db.update(season).set({ isCurrent: false });
    const next = await seedSeason({ name: "Autumn after", steps: [{ name: "Join" }] });
    expect(await askToPayAction(loan, ask({ stepId: next.stepIds["Join"]! }))).toEqual({ ok: true, message: "Aurelio's family was asked to pay for 114 already, so nothing changed." });
    expect(await removeRequirementAction(r!.id)).toMatchObject({ ok: true });
    expect(await askToPayAction(loan, ask({ stepId: next.stepIds["Join"]! }))).toMatchObject({ ok: true });
    expect(await madeFor(loan)).toHaveLength(1);
  });

  it("makes nothing for a piece put back since, a step of another season or a full one, or an amount or title that isn't one", async () => {
    const before = await requirements();
    const AMOUNT = { ok: false, errors: ["Enter the amount in dollars and cents, such as 185 or 185.00, up to $100,000."] };
    for (const amount of ["", "0", "-5", "abc", "100000.01"]) expect(await askToPayAction(loan, ask({ amount })), amount).toEqual(AMOUNT);
    expect(await askToPayAction(loan, ask({ title: "  " }))).toMatchObject({ ok: false });
    expect(await askToPayAction(loan, { ...ask(), stepId: "x" })).toMatchObject({ ok: false });
    expect(await askToPayAction(loan, null)).toMatchObject({ ok: false });
    const old = await seedSeason({ name: "Old", current: false, steps: [{ name: "Then" }] });
    expect(await askToPayAction(loan, ask({ stepId: old.stepIds["Then"]! }))).toEqual({ ok: false, errors: ["That step isn't in the current season any more. Reload the page."] });
    await db.insert(requirement).values(Array.from({ length: 50 }, (_, position) => ({ stepId: now.stepIds["Wrap-up"]!, kind: "checklist" as const, title: `Thing ${position}`, appliesTo: "family" as const, position })));
    expect(await askToPayAction(loan, ask())).toEqual({ ok: false, errors: ["A step can have 50 requirements at most."] });
    await putBackInUseAction(loan);
    expect(await askToPayAction(loan, ask({ stepId: now.stepIds["Turn in"]! }))).toEqual({ ok: false, errors: ["Marching jacket 114 is back in use already, so nobody was asked. Reload the page."] });
    expect(await requirements()).toBe(before + 50);
  });

  it("is refused without either permission, and once payments aren't tracked by hand", async () => {
    asStaff(helper);
    await expect(askToPayAction(loan, ask())).rejects.toThrow(AccessDenied);
    asStaff(await staffWith("planner@club.example", [STEPS]));
    expect(await askToPayAction(loan, ask())).toEqual({ ok: false, errors: ["Only staff who may see the lent items can do this."] });
    asStaff(keeper);
    await setPaymentsByHand(false, op(keeper));
    expect(await askToPayAction(loan, ask())).toEqual({ ok: false, errors: ["Payments aren't tracked by hand now, so nobody was asked. Reload the page."] });
    expect(await madeFor(loan)).toEqual([]);
  });

  it("is a payment like any other after that: marked paid, kept when the piece is found, and moved with its student", async () => {
    await askToPayAction(loan, ask());
    const [r] = await madeFor(loan), who = String(await studentRecord(AURELIO!.qboId));
    expect(await mine(a, "Marching jacket 114")).toBeDefined();
    expect(await mine(b, "Marching jacket 114")).toBeUndefined();
    expect(await markPaidAction(r!.id, await currentRosterTag(), who, { creditCents: 0, paidCents: 0, closes: null }, { amount: "185", paidOn: await clubToday(), note: "" })).toMatchObject({ ok: true });
    expect((await db.select().from(requirementProgress).where(eq(requirementProgress.requirementId, r!.id)))[0]).toMatchObject({ paidCents: 18_500 });
    // Said in the answer too, since the page may have been opened before anyone was asked.
    expect(await putBackInUseAction(loan)).toEqual({ ok: true, message: "Number 114 is ready to lend. Aurelio's family was asked to pay for it. That payment stays until you remove it from the season." });
    expect(await madeFor(loan)).toHaveLength(1);
    await db.update(student).set({ familyId: b.identity.familyId }).where(eq(student.id, await studentRecord(AURELIO!.qboId)));
    expect(await mine(a, "Marching jacket 114")).toBeUndefined();
    expect(await mine(b, "Marching jacket 114")).toBeDefined();
  });

  it("waits for a switch of seasons under way, and goes by the new one", async () => {
    const next = await seedSeason({ name: "Fall", current: false, steps: [{ name: "Join" }] });
    let asked: ReturnType<typeof askFamilyToPay> | undefined;
    await db.transaction(async (tx) => {
      await tx.update(season).set({ isCurrent: false }).where(eq(season.id, now.seasonId));
      await tx.update(season).set({ isCurrent: true }).where(eq(season.id, next.seasonId));
      asked = askFamilyToPay(loan, ask({ stepId: next.stepIds["Join"]! }), op(keeper, STEPS));
      await untilALockIsAwaited();
    });
    expect(await asked).toMatchObject({ ok: true, message: expect.stringContaining("in Join.") as unknown });
  });

  it("isn't asked again by a season copied from this one", async () => {
    await askToPayAction(loan, ask());
    asStaff(keeper);
    expect(await createSeasonAction("Next Spring", "last")).toMatchObject({ ok: true });
    const copied = await db.select({ title: requirement.title }).from(requirement).innerJoin(seasonStep, eq(seasonStep.id, requirement.stepId)).innerJoin(season, eq(season.id, seasonStep.seasonId)).where(eq(season.name, "Next Spring"));
    expect(copied).toEqual([{ title: "Uniform in QR61" }]);
    expect(await madeFor(loan)).toHaveLength(1);
  });

  it("holds the loan in the database for payments alone, one each", async () => {
    await askToPayAction(loan, ask());
    const [r] = await madeFor(loan), other = { stepId: r!.stepId, title: "Other", appliesTo: "student" as const, position: 9, lentLoanId: loan };
    await expect(db.insert(requirement).values({ ...other, kind: "payment" })).rejects.toThrow();
    await expect(db.insert(requirement).values({ ...other, kind: "checklist", lentLoanId: a.lent!.loanId })).rejects.toThrow();
  });
});

describe("what the family sees", () => {
  it("loses the piece from Family, Calendar and the calendar link, and reads its return requirement as met, before and after it is found", async () => {
    const file = `${a.calendar!.feed!.token}.ics`, feed = async () => (await GET(new Request(`http://localhost/api/calendar/${file}`), { params: Promise.resolve({ file }) })).text();
    const see = async (p: Parameters<typeof renderPage>[0]) => { asParent(a.identity); return text(await renderPage(p)); };
    expect(await see(FamilyPage)).toContain("Marching jacket 114");
    expect(await feed()).toMatch(/bring back/i);
    expect(await see(SeasonPage)).toContain("1 uniform piece to bring back");
    asStaff(keeper);
    await markLostAction(loan);
    const gone = async () => {
      expect(await see(FamilyPage)).not.toContain("Marching jacket");
      expect(await see(CalendarPage)).not.toMatch(/lent by the club|to bring back/i);
      expect(await feed()).not.toMatch(/bring back/i);
      expect(await see(SeasonPage)).toContain("No uniform to bring back");
      expect((await myLent(a.identity.familyId))).toEqual([]);
    };
    await gone();
    asStaff(keeper);
    await putBackInUseAction(loan);
    await gone();
  });

  it("reads the payment by its title and amount, and nothing else staff know of the piece", async () => {
    await byHand();
    await markLostAction(loan);
    await askToPayAction(loan, ask({ amount: "150" }));
    for (const p of [HomePage, SeasonPage, FamilyPage, CalendarPage]) {
      asParent(a.identity);
      const words = text(await renderPage(p));
      for (const never of [/\blost\b/i, /QR62/, /QR63/, /\$185/]) expect(words).not.toMatch(never);
      asParent(b.identity);
      expect(text(await renderPage(p))).not.toContain("Marching jacket");
    }
    asParent(a.identity);
    const words = text(await renderPage(SeasonPage));
    expect(words).toContain("Marching jacket 114");
    expect(words).toContain("$150.00");
  });
});
