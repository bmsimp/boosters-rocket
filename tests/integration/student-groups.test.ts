import { describe, it, expect, beforeEach } from "vitest";
import { asStaff, renderPage } from "../helpers/signed-in";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, calendarMail, clubGroupMember, family, requirement, requirementCoverGroup, requirementProgress, role, roleAssignment, roleRule, season, seasonStep, student, writeQueue } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import type { AppFamilyId } from "@/lib/families/ids";
import { asksToLose, familyGroups, STUDENT_GROUPS_COPY } from "@/lib/groups/student-groups";
import { stoppedBy, stopsWords } from "@/lib/groups/words";
import { chooseGroupsAction } from "@/app/staff/(app)/groups/actions";
import RosterEntryPage from "@/app/staff/(app)/roster/[id]/page";
import { accountingOff, resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, seedTwoFamilies } from "../helpers/parent";
import { seedClubGroup } from "../helpers/calendar";
import { askGroups } from "../helpers/groups";
import { recordOfCustomer } from "../helpers/app-records";
import { rowNamed, tableHeaders } from "../helpers/table";

/**
 * A student's groups on their family's page (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md, slice G3): both
 * pages name them, and Choose groups changes several at once, all or nothing, looking up the student and every group
 * again.
 */
const [AURELIO, AZALEA] = FAMILY_A.students as [typeof FAMILY_A.students[0], typeof FAMILY_A.students[0]];
const NOBODY = "5d0c2b7e-0000-4000-8000-00000000c0de";
const NOT_FROM_PAGE = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
let familyId: AppFamilyId, aurelio: string, azalea: string, own: string, brass: string, drumline: string, jazz: string, stepId: string;
let keeper: Awaited<ReturnType<typeof seedStaff>>;

async function staffWith(email: string, ...patterns: string[]) {
  const s = await seedStaff({ email, name: email.split("@")[0] });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}
/** A requirement of the current season asked of these groups. */
async function ask(groups: string[], appliesTo: "student" | "family" = "student"): Promise<string> {
  const [r] = await db.insert(requirement).values({ stepId, kind: "checklist", title: "Valve oil bought", required: true, appliesTo, position: 90 }).returning();
  await askGroups(r!.id, groups);
  return r!.id;
}
const groupsOf = async (studentId: string) => (await db.select({ id: clubGroupMember.groupId }).from(clubGroupMember).where(eq(clubGroupMember.studentId, studentId as never))).map((r) => r.id).sort();
const audits = () => db.select().from(auditLog).where(inArray(auditLog.action, ["calendar.group.member.add", "calendar.group.member.remove"])).orderBy(asc(auditLog.id));
const page = () => renderPage(RosterEntryPage, { params: { id: String(familyId) } });

beforeEach(async () => {
  await resetDb();
  await seedTwoFamilies();
  familyId = await recordOfCustomer(FAMILY_A.family.qboId, "family");
  aurelio = String(await recordOfCustomer(AURELIO.qboId, "student"));
  azalea = String(await recordOfCustomer(AZALEA.qboId, "student"));
  own = (await groupsOf(aurelio))[0]!; // "Quillfeather ensemble", with a requirement of its own
  brass = await seedClubGroup("Brass", []);
  drumline = await seedClubGroup("Drumline", []);
  jazz = await seedClubGroup("Jazz band", [AZALEA.qboId], { active: false });
  stepId = (await db.select({ id: seasonStep.id }).from(seasonStep).innerJoin(season, eq(season.id, seasonStep.seasonId)).where(eq(season.isCurrent, true)))[0]!.id;
  keeper = await staffWith("keeper@club.example", "Roster.Read", "Calendar.Groups.ReadWrite");
  asStaff(keeper);
});

describe.each([["with QuickBooks on", false], ["with no books", true]])("a family's page %s", (_, off) => {
  beforeEach(async () => { if (off) await accountingOff(); });

  it("names each active student's groups, an inactive one marked, or says None, to anyone who may open it", async () => {
    asStaff(await staffWith("reader@club.example", "Roster.Read"));
    let html = await page();
    expect(tableHeaders(html)).toContain("Groups");
    expect(rowNamed(html, AURELIO.name)![1]).toBe("Quillfeather ensemble");
    expect(rowNamed(html, AZALEA.name)![1]).toBe("Jazz band (inactive)");
    expect(html).not.toContain("Choose groups");
    await db.delete(clubGroupMember).where(eq(clubGroupMember.studentId, azalea as never));
    html = await page();
    expect(rowNamed(html, AZALEA.name)![1]).toBe("None");
  });

  it("offers Choose groups to staff who may keep groups: the active groups with their counts, the student's own ticked", async () => {
    await chooseGroupsAction(azalea, [brass], []);
    const html = await page();
    expect(html).toContain(`Choose groups for ${AURELIO.name}`);
    const drawer = html.slice(html.indexOf(`Choose groups for ${AZALEA.name}`), html.indexOf("Save groups", html.indexOf(`Choose groups for ${AZALEA.name}`)));
    const boxes = [...drawer.matchAll(/<input type="checkbox"([^>]*)\/>([^<]*)/g)].map((m) => [m[2], m[1]!.includes("checked")]);
    expect(boxes.filter(([, on]) => on)).toEqual([["Brass (1 student)", true]]);
    expect(boxes).toContainEqual(["Drumline (0 students)", false]);
    expect(boxes.some(([label]) => String(label).includes("Jazz band"))).toBe(false);
    expect(drawer).toContain("Azalea is also in Jazz band (inactive), which can&#x27;t be changed here.");
    expect(drawer).toContain("Azalea is asked for what these groups are asked for.");
  });

  it("shows no groups and no button for an inactive student", async () => {
    await db.update(student).set({ active: false }).where(eq(student.id, aurelio as never));
    const html = await page();
    expect(rowNamed(html, AURELIO.name)![1]).toBe("Not shown while inactive");
    expect(html).not.toContain(`Choose groups for ${AURELIO.name}`);
  });
});

describe("Choose groups", () => {
  it("joins and leaves several at once, each with its audit row, and says what is asked now and no longer, each once", async () => {
    const ofOwn = (await db.select().from(requirementCoverGroup).where(eq(requirementCoverGroup.groupId, own))).length;
    expect(ofOwn).toBeGreaterThan(0);
    await ask([brass, drumline]); // on two of the groups joined: counted once
    await ask([own, brass]);      // still asked through Brass: neither
    const kept = (await db.select({ id: requirement.id }).from(requirementProgress).innerJoin(requirement, eq(requirement.id, requirementProgress.requirementId))).length;
    const queued = [(await db.select().from(writeQueue)).length, (await db.select().from(calendarMail)).length];
    const r = await chooseGroupsAction(aurelio, [drumline, brass], [own]);
    expect(r).toMatchObject({ ok: true });
    expect((r as { message: string }).message).toBe("Aurelio Alderquist added to Brass and Drumline and removed from Quillfeather ensemble. 1 requirement is now asked of Aurelio. "
      + `Aurelio stops being asked for ${ofOwn} ${ofOwn === 1 ? "requirement" : "requirements"}.`);
    expect(await groupsOf(aurelio)).toEqual([brass, drumline].sort());
    expect((await audits()).map((x) => [x.action, x.targetId, x.permission, x.actorId])).toEqual([
      ["calendar.group.member.add", brass, "Calendar.Groups.ReadWrite", keeper.id],
      ["calendar.group.member.add", drumline, "Calendar.Groups.ReadWrite", keeper.id],
      ["calendar.group.member.remove", own, "Calendar.Groups.ReadWrite", keeper.id],
    ]);
    expect((await audits())[2]).toMatchObject({ targetType: "club_group", before: { group: "Quillfeather ensemble", studentId: aurelio, student: AURELIO.name } });
    // Records are kept, no email goes, and nothing is sent to the books.
    expect((await db.select().from(requirementProgress)).length).toBe(kept);
    expect([(await db.select().from(writeQueue)).length, (await db.select().from(calendarMail)).length]).toEqual(queued);
  });

  it("counts what the family is asked only when no brother or sister keeps it asked", async () => {
    await ask([brass], "family");
    expect(await chooseGroupsAction(aurelio, [brass], [])).toEqual({ ok: true, message: "Aurelio Alderquist added to Brass. 1 requirement is now asked of Aurelio's family." });
    expect(await chooseGroupsAction(azalea, [brass], [])).toEqual({ ok: true, message: "Azalea Alderquist added to Brass." });
    expect(await chooseGroupsAction(aurelio, [], [brass])).toEqual({ ok: true, message: "Aurelio Alderquist removed from Brass." });
    expect(await chooseGroupsAction(azalea, [], [brass])).toEqual({ ok: true, message: "Azalea Alderquist removed from Brass. Azalea's family stops being asked for 1 requirement." });
  });

  it("says before the press what the save then says it did", async () => {
    await ask([brass, drumline]); await ask([brass]); await ask([brass], "family"); await ask([brass, jazz]);
    await chooseGroupsAction(azalea, [brass, drumline], []);
    const first = async (ticked: string[]) => stopsWords(AZALEA.name, stoppedBy((await asksToLose(familyId, await familyGroups(familyId))).get(azalea)!, ticked));
    expect(await first([brass, drumline])).toBeNull();
    // The one Drumline is on too goes on, and so does the one her inactive group is on.
    expect(await first([drumline])).toBe("Azalea and their family stop being asked for 2 requirements.");
    const words = await first([]);
    expect(words).toBe("Azalea and their family stop being asked for 3 requirements.");
    expect(await chooseGroupsAction(azalea, [], [brass, drumline])).toEqual({ ok: true, message: `Azalea Alderquist removed from Brass and Drumline. ${words}` });
  });

  it("warns of nothing for an inactive family, which is asked for nothing", async () => {
    await db.update(family).set({ active: false }).where(eq(family.id, familyId));
    expect((await asksToLose(familyId, await familyGroups(familyId))).size).toBe(0);
    expect(await chooseGroupsAction(aurelio, [], [own])).toEqual({ ok: true, message: "Aurelio Alderquist removed from Quillfeather ensemble." });
  });

  it("changes nothing at all when one group is unknown or inactive, or the student is unknown or inactive", async () => {
    const before = await db.select().from(clubGroupMember);
    const gone = { ok: false, errors: [STUDENT_GROUPS_COPY.groupGone] }, away = { ok: false, errors: [STUDENT_GROUPS_COPY.studentGone] };
    expect(await chooseGroupsAction(aurelio, [brass, NOBODY], [own])).toEqual(gone);
    expect(await chooseGroupsAction(aurelio, [brass, jazz], [])).toEqual(gone);
    expect(await chooseGroupsAction(azalea, [brass], [jazz])).toEqual(gone);
    expect(await chooseGroupsAction(NOBODY, [brass], [])).toEqual(away);
    await db.update(student).set({ active: false }).where(eq(student.id, aurelio as never));
    expect(await chooseGroupsAction(aurelio, [brass], [own])).toEqual(away);
    // Values no page sends.
    for (const args of [["x", [brass], []], [azalea, "x", []], [azalea, [brass], null], [azalea, [42], []], [azalea, [brass], [brass.toUpperCase()]]]) {
      expect(await (chooseGroupsAction as (...a: unknown[]) => Promise<unknown>)(...args)).toEqual(NOT_FROM_PAGE);
    }
    expect(await db.select().from(clubGroupMember)).toEqual(before);
    expect(await audits()).toEqual([]);
  });

  it("changes only what was changed on the page: a group they joined or left meanwhile is passed over", async () => {
    await chooseGroupsAction(aurelio, [drumline], []);
    expect(await chooseGroupsAction(aurelio, [drumline], [brass])).toEqual({ ok: true, message: STUDENT_GROUPS_COPY.same });
    expect(await chooseGroupsAction(aurelio, [], [])).toEqual({ ok: true, message: STUDENT_GROUPS_COPY.same });
    expect(await groupsOf(aurelio)).toEqual([own, drumline].sort());
    expect(await audits()).toHaveLength(1);
  });

  it("needs both permissions, and refuses as the guard does", async () => {
    for (const [email, has, lacks] of [["reader@club.example", "Roster.Read", "Calendar.Groups.ReadWrite"], ["groups@club.example", "Calendar.Groups.ReadWrite", "Roster.Read"]] as const) {
      asStaff(await staffWith(email, has));
      await expect(chooseGroupsAction(aurelio, [brass], [])).rejects.toThrow(AccessDenied);
      expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "access.refused"), eq(auditLog.permission, lacks)))).toHaveLength(1);
    }
    expect(await groupsOf(aurelio)).toEqual([own]);
  });
});
