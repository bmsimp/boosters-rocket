import { describe, it, expect, beforeEach } from "vitest";
import { asParent, asStaff, pageOutcome, renderPage, signedOut } from "../helpers/signed-in";
import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, clubEvent, clubGroup, family, role, roleAssignment, roleRule, student } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { myCalendar, myClubEvent } from "@/lib/calendar/my-calendar";
import { cancelClubEventAction, createClubEventAction, updateClubEventAction } from "@/app/staff/(app)/calendar/actions";
import StaffCalendarPage from "@/app/staff/(app)/calendar/page";
import StaffCalendarEventPage from "@/app/staff/(app)/calendar/[id]/page";
import CalendarPage from "@/app/(parent)/calendar/page";
import CalendarEventPage from "@/app/(parent)/calendar/[id]/page";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { moveInCache } from "../helpers/roster-cache";
import { seedClubEvent, seedClubGroup } from "../helpers/calendar";
import { seedEvent, seedSignup } from "../helpers/volunteer";
import { seedSeason } from "../helpers/season";
import type { EventInput } from "@/lib/calendar/rules";

/**
 * The calendar's slice C1 (docs/superpowers/specs/2026-11-29-calendar-design.md): staff add, change and cancel club
 * events, each write in one transaction with its audit row; and the family's one reader, myCalendar(), with the event
 * page's lookup, which finds an event only among those the session's family may see.
 */
type Staff = { id: string; name: string; email: string };
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));

async function staffWith(email: string, ...patterns: string[]): Promise<Staff> {
  const s = await seedStaff({ email, name: email.split("@")[0] });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}

/** When an event was last saved, as the page that draws its change form reads it. */
const seenOf = async (id: string) => (await db.select({ at: clubEvent.updatedAt }).from(clubEvent).where(eq(clubEvent.id, id)))[0]!.at.toISOString();

const form = (over: Partial<EventInput> = {}): EventInput => ({
  title: "Drumline practice", kind: "practice", startsOn: "", endsOn: "", allDay: false, startsAt: "18:00", endsAt: "20:00",
  place: "Band room", details: "Bring sticks.", staffNote: "Mr. Ortiz has the key", repeatsUntil: "", audience: "everyone", groupIds: [], ...over,
});

describe("staff add, change and cancel club events", () => {
  let staff: Staff, today: string;
  beforeEach(async () => {
    await resetDb();
    staff = await staffWith("director@club.example", "Calendar.Event.ReadWrite");
    asStaff(staff);
    today = await clubToday();
  });

  it("adds one event for everyone, with its audit row in the same write, and shows it on the staff list", async () => {
    const r = await createClubEventAction(form({ startsOn: daysAfter(today, 3) }));
    expect(r).toMatchObject({ ok: true, message: "Event added. Families see it on their calendar now." });
    const [e] = await db.select().from(clubEvent);
    expect(e).toMatchObject({ title: "Drumline practice", audience: "everyone", staffNote: "Mr. Ortiz has the key", createdBy: staff.id, revision: 0, seriesId: e!.id });
    const [row] = await audits("calendar.event.create");
    expect(row).toMatchObject({ targetType: "club_event", targetId: e!.id, actorId: staff.id, permission: "Calendar.Event.ReadWrite" });
    const html = await renderPage(StaffCalendarPage);
    expect(html).toContain(`href="/staff/calendar/${e!.id}"`);
    expect(html).toContain("Drumline practice");
    expect(html).toContain("Add an event");
  });

  it("adds one a week until the day given, each its own event in one series, and refuses a repeat of more than a year", async () => {
    const r = await createClubEventAction(form({ startsOn: daysAfter(today, 1), repeatsUntil: daysAfter(today, 1 + 7 * 3 + 2) }));
    expect(r).toMatchObject({ ok: true, message: "4 events added, one a week. Families see them on their calendar now." });
    const rows = await db.select().from(clubEvent).orderBy(asc(clubEvent.startsOn));
    expect(rows.map((x) => x.startsOn)).toEqual([1, 8, 15, 22].map((d) => daysAfter(today, d)));
    expect(new Set(rows.map((x) => x.seriesId)).size).toBe(1);
    expect(await audits("calendar.event.create")).toHaveLength(4);
    expect(await createClubEventAction(form({ startsOn: daysAfter(today, 1), repeatsUntil: daysAfter(today, 400) }))).toEqual({ ok: false, errors: ["Make the last one within a year of the first."] });
  });

  it("refuses a day that has passed, an end before the start, and a value no page sends", async () => {
    expect(await createClubEventAction(form({ startsOn: daysAfter(today, -1) }))).toEqual({ ok: false, errors: ["Choose a day that hasn't passed."] });
    expect(await createClubEventAction(form({ startsOn: today, startsAt: "20:00", endsAt: "19:00" }))).toEqual({ ok: false, errors: ["Make it end after it starts, or give it a last day."] });
    const bad = await (createClubEventAction as (v: unknown) => Promise<unknown>)({ ...form({ startsOn: today }), allDay: "yes" });
    expect(bad).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect(await db.select().from(clubEvent)).toEqual([]);
  });

  it("changes one event, raising its revision for anything a calendar shows of it but the note for staff, with the before and after audited", async () => {
    const id = await seedClubEvent({ title: "Booster meeting", createdBy: staff.id, inDays: 5, place: "Library" });
    const on = daysAfter(today, 5);
    expect(await updateClubEventAction(id, await seenOf(id), form({ title: "Booster meeting (spring)", startsOn: on, place: "Library" }))).toMatchObject({ ok: true });
    // A new title: the feed's SEQUENCE goes up, so a calendar app takes the renamed copy.
    expect((await db.select().from(clubEvent).where(eq(clubEvent.id, id)))[0]!.revision).toBe(1);
    // A new note for staff alone: no calendar shows it, so nothing goes up.
    expect(await updateClubEventAction(id, await seenOf(id), form({ title: "Booster meeting (spring)", startsOn: on, place: "Library", staffNote: "Key at the office" }))).toMatchObject({ ok: true });
    expect((await db.select().from(clubEvent).where(eq(clubEvent.id, id)))[0]!.revision).toBe(1);
    expect(await updateClubEventAction(id, await seenOf(id), form({ title: "Booster meeting (spring)", startsOn: on, place: "Gym", staffNote: "Key at the office" }))).toMatchObject({ ok: true });
    expect((await db.select().from(clubEvent).where(eq(clubEvent.id, id)))[0]).toMatchObject({ revision: 2, place: "Gym" });
    const rows = await audits("calendar.event.update");
    expect(rows).toHaveLength(3);
    expect(rows[2]!.before).toMatchObject({ place: "Library" });
    expect(rows[2]!.after).toMatchObject({ place: "Gym", revision: 2 });
    // A repeat is only for an added event.
    expect(await updateClubEventAction(id, await seenOf(id), form({ startsOn: on, repeatsUntil: daysAfter(today, 30) }))).toEqual({ ok: false, errors: ["Only a new event can repeat."] });
  });

  it("changes an event that has begun and not ended, keeping its first day, and never moves a first day into the past", async () => {
    const camp = await seedClubEvent({ title: "Band camp", createdBy: staff.id, on: daysAfter(today, -1), endsOn: daysAfter(today, 2), allDay: true, place: "Field" });
    const kept = form({ title: "Band camp", startsOn: daysAfter(today, -1), endsOn: daysAfter(today, 2), allDay: true, startsAt: "", endsAt: "", place: "Gym" });
    expect(await updateClubEventAction(camp, await seenOf(camp), kept)).toMatchObject({ ok: true });
    expect((await db.select().from(clubEvent).where(eq(clubEvent.id, camp)))[0]).toMatchObject({ place: "Gym", startsOn: daysAfter(today, -1) });
    expect(await updateClubEventAction(camp, await seenOf(camp), { ...kept, startsOn: daysAfter(today, -2) })).toEqual({ ok: false, errors: ["Choose a day that hasn't passed."] });
  });

  it("refuses a change made on a form opened before someone else's change, so neither is lost", async () => {
    const id = await seedClubEvent({ title: "Winter concert", createdBy: staff.id, inDays: 6, place: "Band room" });
    const opened = await seenOf(id);
    const on = daysAfter(today, 6);
    expect(await updateClubEventAction(id, opened, form({ title: "Winter concert", startsOn: on, place: "Gym" }))).toMatchObject({ ok: true });
    expect(await updateClubEventAction(id, opened, form({ title: "Winter concert", startsOn: on, place: "Band room", details: "New details" }))).toEqual({ ok: false,
      errors: ["Someone changed this event since you opened it. Reload the page to see it, then make your change again."] });
    expect((await db.select().from(clubEvent).where(eq(clubEvent.id, id)))[0]).toMatchObject({ place: "Gym", details: "Bring sticks." });
    expect(await audits("calendar.event.update")).toHaveLength(1);
  });

  it("refuses to change or cancel a past event, or to change a cancelled one", async () => {
    const past = await seedClubEvent({ title: "Fall picnic", createdBy: staff.id, on: daysAfter(today, -3) });
    expect(await updateClubEventAction(past, await seenOf(past), form({ startsOn: daysAfter(today, 2) }))).toEqual({ ok: false, errors: ["That event has passed, so it can't be changed or cancelled."] });
    expect(await cancelClubEventAction(past, false, "")).toEqual({ ok: false, errors: ["That event has passed, so it can't be changed or cancelled."] });
    const gone = await seedClubEvent({ title: "Car wash", createdBy: staff.id, inDays: 2, cancelled: { by: staff.id } });
    expect(await updateClubEventAction(gone, await seenOf(gone), form({ startsOn: daysAfter(today, 2) }))).toEqual({ ok: false, errors: ["That event is cancelled, so it can't be changed."] });
    expect(await audits("calendar.event.update")).toEqual([]);
  });

  it("cancels one event, or it and the later ones of its series, with the words for families, each audited with no email sent", async () => {
    expect(await createClubEventAction(form({ startsOn: daysAfter(today, 1), repeatsUntil: daysAfter(today, 22) }))).toMatchObject({ ok: true });
    const series = await db.select().from(clubEvent).orderBy(asc(clubEvent.startsOn));
    expect(await cancelClubEventAction(series[0]!.id, false, "Rained out.")).toEqual({ ok: true, message: "Event cancelled. Families see it marked Cancelled." });
    expect(await cancelClubEventAction(series[1]!.id, true, "")).toEqual({ ok: true, message: "3 events cancelled. Families see them marked Cancelled." });
    const after = await db.select().from(clubEvent).orderBy(asc(clubEvent.startsOn));
    expect(after.map((x) => [x.cancelledBy, x.cancelWords])).toEqual([[staff.id, "Rained out."], [staff.id, null], [staff.id, null], [staff.id, null]]);
    const rows = await audits("calendar.event.cancel");
    expect(rows).toHaveLength(4);
    expect(rows[0]!.after).toMatchObject({ cancelWords: "Rained out.", emailed: false, addresses: 0 });
    expect(await cancelClubEventAction(series[0]!.id, false, "")).toEqual({ ok: false, errors: ["That event is already cancelled."] });
    const page = await renderPage(StaffCalendarEventPage, { params: { id: series[0]!.id } });
    expect(page).toContain("Rained out.");
    expect(page).not.toContain("Cancel this event");
  });

  it("refuses every write to someone who may only see the events, and shows them the list and an event without its buttons", async () => {
    const reader = await staffWith("reader@club.example", "Calendar.Event.Read");
    const id = await seedClubEvent({ title: "Winter concert", createdBy: staff.id, inDays: 4, staffNote: "Risers from the gym" });
    asStaff(reader);
    await expect(createClubEventAction(form({ startsOn: daysAfter(today, 2) }))).rejects.toThrow(AccessDenied);
    await expect(updateClubEventAction(id, await seenOf(id), form({ startsOn: daysAfter(today, 2) }))).rejects.toThrow(AccessDenied);
    await expect(cancelClubEventAction(id, false, "")).rejects.toThrow(AccessDenied);
    const list = await renderPage(StaffCalendarPage);
    expect(list).toContain("Winter concert");
    expect(list).not.toContain("Add an event");
    const page = await renderPage(StaffCalendarEventPage, { params: { id } });
    expect(page).toContain("Risers from the gym");
    expect(page).not.toContain("Change this event");
    expect(page).not.toContain("Cancel this event");
    expect(await pageOutcome(StaffCalendarEventPage, { params: { id: "not-an-id" } })).toEqual({ notFound: true });
  });
});

describe("a family's calendar: myCalendar() and the event page", () => {
  let a: SeededParent, b: SeededParent, staff: Staff, today: string;
  beforeEach(async () => {
    await resetDb();
    a = await seedSignedInParent(FAMILY_A);
    b = await seedSignedInParent(FAMILY_B);
    staff = await seedStaff({ email: "keeper@club.example", name: "Keeper" });
    today = await clubToday();
  });
  const range = () => [today, daysAfter(today, 55)] as const;
  const titles = async (p: SeededParent) => (await myCalendar(p.identity, ...range())).map((i) => i.title);

  it("shows an Everyone event to both families, a group's event only to the family with a student in it, and no staff note", async () => {
    const group = await seedClubGroup("Quillfeather ensemble", [FAMILY_A.students[0]!.qboId]);
    await seedClubEvent({ title: "Spring concert", createdBy: staff.id, inDays: 2, staffNote: "Piano tuner at 3" });
    const own = await seedClubEvent({ title: "Ensemble sectional", createdBy: staff.id, inDays: 4, groups: [group], staffNote: "Bus 9" });
    expect(await titles(a)).toEqual(["Spring concert", "Ensemble sectional"]);
    expect(await titles(b)).toEqual(["Spring concert"]);
    expect(JSON.stringify(await myCalendar(a.identity, ...range()))).not.toMatch(/Piano tuner|Bus 9/);
    expect(await myClubEvent(a.identity, own)).toMatchObject({ title: "Ensemble sectional", forWords: "Quillfeather ensemble" });
    expect(await myClubEvent(b.identity, own)).toBeNull();
    // The page answers the other family's event exactly as one that doesn't exist.
    asParent(b.identity);
    expect(await pageOutcome(CalendarEventPage, { params: { id: own } })).toEqual({ notFound: true });
    expect(await pageOutcome(CalendarEventPage, { params: { id: "5d0c2b7e-0000-4000-8000-00000000c0de" } })).toEqual({ notFound: true });
    expect(await pageOutcome(CalendarEventPage, { params: { id: "../payments" } })).toEqual({ notFound: true });
    asParent(a.identity);
    const page = await pageOutcome(CalendarEventPage, { params: { id: own } });
    if (!("html" in page)) expect.fail("the family's own group event must render");
    expect(page.html).toContain("Quillfeather ensemble");
    expect(page.html).not.toContain("Bus 9");
  });

  it("follows a student who moves: the new family sees the group's events and the old one doesn't; an inactive group reaches nobody", async () => {
    const group = await seedClubGroup("Movers", [FAMILY_A.students[0]!.qboId]);
    await seedClubEvent({ title: "Movers practice", createdBy: staff.id, inDays: 3, groups: [group] });
    expect(await titles(a)).toEqual(["Movers practice"]);
    await moveInCache([FAMILY_A.students[0]!.qboId], FAMILY_B.family.qboId);
    expect(await titles(a)).toEqual([]);
    expect(await titles(b)).toEqual(["Movers practice"]);
    await db.update(clubGroup).set({ active: false, inactiveSince: await clubToday() }).where(eq(clubGroup.id, group));
    expect(await titles(b)).toEqual([]);
  });

  it("shows a student's group events only while the student is active, and nothing to a family whose record is inactive", async () => {
    const group = await seedClubGroup("Color guard", [FAMILY_A.students[1]!.qboId]);
    await seedClubEvent({ title: "Guard rehearsal", createdBy: staff.id, inDays: 3, groups: [group] });
    const everyone = await seedClubEvent({ title: "Booster meeting", createdBy: staff.id, inDays: 3 });
    const [s] = await db.select({ id: student.id }).from(student).where(eq(student.name, FAMILY_A.students[1]!.name));
    await db.update(student).set({ active: false }).where(eq(student.id, s!.id));
    expect(await titles(a)).toEqual(["Booster meeting"]);
    await db.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId));
    expect(await titles(a)).toEqual([]);
    expect(await myClubEvent(a.identity, everyone)).toBeNull();
  });

  it("keeps a cancelled event, marked so with the club's words, until its day has passed", async () => {
    const soon = await seedClubEvent({ title: "Car wash", createdBy: staff.id, inDays: 2, cancelled: { by: staff.id, words: "Rained out." } });
    const gone = await seedClubEvent({ title: "Old bake sale", createdBy: staff.id, on: daysAfter(today, -2), cancelled: { by: staff.id } });
    const items = await myCalendar(a.identity, daysAfter(today, -30), daysAfter(today, 30));
    expect(items.map((i) => i.title)).toEqual(["Car wash"]);
    expect(items[0]).toMatchObject({ type: "club", cancelled: true, cancelWords: "Rained out." });
    expect(await myClubEvent(a.identity, soon)).toMatchObject({ cancelled: true });
    expect(await myClubEvent(a.identity, gone)).toBeNull();
  });

  it("holds the family's own sign-ups, never another family's, and its due dates with their state in words", async () => {
    const event = await seedEvent({ name: "Home game concessions", inDays: 6, shifts: [{ role: "Griddle", startsAt: "17:00", endsAt: "19:00" }] });
    await seedSignup({ shiftId: event.shifts[0]!.id, familyQboId: FAMILY_A.family.qboId, signedUpBy: a.identity.parentId, guardianName: FAMILY_A.parent.name });
    await seedSignup({ shiftId: event.shifts[0]!.id, familyQboId: FAMILY_B.family.qboId, signedUpBy: b.identity.parentId, guardianName: FAMILY_B.parent.name });
    await seedSeason({ name: "Spring", steps: [{ name: "Join", requirements: [
      { title: "Band camp form", appliesTo: "student", dueOn: daysAfter(today, 10) },
      { title: "Family checklist", appliesTo: "family", dueOn: daysAfter(today, 12), ticked: [FAMILY_A.family.qboId] },
      { title: "Brackenmoor only", appliesTo: "family", dueOn: daysAfter(today, 12), chosen: [FAMILY_B.family.qboId] },
    ] }] });
    const mine = await myCalendar(a.identity, ...range());
    expect(mine.map((i) => [i.type, i.title])).toEqual([
      ["signup", "You're signed up: Griddle"],
      ["due", `Band camp form due for ${FAMILY_A.students[0]!.name}`],
      ["due", `Band camp form due for ${FAMILY_A.students[1]!.name}`],
      ["due", "Family checklist due"],
    ]);
    expect(mine.filter((i) => i.type === "due").map((i) => i.type === "due" && i.stateWords)).toEqual(["To do", "To do", "Done"]);
    expect(JSON.stringify(mine)).not.toMatch(new RegExp(`${FAMILY_B.parent.name}|Brackenmoor`));
    // The page draws them, with the family's name, and nothing of the other's.
    asParent(a.identity);
    const page = await pageOutcome(CalendarPage);
    if (!("html" in page)) expect.fail("/calendar must render");
    expect(page.html).toContain("You&#x27;re signed up: Griddle");
    expect(page.html).toContain(FAMILY_A.family.name);
    expect(page.html).not.toContain("Brackenmoor");
  });

  it("sends a visitor with no session to sign in, carrying the event page's own address", async () => {
    signedOut();
    const id = await seedClubEvent({ title: "Booster meeting", createdBy: staff.id, inDays: 3 });
    expect(await pageOutcome(CalendarEventPage, { params: { id } })).toEqual({ redirect: `/sign-in?next=${encodeURIComponent(`/calendar/${id}`)}` });
  });
});
