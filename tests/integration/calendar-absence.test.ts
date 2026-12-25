import { describe, it, expect, beforeEach, vi } from "vitest";

type Msg = { to: string; subject: string; text: string; html: string };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[], refuse: new Set<string>() }));
vi.mock("@/lib/mail/senders", async () => {
  const { MailSendError } = await import("@/lib/mail/types");
  return {
    SMTP_PASSWORD_AAD: "mail:smtp-password",
    buildSender: async () => async (m: Msg) => {
      if (mail.refuse.has(m.to)) throw new MailSendError("The mail server refused this address. (550)", true);
      mail.outbox.push(m);
    },
  };
});

import { and, asc, eq } from "drizzle-orm";
import { asParent, asStaff, pageOutcome, renderPage, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { absenceMail, auditLog, clubEvent, clubGroupMember, eventAbsence, eventAttendance, guardian, parent, parentAuthSession, role, roleAssignment, roleRule, setting, staffUser, student } from "@/lib/db/schema";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { dayWords } from "@/lib/calendar/absence-rules";
import { sendAbsenceMail } from "@/lib/calendar/absence-mail";
import { absencesToday, saveAttendance } from "@/lib/calendar/attendance";
import { sayAbsence } from "@/lib/calendar/my-absences";
import { answerFeed } from "@/lib/calendar/feed";
import type { EventInput } from "@/lib/calendar/rules";
import { moveByHand } from "@/lib/families/by-hand";
import { RATE_LIMITS } from "@/lib/parents/rate-limit";
import { chooseFamilyAction } from "@/app/choose-family/actions";
import { sayAbsenceAction, saveAbsenceReasonAction, undoAbsenceAction } from "@/app/(parent)/calendar/actions";
import CalendarEventPage from "@/app/(parent)/calendar/[id]/page";
import { createClubEventAction, saveAttendanceAction, updateClubEventAction } from "@/app/staff/(app)/calendar/actions";
import StaffCalendarEventPage from "@/app/staff/(app)/calendar/[id]/page";
import WhoCamePage from "@/app/staff/(app)/calendar/[id]/who-came/page";
import { GET as downloadRoute } from "@/app/staff/(app)/calendar/[id]/who-came/download/route";
import StaffHome from "@/app/staff/(app)/page";
import { accountingOff, resetDb, seedGuardian, seedStaff, seedWorkingMail } from "../helpers/db";
import { seedClubEvent, seedClubGroup, seedFeed } from "../helpers/calendar";
import { FAMILY_A, FAMILY_B, seedParentIn, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { studentRecord } from "../helpers/volunteer";

/**
 * A parent says a student can't make an event, and staff mark who came (issue #344,
 * docs/superpowers/specs/2026-12-22-cant-make-it-design.md; section 9 lists what these hold). No real mail: the sender is
 * replaced above. The club's zone is UTC here, so an event's times are instants a test can place either side of now.
 */
type Staff = { id: string; name: string; email: string };
const REASON = "Away at the Alderquist reunion";
const AURELIO = FAMILY_A.students[0]!.name, AZALEA = FAMILY_A.students[1]!.name, BARNABY = FAMILY_B.students[0]!.name;
let a: SeededParent, b: SeededParent, dana: Staff, today: string;
let aurelio: string, azalea: string, barnaby: string;

const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const absences = (eventId: string) => db.select().from(eventAbsence).where(eq(eventAbsence.eventId, eventId));
const marks = async (eventId: string) => Object.fromEntries((await db.select().from(eventAttendance).where(eq(eventAttendance.eventId, eventId))).map((m) => [String(m.studentId), m.came]));
const queue = () => db.select().from(absenceMail).orderBy(asc(absenceMail.createdAt));
const seenOf = async (id: string) => (await db.select({ at: clubEvent.updatedAt }).from(clubEvent).where(eq(clubEvent.id, id)))[0]!.at.toISOString();
const parentPage = async (id: string, who: SeededParent = a) => { asParent(who.identity); return renderPage(CalendarEventPage, { params: { id } }); };
const staffPage = async (id: string, who: Staff = dana) => { asStaff(who); return renderPage(StaffCalendarEventPage, { params: { id } }); };
const say = async (id: string, studentId = aurelio, who: SeededParent = a) => { asParent(who.identity); return sayAbsenceAction(id, studentId); };
const download = (id: string) => downloadRoute(new Request("http://localhost/staff/calendar/x/who-came/download"), { params: Promise.resolve({ id }) });
/** An event on now, the whole day by its times, that asks. */
const onNow = (o: Partial<Parameters<typeof seedClubEvent>[0]> = {}) => seedClubEvent({ title: "Rehearsal", createdBy: dana.id, on: today, startsAt: "00:00", endsAt: "23:59", asks: true, ...o });

async function staffWith(email: string, name: string, permissions: string[]): Promise<Staff> {
  const s = await seedStaff({ email, name });
  const [r] = await db.insert(role).values({ key: email, name }).returning();
  await db.insert(roleRule).values(permissions.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}
const form = (over: Partial<EventInput> = {}): EventInput => ({ title: "Rehearsal", kind: "practice", startsOn: daysAfter(today, 3), endsOn: "", allDay: false, startsAt: "18:00", endsAt: "20:00",
  place: "", details: "", staffNote: "", repeatsUntil: "", audience: "everyone", groupIds: [], asksAbsence: true, absenceToldTo: "", ...over });

beforeEach(async () => {
  await resetDb();
  mail.outbox.length = 0; mail.refuse.clear();
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  aurelio = String(await studentRecord(FAMILY_A.students[0]!.qboId));
  azalea = String(await studentRecord(FAMILY_A.students[1]!.qboId));
  barnaby = String(await studentRecord(FAMILY_B.students[0]!.qboId));
  dana = await staffWith("dana.director@club.example", "Dana Director", ["Calendar.Event.ReadWrite", "Calendar.Attendance.ReadWrite", "Calendar.Attendance.Read", "Calendar.Event.Read"]);
  today = await clubToday();
  await seedWorkingMail();
});

describe("a parent says a student can't make it", () => {
  it("shows the card only on an event that asks and is on, with the family's own students alone", async () => {
    const asks = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, asks: true });
    const quiet = await seedClubEvent({ title: "Concert", createdBy: dana.id });
    const off = await seedClubEvent({ title: "Game", createdBy: dana.id, asks: true, cancelled: { by: dana.id } });
    const page = await parentPage(asks);
    for (const words of ["Who can&#x27;t make it", `${AURELIO} can&#x27;t make it`, `${AZALEA} can&#x27;t make it`, "Press a button and staff will see it on the event."]) expect(page).toContain(words);
    expect(page).not.toContain(BARNABY);
    expect(await parentPage(quiet)).not.toContain("make it");
    expect(await parentPage(off)).not.toContain("make it");
  });

  it("is one press, takes a reason, shows both guardians the same, and either takes it back; no audit row holds the reason", async () => {
    const id = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, asks: true });
    expect(await say(id)).toEqual({ ok: true, message: `The club knows ${AURELIO} can't make it.` });
    expect(await saveAbsenceReasonAction(id, aurelio, `  ${REASON}  `)).toMatchObject({ ok: true });
    const other = await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Sigrid Second", email: "sigrid.second@family-a.example" });
    const page = await parentPage(id, { ...a, identity: other.identity });
    for (const words of [`The club knows ${AURELIO} can&#x27;t make it.`, `Reason: ${REASON}`, "Change the reason", `${AURELIO} can make it after all`]) expect(page).toContain(words);
    // The other guardian says it again: nothing changes, and the reason stays.
    expect(await say(id, aurelio, { ...a, identity: other.identity })).toMatchObject({ ok: true });
    expect(await absences(id)).toMatchObject([{ saidBy: a.identity.parentId, reason: REASON }]);
    expect(await saveAbsenceReasonAction(id, aurelio, " ")).toMatchObject({ ok: true });
    expect((await absences(id))[0]!.reason).toBeNull();
    expect(await undoAbsenceAction(id, aurelio)).toEqual({ ok: true, message: `The club expects ${AURELIO}.` });
    expect(await absences(id)).toEqual([]);
    expect((await audits("calendar.absence.reason")).map((r) => (r.after as { change: string }).change)).toEqual(["written", "taken away"]);
    expect(await audits("calendar.absence.say")).toHaveLength(1);
    expect(await audits("calendar.absence.undo")).toHaveLength(1);
    expect(JSON.stringify(await db.select().from(auditLog))).not.toContain(REASON);
  });

  it("refuses another family's event and student, together and one at a time, in every action, with one answer", async () => {
    const bGroup = await seedClubGroup("Brackenmoor tubas", [FAMILY_B.students[0]!.qboId]);
    const theirs = await seedClubEvent({ title: "Tuba sectional", createdBy: dana.id, groups: [bGroup], asks: true });
    const shared = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, asks: true });
    await say(theirs, barnaby, b); await say(shared, barnaby, b); await saveAbsenceReasonAction(shared, barnaby, "Theirs alone");
    const before = await db.select().from(eventAbsence).orderBy(asc(eventAbsence.id));
    asParent(a.identity);
    const answers = new Set<string>();
    for (const [event, who] of [[theirs, barnaby], [theirs, aurelio], [shared, barnaby], ["nonsense", aurelio], [shared, { id: aurelio }]] as const) {
      for (const r of [await sayAbsenceAction(event, who), await undoAbsenceAction(event, who), await saveAbsenceReasonAction(event, who, "Mine now")]) {
        expect(r.ok).toBe(false);
        answers.add(JSON.stringify(r));
      }
    }
    expect(answers.size).toBe(1);
    expect(await db.select().from(eventAbsence).orderBy(asc(eventAbsence.id))).toEqual(before);
    expect(await parentPage(shared)).not.toContain("Theirs alone");
  });

  it("refuses an event that doesn't ask, one that has started, a cancelled one, and a student not in its groups", async () => {
    const group = await seedClubGroup("Drumline", [FAMILY_A.students[0]!.qboId]);
    const ids = [await seedClubEvent({ title: "Concert", createdBy: dana.id }), await onNow(),
      await seedClubEvent({ title: "Game", createdBy: dana.id, asks: true, cancelled: { by: dana.id } })];
    for (const id of ids) expect((await say(id)).ok).toBe(false);
    const sectional = await seedClubEvent({ title: "Sectional", createdBy: dana.id, groups: [group], asks: true });
    expect((await say(sectional, azalea)).ok).toBe(false);
    expect((await say(sectional)).ok).toBe(true);
    expect(await parentPage(sectional)).not.toContain(AZALEA);
    expect(await db.select().from(eventAbsence)).toHaveLength(1);
  });

  it("stays open through the first day of an all-day event, and by the club's clock closes as a timed one starts", async () => {
    const camp = await seedClubEvent({ title: "Band camp", createdBy: dana.id, on: today, endsOn: daysAfter(today, 2), allDay: true, asks: true });
    expect((await say(camp)).ok).toBe(true);
    const timed = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, on: "2027-01-12", startsAt: "18:00", asks: true });
    const press = { familyId: a.identity.familyId, parentId: a.identity.parentId, actor: { door: "parent" as const, id: a.identity.parentId, label: "a" }, ip: null };
    expect((await sayAbsence(press, timed, aurelio, new Date("2027-01-12T18:00:00Z"))).ok).toBe(false);
    expect((await sayAbsence(press, timed, aurelio, new Date("2027-01-12T17:59:59Z"))).ok).toBe(true);
  });

  it("counts a person's presses, and audits a full window once", async () => {
    const id = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, asks: true });
    for (let i = 0; i < RATE_LIMITS.absence_parent.max; i++) await say(id);
    for (let i = 0; i < 2; i++) expect(await say(id)).toEqual({ ok: false, errors: ["That's a lot of changes in a short time. Try again in an hour."] });
    expect(await audits("calendar.absence.refused")).toHaveLength(1);
  });
});

describe("the person who is told", () => {
  it("is named before and after the press, emailed each time without the reason, and in order", async () => {
    const id = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, on: daysAfter(today, 3), asks: dana.id });
    expect(await parentPage(id)).toContain("Press a button and we&#x27;ll email Dana Director.");
    await say(id); await saveAbsenceReasonAction(id, aurelio, REASON);
    expect(await parentPage(id)).toContain("We&#x27;re emailing Dana Director.");
    await undoAbsenceAction(id, aurelio);
    await db.update(staffUser).set({ contactEmail: "band.office@club.example" }).where(eq(staffUser.id, dana.id));
    expect(await sendAbsenceMail()).toEqual({ sent: 2, failed: 0, retrying: 0 });
    const day = dayWords(daysAfter(today, 3));
    expect(mail.outbox.map((m) => m.to)).toEqual(["band.office@club.example", "band.office@club.example"]);
    expect(mail.outbox[0]!.text).toContain(`${AURELIO} can't make it: Rehearsal, ${day}, 6:00 pm.`);
    expect(mail.outbox[1]!.text).toContain(`${AURELIO} can make it after all: Rehearsal, ${day}, 6:00 pm.`);
    expect(JSON.stringify(mail.outbox)).not.toContain(REASON);
  });

  it("who loses the permission before the send gets no email, and the parent's page stops naming them", async () => {
    const id = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, asks: dana.id });
    await say(id);
    await db.delete(roleRule).where(eq(roleRule.pattern, "Calendar.Attendance.Read"));
    await db.delete(roleRule).where(eq(roleRule.pattern, "Calendar.Attendance.ReadWrite"));
    expect(await sendAbsenceMail()).toEqual({ sent: 0, failed: 0, retrying: 0 });
    expect(mail.outbox).toEqual([]);
    expect(await queue()).toEqual([]);
    const page = await parentPage(id);
    expect(page).toContain(`The club knows ${AURELIO} can&#x27;t make it.`);
    expect(page).not.toContain("Dana Director");
    expect(page).toContain("staff will see it on the event");
    const admin = await seedStaff({ email: "ada.admin@club.example", name: "Ada Admin", admin: true });
    expect(await staffPage(id, admin)).toContain("No one is being emailed. Choose someone.");
  });

  it("is named by no page while the portal's mail doesn't work, and staff are told so", async () => {
    await db.delete(setting).where(eq(setting.key, "mail.status"));
    const id = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, asks: dana.id });
    expect(await parentPage(id)).toContain("Press a button and staff will see it on the event.");
    await say(id);
    expect(await parentPage(id)).not.toContain("Dana Director");
    expect(await staffPage(id)).toContain("No one is being emailed, because the portal&#x27;s email isn&#x27;t working.");
  });

  it("reads the newest news last: an email put off holds back the later one about the same student", async () => {
    const id = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, asks: dana.id });
    await say(id);
    mail.refuse.add(dana.email);
    expect(await sendAbsenceMail()).toMatchObject({ retrying: 1 });
    await db.update(absenceMail).set({ nextTryAt: new Date(Date.now() + 60_000) });
    mail.refuse.clear();
    asParent(a.identity); await undoAbsenceAction(id, aurelio);
    expect(await sendAbsenceMail()).toEqual({ sent: 0, failed: 0, retrying: 0 });
    expect(await sendAbsenceMail(new Date(Date.now() + 120_000))).toMatchObject({ sent: 2 });
    expect(mail.outbox.map((m) => m.text.includes("after all"))).toEqual([false, true]);
  });

  it("isn't named once their email couldn't be sent, which staff see", async () => {
    const id = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, asks: dana.id });
    await say(id);
    mail.refuse.add(dana.email);
    for (let i = 0; i < 3; i++) await sendAbsenceMail();
    expect((await queue()).map((r) => r.status)).toEqual(["failed"]);
    expect(await parentPage(id)).not.toContain("We&#x27;re emailing");
    expect(await staffPage(id)).toContain("1 email about this couldn&#x27;t be sent.");
  });

  it("can only be active staff who may open the list, and is dropped with the question", async () => {
    const nobody = await staffWith("nora@club.example", "Nora No", ["Calendar.Event.ReadWrite"]);
    asStaff(dana);
    expect((await createClubEventAction(form({ absenceToldTo: nobody.id }))).ok).toBe(false);
    const made = await createClubEventAction(form({ absenceToldTo: dana.id, repeatsUntil: daysAfter(today, 17) }));
    expect(made.ok).toBe(true);
    const rows = await db.select().from(clubEvent);
    expect(rows).toHaveLength(3);
    expect(rows.every((e) => e.asksAbsence && e.absenceToldTo === dana.id)).toBe(true);
    const id = rows[0]!.id;
    await say(id);
    asStaff(dana);
    expect(await updateClubEventAction(id, await seenOf(id), form({ startsOn: rows[0]!.startsOn, asksAbsence: false, absenceToldTo: dana.id }))).toMatchObject({ ok: true });
    expect((await db.select().from(clubEvent).where(eq(clubEvent.id, id)))[0]).toMatchObject({ asksAbsence: false, absenceToldTo: null });
    expect(await parentPage(id)).not.toContain("make it");
    expect(await absences(id)).toHaveLength(1); // kept: asking again shows it
  });
});

describe("a moved day", () => {
  it("asks first with the count, then clears what was said and emails who said it, with Email the families unticked and message email off", async () => {
    asStaff(dana);
    const made = await createClubEventAction(form());
    const id = (made as { eventId: string }).eventId;
    await say(id); await saveAbsenceReasonAction(id, aurelio, REASON); await say(id, barnaby, b);
    asStaff(dana);
    const moved = form({ startsOn: daysAfter(today, 5) });
    expect(await updateClubEventAction(id, await seenOf(id), moved, false)).toMatchObject({ ok: false, families: 2 });
    expect(await updateClubEventAction(id, await seenOf(id), moved, false, 1)).toMatchObject({ ok: false, families: 2 });
    expect((await absences(id)).every((r) => r.dayMovedAt === null)).toBe(true);
    expect(await updateClubEventAction(id, await seenOf(id), moved, false, 2)).toMatchObject({ ok: true });
    expect((await absences(id)).every((r) => r.dayMovedAt !== null && r.reason === null)).toBe(true);
    expect(await parentPage(id)).toContain(`Expected. The day changed. If ${AURELIO} can&#x27;t make the new one, please tell us again.`);
    expect(await staffPage(id)).toContain("0 of 4 can&#x27;t make it.");
    // B answers for the new day before the email goes, so only A is asked again.
    await say(id, barnaby, b);
    expect(await sendAbsenceMail()).toEqual({ sent: 1, failed: 0, retrying: 0 });
    expect(mail.outbox[0]!.to).toBe(FAMILY_A.parent.email);
    expect(mail.outbox[0]!.text).toContain(`Rehearsal moved to ${dayWords(daysAfter(today, 5))}. You told us ${AURELIO} can't make the old day. If ${AURELIO} can't make the new one, please tell us again.`);
    expect(JSON.stringify(mail.outbox)).not.toContain(REASON);
  });

  it("says before the move when a family can't be emailed any more, by name only to staff who may see who is out", async () => {
    asStaff(dana);
    const id = ((await createClubEventAction(form())) as { eventId: string }).eventId;
    await say(id); await say(id, barnaby, b);
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, a.identity.parentId));
    asStaff(dana);
    const moved = form({ startsOn: daysAfter(today, 5) });
    expect(await updateClubEventAction(id, await seenOf(id), moved)).toMatchObject({ ok: false, families: 2, cantEmail: 1, cantEmailNames: [FAMILY_A.family.name] });
    // Someone who may change events but not see who is out is told how many, never which.
    asStaff(await staffWith("eve@club.example", "Eve Events", ["Calendar.Event.ReadWrite", "Calendar.Event.Read"]));
    expect(await updateClubEventAction(id, await seenOf(id), moved)).toMatchObject({ ok: false, cantEmail: 1, cantEmailNames: [] });
    asStaff(dana);
    expect(await updateClubEventAction(id, await seenOf(id), moved, false, 2)).toMatchObject({ ok: true, message: expect.stringMatching(/We're emailing the family who told you, to ask again\.$/) });
    expect(await sendAbsenceMail()).toMatchObject({ sent: 1 });
    expect(mail.outbox.map((m) => m.to)).toEqual([FAMILY_B.parent.email]);
  });

  it("asks before it clears who came", async () => {
    const camp = await seedClubEvent({ title: "Band camp", createdBy: dana.id, on: today, endsOn: daysAfter(today, 2), allDay: true, asks: true });
    asStaff(dana);
    await saveAttendanceAction(camp, [{ id: aurelio, came: true, was: true }]);
    const moved = form({ title: "Band camp", allDay: true, startsAt: "", endsAt: "", startsOn: daysAfter(today, 1), endsOn: daysAfter(today, 3) });
    expect(await updateClubEventAction(camp, await seenOf(camp), moved)).toMatchObject({ ok: false, families: 0, marks: 1 });
    expect(await marks(camp)).toEqual({ [aurelio]: true });
    expect(await updateClubEventAction(camp, await seenOf(camp), moved, false, 0)).toMatchObject({ ok: true });
    expect(await marks(camp)).toEqual({});
  });

  it("a new time or place keeps what was said and emails nobody", async () => {
    asStaff(dana);
    const id = ((await createClubEventAction(form())) as { eventId: string }).eventId;
    await say(id);
    asStaff(dana);
    expect(await updateClubEventAction(id, await seenOf(id), form({ startsAt: "17:00", place: "Gym" }), false)).toMatchObject({ ok: true });
    expect(await absences(id)).toMatchObject([{ dayMovedAt: null }]);
    expect(await queue()).toEqual([]);
  });
});

// Issue #471: an email goes to a person, for any of their families; its link opens whichever family is showing.
describe("a guardian of two families, with B showing", () => {
  let both: SeededParent;
  const theirPage = (id: string) => { asParent(both.identity); return pageOutcome(CalendarEventPage, { params: { id } }); };
  const htmlOf = async (id: string) => { const o = await theirPage(id); if (!("html" in o)) expect.fail("the event must open"); return o.html; };
  beforeEach(async () => {
    const { identity } = await seedParentIn({ familyQboId: FAMILY_B.family.qboId, name: "Bo Both", email: "bo.both@families.example" });
    await seedGuardian({ parentId: identity.parentId, familyQboId: FAMILY_A.family.qboId, status: "active" });
    both = { ...b, identity };
  });
  /** Bo said Aurelio can't make it, and the day has moved since. */
  const movedDay = (eventId: string) => db.insert(eventAbsence).values({ eventId, studentId: aurelio as never, saidBy: both.identity.parentId, dayMovedAt: new Date() });

  it("opens A's group event from its email, cancelled or not, naming A's group; Not found once their row in A closes", async () => {
    const group = await seedClubGroup("Quillfeather flutes", [FAMILY_A.students[0]!.qboId]);
    const on = await seedClubEvent({ title: "Flute sectional", createdBy: dana.id, groups: [group] });
    const off = await seedClubEvent({ title: "Flute recital", createdBy: dana.id, groups: [group], cancelled: { by: dana.id, words: "Rained out." } });
    expect(await htmlOf(on)).toContain("Quillfeather flutes");
    expect(await htmlOf(off)).toContain("Rained out.");
    // B's own parent, who guards nobody in A, gets what an id nobody made gets.
    asParent(b.identity);
    for (const id of [on, off, "5d0c2b7e-0000-4000-8000-00000000c0de"]) expect(await pageOutcome(CalendarEventPage, { params: { id } })).toEqual({ notFound: true });
    await db.update(guardian).set({ status: "disabled", disabledReason: "removed" }).where(and(eq(guardian.parentId, both.identity.parentId), eq(guardian.familyId, a.identity.familyId)));
    for (const id of [on, off]) expect(await theirPage(id)).toEqual({ notFound: true });
  });

  it("names the group of the family showing alone when both have one", async () => {
    const flutes = await seedClubGroup("Quillfeather flutes", [FAMILY_A.students[0]!.qboId]), tubas = await seedClubGroup("Brackenmoor tubas", [FAMILY_B.students[0]!.qboId]);
    const id = await seedClubEvent({ title: "Run-through", createdBy: dana.id, groups: [flutes, tubas] });
    const html = await htmlOf(id);
    expect(html).toContain("Brackenmoor tubas");
    expect(html).not.toContain("Quillfeather flutes");
    await db.delete(clubGroupMember).where(eq(clubGroupMember.groupId, tubas));
    expect(await htmlOf(id)).toContain("Quillfeather flutes");
  });

  it.each(["everyone", "groups"] as const)("finds A's student from the day moved email of an event for %s, and answers once switched to A", async (audience) => {
    const id = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, asks: true, ...(audience === "groups" ? { groups: [await seedClubGroup("Quillfeather flutes", [FAMILY_A.students[0]!.qboId])] } : {}) });
    await movedDay(id);
    const html = await htmlOf(id);
    expect(html).toContain(`Expected. The day changed. If ${AURELIO} can&#x27;t make the new one, please tell us again.`);
    expect(html).toContain(`Switch to ${FAMILY_A.family.name}</button>`);
    // The email is about A's student, so A's card comes before B's own students.
    if (audience === "everyone") expect(html.indexOf("Switch to ")).toBeLessThan(html.indexOf(`${BARNABY} can&#x27;t make it</button>`));
    // A's students are there to read alone: no press for one while B shows, and one sent anyway is refused.
    expect(html).not.toContain(`${AURELIO} can&#x27;t make it</button>`);
    expect(html.includes(`${BARNABY} can&#x27;t make it</button>`)).toBe(audience === "everyone");
    const before = await absences(id);
    for (const r of [await sayAbsenceAction(id, aurelio), await undoAbsenceAction(id, aurelio), await saveAbsenceReasonAction(id, aurelio, "Mine")]) expect(r.ok).toBe(false);
    expect(await absences(id)).toEqual(before);
    // The button's press: A is showing, on the same page, and the answer goes through.
    const [row] = await db.select({ id: guardian.id }).from(guardian).where(and(eq(guardian.parentId, both.identity.parentId), eq(guardian.familyId, a.identity.familyId)));
    await expect(chooseFamilyAction(row!.id, `/calendar/${id}`)).rejects.toMatchObject({ url: `/calendar/${id}` });
    const [session] = await db.select({ familyId: parentAuthSession.familyId }).from(parentAuthSession).where(eq(parentAuthSession.id, both.identity.sessionId));
    expect(session!.familyId).toBe(a.identity.familyId);
    asParent({ ...both.identity, guardianId: row!.id, familyId: a.identity.familyId });
    expect(await renderPage(CalendarEventPage, { params: { id } })).toContain(`${AURELIO} can&#x27;t make it</button>`);
    expect(await sayAbsenceAction(id, aurelio)).toMatchObject({ ok: true });
    expect(await absences(id)).toMatchObject([{ dayMovedAt: null }]);
  });

  it("shows no other family's reason, nothing of A to B's own parent, and no way to switch once the event has started", async () => {
    const id = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, asks: true });
    await say(id); await saveAbsenceReasonAction(id, aurelio, REASON);
    const html = await htmlOf(id);
    expect(html).toContain(`The club knows ${AURELIO} can&#x27;t make it.`);
    expect(html).not.toContain(REASON);
    // Nothing is asked of A again, so the family showing comes first.
    expect(html.indexOf("Switch to ")).toBeGreaterThan(html.indexOf(`${BARNABY} can&#x27;t make it</button>`));
    for (const words of [AURELIO, FAMILY_A.family.name, "Switch to"]) expect(await parentPage(id, b)).not.toContain(words);
    expect(await htmlOf(await onNow())).not.toContain("Switch to");
  });
});

describe("staff see who is out", () => {
  it("lists them with the reason to staff who may see it, audited when a reason shows, and gives others the count alone", async () => {
    const id = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, asks: true });
    await say(id);
    const plain = await staffPage(id);
    for (const words of ["1 of 4 can&#x27;t make it.", AURELIO, "None given"]) expect(plain).toContain(words);
    expect(await audits("calendar.absence.read")).toEqual([]);
    asParent(a.identity); await saveAbsenceReasonAction(id, aurelio, REASON);
    expect(await staffPage(id)).toContain(REASON);
    expect(await audits("calendar.absence.read")).toHaveLength(1);
    const reader = await staffWith("rae@club.example", "Rae Reader", ["Calendar.Event.Read"]);
    const count = await staffPage(id, reader);
    expect(count).toContain("1 of 4 can&#x27;t make it.");
    for (const words of [AURELIO, REASON, "Mark who came"]) expect(count).not.toContain(words);
  });

  it("has a line on the staff home on the day, by count alone", async () => {
    const id = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, on: today, startsAt: "00:00", endsAt: "23:59", asks: true });
    asStaff(dana);
    expect(await renderPage(StaffHome)).not.toContain("Rehearsal today");
    await db.insert(eventAbsence).values({ eventId: id, studentId: aurelio as never, saidBy: a.identity.parentId });
    expect(await absencesToday()).toEqual([{ id, title: "Rehearsal", out: 1 }]);
    const home = await renderPage(StaffHome);
    expect(home).toContain("Rehearsal today: 1 can&#x27;t make it");
    expect(home).toContain(`/staff/calendar/${id}`);
    expect(home).not.toContain(AURELIO);
  });

  it("a reason goes when the student moves family, and what was said goes along", async () => {
    await accountingOff();
    const id = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, asks: true });
    await say(id); await saveAbsenceReasonAction(id, aurelio, REASON);
    const moved = await moveByHand(aurelio, String(b.identity.familyId), { actor: { door: "staff", id: dana.id, label: dana.email }, ip: null, permission: "Roster.Family.ReadWrite" });
    expect(moved.ok).toBe(true);
    expect(await absences(id)).toMatchObject([{ reason: null, dayMovedAt: null }]);
    expect(await parentPage(id)).not.toContain(AURELIO);
    expect(await parentPage(id, b)).toContain(`The club knows ${AURELIO} can&#x27;t make it.`);
    expect((await undoAbsenceAction(id, aurelio)).ok).toBe(true);
  });
});

describe("who came", () => {
  const row = (id: string, came: boolean | null, was: boolean | null) => ({ id, came, was });
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
  /** Every student there is was in the club, and in any group they are in, long before the events here. */
  const joinedLongAgo = async () => { await db.update(student).set({ createdAt: ago(60) }); await db.update(clubGroupMember).set({ createdAt: ago(60) }); };
  const unmarkedPart = (page: string) => page.split('id="unmarked-h"')[1] ?? "";

  it("starts everyone ticked but those out, and saves what staff leave", async () => {
    const id = await onNow();
    await db.insert(eventAbsence).values({ eventId: id, studentId: aurelio as never, saidBy: a.identity.parentId });
    expect(await staffPage(id)).toContain("Mark who came");
    const page = await renderPage(WhoCamePage, { params: { id } });
    expect(page).toContain(`${AURELIO}<span class="who-came-note"> (said they can&#x27;t make it)</span>`);
    expect(page.match(/type="checkbox"[^>]*checked=""/g)).toHaveLength(3);
    const all = (await db.select({ id: student.id }).from(student)).map((s) => String(s.id));
    expect(await saveAttendanceAction(id, all.map((s) => row(s, s !== aurelio, s !== aurelio)))).toEqual({ ok: true, message: "Saved. 3 of 4 came." });
    expect((await marks(id))[aurelio]).toBe(false);
    expect((await audits("calendar.attendance.save"))[0]!.after).toMatchObject({ came: 3, of: 4 });
  });

  it("saves a row nobody touched as the family has it now, not as it was drawn", async () => {
    const camp = await seedClubEvent({ title: "Band camp", createdBy: dana.id, on: today, endsOn: daysAfter(today, 1), allDay: true, asks: true });
    await say(camp); // after the page was drawn with everyone ticked
    asStaff(dana);
    await saveAttendanceAction(camp, [row(aurelio, true, true), row(azalea, true, true)]);
    expect(await marks(camp)).toEqual({ [aurelio]: false, [azalea]: true });
  });

  it("two staff saving at once each keep their own changes", async () => {
    const id = await onNow();
    const all = (await db.select({ id: student.id }).from(student)).map((s) => String(s.id));
    const o = { actor: { door: "staff" as const, id: dana.id, label: dana.email }, ip: null, permission: "Calendar.Attendance.ReadWrite" as const };
    // Both drew everyone ticked: one unticks Aurelio, the other Barnaby.
    const done = await Promise.all([aurelio, barnaby].map((missing) => saveAttendance(id, all.map((s) => row(s, s !== missing, true)), o)));
    expect(done.every((r) => r.ok)).toBe(true);
    const m = await marks(id);
    expect([m[aurelio], m[barnaby], m[azalea]]).toEqual([false, false, true]);
  });

  it("is refused before the start, 15 days after, for an event that doesn't ask or without the permission, and drops students it isn't for", async () => {
    const closed = [await seedClubEvent({ title: "Later", createdBy: dana.id, asks: true }), await seedClubEvent({ title: "Old", createdBy: dana.id, on: daysAfter(today, -15), asks: true }), await onNow({ asks: undefined })];
    asStaff(dana);
    for (const id of closed) {
      expect(await pageOutcome(WhoCamePage, { params: { id } })).toEqual({ notFound: true });
      expect((await saveAttendanceAction(id, [row(aurelio, true, true)])).ok).toBe(false);
    }
    const last = await seedClubEvent({ title: "Still open", createdBy: dana.id, on: daysAfter(today, -14), asks: true, groups: [await seedClubGroup("Drumline", [FAMILY_A.students[0]!.qboId])] });
    await joinedLongAgo();
    expect(await saveAttendanceAction(last, [row(aurelio, true, true), row(barnaby, true, true)])).toEqual({ ok: true, message: "Saved. 1 of 1 came." });
    expect(await marks(last)).toEqual({ [aurelio]: true });
    const reader = await staffWith("rae@club.example", "Rae Reader", ["Calendar.Attendance.Read", "Calendar.Event.Read"]);
    asStaff(reader);
    await expect(saveAttendanceAction(last, [row(aurelio, false, true)])).rejects.toThrow();
  });

  it("a student added to the group after who came was saved stays unmarked when staff correct someone else", async () => {
    const group = await seedClubGroup("Drumline", [FAMILY_A.students[0]!.qboId, FAMILY_A.students[1]!.qboId]);
    const id = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, on: daysAfter(today, -3), asks: true, groups: [group] });
    await joinedLongAgo();
    asStaff(dana);
    expect(await saveAttendanceAction(id, [row(aurelio, true, true), row(azalea, true, true)])).toEqual({ ok: true, message: "Saved. 2 of 2 came." });
    await db.insert(clubGroupMember).values({ groupId: group, studentId: barnaby as never });

    const page = await renderPage(WhoCamePage, { params: { id } });
    expect(page.match(/type="checkbox"/g)).toHaveLength(2);
    expect(unmarkedPart(page)).toContain(BARNABY);
    expect(unmarkedPart(page)).not.toContain(AURELIO);
    expect(unmarkedPart(page)).toMatch(/<input(?=[^>]*value="")(?=[^>]*checked="")[^>]*>Not marked/);

    // As the page sends it, and as one drawn before this rule did, ticked: neither makes a mark.
    expect(await saveAttendanceAction(id, [row(aurelio, false, true), row(azalea, true, true), row(barnaby, null, null)])).toEqual({ ok: true, message: "Saved. 1 of 2 came." });
    expect(await saveAttendanceAction(id, [row(aurelio, false, false), row(azalea, true, true), row(barnaby, true, true)])).toEqual({ ok: true, message: "Saved. 1 of 2 came." });
    expect(await marks(id)).toEqual({ [aurelio]: false, [azalea]: true });
    expect((await audits("calendar.attendance.save")).at(-1)!.after).toMatchObject({ came: 1, of: 2, changed: [{ studentId: aurelio }] });
    expect(await parentPage(id, b)).not.toContain("was marked");
    asStaff(dana);
    expect(await (await download(id)).text()).not.toContain(BARNABY);

    // Staff may still say, either way, and then it is a mark like any other.
    expect(await saveAttendanceAction(id, [row(barnaby, false, null)])).toEqual({ ok: true, message: "Saved. 1 of 3 came." });
    expect(await parentPage(id, b)).toContain(`${BARNABY} was marked as not there.`);
    asStaff(dana);
    expect(await (await download(id)).text()).toContain(`"${BARNABY}","${FAMILY_B.family.name}","Didn't come"`);
  });

  it("a first save marks no one who joined the group, or the club, after the event ended", async () => {
    const group = await seedClubGroup("Drumline", [FAMILY_A.students[0]!.qboId, FAMILY_B.students[0]!.qboId]);
    const on = daysAfter(today, -3);
    const forGroup = await seedClubEvent({ title: "Sectional", createdBy: dana.id, on, asks: true, groups: [group] });
    const forAll = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, on, asks: true });
    await joinedLongAgo();
    await db.update(clubGroupMember).set({ createdAt: ago(1) }).where(eq(clubGroupMember.studentId, barnaby as never));
    await db.update(student).set({ createdAt: ago(1) }).where(eq(student.id, azalea as never));
    asStaff(dana);
    expect(unmarkedPart(await renderPage(WhoCamePage, { params: { id: forGroup } }))).toContain(BARNABY);
    expect(await saveAttendanceAction(forGroup, [row(aurelio, true, true), row(barnaby, true, true)])).toEqual({ ok: true, message: "Saved. 1 of 1 came." });
    expect(await marks(forGroup)).toEqual({ [aurelio]: true });
    // For everyone, joining the group late says nothing: only the club's day counts.
    expect(await saveAttendanceAction(forAll, [aurelio, azalea, barnaby].map((s) => row(s, true, true)))).toEqual({ ok: true, message: "Saved. 2 of 2 came." });
    expect(await marks(forAll)).toEqual({ [aurelio]: true, [barnaby]: true });
  });

  it("saves nothing while no one is marked, and refuses a row that would take a mark away", async () => {
    const id = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, on: daysAfter(today, -3), asks: true });
    asStaff(dana);
    expect(await saveAttendanceAction(id, [row(aurelio, null, null)])).toEqual({ ok: false, errors: ["No one is marked yet. Choose There or Not there for a student first."] });
    expect((await saveAttendanceAction(id, [row(aurelio, null, true)])).ok).toBe(false);
    expect(await marks(id)).toEqual({});
    expect(await audits("calendar.attendance.save")).toEqual([]);
  });

  it("a parent reads only their own students' marks, only once it has ended, and is asked to correct one only while staff can", async () => {
    const mark = (id: string) => db.insert(eventAttendance).values([[aurelio, false], [azalea, true], [barnaby, false]].map(([s, came]) => ({ eventId: id, studentId: s as never, came: came as boolean, markedBy: dana.id })));
    const running = await onNow(); await mark(running);
    expect(await parentPage(running)).not.toContain("was marked");
    const ended = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, on: daysAfter(today, -1), asks: true }); await mark(ended);
    const page = await parentPage(ended);
    for (const words of ["Who came", `${AURELIO} was marked as not there. If that&#x27;s wrong, please tell the club.`, `${AZALEA} was marked as there.`]) expect(page).toContain(words);
    expect(page).not.toContain(BARNABY);
    expect(page).not.toContain("Who can&#x27;t make it");
    await db.insert(eventAbsence).values({ eventId: ended, studentId: aurelio as never, saidBy: a.identity.parentId });
    expect(await parentPage(ended)).toContain(`${AURELIO} was marked as not there. You told us ${AURELIO} couldn&#x27;t make it.`);
    const old = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, on: daysAfter(today, -20), asks: true }); await mark(old);
    expect(await parentPage(old)).not.toContain("If that&#x27;s wrong");
  });

  it("downloads names with who came and never a reason, audited each time, and gives nothing to anyone else", async () => {
    const id = await onNow();
    await db.insert(eventAbsence).values({ eventId: id, studentId: aurelio as never, saidBy: a.identity.parentId, reason: REASON });
    await db.insert(eventAttendance).values([{ eventId: id, studentId: aurelio as never, came: false, markedBy: dana.id }, { eventId: id, studentId: azalea as never, came: true, markedBy: dana.id }, { eventId: id, studentId: barnaby as never, came: false, markedBy: dana.id }]);
    asStaff(dana);
    const res = await download(id);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const csv = await res.text();
    expect(csv).toContain(`"${AURELIO}","${FAMILY_A.family.name}","Said they can't make it"`);
    expect(csv).toContain(`"${AZALEA}","${FAMILY_A.family.name}","Came"`);
    expect(csv).toContain(`"${BARNABY}","${FAMILY_B.family.name}","Didn't come"`);
    expect(csv).toContain('"Not marked"');
    expect(csv).not.toContain(REASON);
    expect(await audits("calendar.attendance.download")).toHaveLength(1);
    expect((await download(await seedClubEvent({ title: "Later", createdBy: dana.id, asks: true }))).status).toBe(404);
    asStaff(await staffWith("rae@club.example", "Rae Reader", ["Calendar.Attendance.Read"]));
    expect((await download(id)).status).toBe(307);
    signedOut();
    expect((await download(id)).status).toBe(307);
    expect(await audits("calendar.attendance.download")).toHaveLength(1);
  });
});

it("a reason is never in the family's calendar link", async () => {
  const id = await seedClubEvent({ title: "Rehearsal", createdBy: dana.id, asks: true });
  await say(id); await saveAbsenceReasonAction(id, aurelio, REASON);
  const { token } = await seedFeed(a.identity.familyId, a.identity.parentId);
  const answer = JSON.stringify(await answerFeed(`${token}.ics`, null));
  expect(answer).toContain("Rehearsal");
  expect(answer).not.toContain(REASON);
  expect(await db.select().from(eventAbsence).where(and(eq(eventAbsence.eventId, id), eq(eventAbsence.reason, REASON)))).toHaveLength(1);
});
