import { describe, it, expect, beforeEach } from "vitest";
import { asc, eq } from "drizzle-orm";
import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, clubEvent, clubEventGroup, clubGroupMember, role, roleAssignment, roleRule, student } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { myCalendar, myClubEvent } from "@/lib/calendar/my-calendar";
import { groupChoices } from "@/lib/calendar/groups";
import type { EventInput } from "@/lib/calendar/rules";
import { addGroupStudentsAction, createGroupAction, removeGroupStudentAction, renameGroupAction } from "@/app/staff/(app)/calendar/groups/actions";
import { createClubEventAction, updateClubEventAction } from "@/app/staff/(app)/calendar/actions";
import CalendarGroupsPage from "@/app/staff/(app)/calendar/groups/page";
import CalendarGroupPage from "@/app/staff/(app)/calendar/groups/[id]/page";
import StaffCalendarPage from "@/app/staff/(app)/calendar/page";
import StaffCalendarEventPage from "@/app/staff/(app)/calendar/[id]/page";
import CalendarPage from "@/app/(parent)/calendar/page";
import CalendarEventPage from "@/app/(parent)/calendar/[id]/page";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { studentRecord } from "../helpers/volunteer";

/**
 * The calendar's slice C4 (docs/superpowers/specs/2026-11-29-calendar-design.md, sections 3 and 6): staff keep groups of
 * students (make, rename, add many, remove one), each write in one transaction with its audit row, and choose who an
 * event is for. The privacy boundary: a family sees an event for groups only while one of its own active students is in
 * one of them, on its Agenda and on the event's page, which answers Not found for any other.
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

const form = (over: Partial<EventInput> = {}): EventInput => ({
  title: "Drumline practice", kind: "practice", startsOn: "", endsOn: "", allDay: false, startsAt: "18:00", endsAt: "20:00",
  place: "Band room", details: "Bring sticks.", staffNote: "Key from Mr. Ortiz", repeatsUntil: "", audience: "everyone", groupIds: [], ...over,
});
const seenOf = async (id: string) => (await db.select({ at: clubEvent.updatedAt }).from(clubEvent).where(eq(clubEvent.id, id)))[0]!.at.toISOString();

async function made(name: string): Promise<string> {
  const r = await createGroupAction(name);
  if (!r.ok || !r.groupId) expect.fail(`the group ${name} must be made`);
  return r.groupId;
}

describe("staff keep groups of students", () => {
  let staff: Staff;
  beforeEach(async () => {
    await resetDb();
    await seedSignedInParent(FAMILY_A);
    await seedSignedInParent(FAMILY_B);
    staff = await staffWith("director@club.example", "Calendar.Groups.ReadWrite", "Roster.Read");
    asStaff(staff);
  });

  it("makes a group, refusing an empty name and one another group has, each in words, with its audit row", async () => {
    expect(await createGroupAction("   ")).toEqual({ ok: false, errors: ["Give the group a name, such as Drumline."] });
    expect(await createGroupAction("x".repeat(61))).toEqual({ ok: false, errors: ["Make the name 60 characters or fewer."] });
    const r = await createGroupAction("  Drumline  ");
    expect(r).toMatchObject({ ok: true, message: "Drumline made. Add its students next." });
    expect(await createGroupAction("drumline")).toEqual({ ok: false, errors: ["There's already a group called drumline. Choose another name."] });
    const [row] = await audits("calendar.group.create");
    expect(row).toMatchObject({ targetType: "club_group", targetId: (r as { groupId: string }).groupId, actorId: staff.id, permission: "Calendar.Groups.ReadWrite", after: { name: "Drumline", active: true } });
    expect(await audits("calendar.group.create")).toHaveLength(1);
    // A value no page sends.
    expect(await createGroupAction(42)).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
  });

  it("renames a group, keeping the before and after, and refuses a name another group has", async () => {
    const id = await made("Drumline");
    await made("Color guard");
    expect(await renameGroupAction(id, "Color Guard")).toEqual({ ok: false, errors: ["There's already a group called Color Guard. Choose another name."] });
    expect(await renameGroupAction(id, "Drum line")).toEqual({ ok: true, message: "Renamed to Drum line. Families see the new name on its events." });
    expect(await renameGroupAction(id, "Drum line")).toEqual({ ok: true, message: "That's its name already, so nothing changed." });
    const rows = await audits("calendar.group.rename");
    expect(rows.map((x) => [x.before, x.after])).toEqual([[{ name: "Drumline", active: true }, { name: "Drum line", active: true }]]);
    expect(await renameGroupAction("not-an-id", "X")).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect(await renameGroupAction("5d0c2b7e-0000-4000-8000-00000000c0de", "X")).toEqual({ ok: false, errors: ["That group isn't there any more. Reload the page."] });
  });

  it("adds many students at once, each by its own press with its own audit row, skipping one already in or no longer active", async () => {
    const id = await made("Drumline");
    const a1 = String(await studentRecord(FAMILY_A.students[0]!.qboId)), b1 = String(await studentRecord(FAMILY_B.students[0]!.qboId));
    const a2 = String(await studentRecord(FAMILY_A.students[1]!.qboId));
    expect(await addGroupStudentsAction(id, [a1])).toMatchObject({ ok: true, message: "1 added." });
    await db.update(student).set({ active: false }).where(eq(student.id, a2 as never));
    const r = await addGroupStudentsAction(id, [a1, b1, a2]);
    expect(r).toEqual({ ok: true, message: "1 added, 2 skipped.", left: [], rows: [
      { id: a1, outcome: "skipped", why: "Already in this group." },
      { id: b1, outcome: "done" },
      { id: a2, outcome: "skipped", why: "That student isn't active in the club any more, so they can't be added." },
    ] });
    expect((await db.select().from(clubGroupMember)).map((m) => String(m.studentId)).sort()).toEqual([a1, b1].sort());
    const rows = await audits("calendar.group.member.add");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ targetType: "club_group", targetId: id, after: { group: "Drumline", studentId: b1, student: FAMILY_B.students[0]!.name } });
    // Ids that aren't a page's are refused whole; a group that isn't there skips every row.
    expect(await addGroupStudentsAction(id, ["nope"])).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect(await addGroupStudentsAction(id, [])).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    const gone = await addGroupStudentsAction("5d0c2b7e-0000-4000-8000-00000000c0de", [a2, b1]);
    expect(gone).toMatchObject({ ok: true, rows: [{ outcome: "skipped" }, { outcome: "skipped" }] });
  });

  it("removes one student by the row's press, audited, and says so when they were already out", async () => {
    const id = await made("Drumline");
    const a1 = String(await studentRecord(FAMILY_A.students[0]!.qboId));
    await addGroupStudentsAction(id, [a1]);
    expect(await removeGroupStudentAction(id, a1)).toEqual({ ok: true, message: `${FAMILY_A.students[0]!.name} removed from Drumline.` });
    expect(await removeGroupStudentAction(id, a1)).toEqual({ ok: false, errors: ["That student isn't in this group any more. Reload the page."] });
    expect(await db.select().from(clubGroupMember)).toEqual([]);
    const [row] = await audits("calendar.group.member.remove");
    expect(row).toMatchObject({ targetId: id, before: { group: "Drumline", studentId: a1, student: FAMILY_A.students[0]!.name, addedBy: staff.id } });
  });

  it("lists the groups with their counts, and a group's students and everyone else with their families", async () => {
    const id = await made("Drumline");
    await addGroupStudentsAction(id, [String(await studentRecord(FAMILY_A.students[0]!.qboId))]);
    const list = await renderPage(CalendarGroupsPage);
    expect(list).toContain(`href="/staff/calendar/groups/${id}"`);
    expect(list).toContain("Add a group");
    const page = await renderPage(CalendarGroupPage, { params: { id } });
    expect(page).toContain(FAMILY_A.students[0]!.name);
    expect(page).toContain(FAMILY_B.students[0]!.name);
    expect(page).toContain(FAMILY_B.family.name);
    expect(page).toContain("Remove from the group");
    expect(page).toContain("Rename this group");
    expect(page).toContain("1 student. Their families see this group");
    expect(await pageOutcome(CalendarGroupPage, { params: { id: "not-an-id" } })).toEqual({ notFound: true });
    expect(await pageOutcome(CalendarGroupPage, { params: { id: "5d0c2b7e-0000-4000-8000-00000000c0de" } })).toEqual({ notFound: true });
  });

  it("shows the groups without their buttons to someone who may see the roster, refuses them every write, and keeps the pages from someone who may not", async () => {
    const id = await made("Drumline");
    asStaff(await staffWith("reader@club.example", "Roster.Read"));
    await expect(createGroupAction("Jazz band")).rejects.toThrow(AccessDenied);
    await expect(renameGroupAction(id, "Jazz band")).rejects.toThrow(AccessDenied);
    await expect(addGroupStudentsAction(id, [String(await studentRecord(FAMILY_A.students[0]!.qboId))])).rejects.toThrow(AccessDenied);
    await expect(removeGroupStudentAction(id, String(await studentRecord(FAMILY_A.students[0]!.qboId)))).rejects.toThrow(AccessDenied);
    const page = await renderPage(CalendarGroupPage, { params: { id } });
    expect(page).toContain("Only staff who may keep groups can change them.");
    expect(page).not.toContain("Remove from the group");
    expect(page).not.toContain("Add students");
    expect(await renderPage(CalendarGroupsPage)).not.toContain("Add a group");
    // Keeping groups without seeing the roster: every write refused, as the guard refuses.
    asStaff(await staffWith("keeper@club.example", "Calendar.Groups.ReadWrite"));
    await expect(createGroupAction("Jazz band")).rejects.toThrow(AccessDenied);
    await expect(addGroupStudentsAction(id, [String(await studentRecord(FAMILY_A.students[0]!.qboId))])).rejects.toThrow(AccessDenied);
    await expect(removeGroupStudentAction(id, String(await studentRecord(FAMILY_A.students[0]!.qboId)))).rejects.toThrow(AccessDenied);
    // Someone who keeps events but may not see every family's students has no way to the groups' pages.
    asStaff(await staffWith("director2@club.example", "Calendar.Event.ReadWrite"));
    expect(await pageOutcome(CalendarGroupsPage)).toEqual({ redirect: "/refused" });
    expect(await pageOutcome(CalendarGroupPage, { params: { id } })).toEqual({ redirect: "/refused" });
    expect(await renderPage(StaffCalendarPage)).not.toContain('href="/staff/calendar/groups"');
  });
});

describe("who an event is for", () => {
  let a: SeededParent, b: SeededParent, today: string, groupB: string;
  beforeEach(async () => {
    await resetDb();
    a = await seedSignedInParent(FAMILY_A);
    b = await seedSignedInParent(FAMILY_B);
    asStaff(await staffWith("director@club.example", "Calendar.Groups.ReadWrite", "Calendar.Event.ReadWrite", "Roster.Read"));
    today = await clubToday();
    groupB = await made("Wrenhallow tubas");
    await addGroupStudentsAction(groupB, [String(await studentRecord(FAMILY_B.students[0]!.qboId))]);
  });
  const titles = async (p: SeededParent) => (await myCalendar(p.identity, today, daysAfter(today, 55))).map((i) => i.title);

  it("keeps a group's event from every other family: not on its Agenda, and Not found on the event's page", async () => {
    const r = await createClubEventAction(form({ title: "Tuba sectional", startsOn: daysAfter(today, 3), audience: "groups", groupIds: [groupB] }));
    if (!r.ok || !r.eventId) expect.fail("the group's event must be added");
    const id = r.eventId;
    expect(await db.select({ groupId: clubEventGroup.groupId }).from(clubEventGroup)).toEqual([{ groupId: groupB }]);
    expect(await titles(b)).toEqual(["Tuba sectional"]);
    expect(await titles(a)).toEqual([]);
    expect(await myClubEvent(a.identity, id)).toBeNull();
    asParent(a.identity);
    const agenda = await renderPage(CalendarPage);
    expect(agenda).not.toContain("Tuba sectional");
    expect(agenda).not.toContain("Wrenhallow tubas");
    expect(await renderPage(CalendarPage, { searchParams: { view: "month" } })).not.toContain("Tuba sectional");
    expect(await pageOutcome(CalendarEventPage, { params: { id } })).toEqual({ notFound: true });
    asParent(b.identity);
    const own = await renderPage(CalendarEventPage, { params: { id } });
    expect(own).toContain("Wrenhallow tubas");
    expect(own).not.toContain("Key from Mr. Ortiz");
    // B's student leaves the group: B no longer sees it either. A's joins: A does.
    await removeGroupStudentAction(groupB, String(await studentRecord(FAMILY_B.students[0]!.qboId)));
    expect(await titles(b)).toEqual([]);
    expect(await pageOutcome(CalendarEventPage, { params: { id } })).toEqual({ notFound: true });
    await addGroupStudentsAction(groupB, [String(await studentRecord(FAMILY_A.students[1]!.qboId))]);
    expect(await titles(a)).toEqual(["Tuba sectional"]);
  });

  it("changes who an event is for, audited, and the families it reaches follow at once", async () => {
    const r = await createClubEventAction(form({ title: "Booster meeting", startsOn: daysAfter(today, 2) }));
    if (!r.ok || !r.eventId) expect.fail("the event must be added");
    const id = r.eventId;
    expect(await titles(a)).toEqual(["Booster meeting"]);
    expect(await updateClubEventAction(id, await seenOf(id), form({ title: "Booster meeting", startsOn: daysAfter(today, 2), audience: "groups", groupIds: [groupB] }))).toMatchObject({ ok: true });
    expect(await titles(a)).toEqual([]);
    expect(await titles(b)).toEqual(["Booster meeting"]);
    const [e] = await db.select().from(clubEvent).where(eq(clubEvent.id, id));
    expect(e).toMatchObject({ audience: "groups", revision: 0 });
    const [row] = await audits("calendar.event.update");
    expect(row).toMatchObject({ before: { audience: "everyone", groupIds: [] }, after: { audience: "groups", groupIds: [groupB] } });
    const staffPage = await renderPage(StaffCalendarEventPage, { params: { id } });
    expect(staffPage).toContain("Wrenhallow tubas");
    expect(staffPage).toContain("Goes to</dt><dd");
    expect(await renderPage(StaffCalendarPage)).toContain("Wrenhallow tubas");
    expect(await updateClubEventAction(id, await seenOf(id), form({ title: "Booster meeting", startsOn: daysAfter(today, 2) }))).toMatchObject({ ok: true });
    expect(await db.select().from(clubEventGroup)).toEqual([]);
    expect(await titles(a)).toEqual(["Booster meeting"]);
  });

  it("refuses groups that aren't the club's, none ticked, and ids that aren't a page's, adding nothing", async () => {
    const day = daysAfter(today, 3);
    expect(await createClubEventAction(form({ startsOn: day, audience: "groups", groupIds: [] }))).toEqual({ ok: false, errors: ["Tick at least one group, or choose Everyone."] });
    expect(await createClubEventAction(form({ startsOn: day, audience: "groups", groupIds: ["5d0c2b7e-0000-4000-8000-00000000c0de"] })))
      .toEqual({ ok: false, errors: ["One of the groups ticked isn't there any more. Reload the page and tick them again."] });
    expect(await createClubEventAction(form({ startsOn: day, audience: "groups", groupIds: ["drumline"] }))).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect(await createClubEventAction({ ...form({ startsOn: day }), groupIds: "x" as never })).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect(await db.select().from(clubEvent)).toEqual([]);
  });

  it("offers the groups in the Add an event form with their counts, and how many families the groups ticked reach", async () => {
    const html = await renderPage(StaffCalendarPage, { searchParams: { add: "event" } });
    expect(html).toContain("Who it&#x27;s for");
    expect(html).toContain("Chosen groups");
    // The ticks are drawn once Chosen groups is chosen, from groupChoices(): names, counts and families as bare numbers.
    const groupA = await made("Quillfeather flutes");
    await addGroupStudentsAction(groupA, [String(await studentRecord(FAMILY_A.students[0]!.qboId)), String(await studentRecord(FAMILY_A.students[1]!.qboId))]);
    const choices = await groupChoices();
    expect(choices.map((g) => [g.name, g.students, g.reaches.length])).toEqual([["Quillfeather flutes", 2, 1], ["Wrenhallow tubas", 1, 1]]);
    expect(new Set(choices.flatMap((g) => g.reaches)).size).toBe(2);
    expect(JSON.stringify(choices)).not.toContain(String(a.identity.familyId));
  });
});
