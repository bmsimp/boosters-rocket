import { describe, it, expect, beforeEach, vi } from "vitest";

type Msg = { to: string; subject: string; text: string; html: string };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[], failFor: new Set<string>() }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => {
  if (mail.failFor.has(m.to)) throw new Error("refused");
  mail.outbox.push(m);
} }));

import { asc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, family, familyMoney, guardian, parent, qboConnection, requirement, requirementAnswer, requirementProgress, requirementReminder, season as seasonTable, setting, student, lentLoan, lentPiece, pushSend, requirementCover, seasonStep } from "@/lib/db/schema";
import { runDueJobs } from "@/lib/jobs/runner";
import { formatMoney } from "@/lib/cents";
import { turnOnMine } from "@/lib/push/mine";
import { getParentSettings, putParentSettings } from "@/lib/parents/settings";
import { clearRosterOfOtherCompany } from "@/plugins/quickbooks/books/source";
import { DUE_REMINDERS_JOB, DUE_REMINDERS_KEY, lastDueReminders, noteLook, sendDueReminders } from "@/lib/seasons/due-reminders";
import { FIGURES_TELL_MS } from "@/lib/seasons/due-reminder-rules";
import { accountingOff, resetDb, seedStaff, seedWorkingMail, untilALockIsAwaited } from "../helpers/db";
import { seedDuesPayment } from "../helpers/dues";
import { seedUse } from "../helpers/fundraising";
import { endLoan, lending, seedLentItem, seedLoan, seedLost } from "../helpers/lent";
import { ageMoney } from "../helpers/money";
import { FAMILY_A, FAMILY_B, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { TRIP_DEPOSIT_ITEM } from "../helpers/season";
import { P_SHAPE } from "../helpers/roster-cache";
import { SHAPE_KEY } from "@/plugins/quickbooks/books/shape";
import { recordOfCustomer, subjectColumns } from "../helpers/app-records";
import { familyRecord } from "../helpers/volunteer";
import { FAMILY_LINE, familyLine, saveFamilyNameWords } from "../helpers/email-words";

/**
 * The reminders before a required payment's or checklist item's due date (src/lib/seasons/due-reminders.ts): 14 and 3
 * days before, from 9:00 on the club's clock, one email per guardian of each family that still has one to do, covering
 * every such requirement of theirs due that day. Only while parent sign-ins and welcome emails are both on; each
 * claimed before it is sent, so it goes once; a payment's amount only from fresh figures, and nothing when the figures
 * can't tell whether it was paid. No email names another family or shows a staff note.
 */
const audits = async (action: string) => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action === action);
const setZone = (timeZone: string) => db.insert(setting).values({ key: "club", value: { timeZone } }).onConflictDoUpdate({ target: setting.key, set: { value: { timeZone } } });
const switches = async (o: { signin?: boolean; welcome?: boolean; requireActiveStudents?: boolean }) => {
  const s = await getParentSettings();
  await db.transaction((tx) => putParentSettings(tx, { ...s, ...o }));
};
const to = (who: SeededParent) => mail.outbox.filter((m) => m.to === who.spec.parent.email);
const [AURELIO, AZALEA] = FAMILY_A.students, [BARNABY, BEATRIX] = FAMILY_B.students;
const at = (iso: string) => new Date(iso);
/** March 10, 2027 at 9:30 in UTC, the club's zone until one is set: 14 days before March 24, 3 before March 13. */
const WAKE = "2027-03-10T09:30:00Z";
const FEE = "Band fee QR21", MEDICAL = "Medical form handed in QR22", LOCKER = "Locker returned QR23", WAIVER_REASON = "Graduated early QR24";
const B_FEE_LEFT = formatMoney(FAMILY_B.invoices!.find((i) => i.items?.includes(TRIP_DEPOSIT_ITEM))!.cents);

vi.setConfig({ testTimeout: 30_000 });
beforeEach(async () => { await resetDb(); mail.outbox.length = 0; mail.failFor.clear(); });

/**
 * In the season seedTwoFamilies() makes current, with the fresh figures it stores for both families:
 * - a required per-family payment due March 24 carrying the trip deposit's item: A has paid it, B has not;
 * - a required per-family checklist item due March 13, ticked off for A;
 * - a required per-student checklist item due March 13, ticked for Azalea and waived for Barnaby (with a reason);
 * - an optional checklist item and a payment nobody has an invoice for yet, both due, which send nothing;
 * - a checklist item due a day that is neither 14 nor 3 days away.
 */
async function season() {
  const { a, b } = await seedTwoFamilies();
  // Its loans are dated from the real today, so they could fall on these fixed days: the tests of lent pieces turn it on.
  await lending(false);
  await seedWorkingMail();
  const [handbook] = await db.select().from(requirement).where(eq(requirement.title, "Handbook read"));
  const values = { stepId: handbook!.stepId, required: true, covers: "everyone" as const, appliesTo: "family" as const };
  const ids: Record<string, string> = {};
  for (const [position, r] of ([
    { title: FEE, kind: "payment", itemQboId: TRIP_DEPOSIT_ITEM, dueOn: "2027-03-24" },
    { title: MEDICAL, kind: "checklist", dueOn: "2027-03-13" },
    { title: LOCKER, kind: "checklist", appliesTo: "student", dueOn: "2027-03-13" },
    { title: "Raffle tickets QR25", kind: "checklist", required: false, dueOn: "2027-03-13" },
    { title: "Spirit wear QR26", kind: "payment", itemQboId: "5151", dueOn: "2027-03-24" },
    { title: "Program ad QR27", kind: "checklist", dueOn: "2027-03-20" },
  ] as const).entries()) {
    const [row] = await db.insert(requirement).values({ ...values, ...r, position: 60 + position }).returning();
    ids[r.title] = row!.id;
  }
  // Ticks and waivers name the app's own records (stage 2 of the app-owned families spec).
  await db.insert(requirementProgress).values([
    { requirementId: ids[MEDICAL]!, ...(await subjectColumns(FAMILY_A.family.qboId, "family")), metAt: new Date() },
    { requirementId: ids[LOCKER]!, ...(await subjectColumns(AZALEA!.qboId, "student")), metAt: new Date() },
    { requirementId: ids[LOCKER]!, ...(await subjectColumns(BARNABY!.qboId, "student")), waivedAt: new Date(), waivedReason: WAIVER_REASON },
  ]);
  await switches({ welcome: true });
  return { a, b, ids };
}

describe("the reminders before a due date", () => {
  it("tells a moved student's new family what is owed, never that an earlier family paid a part of it online", async () => {
    const { a, b, ids } = await season();
    await accountingOff();
    await db.update(requirement).set({ appliesTo: "student", owedCents: 15000 }).where(eq(requirement.id, ids[FEE]!));
    const { studentId } = await subjectColumns(AURELIO!.qboId, "student");
    await seedDuesPayment({ familyId: a.identity.familyId, startedBy: a.identity.parentId, lines: [{ requirementId: ids[FEE]!, studentId: studentId as never, title: FEE, cents: 6000 }] });
    await db.update(student).set({ familyId: b.identity.familyId }).where(eq(student.id, studentId as never));
    await sendDueReminders(at(WAKE));
    const fee = to(b).find((m) => m.subject.includes("March 24"))!;
    expect(fee.text).toContain(`${FEE} for ${AURELIO!.name}: $90.00 owed`);
    for (const never of ["$60.00", "left of"]) expect(fee.text + fee.html).not.toContain(never);
  });

  it("says only what is left once fundraising credit came off a payment, and nothing of one it covered", async () => {
    const { a, b, ids } = await season();
    await accountingOff();
    await db.update(requirement).set({ owedCents: 15000 }).where(eq(requirement.id, ids[FEE]!));
    await db.delete(requirementProgress).where(eq(requirementProgress.requirementId, ids[FEE]!));
    const staff = await seedStaff({ email: "treasurer@club.example" });
    await seedUse({ familyId: a.identity.familyId, requirementId: ids[FEE]!, cents: 15000, by: staff.id });
    await seedUse({ familyId: b.identity.familyId, requirementId: ids[FEE]!, cents: 10000, by: staff.id });
    await sendDueReminders(at(WAKE));
    const fee = to(b).find((m) => m.subject.includes("March 24"))!;
    expect(fee.text).toContain(`${FEE}: $50.00 left of $150.00`);
    expect(fee.text + fee.html).not.toMatch(/credit|\$100\.00/i);
    expect(to(a).map((m) => m.text).join()).not.toContain(FEE);
  });

  it("emails each family that still has one to do, once per due date, with only its own requirements and where each stands", async () => {
    const { a, b } = await season();
    // They turned club messages' emails off, which stops no other mail (issue #281).
    await db.update(parent).set({ messageEmails: false });
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 3, failed: 0 });
    expect(mail.outbox.map((m) => [m.to, m.subject]).sort()).toEqual([
      [FAMILY_A.parent.email, `Due Saturday, March 13, 2027: ${LOCKER}`],
      [FAMILY_B.parent.email, "Due Saturday, March 13, 2027: 2 things for the club"],
      [FAMILY_B.parent.email, `Due Wednesday, March 24, 2027: ${FEE}`],
    ].sort());
    const [forA] = to(a);
    expect(forA!.text).toContain("something the club asks of your family is due Saturday, March 13, 2027, 3 days from now.");
    expect(forA!.text).toContain(`${LOCKER} for ${AURELIO!.name}: Not done yet.`);
    expect(forA!.text).toContain("Everything the club asks this season is here: http://localhost:3000/season");
    expect(forA!.text).not.toContain("/payments");
    // A has paid the fee, ticked the medical form and Azalea's locker: none of them is mentioned.
    for (const done of [FEE, MEDICAL, AZALEA!.name]) expect(forA!.text).not.toContain(done);
    const fee = to(b).find((m) => m.subject.includes("March 24"))!.text;
    expect(fee).toContain("14 days from now");
    // The figures are fresh: the amount still to pay, as the Payments page says it.
    expect(fee).toContain(`${FEE}: Not paid yet (${B_FEE_LEFT} left to pay).`);
    expect(fee).toContain("You can see what's owed and pay on the Payments page: http://localhost:3000/payments");
    const three = to(b).find((m) => m.subject.includes("March 13"))!.text;
    expect(three).toContain(`${MEDICAL}: Not done yet.`);
    expect(three).toContain(`${LOCKER} for ${BEATRIX!.name}: Not done yet.`);
    expect(three).not.toContain(BARNABY!.name); // waived
    // Never an optional item, a payment with no invoice yet, or one due another day.
    const all = mail.outbox.map((m) => m.text + m.html).join(" ");
    for (const never of ["Raffle tickets QR25", "Spirit wear QR26", "Program ad QR27"]) expect(all).not.toContain(never);
    // Nothing of the other family, and no reason or note staff wrote.
    for (const secret of [WAIVER_REASON, ...a.season!.staffOnly, ...b.season!.staffOnly]) expect(all).not.toContain(secret);
    for (const m of to(a)) for (const marker of b.markers) expect(m.text + m.html + m.subject).not.toContain(marker);
    for (const m of to(b)) for (const marker of a.markers) expect(m.text + m.html + m.subject).not.toContain(marker);
    // Once: a later wake the same day sends nothing more.
    expect(await sendDueReminders(at("2027-03-10T15:00:00Z"))).toEqual({ sent: 0, failed: 0 });
    expect(mail.outbox).toHaveLength(3);
    expect((await db.select().from(requirementReminder)).map((r) => r.outcome)).toEqual(["sent", "sent", "sent"]);
    // Audited with the counts, never an address.
    const rows = await audits("season.due_reminders.sent");
    expect(rows).toMatchObject([{ door: "system", after: { clubDate: "2027-03-10", sent: 3, failed: 0 } }]);
    for (const email of [FAMILY_A.parent.email, FAMILY_B.parent.email]) expect(JSON.stringify(rows)).not.toContain(email);
  });

  it("asks about a required question nobody answered yet, and never one that is answered or waived, nor what was chosen", async () => {
    const { a, b, ids } = await season();
    await db.delete(requirementProgress);
    for (const id of Object.values(ids)) await db.delete(requirement).where(eq(requirement.id, id));
    const [handbook] = await db.select().from(requirement).where(eq(requirement.title, "Handbook read"));
    const choiceId = crypto.randomUUID();
    const [size] = await db.insert(requirement).values({ stepId: handbook!.stepId, kind: "question", title: "Shirt size QR31", appliesTo: "student", required: true, dueOn: "2027-03-13", position: 70,
      question: { help: null, choices: [{ id: choiceId, label: "Adult M QR32" }, { id: crypto.randomUUID(), label: "Adult L" }] } }).returning();
    await db.insert(requirementAnswer).values({ requirementId: size!.id, ...(await subjectColumns(AURELIO!.qboId, "student")), choiceId, answeredByParent: a.identity.parentId });
    for (const s of FAMILY_B.students) await db.insert(requirementProgress).values({ requirementId: size!.id, ...(await subjectColumns(s.qboId, "student")), waivedAt: new Date(), waivedReason: WAIVER_REASON });
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 1, failed: 0 });
    expect(to(b)).toEqual([]);
    const [m] = to(a);
    expect(m!.text).toContain(`Shirt size QR31 for ${AZALEA!.name}: Not answered yet.`);
    expect(m!.text).not.toContain(AURELIO!.name);
    expect(m!.text + m!.html).not.toContain("QR32");
  });

  it("fills the club's Family name field with each family's own name, never the other's, and leaves its line out for a family with none", async () => {
    const { a, b } = await season();
    await saveFamilyNameWords("requirement_due");
    const [famA, famB] = [await familyRecord(FAMILY_A.family.qboId), await familyRecord(FAMILY_B.family.qboId)];
    await db.update(family).set({ name: "Alderquist Family QF3" }).where(eq(family.id, famA));
    await db.update(family).set({ name: "Brackenmoor Family QF7" }).where(eq(family.id, famB));
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 3, failed: 0 });
    expect(to(a)).toHaveLength(1);
    expect(to(a)[0]!.text).toContain(familyLine("Alderquist Family QF3"));
    expect(to(a)[0]!.text + to(a)[0]!.html).not.toContain("QF7");
    expect(to(b)).toHaveLength(2);
    for (const m of to(b)) {
      expect(m.text).toContain(familyLine("Brackenmoor Family QF7"));
      expect(m.text + m.html).not.toContain("QF3");
    }
    // A family with no name: the line is left out.
    await db.update(family).set({ name: null }).where(eq(family.id, famB));
    await db.delete(requirementReminder);
    mail.outbox.length = 0;
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 3, failed: 0 });
    for (const m of to(b)) expect(m.text).not.toContain(FAMILY_LINE.before);
    expect(to(a)[0]!.text).toContain(familyLine("Alderquist Family QF3"));
  });

  it("says a payment's amount only from figures within freshSeconds, and points to Payments instead", async () => {
    const { b } = await season();
    await ageMoney(FAMILY_B.family.qboId, 10 * 60_000);
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 3, failed: 0 });
    const fee = to(b).find((m) => m.subject.includes("March 24"))!;
    expect(fee.text).toContain(`${FEE}: Not paid yet.`);
    expect(fee.text + fee.html).not.toContain(B_FEE_LEFT);
    expect(fee.text).toContain("http://localhost:3000/payments");
  });

  it("sends nothing while QuickBooks is connected to another company than the roster's, as before stage 3, and all again once disconnected", async () => {
    await season();
    // A connection to another company stored without a connect's refusal (from before it, or by hand); no request is made.
    await db.insert(qboConnection).values({ environment: "sandbox", clientId: "test-client-id", clientSecretCiphertext: "unused", clientSecretKeyId: "unused", realmId: "9130000000000002" });
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 0, failed: 0 });
    expect(mail.outbox).toEqual([]);
    expect(await db.select().from(requirementReminder)).toEqual([]);
    await db.update(qboConnection).set({ realmId: null });
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 3, failed: 0 });
  });

  it("sends nothing about a payment the figures can't tell about, and nothing about a paid one however old its figures", async () => {
    const { a, b } = await season();
    // B's figures are older than the worker's daily read would leave them, A's a month old: neither may be trusted to say B owes, and A's still say paid.
    await ageMoney(FAMILY_B.family.qboId, FIGURES_TELL_MS + 60_000);
    await ageMoney(FAMILY_A.family.qboId, 30 * 86_400_000);
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 2, failed: 0 });
    expect(mail.outbox.map((m) => m.subject).some((s) => s.includes("March 24"))).toBe(false);
    // No figures at all for B: the same.
    await db.delete(familyMoney).where(eq(familyMoney.familyId, await recordOfCustomer(FAMILY_B.family.qboId, "family")));
    await db.delete(requirementReminder);
    mail.outbox.length = 0;
    expect(await sendDueReminders(at("2027-03-10T10:00:00Z"))).toEqual({ sent: 2, failed: 0 });
    expect(to(b).map((m) => m.subject)).toEqual(["Due Saturday, March 13, 2027: 2 things for the club"]);
    expect(to(a).map((m) => m.subject)).toEqual([`Due Saturday, March 13, 2027: ${LOCKER}`]);
  });

  it("goes only while parent sign-ins and welcome emails are both on and mail works, from 9:00, on the two days only", async () => {
    await season();
    await switches({ welcome: false });
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 0, failed: 0 });
    await switches({ welcome: true, signin: false });
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 0, failed: 0 });
    await switches({ signin: true });
    expect(await sendDueReminders(at("2027-03-10T08:59:59Z"))).toEqual({ sent: 0, failed: 0 });
    // Not on the days in between, nor on the due date itself.
    for (const day of ["2027-03-09", "2027-03-11", "2027-03-13", "2027-03-24"]) expect(await sendDueReminders(at(`${day}T10:00:00Z`)), day).toEqual({ sent: 0, failed: 0 });
    await db.delete(setting).where(eq(setting.key, "mail.status"));
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 0, failed: 0 });
    expect(mail.outbox).toEqual([]);
    expect(await db.select().from(requirementReminder)).toEqual([]);
    await db.delete(setting).where(eq(setting.key, "mail"));
    await seedWorkingMail();
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 3, failed: 0 });
  });

  it("reads 9:00 and the day in the club's zone, never the server's", async () => {
    await season();
    // 20:00 UTC on March 9 is 10:00 on March 10 in Kiritimati, and 9:00 on March 9 in Pago Pago.
    await setZone("Pacific/Pago_Pago");
    expect(await sendDueReminders(at("2027-03-09T20:00:00Z"))).toEqual({ sent: 0, failed: 0 });
    await setZone("Pacific/Kiritimati");
    expect(await sendDueReminders(at("2027-03-09T19:59:00Z"))).toEqual({ sent: 3, failed: 0 });
    // 8:59 in Kiritimati on March 10 is too early there.
    await db.delete(requirementReminder);
    expect(await sendDueReminders(at("2027-03-09T18:59:00Z"))).toEqual({ sent: 0, failed: 0 });
  });

  it("goes to the family's guardians whose row counts at the gate and who aren't blocked", async () => {
    const { a, b } = await season();
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, a.identity.parentId));
    await db.update(guardian).set({ status: "disabled" }).where(eq(guardian.id, b.identity.guardianId));
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 0, failed: 0 });
    expect(mail.outbox).toEqual([]);
  });

  // A reminder asks them to sign in: it goes only to guardians the gate would let in (guardianRowCounts()), so none to
  // a family with no active student while the club asks for one, though nothing closed its rows.
  it("goes to no guardian of a family with no active student while the club asks for one", async () => {
    await season();
    await db.update(student).set({ active: false }).where(eq(student.familyId, await recordOfCustomer(FAMILY_B.family.qboId, "family")));
    // Off: B is reminded of its own family's two, as before.
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 3, failed: 0 });
    await db.delete(requirementReminder); mail.outbox.length = 0;
    await switches({ requireActiveStudents: true });
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 1, failed: 0 });
    expect(mail.outbox.map((m) => m.to)).toEqual([FAMILY_A.parent.email]);
    expect((await db.select({ status: guardian.status }).from(guardian)).every((g) => g.status !== "disabled")).toBe(true);
    // Whatever the shape names (stage 5's slice P2: students are always the portal's own), it stays in force: B is not
    // reminded. The shape is stored alone, bringing nothing into step.
    for (const stale of [{ kind: "flat", memberTypeIds: ["F"] }, { ...P_SHAPE, studentTypeId: null }]) {
      await db.delete(requirementReminder); mail.outbox.length = 0;
      await db.update(setting).set({ value: stale }).where(eq(setting.key, SHAPE_KEY));
      await sendDueReminders(at(WAKE));
      expect(mail.outbox.map((m) => m.to)).not.toContain(FAMILY_B.parent.email);
    }
  });

  it("claims each email before sending it, so two wakes at once send it once, and tries a failed one again after 15 minutes", async () => {
    const { a, b } = await season();
    mail.failFor.add(FAMILY_B.parent.email);
    const [one, two] = await Promise.all([sendDueReminders(at(WAKE)), sendDueReminders(at(WAKE))]);
    expect(one.sent + two.sent).toBe(1);
    expect(one.failed + two.failed).toBe(2);
    expect(to(a)).toHaveLength(1);
    mail.failFor.clear();
    expect(await sendDueReminders(at("2027-03-10T09:40:00Z"))).toEqual({ sent: 0, failed: 0 });
    expect(await sendDueReminders(at("2027-03-10T09:46:00Z"))).toEqual({ sent: 2, failed: 0 });
    expect(to(b)).toHaveLength(2);
    expect(await sendDueReminders(at("2027-03-10T10:30:00Z"))).toEqual({ sent: 0, failed: 0 });
    expect((await db.select().from(requirementReminder)).map((r) => r.outcome)).toEqual(["sent", "sent", "sent"]);
    // Each claim names the app's own family (stage 2 of the app-owned families spec).
    const [famA, famB] = [await recordOfCustomer(FAMILY_A.family.qboId, "family"), await recordOfCustomer(FAMILY_B.family.qboId, "family")];
    expect((await db.select().from(requirementReminder)).map((r) => r.familyId === famA ? "A" : r.familyId === famB ? "B" : "?").sort()).toEqual(["A", "B", "B"]);
    // What the Health page reads: the day, and what went and failed on it.
    expect(await lastDueReminders()).toMatchObject({ day: "2027-03-10", sent: 3, failed: 2, lastSentAt: "2027-03-10T09:46:00.000Z", lastFailedAt: "2027-03-10T09:30:00.000Z" });
  });

  it("adds up two wakes that note the day at once: neither's counts are lost", async () => {
    // Yesterday's record: whichever wake writes first starts the new day, and the other adds to it.
    await db.insert(setting).values({ key: DUE_REMINDERS_KEY,
      value: { day: "2027-03-09", at: "2027-03-09T09:31:00.000Z", sent: 5, failed: 4, lastSentAt: "2027-03-09T09:30:00.000Z", lastFailedAt: "2027-03-09T09:31:00.000Z" } });
    // The record's row is held, so both wakes are at the record before either can write: the overlap is made, not hoped for.
    let release!: () => void, holding!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const holds = new Promise<void>((resolve) => { holding = resolve; });
    const holder = db.transaction(async (tx) => {
      await tx.select().from(setting).where(eq(setting.key, DUE_REMINDERS_KEY)).for("update");
      holding();
      await held;
    });
    await holds;
    const one = db.transaction((tx) => noteLook(tx, "2027-03-10", { sent: 1, failed: 0 }, at("2027-03-10T09:30:00Z")));
    const two = db.transaction((tx) => noteLook(tx, "2027-03-10", { sent: 0, failed: 2 }, at("2027-03-10T09:31:00Z")));
    await untilALockIsAwaited(15_000, 2);
    release();
    await Promise.all([holder, one, two]);
    expect(await lastDueReminders()).toMatchObject({ day: "2027-03-10", sent: 1, failed: 2, lastSentAt: "2027-03-10T09:30:00.000Z", lastFailedAt: "2027-03-10T09:31:00.000Z" });
  });

  it("runs on the worker's wake, which says so when it sent something", async () => {
    await season();
    expect((await runDueJobs(at("2027-03-10T10:00:00Z"))).ran).toContainEqual({ job: DUE_REMINDERS_JOB, ok: true });
    expect((await runDueJobs(at("2027-03-10T10:01:00Z"))).ran.map((r) => r.job)).not.toContain(DUE_REMINDERS_JOB);
    expect(mail.outbox.filter((m) => m.subject.startsWith("Due "))).toHaveLength(3);
  });

  // Since stage 4's slice M8 a switch an Admin asks for reaches this clear (company-change-step5). Since slice M7a the clear
  // a change of company runs keeps the seasons' records (open question 16): it was "forgets every claim" while the
  // clear removed the families they name.
  it("keeps every claim in the clear a change of company would run, as the families they name are kept", async () => {
    await season();
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 3, failed: 0 });
    const claims = await db.select().from(requirementReminder).orderBy(requirementReminder.id);
    expect(claims).toHaveLength(3);
    expect(await clearRosterOfOtherCompany("2222", { actor: { door: "system", id: null, label: "test" }, ip: null })).toBe(true);
    expect(await db.select().from(requirementReminder).orderBy(requirementReminder.id)).toEqual(claims);
    expect(await audits("season.records.cleared")).toEqual([]);
  });
});

/**
 * Lent pieces in the same emails (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 4; slice L4). season()
 * makes A owe one thing on March 13 and B two then and one on March 24; seedTwoFamilies()' own loans are ended here.
 */
describe("the reminders before a lent piece goes back", () => {
  const FOURTEEN = "2027-03-24", THREE = "2027-03-13";
  async function lent() {
    const seeded = await season();
    const staff = (await seedStaff({ email: "lender@club.example" })).id;
    await endLoan(seeded.a.lent!.loanId, staff);
    await endLoan(seeded.b.lent!.loanId, staff);
    await lending(true);
    const { pieces } = await seedLentItem("Marching jacket QL1", ["9", "114", "115"], { staffNote: "Torn cuff QL2", size: "M" });
    const give = async (number: string, studentQboId: string, backBy: string | null) => {
      const id = await seedLoan(pieces[number]!, studentQboId, staff);
      await db.update(lentLoan).set({ backBy }).where(eq(lentLoan.id, id));
      return id;
    };
    return { ...seeded, staff, give };
  }
  /** Nothing of the season is due: only pieces are left to remind of. */
  const nothingAsked = (ids: Record<string, string>) => db.update(requirement).set({ dueOn: null }).where(inArray(requirement.id, Object.values(ids)));

  it("one email holds a requirement and a piece due the same day, the requirement first, with the way to Family and the season", async () => {
    const { a, b, give } = await lent();
    await give("114", AURELIO!.qboId, THREE);
    await give("9", BEATRIX!.qboId, FOURTEEN);
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 3, failed: 0 });
    const [m, ...more] = to(a);
    expect(more).toEqual([]);
    expect(m!.subject).toBe("Due Saturday, March 13, 2027: 2 things for the club");
    const at1 = m!.text.indexOf(`${LOCKER} for ${AURELIO!.name}: Not done yet.`), at2 = m!.text.indexOf("Marching jacket QL1 114, for Aurelio: bring it back.");
    expect(at1).toBeGreaterThan(0);
    expect(at2).toBeGreaterThan(at1);
    expect(m!.text).toContain("You can see what your students have here: http://localhost:3000/family");
    expect(m!.text).toContain("Everything the club asks this season is here: http://localhost:3000/season");
    // B's piece is in B's email of its own day alone; no staff note, and nothing of the other family.
    expect(to(b).filter((x) => x.text.includes("Marching jacket QL1 9")).map((x) => x.subject)).toEqual(["Due Wednesday, March 24, 2027: 2 things for the club"]);
    expect(to(b).find((x) => x.subject.includes("March 13"))!.text).not.toContain("/family");
    for (const x of mail.outbox) expect(x.text + x.html).not.toContain("QL2");
    for (const x of to(b)) for (const marker of a.markers) expect(x.text + x.html).not.toContain(marker);
    expect(to(a).map((x) => x.text + x.html).join()).not.toContain("Beatrix");
  });

  it.each([["with a season and nothing of it due", false], ["with no current season", true]])("goes for pieces alone, %s: the season is left out, and the push opens Family", async (_name, noSeason) => {
    const { a, ids, give } = await lent();
    await nothingAsked(ids);
    if (noSeason) await db.update(seasonTable).set({ isCurrent: false });
    await give("114", AURELIO!.qboId, FOURTEEN);
    expect(await turnOnMine({ ...a.identity, ip: null }, { endpoint: "https://fcm.googleapis.com/fcm/send/device-a", keys: { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 9).toString("base64url") } }, undefined)).toMatchObject({ ok: true });
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 1, failed: 0 });
    const [m] = to(a);
    expect(m!.subject).toBe("Due Wednesday, March 24, 2027: Marching jacket QL1 114");
    expect(m!.text).toContain("something the club asks of your family is due Wednesday, March 24, 2027, 14 days from now.");
    expect(m!.text).toContain("Marching jacket QL1 114, for Aurelio: bring it back.");
    expect(m!.text).toContain("http://localhost:3000/family");
    for (const never of ["/season", "/payments"]) expect(m!.text + m!.html).not.toContain(never);
    const pushes = await db.select().from(pushSend);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ kind: "due", path: "/family" });
  });

  it("leaves out a piece taken back before the send, and sends nothing with nothing left, on the day itself or after, or while lending is off", async () => {
    const { ids, staff, give } = await lent();
    await nothingAsked(ids);
    const one = await give("114", AURELIO!.qboId, FOURTEEN);
    await give("115", AURELIO!.qboId, FOURTEEN);
    await endLoan(one, staff);
    await lending(false);
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 0, failed: 0 });
    await lending(true);
    for (const day of ["2027-03-11", FOURTEEN, "2027-03-25"]) expect(await sendDueReminders(at(`${day}T10:00:00Z`)), day).toEqual({ sent: 0, failed: 0 });
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 1, failed: 0 });
    expect(mail.outbox[0]!.text).toContain("QL1 115");
    expect(mail.outbox[0]!.text).not.toContain("QL1 114");
    await db.delete(requirementReminder); mail.outbox.length = 0;
    await db.update(lentLoan).set({ endedOn: "2027-03-10", endedHow: "returned", endedBy: staff }).where(isNull(lentLoan.endedOn));
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 0, failed: 0 });
  });

  it("follows a changed date: moved later it is reminded again before the new day, and with its date off never", async () => {
    const { ids, give } = await lent();
    await nothingAsked(ids);
    const later = await give("114", AURELIO!.qboId, FOURTEEN), off = await give("9", BEATRIX!.qboId, FOURTEEN);
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 2, failed: 0 });
    await db.update(lentLoan).set({ backBy: "2027-04-07" }).where(eq(lentLoan.id, later));
    await db.update(lentLoan).set({ backBy: null }).where(eq(lentLoan.id, off));
    expect(await sendDueReminders(at("2027-03-21T10:00:00Z"))).toEqual({ sent: 0, failed: 0 }); // 3 days before the old day
    expect(await sendDueReminders(at("2027-03-24T10:00:00Z"))).toEqual({ sent: 1, failed: 0 });
    expect(await sendDueReminders(at("2027-04-04T10:00:00Z"))).toEqual({ sent: 1, failed: 0 });
    expect(mail.outbox.slice(2).map((m) => [m.to, m.subject])).toEqual([1, 2].map(() => [FAMILY_A.parent.email, "Due Wednesday, April 7, 2027: Marching jacket QL1 114"]));
  });

  it("goes to a moved student's new family, never the old one", async () => {
    const { a, b, ids, give } = await lent();
    await nothingAsked(ids);
    await give("114", AURELIO!.qboId, FOURTEEN);
    await db.update(student).set({ familyId: b.identity.familyId }).where(eq(student.id, (await subjectColumns(AURELIO!.qboId, "student")).studentId as never));
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 1, failed: 0 });
    expect(to(a)).toEqual([]);
    expect(to(b)[0]!.text).toContain("Marching jacket QL1 114, for Aurelio: bring it back.");
  });

  it("is sent once by two wakes at once, and tried again after a failure", async () => {
    const { ids, give } = await lent();
    await nothingAsked(ids);
    await give("114", AURELIO!.qboId, FOURTEEN);
    mail.failFor.add(FAMILY_A.parent.email);
    const both = await Promise.all([sendDueReminders(at(WAKE)), sendDueReminders(at(WAKE))]);
    expect(both.reduce((n, r) => n + r.failed, 0)).toBe(1);
    mail.failFor.clear();
    expect(await sendDueReminders(at("2027-03-10T09:46:00Z"))).toEqual({ sent: 1, failed: 0 });
    expect(await sendDueReminders(at("2027-03-10T10:30:00Z"))).toEqual({ sent: 0, failed: 0 });
  });

  /** A requirement to bring lent items back (slice L5), in the current season unless `stepId` says another's. */
  const ask = async (o: Partial<typeof requirement.$inferInsert> = {}) => {
    const [handbook] = await db.select().from(requirement).where(eq(requirement.title, "Handbook read"));
    const [r] = await db.insert(requirement).values({ stepId: handbook!.stepId, kind: "return", returnOf: "uniform", title: BRING, required: true, appliesTo: "student", covers: "everyone", dueOn: FOURTEEN, position: 80, ...o }).returning();
    return r!.id;
  };
  const BRING = "Bring back your uniform QR31";
  /** Aurelio's jacket and trombone, both back 14 days from now, with nothing else of the season due. */
  async function jacketAndHorn() {
    const seeded = await lent();
    await nothingAsked(seeded.ids);
    const { pieces } = await seedLentItem("Trombone QL3", ["7"], { sort: "instrument", staffNote: "Slide sticks QL4" });
    const jacket = await seeded.give("114", AURELIO!.qboId, FOURTEEN), horn = await seedLoan(pieces["7"]!, AURELIO!.qboId, seeded.staff);
    await db.update(lentLoan).set({ backBy: FOURTEEN }).where(eq(lentLoan.id, horn));
    return { ...seeded, jacket, horn };
  }
  const JACKET = "Marching jacket QL1 114, for Aurelio: bring it back.", HORN = "Trombone QL3 7, for Aurelio: bring it back.", LINE = `${BRING} for ${AURELIO!.name}: 1 uniform piece to bring back.`;

  it("a requirement speaks for the pieces it asks for: its line and the trombone's, no jacket's, with both ways", async () => {
    const { a, b } = await jacketAndHorn();
    await ask();
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 1, failed: 0 });
    const [m] = to(a);
    expect(m!.subject).toBe("Due Wednesday, March 24, 2027: 2 things for the club");
    for (const words of [LINE, HORN, "http://localhost:3000/family", "http://localhost:3000/season"]) expect(m!.text).toContain(words);
    for (const never of ["Marching jacket", "QL2", "QL4", "/payments", ...b.markers]) expect(m!.text + m!.html).not.toContain(never);
    // Nobody of B's has anything out, so B hears nothing.
    expect(to(b)).toEqual([]);
  });

  it("is sent alone with nothing else due, once, and its push opens the season page", async () => {
    const { a, ids, give } = await lent();
    await nothingAsked(ids);
    await give("114", AURELIO!.qboId, null);
    await ask();
    expect(await turnOnMine({ ...a.identity, ip: null }, { endpoint: "https://fcm.googleapis.com/fcm/send/device-r", keys: { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 9).toString("base64url") } }, undefined)).toMatchObject({ ok: true });
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 1, failed: 0 });
    expect(await sendDueReminders(at("2027-03-10T10:30:00Z"))).toEqual({ sent: 0, failed: 0 });
    expect(to(a)[0]!.subject).toBe(`Due Wednesday, March 24, 2027: ${BRING}`);
    expect(to(a)[0]!.text).toContain(LINE);
    expect((await db.select().from(pushSend)).map((p) => [p.kind, p.path])).toEqual([["due", "/season"]]);
  });

  it("leaves a piece lost before the send out of both: its own line and the requirement's", async () => {
    const { a, staff, jacket, horn } = await jacketAndHorn();
    await ask();
    await seedLost(jacket, staff);
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 1, failed: 0 });
    expect(to(a)[0]!.text).toContain(HORN);
    for (const never of ["Marching jacket", BRING, "lost"]) expect(to(a)[0]!.text).not.toContain(never);
    await db.delete(requirementReminder); mail.outbox.length = 0;
    await seedLost(horn, staff);
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 0, failed: 0 });
  });

  it("tells each family of its own student and count alone, when both are owed the same requirement on the same day", async () => {
    const { a, b, ids, give } = await lent();
    await nothingAsked(ids);
    await give("114", AURELIO!.qboId, FOURTEEN); await give("115", AURELIO!.qboId, FOURTEEN); await give("9", BARNABY!.qboId, null);
    const only = await ask({ title: "Quillfeather cape back QR32", covers: "chosen" });
    await db.insert(requirementCover).values({ requirementId: only, ...(await subjectColumns(AURELIO!.qboId, "student")) });
    await ask();
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 2, failed: 0 });
    const [mine] = to(a), [theirs] = to(b);
    expect(mine!.text).toContain(`${BRING} for ${AURELIO!.name}: 2 uniform pieces to bring back.`);
    expect(mine!.text).toContain("Quillfeather cape back QR32");
    expect(theirs!.text).toContain(`${BRING} for ${BARNABY!.name}: 1 uniform piece to bring back.`);
    for (const never of ["QR32", "Aurelio", "2 uniform pieces", ...a.markers]) expect(theirs!.text + theirs!.html).not.toContain(never);
    for (const never of ["Barnaby", "1 uniform piece", ...b.markers]) expect(mine!.text + mine!.html).not.toContain(never);
  });

  it("never reminds a student never lent anything, one who gave it all back, or one with only another sort out", async () => {
    const { staff, jacket, horn } = await jacketAndHorn();
    await db.update(lentLoan).set({ backBy: null }).where(eq(lentLoan.id, horn));
    await endLoan(jacket, staff);
    await ask();
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 0, failed: 0 });
  });

  it("waived for the student, leaves out the pieces it would speak for too: no email with nothing else due", async () => {
    const { staff, horn } = await jacketAndHorn();
    const id = await ask();
    await db.insert(requirementProgress).values({ requirementId: id, ...(await subjectColumns(AURELIO!.qboId, "student")), waivedAt: new Date(), waivedReason: "Lost QL5" });
    await endLoan(horn, staff);
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 0, failed: 0 });
    // Optional and waived, the same.
    await db.update(requirement).set({ required: false }).where(eq(requirement.id, id));
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 0, failed: 0 });
  });

  it.each([
    ["in a season that isn't current", async () => { const [old] = await db.insert(seasonTable).values({ name: "Last year", isCurrent: false }).returning(); const [step] = await db.insert(seasonStep).values({ seasonId: old!.id, name: "End", position: 0 }).returning(); await ask({ stepId: step!.id }); }],
    ["not asked of that student", async () => { const id = await ask({ covers: "chosen" }); await db.insert(requirementCover).values({ requirementId: id, ...(await subjectColumns(AZALEA!.qboId, "student")) }); }],
    ["for another sort", async () => { await db.update(lentLoan).set({ endedOn: "2027-03-09", endedHow: "returned", endedBy: (await db.select().from(lentLoan))[0]!.lentBy }).where(inArray(lentLoan.id, (await db.select({ id: lentLoan.id }).from(lentLoan).innerJoin(lentPiece, eq(lentPiece.id, lentLoan.pieceId)).where(eq(lentPiece.number, "7"))).map((l) => l.id))); await ask({ returnOf: "instrument" }); }],
    ["due another day", async () => { await ask({ dueOn: "2027-03-25" }); }],
    ["optional", async () => { await ask({ required: false }); }],
  ] as const)("leaves the jacket its own line when the requirement is %s", async (_name, asking) => {
    const { a } = await jacketAndHorn();
    await asking();
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 1, failed: 0 });
    expect(to(a)[0]!.text).toContain(JACKET);
    expect(to(a)[0]!.text).not.toContain(BRING);
  });

  it("due on another day than the piece, each has its reminders, the later naming only what is still out", async () => {
    const { a, ids, staff, give } = await lent();
    await nothingAsked(ids);
    const one = await give("114", AURELIO!.qboId, FOURTEEN), two = await give("115", AURELIO!.qboId, FOURTEEN);
    await ask({ dueOn: "2027-03-28" });
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 1, failed: 0 });
    expect(to(a)[0]!.text).not.toContain(BRING);
    expect(await sendDueReminders(at("2027-03-14T10:00:00Z"))).toEqual({ sent: 1, failed: 0 });
    expect(to(a)[1]!.text).toContain(`${BRING} for ${AURELIO!.name}: 2 uniform pieces to bring back.`);
    await endLoan(one, staff);
    expect(await sendDueReminders(at("2027-03-25T10:00:00Z"))).toEqual({ sent: 1, failed: 0 });
    expect(to(a)[2]!.text).toContain(LINE);
    await db.delete(requirementReminder);
    await endLoan(two, staff);
    expect(await sendDueReminders(at("2027-03-25T10:00:00Z"))).toEqual({ sent: 0, failed: 0 });
  });

  it("while lending is off, says nothing of it", async () => {
    await jacketAndHorn();
    await ask();
    await lending(false);
    expect(await sendDueReminders(at(WAKE))).toEqual({ sent: 0, failed: 0 });
  });
});
