import { describe, it, expect, beforeEach } from "vitest";
import { asc, eq } from "drizzle-orm";
import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, clubEvent, clubEventGroup, clubGroup, clubGroupMember, role, roleAssignment, roleRule, student } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { myCalendar, myClubEvent } from "@/lib/calendar/my-calendar";
import { groupChoices, stillAsksWords } from "@/lib/groups/groups";
import type { EventInput } from "@/lib/calendar/rules";
import { addGroupStudentsAction, createGroupAction, makeGroupActiveAction, makeGroupInactiveAction, removeGroupStudentAction, renameGroupAction } from "@/app/staff/(app)/groups/actions";
import { createClubEventAction, updateClubEventAction } from "@/app/staff/(app)/calendar/actions";
import GroupsPage from "@/app/staff/(app)/groups/page";
import GroupPage from "@/app/staff/(app)/groups/[id]/page";
import StaffCalendarPage from "@/app/staff/(app)/calendar/page";
import StaffCalendarEventPage from "@/app/staff/(app)/calendar/[id]/page";
import CalendarPage from "@/app/(parent)/calendar/page";
import CalendarEventPage from "@/app/(parent)/calendar/[id]/page";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { studentRecord } from "../helpers/volunteer";
import { askGroups } from "../helpers/groups";
import { seedSeason } from "../helpers/season";
import nextConfig from "../../next.config";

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
    expect(await renameGroupAction(id, "Drum line")).toEqual({ ok: true, message: "Renamed to Drum line. Families see the new name on its events, messages and files." });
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
    const list = await renderPage(GroupsPage);
    expect(list).toContain(`href="/staff/groups/${id}"`);
    expect(list).toContain("Add a group");
    const page = await renderPage(GroupPage, { params: { id } });
    expect(page).toContain(FAMILY_A.students[0]!.name);
    expect(page).toContain(FAMILY_B.students[0]!.name);
    expect(page).toContain(FAMILY_B.family.name);
    expect(page).toContain("Remove from the group");
    expect(page).toContain("Rename this group");
    expect(page).toContain("1 student. Their families see this group");
    expect(await pageOutcome(GroupPage, { params: { id: "not-an-id" } })).toEqual({ notFound: true });
    expect(await pageOutcome(GroupPage, { params: { id: "5d0c2b7e-0000-4000-8000-00000000c0de" } })).toEqual({ notFound: true });
  });

  it("shows the groups without their buttons to someone who may see the roster, refuses them every write, and keeps the pages from someone who may not", async () => {
    const id = await made("Drumline");
    asStaff(await staffWith("reader@club.example", "Roster.Read"));
    await expect(createGroupAction("Jazz band")).rejects.toThrow(AccessDenied);
    await expect(renameGroupAction(id, "Jazz band")).rejects.toThrow(AccessDenied);
    await expect(addGroupStudentsAction(id, [String(await studentRecord(FAMILY_A.students[0]!.qboId))])).rejects.toThrow(AccessDenied);
    await expect(removeGroupStudentAction(id, String(await studentRecord(FAMILY_A.students[0]!.qboId)))).rejects.toThrow(AccessDenied);
    await expect(makeGroupInactiveAction(id)).rejects.toThrow(AccessDenied);
    await expect(makeGroupActiveAction(id)).rejects.toThrow(AccessDenied);
    const page = await renderPage(GroupPage, { params: { id } });
    expect(page).toContain("Only staff who may keep groups can change them.");
    expect(page).not.toContain("Remove from the group");
    expect(page).not.toContain("Add students");
    expect(page).not.toContain("Make this group inactive");
    expect(await renderPage(GroupsPage)).not.toContain("Add a group");
    // Keeping groups without seeing the roster: every write refused, as the guard refuses.
    asStaff(await staffWith("keeper@club.example", "Calendar.Groups.ReadWrite"));
    await expect(createGroupAction("Jazz band")).rejects.toThrow(AccessDenied);
    await expect(addGroupStudentsAction(id, [String(await studentRecord(FAMILY_A.students[0]!.qboId))])).rejects.toThrow(AccessDenied);
    await expect(removeGroupStudentAction(id, String(await studentRecord(FAMILY_A.students[0]!.qboId)))).rejects.toThrow(AccessDenied);
    await expect(makeGroupInactiveAction(id)).rejects.toThrow(AccessDenied);
    // Someone who keeps events but may not see every family's students has no way to the groups' pages.
    asStaff(await staffWith("director2@club.example", "Calendar.Event.ReadWrite"));
    expect(await pageOutcome(GroupsPage)).toEqual({ redirect: "/refused" });
    expect(await pageOutcome(GroupPage, { params: { id } })).toEqual({ redirect: "/refused" });
    expect(await renderPage(StaffCalendarPage)).not.toContain('href="/staff/groups"');
  });

  it("leads the groups' old addresses, under Calendar, to where they are now", async () => {
    const moved = await nextConfig.redirects!();
    expect(moved).toEqual([
      { source: "/staff/calendar/groups", destination: "/staff/groups", permanent: false },
      { source: "/staff/calendar/groups/:id", destination: "/staff/groups/:id", permanent: false },
    ]);
  });

  it("finds the students to add by part of a student's or family's name, any case or accent, for a club with hundreds", async () => {
    const id = await made("Drumline");
    await addGroupStudentsAction(id, [String(await studentRecord(FAMILY_A.students[0]!.qboId))]);
    const page = await renderPage(GroupPage, { params: { id }, searchParams: { q: "  bARNÁby " } });
    expect(page).toContain("Find a student");
    expect(page).toContain(FAMILY_B.students[0]!.name);
    expect(page).not.toContain(FAMILY_B.students[1]!.name);
    expect(page).not.toContain(FAMILY_A.students[1]!.name);
    // Who is in the group is listed whatever the search.
    expect(page).toContain(FAMILY_A.students[0]!.name);
    expect(page).toContain("Show every student");
    const byFamily = await renderPage(GroupPage, { params: { id }, searchParams: { q: "alderquist" } });
    expect(byFamily).toContain(FAMILY_A.students[1]!.name);
    expect(byFamily).not.toContain(FAMILY_B.students[0]!.name);
    const none = await renderPage(GroupPage, { params: { id }, searchParams: { q: "Zebedee" } });
    expect(none).toContain("No student outside this group matches “Zebedee”.");
    // With no search, everyone not in the group is offered.
    const all = await renderPage(GroupPage, { params: { id } });
    for (const s of [FAMILY_A.students[1]!, ...FAMILY_B.students]) expect(all).toContain(s.name);
    expect(all).not.toContain("Show every student");
    // A search no page sends, too long or not one value, is cut or ignored, never an error.
    expect(await renderPage(GroupPage, { params: { id }, searchParams: { q: "x".repeat(5000) } })).toContain("No student outside this group matches");
    expect(await renderPage(GroupPage, { params: { id }, searchParams: { q: ["a", "b"] } })).toContain(FAMILY_B.students[1]!.name);
  });
});

describe("a group a requirement is asked of", () => {
  const [AURELIO, AZALEA] = [FAMILY_A.students[0]!, FAMILY_A.students[1]!];
  const first = (name: string) => name.split(" ")[0]!;
  let id: string, titles: string[], seasonId: string, requirementIds: Record<string, string>;
  beforeEach(async () => {
    await resetDb();
    await seedSignedInParent(FAMILY_A);
    await seedSignedInParent(FAMILY_B);
    asStaff(await staffWith("director@club.example", "Calendar.Groups.ReadWrite", "Roster.Read", "Season.Steps.Read"));
    id = await made("Drumline");
    titles = ["Drum key bought", "Bus fee"];
    ({ seasonId, requirementIds } = await seedSeason({ name: "Fall 2026", steps: [{ name: "Join", requirements: [
      { title: titles[0]!, appliesTo: "student" }, { title: titles[1]!, appliesTo: "family" }, { title: "Handbook read", appliesTo: "family" }] }] }));
    for (const t of titles) await askGroups(requirementIds[t]!, [id]);
  });
  const recordId = async (s: { qboId: string }) => String(await studentRecord(s.qboId));
  const page = () => renderPage(GroupPage, { params: { id } });

  it("says what a student is now asked for on joining, and what they stop being asked for before they leave", async () => {
    expect(await page()).toContain("2 requirements are then asked of each student, or of their family.");
    // One added, by name; the family's requirement counts once, and a brother or sister adds only their own.
    expect(await addGroupStudentsAction(id, [await recordId(AURELIO)])).toMatchObject({ ok: true, message: `1 added. 2 requirements are now asked of ${first(AURELIO.name)} and their family.` });
    expect(await page()).toContain(`${first(AURELIO.name)} and their family stop being asked for 2 requirements. Anything already signed or paid is kept.`);
    await addGroupStudentsAction(id, [await recordId(AZALEA)]);
    const both = await page();
    for (const s of [AURELIO, AZALEA]) expect(both).toContain(`${first(s.name)} stops being asked for 1 requirement. Anything already signed or paid is kept.`);
  });

  it("lists the requirements it is on, linked only for someone who may see the season, and what uses it", async () => {
    const link = `href="/staff/seasons/${seasonId}/requirements/${requirementIds[titles[0]!]}"`;
    const seen = await page();
    for (const t of titles) expect(seen).toContain(t);
    expect(seen).not.toContain("Handbook read");
    expect(seen).toContain(link);
    expect(await renderPage(GroupsPage)).toContain("2 requirements");
    asStaff(await staffWith("reader@club.example", "Roster.Read"));
    const plain = await page();
    expect(plain).toContain(titles[0]);
    expect(plain).not.toContain("/staff/seasons/");
  });

  it("says its requirements keep asking the same students before it is made inactive, and audits how many", async () => {
    await addGroupStudentsAction(id, [await recordId(AURELIO)]);
    const words = stillAsksWords(2);
    expect(await page()).toContain(words.replaceAll("'", "&#x27;"));
    expect(await makeGroupInactiveAction(id)).toMatchObject({ ok: true });
    expect((await audits("calendar.group.deactivate"))[0]!.after).toMatchObject({ active: false, requirements: 2 });
    expect(await db.select().from(clubGroupMember)).toHaveLength(1);
  });
});

describe("a group made inactive", () => {
  let a: SeededParent, b: SeededParent, today: string, groupB: string, director: Staff;
  beforeEach(async () => {
    await resetDb();
    a = await seedSignedInParent(FAMILY_A);
    b = await seedSignedInParent(FAMILY_B);
    director = await staffWith("director@club.example", "Calendar.Groups.ReadWrite", "Calendar.Event.ReadWrite", "Roster.Read");
    asStaff(director);
    today = await clubToday();
    groupB = await made("Wrenhallow tubas");
    await addGroupStudentsAction(groupB, [String(await studentRecord(FAMILY_B.students[0]!.qboId))]);
  });
  const titles = async (p: SeededParent) => (await myCalendar(p.identity, daysAfter(today, -30), daysAfter(today, 55))).map((i) => i.title).sort();
  async function eventFor(title: string, day: number, groupIds: string[]): Promise<string> {
    const r = await createClubEventAction(form({ title, startsOn: daysAfter(today, day), audience: "groups", groupIds }));
    if (!r.ok || !r.eventId) expect.fail(`the event ${title} must be added`);
    return r.eventId;
  }

  it("says what happens to its upcoming events, is offered for none, keeps its past ones, and is made active again, each audited", async () => {
    const other = await made("Quillfeather flutes");
    await addGroupStudentsAction(other, [String(await studentRecord(FAMILY_A.students[0]!.qboId))]);
    const alone = await eventFor("Tuba sectional", 3, [groupB]);
    const shared = await eventFor("Low brass night", 4, [groupB, other]);
    // A past event for the group (the form refuses a day that has passed, so it is stored as it would have been).
    const pastId = "5d0c2b7e-0000-4000-8000-0000000c11a1";
    const [past] = await db.insert(clubEvent).values({ id: pastId, seriesId: pastId, title: "Tuba clinic", kind: "practice", startsOn: daysAfter(today, -5), endsOn: daysAfter(today, -5), allDay: true,
      audience: "groups", createdBy: director.id }).returning();
    await db.insert(clubEventGroup).values({ eventId: past!.id, groupId: groupB });
    const cancelled = await eventFor("Tuba picnic", 6, [groupB]);
    await db.update(clubEvent).set({ cancelledAt: new Date(), cancelledBy: director.id }).where(eq(clubEvent.id, cancelled));
    expect(await titles(b)).toEqual(["Low brass night", "Tuba clinic", "Tuba picnic", "Tuba sectional"]);

    // Before the press, the page says what it will do: two upcoming events (the cancelled one isn't counted), one of them for no other group.
    const before = await renderPage(GroupPage, { params: { id: groupB } });
    expect(before).toContain("Make this group inactive");
    expect(before).toContain("Its 2 upcoming events stop going to its families, and 1 of them then reaches no family until you choose who it&#x27;s for.");

    expect(await makeGroupInactiveAction(groupB)).toEqual({ ok: true, message: "Wrenhallow tubas is inactive. Its 2 upcoming events no longer go to its families." });
    expect(await makeGroupInactiveAction(groupB)).toEqual({ ok: true, message: "Wrenhallow tubas is inactive already, so nothing changed." });
    const rows = await audits("calendar.group.deactivate");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetType: "club_group", targetId: groupB, actorId: director.id, permission: "Calendar.Groups.ReadWrite",
      before: { name: "Wrenhallow tubas", active: true }, after: { name: "Wrenhallow tubas", active: false, inactiveSince: today, upcomingEvents: 2, leftForNoGroup: 1 } });
    expect((await db.select().from(clubGroup).where(eq(clubGroup.id, groupB)))[0]).toMatchObject({ active: false, inactiveSince: today });
    // Its students stay in it, for if it comes back.
    expect(await db.select().from(clubGroupMember).where(eq(clubGroupMember.groupId, groupB))).toHaveLength(1);

    // Its upcoming events no longer reach B (the cancelled one neither); its past one does, still showing the group's name.
    expect(await titles(b)).toEqual(["Tuba clinic"]);
    asParent(b.identity);
    expect(await renderPage(CalendarEventPage, { params: { id: past!.id } })).toContain("Wrenhallow tubas");
    expect(await pageOutcome(CalendarEventPage, { params: { id: alone } })).toEqual({ notFound: true });
    // The shared event goes on to the other group, named alone.
    expect(await titles(a)).toEqual(["Low brass night"]);
    asParent(a.identity);
    const sharedPage = await renderPage(CalendarEventPage, { params: { id: shared } });
    expect(sharedPage).toContain("Quillfeather flutes");
    expect(sharedPage).not.toContain("Wrenhallow tubas");

    // Offered for no new event, and refused if sent anyway; no change to its students or name.
    asStaff(director);
    expect((await groupChoices()).map((c) => c.name)).toEqual(["Quillfeather flutes"]);
    expect(await createClubEventAction(form({ startsOn: daysAfter(today, 8), audience: "groups", groupIds: [groupB] })))
      .toEqual({ ok: false, errors: ["One of the groups ticked isn't there any more. Reload the page and tick them again."] });
    expect(await renameGroupAction(groupB, "Tubas")).toEqual({ ok: false, errors: ["That group isn't there any more. Reload the page."] });
    expect(await addGroupStudentsAction(groupB, [String(await studentRecord(FAMILY_A.students[1]!.qboId))])).toMatchObject({ ok: true, rows: [{ outcome: "skipped" }] });
    expect(await db.select().from(clubGroupMember).where(eq(clubGroupMember.groupId, groupB))).toHaveLength(1);
    expect(await removeGroupStudentAction(groupB, String(await studentRecord(FAMILY_B.students[0]!.qboId)))).toEqual({ ok: false, errors: ["That group isn't there any more. Reload the page."] });
    // Staff see it named on its past event only.
    expect(await renderPage(StaffCalendarEventPage, { params: { id: past!.id } })).toContain("Wrenhallow tubas");
    expect(await renderPage(StaffCalendarEventPage, { params: { id: alone } })).toContain("No group");

    // Its pages: listed under Inactive groups; its own page with its students and Make this group active again, nothing to change.
    const list = await renderPage(GroupsPage);
    expect(list).toContain("Inactive groups");
    expect(list).toContain(`href="/staff/groups/${groupB}"`);
    const page = await renderPage(GroupPage, { params: { id: groupB } });
    expect(page).toContain("Make this group active again");
    expect(page).toContain("It&#x27;s offered for new events, requirements, messages and files again, and its 2 upcoming events go to its families again.");
    expect(page).toContain("Inactive since");
    expect(page).toContain(FAMILY_B.students[0]!.name);
    expect(page).not.toContain("Remove from the group");
    expect(page).not.toContain("Rename this group");
    expect(page).not.toContain("Add students");
    expect(page).not.toContain("Make this group inactive");

    // Made active again: its upcoming events reach B once more, and it is offered again.
    expect(await makeGroupActiveAction(groupB)).toEqual({ ok: true, message: "Wrenhallow tubas is active again. Its 2 upcoming events go to its families again." });
    expect(await makeGroupActiveAction(groupB)).toEqual({ ok: true, message: "Wrenhallow tubas is active already, so nothing changed." });
    const back = await audits("calendar.group.reactivate");
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ targetId: groupB, before: { active: false, inactiveSince: today }, after: { name: "Wrenhallow tubas", active: true, upcomingEvents: 2 } });
    expect((await db.select().from(clubGroup).where(eq(clubGroup.id, groupB)))[0]).toMatchObject({ active: true, inactiveSince: null });
    expect(await titles(b)).toEqual(["Low brass night", "Tuba clinic", "Tuba picnic", "Tuba sectional"]);
    expect((await groupChoices()).map((c) => c.name)).toEqual(["Quillfeather flutes", "Wrenhallow tubas"]);
    expect(await renderPage(GroupsPage)).not.toContain("Inactive groups");
  });

  it("keeps it on an event that ended yesterday, and takes it off one whose last day is today or still to come", async () => {
    const stored = async (id: string, title: string, from: number, to: number) => {
      await db.insert(clubEvent).values({ id, seriesId: id, title, kind: "practice", startsOn: daysAfter(today, from), endsOn: daysAfter(today, to), allDay: true, audience: "groups", createdBy: director.id });
      await db.insert(clubEventGroup).values({ eventId: id, groupId: groupB });
    };
    await stored("5d0c2b7e-0000-4000-8000-0000000c11b1", "Ended yesterday", -1, -1);
    await stored("5d0c2b7e-0000-4000-8000-0000000c11b2", "Last day today", 0, 0);
    await stored("5d0c2b7e-0000-4000-8000-0000000c11b3", "Camp under way", -2, 2);
    expect(await titles(b)).toEqual(["Camp under way", "Ended yesterday", "Last day today"]);
    expect(await makeGroupInactiveAction(groupB)).toEqual({ ok: true, message: "Wrenhallow tubas is inactive. Its 2 upcoming events no longer go to its families." });
    expect(await titles(b)).toEqual(["Ended yesterday"]);
  });

  it("says plainly when it has no upcoming events, and refuses ids that aren't a page's or a group's", async () => {
    expect(await renderPage(GroupPage, { params: { id: groupB } })).toContain("It won&#x27;t be offered for new events, requirements, messages or files, and its past events keep it.");
    expect(await makeGroupInactiveAction("not-an-id")).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect(await makeGroupActiveAction(42)).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect(await makeGroupInactiveAction("5d0c2b7e-0000-4000-8000-00000000c0de")).toEqual({ ok: false, errors: ["That group isn't there any more. Reload the page."] });
    expect(await makeGroupInactiveAction(groupB)).toEqual({ ok: true, message: "Wrenhallow tubas is inactive." });
    expect(await audits("calendar.group.reactivate")).toEqual([]);
    expect(await makeGroupActiveAction(groupB)).toEqual({ ok: true, message: "Wrenhallow tubas is active again." });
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
    // Who it's for is in the feed's words ("Game, for Wrenhallow tubas"), so it raises the revision too.
    expect(e).toMatchObject({ audience: "groups", revision: 1 });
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
