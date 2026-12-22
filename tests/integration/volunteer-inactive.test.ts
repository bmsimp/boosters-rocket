import { describe, it, expect, beforeEach, vi } from "vitest";

type Msg = { to: string; subject: string; text: string; html: string; attachments?: { filename: string; content: string }[] };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[], failing: false }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => {
  if (mail.failing) throw new Error("refused");
  mail.outbox.push(m);
} }));

import { asc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, guardian, parent, student, volunteerCredit, volunteerSignup, volunteerWaitlist } from "@/lib/db/schema";
import type { ParentIdentity } from "@/lib/auth/resolve";
import type { ParentCtx } from "@/lib/guards";
import { changeByHand, makeActiveByHand } from "@/lib/families/by-hand";
import { getParentSettings, putParentSettings } from "@/lib/parents/settings";
import { setPartInUse } from "@/lib/settings/parts";
import { runDueJobs } from "@/lib/jobs/runner";
import { freeInactivePlaces, INACTIVE_PLACES_BATCH, INACTIVE_PLACES_JOB } from "@/lib/volunteer/inactive";
import { loadMyVolunteering, signUpForShift } from "@/lib/volunteer/my-volunteer";
import { runWaitlist } from "@/lib/volunteer/waitlist";
import { RECORDS_LOCK } from "@/lib/families/records-lock";
import { recordOfCustomer } from "../helpers/app-records";
import { accountingOff, resetDb, seedStaff, seedWorkingMail, untilALockIsAwaited } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedTwoFamilies } from "../helpers/parent";
import { seedCheckIn, seedEvent, seedOutsideCredit, seedSignup, seedWait, shiftAround } from "../helpers/volunteer";

/**
 * The places of a student or a family made inactive (issue #332), freed by the worker's step before the waitlist's.
 * With no books here; the ways a record goes inactive with QuickBooks on are in volunteer-inactive-quickbooks.test.ts.
 */
vi.setConfig({ testTimeout: 60_000 });
const [AURELIO, AZALEA] = FAMILY_A.students, [BARNABY] = FAMILY_B.students;
const ctxOf = (identity: ParentIdentity): ParentCtx => ({ ...identity, ip: "203.0.113.50" });
const audits = async (action: string) => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action === action);
const live = async () => (await db.select().from(volunteerSignup).where(isNull(volunteerSignup.cancelledAt))).map((s) => s.id).sort();
const studentId = async (s: { qboId: string }) => String(await recordOfCustomer(s.qboId, "student"));
const familyId = async (f: { family: { qboId: string } }) => String(await recordOfCustomer(f.family.qboId, "family"));
const FULL = { ok: false, errors: ["Sorry, that shift is full now."] };

let s: Awaited<ReturnType<typeof scene>>;
/** Both families, working mail and no books; the places the fixture seeds are there already, and stay as they are unless said. */
async function scene() {
  const { a, b } = await seedTwoFamilies();
  await seedWorkingMail();
  await db.delete(volunteerWaitlist);
  await accountingOff();
  const staff = await seedStaff({ email: "registrar@club.org", admin: true });
  const op = { actor: { door: "staff" as const, id: staff.id, label: staff.email }, ip: null, permission: "Roster.Family.ReadWrite" };
  return { A: ctxOf(a.identity), B: ctxOf(b.identity), op };
}
beforeEach(async () => { await resetDb(); mail.outbox.length = 0; mail.failing = false; s = await scene(); });

/** One shift at Fall Festival, still to come. */
const shiftToCome = async (places = 1, name = "Fall Festival") => (await seedEvent({ name, location: "Main gym", inDays: 30, shifts: [{ places }] })).shifts[0]!;
const forStudent = (shiftId: string, student = AURELIO!) => seedSignup({ shiftId, familyQboId: FAMILY_A.family.qboId, signedUpBy: s.A.parentId, student });
const forGuardian = (shiftId: string) => seedSignup({ shiftId, familyQboId: FAMILY_A.family.qboId, signedUpBy: s.A.parentId, guardianName: FAMILY_A.parent.name });
const studentOff = async (student = AURELIO!) => expect(await changeByHand({ op: "deactivate_student", studentId: await studentId(student) }, s.op)).toMatchObject({ ok: true });
const familyOff = async () => expect(await changeByHand({ op: "deactivate_family", familyId: await familyId(FAMILY_A) }, s.op)).toMatchObject({ ok: true });
/** The shift as family B's Volunteer page has it. */
const asBSees = async (shiftId: string) => (await loadMyVolunteering(s.B)).events.flatMap((e) => e.shifts).find((x) => x.id === shiftId);

describe("a student made inactive", () => {
  it("their full one-place shift reads open once the worker has run, and the guardian who signed them up is told", async () => {
    const shift = await shiftToCome(), place = await forStudent(shift.id), before = await live();
    await studentOff();
    expect(await asBSees(shift.id)).toMatchObject({ filled: 1, state: "full" });

    const { ran } = await runDueJobs();
    expect(await asBSees(shift.id)).toMatchObject({ filled: 0, state: "open" });
    expect(ran).toContainEqual({ job: INACTIVE_PLACES_JOB, ok: true });
    // Every other place stays: another student's, another family's, and the one Aurelio is checked in on.
    expect(await live()).toEqual(before.filter((id) => id !== place.id));
    const told = mail.outbox.filter((m) => m.subject.startsWith("Your place has been freed"));
    expect(told.map((m) => [m.to, m.subject])).toEqual([[FAMILY_A.parent.email, "Your place has been freed: Fall Festival"]]);
    expect(told[0]!.text).toContain(`${AURELIO!.name}'s place on a shift at Fall Festival (Concessions) has been freed, because ${AURELIO!.name} is no longer active in the club's records.`);
    expect(told[0]!.text).toContain("If this is a surprise, please contact Pat Organizer (pat.organizer@club.example). Your other sign-ups are here:");
    expect(told[0]!.attachments![0]!.content).toContain("METHOD:CANCEL");
    const [row, ...more] = await audits("volunteer.signup.inactive");
    expect(more).toEqual([]);
    expect(row).toMatchObject({ door: "system", actorId: null, targetType: "student", targetId: await studentId(AURELIO!),
      before: { signups: [{ id: place.id, familyId: await familyId(FAMILY_A), studentId: await studentId(AURELIO!), shiftId: shift.id, event: "Fall Festival" }] }, after: { freed: 1, guardiansTold: 1 } });

    // A second run frees nothing and emails nobody.
    mail.outbox.length = 0;
    expect(await freeInactivePlaces()).toEqual({ freed: 0, sent: 0, failed: 0 });
    expect(mail.outbox).toEqual([]);
    expect(await audits("volunteer.signup.inactive")).toHaveLength(1);
  });

  it("leaves another student of the family, and a guardian's own place, alone", async () => {
    const shift = await shiftToCome(3), gone = await forStudent(shift.id), sister = await forStudent(shift.id, AZALEA!), own = await forGuardian(shift.id);
    await studentOff();
    expect(await freeInactivePlaces()).toMatchObject({ freed: 1 });
    expect(await live()).toEqual(expect.arrayContaining([sister.id, own.id]));
    expect(await live()).not.toContain(gone.id);
  });

  it("gives no link to a guardian who can't sign in without an active student", async () => {
    await db.transaction(async (tx) => putParentSettings(tx, { ...(await getParentSettings(tx)), requireActiveStudents: true }));
    const shift = await shiftToCome();
    await forStudent(shift.id);
    for (const x of FAMILY_A.students) await studentOff(x);
    expect(await freeInactivePlaces()).toEqual({ freed: 1, sent: 1, failed: 0 });
    expect(mail.outbox[0]!.text).toContain("If this is a surprise, please contact Pat Organizer (pat.organizer@club.example).");
    expect(`${mail.outbox[0]!.text} ${mail.outbox[0]!.html}`).not.toMatch(/Your other sign-ups|\/volunteer/);
  });
});

it("gives no link while the club's parent sign-ins are off", async () => {
  await db.transaction(async (tx) => putParentSettings(tx, { ...(await getParentSettings(tx)), signin: false }));
  await forStudent((await shiftToCome()).id);
  await studentOff();
  expect(await freeInactivePlaces()).toEqual({ freed: 1, sent: 1, failed: 0 });
  expect(mail.outbox[0]!.text).not.toMatch(/Your other sign-ups|\/volunteer/);
});

describe("a family made inactive", () => {
  it("frees a student's place and a guardian's own, each email in its own words and with no link", async () => {
    const one = await shiftToCome(1), two = await shiftToCome(1, "Spring Gala");
    await forStudent(one.id);
    await forGuardian(two.id);
    const others = (await db.select().from(volunteerSignup).where(eq(volunteerSignup.familyId, await recordOfCustomer(FAMILY_B.family.qboId, "family")))).map((x) => x.id);
    await familyOff();
    expect(await freeInactivePlaces()).toEqual({ freed: 2, sent: 2, failed: 0 });
    for (const id of [one.id, two.id]) expect(await asBSees(id)).toMatchObject({ filled: 0, state: "open" });
    expect(await live()).toEqual(expect.arrayContaining(others));
    expect(mail.outbox.map((m) => m.to)).toEqual([FAMILY_A.parent.email, FAMILY_A.parent.email]);
    const said = mail.outbox.map((m) => m.text).join("\n");
    expect(said).toContain(`${AURELIO!.name}'s place on a shift at Fall Festival (Concessions) has been freed, because ${AURELIO!.name} is no longer active in the club's records.`);
    expect(said).toContain("Your place on a shift at Spring Gala (Concessions) has been freed, because your family is no longer active in the club's records.");
    expect(said).not.toMatch(/Your other sign-ups|\/volunteer/);
    const rows = await audits("volunteer.signup.inactive");
    expect(rows.map((r) => [r.targetType, r.targetId, r.after])).toEqual([["family", await familyId(FAMILY_A), { freed: 2, guardiansTold: 2 }]]);
  });
});

describe("what is kept", () => {
  it("a shift under way, a cancelled one, a checked-in place and all credit", async () => {
    const t = shiftAround(new Date(), 10, 60);
    const { shifts: [now] } = await seedEvent({ name: "Under way", onDate: t.onDate, shifts: [{ startsAt: t.startsAt, endsAt: t.endsAt }] });
    const { shifts: [off] } = await seedEvent({ name: "Called off", shifts: [{ cancelled: true }] });
    const done = await shiftToCome();
    await forStudent(now!.id); await forStudent(off!.id);
    const checkedIn = await forStudent(done.id);
    await seedCheckIn({ signupId: checkedIn.id, familyQboId: FAMILY_A.family.qboId, by: s.A.parentId });
    const [hours] = (await db.select().from(volunteerCredit)).flatMap((c) => (c.requirementId ? [c.requirementId] : []));
    await seedOutsideCredit({ familyQboId: FAMILY_A.family.qboId, requirementId: hours!, minutes: 60 });
    const before = await live(), credit = await db.select().from(volunteerCredit).orderBy(asc(volunteerCredit.id));
    await familyOff();
    expect(await freeInactivePlaces()).toEqual({ freed: 0, sent: 0, failed: 0 });
    expect(await live()).toEqual(before);
    expect(await db.select().from(volunteerCredit).orderBy(asc(volunteerCredit.id))).toEqual(credit);
    expect(mail.outbox).toEqual([]);
  });

  it("the places of a record made active again before the step runs", async () => {
    const shift = await shiftToCome(), place = await forStudent(shift.id);
    await studentOff();
    expect(await makeActiveByHand({ studentId: await studentId(AURELIO!) }, s.op)).toMatchObject({ ok: true });
    expect(await freeInactivePlaces()).toEqual({ freed: 0, sent: 0, failed: 0 });
    expect(await live()).toContain(place.id);
  });
});

it("a record made active again while the step waits for the records lock keeps its place", async () => {
  const shift = await shiftToCome(), place = await forStudent(shift.id);
  await studentOff();
  const id = await recordOfCustomer(AURELIO!.qboId, "student");
  let step!: ReturnType<typeof freeInactivePlaces>;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${RECORDS_LOCK})`);
    step = freeInactivePlaces(); // it has seen the student inactive once it waits here
    await untilALockIsAwaited();
    await tx.update(student).set({ active: true }).where(eq(student.id, id));
  });
  expect(await step).toEqual({ freed: 0, sent: 0, failed: 0 });
  expect(await live()).toContain(place.id);
});

describe("with someone waiting", () => {
  it("the freed place goes to them in the same wake", async () => {
    const shift = await shiftToCome();
    await forStudent(shift.id);
    await seedWait({ shiftId: shift.id, familyQboId: FAMILY_B.family.qboId, askedBy: s.B.parentId, student: BARNABY! });
    await studentOff();
    await runDueJobs();
    const held = (await db.select().from(volunteerSignup).where(eq(volunteerSignup.shiftId, shift.id))).filter((x) => x.cancelledAt === null);
    expect(held.map((x) => x.fillerName)).toEqual([BARNABY!.name]);
  });

  it("a newcomer doesn't get it between the two steps", async () => {
    const shift = await shiftToCome();
    await forStudent(shift.id);
    await seedWait({ shiftId: shift.id, familyQboId: FAMILY_B.family.qboId, askedBy: s.B.parentId, student: BARNABY! });
    await studentOff();
    const holders = async () => (await db.select().from(volunteerSignup).where(eq(volunteerSignup.shiftId, shift.id))).filter((x) => x.cancelledAt === null).map((x) => x.fillerName);
    // Freed, and not given yet: it is held for the line, so a newcomer is refused.
    expect(await freeInactivePlaces()).toMatchObject({ freed: 1 });
    expect(await holders()).toEqual([]);
    expect(await signUpForShift(s.A, shift.id, "me")).toEqual(FULL);
    expect(await runWaitlist()).toMatchObject({ given: 1 });
    expect(await holders()).toEqual([BARNABY!.name]);
  });
});

describe("who is told", () => {
  it.each([["blocked", () => db.update(parent).set({ blocked: true }).where(eq(parent.id, s.A.parentId))],
    ["removed", () => db.update(guardian).set({ status: "disabled" }).where(eq(guardian.parentId, s.A.parentId))]] as const)("a %s guardian isn't, and the place is freed", async (_name, cutOff) => {
    const shift = await shiftToCome(), place = await forStudent(shift.id);
    await cutOff();
    await studentOff();
    expect(await freeInactivePlaces()).toEqual({ freed: 1, sent: 0, failed: 0 });
    expect(await live()).not.toContain(place.id);
    expect(mail.outbox).toEqual([]);
  });

  it("an email that fails leaves the place freed, and isn't sent again", async () => {
    const shift = await shiftToCome(), place = await forStudent(shift.id);
    await studentOff();
    mail.failing = true;
    expect(await freeInactivePlaces()).toEqual({ freed: 1, sent: 0, failed: 1 });
    mail.failing = false;
    expect(await freeInactivePlaces()).toEqual({ freed: 0, sent: 0, failed: 0 });
    expect(await live()).not.toContain(place.id);
    expect(mail.outbox).toEqual([]);
  });
});

it("runs while volunteering is coming soon", async () => {
  const shift = await shiftToCome();
  await forStudent(shift.id);
  await setPartInUse("volunteering", false, { ...s.op, permission: "Settings.Parts.ReadWrite" } as never);
  await studentOff();
  expect(await freeInactivePlaces()).toMatchObject({ freed: 1 });
});

it("stops for the wake once a batch is freed, and carries on at the next", async () => {
  for (let i = 0; i < INACTIVE_PLACES_BATCH; i++) await forStudent((await shiftToCome(1, `Car wash ${i}`)).id);
  await forStudent((await shiftToCome(1, "Bake sale")).id, AZALEA!);
  await studentOff(); await studentOff(AZALEA!);
  expect(await freeInactivePlaces()).toMatchObject({ freed: INACTIVE_PLACES_BATCH });
  expect(await freeInactivePlaces()).toMatchObject({ freed: 1 });
  expect(await freeInactivePlaces()).toMatchObject({ freed: 0 });
});
