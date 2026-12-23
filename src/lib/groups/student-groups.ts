// Staff only: one student's groups, read and changed from their family's page
// (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md, section 6, slice G3; docs/agents/calendar.md, "Groups").
// It reads which requirements each group is on and changes any student's groups by id, so parent code never imports it
// (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts). Who a requirement asks is ./rule.ts's alone.
import "server-only";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { clubGroup, clubGroupMember, family, requirement, requirementCoverGroup, season, seasonStep, student } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { asAppStudentId, type AppFamilyId } from "@/lib/families/ids";
import { recordNameWords } from "@/lib/families/words";
import type { GroupOp } from "./groups";
import { seasonCounts } from "./requirements";
import { memberIsAsked } from "./rule";
import { groupsWords, nowAskedWords, stopsWords, type GroupAsk, type OnlyThrough } from "./words";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const refuse = (...errors: string[]): Done => ({ ok: false, errors });

/** A group a student is in, by name; an inactive one is named too, and marked. */
export type StudentGroup = { id: string; name: string; active: boolean };

/** The groups each active student of one family is in, active or not, by name, by the student's id; one in none is left out. */
export async function familyGroups(familyId: AppFamilyId): Promise<Map<string, StudentGroup[]>> {
  const rows = await db.select({ studentId: student.id, id: clubGroup.id, name: clubGroup.name, active: clubGroup.active }).from(clubGroupMember)
    .innerJoin(clubGroup, eq(clubGroup.id, clubGroupMember.groupId))
    .innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true)))
    .where(eq(student.familyId, familyId)).orderBy(asc(sql`lower(${clubGroup.name})`), asc(clubGroup.id));
  const out = new Map<string, StudentGroup[]>();
  for (const { studentId, ...g } of rows) out.set(String(studentId), [...(out.get(String(studentId)) ?? []), g]);
  return out;
}

/**
 * For each student in `groups` (familyGroups()), the requirements they could stop being asked for by leaving active
 * groups: each as whom it asks and the active groups it is on, so the form can say what a save stops before it is
 * pressed. One that keeps asking whatever is unticked isn't there: through an inactive group of theirs, or, for a
 * per-family one, through a brother or sister. An inactive family is asked for nothing, so it has none. The seasons are those the Groups pages speak of.
 */
export async function asksToLose(familyId: AppFamilyId, groups: ReadonlyMap<string, readonly StudentGroup[]>): Promise<Map<string, GroupAsk[]>> {
  const out = new Map<string, GroupAsk[]>();
  const mine = [...new Set([...groups.values()].flat().map((g) => g.id))];
  if (mine.length === 0) return out;
  const [asks] = await db.select({ id: family.id }).from(family).where(and(eq(family.id, familyId), eq(family.active, true)));
  if (!asks) return out;
  const on = db.select({ id: requirementCoverGroup.requirementId }).from(requirementCoverGroup).where(inArray(requirementCoverGroup.groupId, mine));
  const rows = await db.select({ id: requirement.id, to: requirement.appliesTo, groupId: clubGroup.id, active: clubGroup.active }).from(requirementCoverGroup)
    .innerJoin(clubGroup, eq(clubGroup.id, requirementCoverGroup.groupId))
    .innerJoin(requirement, eq(requirement.id, requirementCoverGroup.requirementId)).innerJoin(seasonStep, eq(seasonStep.id, requirement.stepId)).innerJoin(season, eq(season.id, seasonStep.seasonId))
    .where(and(inArray(requirement.id, on), seasonCounts(db)));
  const asked = new Map<string, { to: GroupAsk["to"]; groups: { id: string; active: boolean }[] }>();
  for (const r of rows) {
    const had = asked.get(r.id) ?? { to: r.to, groups: [] };
    had.groups.push({ id: r.groupId, active: r.active });
    asked.set(r.id, had);
  }
  for (const [studentId, theirs] of groups) {
    const isIn = new Set(theirs.map((g) => g.id));
    const siblings = new Set([...groups].filter(([id]) => id !== studentId).flatMap(([, g]) => g.map((x) => x.id)));
    const list = [...asked.values()].filter((r) => r.groups.some((g) => g.active && isIn.has(g.id))
      && !r.groups.some((g) => (!g.active && isIn.has(g.id)) || (r.to === "family" && siblings.has(g.id))));
    if (list.length) out.set(studentId, list.map((r) => ({ to: r.to, groups: r.groups.filter((g) => g.active).map((g) => g.id) })));
  }
  return out;
}

/** The requirements one student, and their family, are asked for through groups now, each once however many of the groups it is on. */
async function askedThroughGroups(tx: Tx, s: { id: typeof student.$inferSelect.id; familyId: AppFamilyId | null }): Promise<Map<string, GroupAsk["to"]>> {
  const rows = await tx.selectDistinct({ id: requirement.id, to: requirement.appliesTo }).from(requirementCoverGroup)
    .innerJoin(requirement, eq(requirement.id, requirementCoverGroup.requirementId)).innerJoin(seasonStep, eq(seasonStep.id, requirement.stepId)).innerJoin(season, eq(season.id, seasonStep.seasonId))
    .innerJoin(clubGroupMember, eq(clubGroupMember.groupId, requirementCoverGroup.groupId))
    .innerJoin(student, eq(student.id, clubGroupMember.studentId)).innerJoin(family, eq(family.id, student.familyId))
    .where(and(seasonCounts(tx), memberIsAsked(), or(
      and(eq(requirement.appliesTo, "student"), eq(student.id, s.id)),
      s.familyId === null ? undefined : and(eq(requirement.appliesTo, "family"), eq(student.familyId, s.familyId)))));
  return new Map(rows.map((r) => [r.id, r.to]));
}

/** Those of `a` that aren't in `b`, counted by whom they ask. */
function countLeft(a: ReadonlyMap<string, GroupAsk["to"]>, b: ReadonlyMap<string, GroupAsk["to"]>): OnlyThrough {
  const n = { student: 0, family: 0 };
  for (const [id, to] of a) if (!b.has(id)) n[to]++;
  return n;
}

export const STUDENT_GROUPS_COPY = {
  groupGone: "One of those groups isn't active any more, so nothing was saved. Reload the page.",
  studentGone: "That student isn't active in the club any more, so nothing was saved. Reload the page.",
  same: "Nothing was different, so nothing changed.",
} as const;

/**
 * Puts one active student in the groups of `join` and takes them out of those of `leave`, all or nothing: the student
 * and every group named are looked up again here, and one that isn't there, or isn't active, refuses the whole save.
 * Only what the person changed is sent, so a group someone else changed meanwhile stays as they left it, and one the
 * student is in (or out of) already is passed over. Each group joined or left has its own audit row, as on the group's
 * page. The answer says what is now asked, or no longer asked, of them or their family; every record is kept, and no
 * email goes.
 */
export async function chooseStudentGroups(studentId: string, change: { join: readonly string[]; leave: readonly string[] }, o: GroupOp): Promise<Done> {
  const leave = new Set(change.leave.map((id) => id.toLowerCase())), ids = [...new Set([...change.join.map((id) => id.toLowerCase()), ...leave])];
  return db.transaction(async (tx) => {
    // The groups before the student, in the ids' order, as every other write that locks them.
    const groups = ids.length === 0 ? [] : await tx.select({ id: clubGroup.id, name: clubGroup.name }).from(clubGroup)
      .where(and(inArray(clubGroup.id, ids), eq(clubGroup.active, true))).orderBy(asc(clubGroup.id)).for("update");
    if (groups.length !== ids.length) return refuse(STUDENT_GROUPS_COPY.groupGone);
    const [s] = await tx.select({ id: student.id, name: student.name, familyId: student.familyId }).from(student)
      .where(and(eq(student.id, asAppStudentId(studentId)), eq(student.active, true))).for("share");
    if (!s) return refuse(STUDENT_GROUPS_COPY.studentGone);
    const before = await askedThroughGroups(tx, s);
    const joined: typeof groups = [], left: typeof groups = [];
    for (const g of groups.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }))) {
      if (leave.has(g.id)) {
        const [gone] = await tx.delete(clubGroupMember).where(and(eq(clubGroupMember.groupId, g.id), eq(clubGroupMember.studentId, s.id))).returning();
        if (!gone) continue;
        left.push(g);
        await writeAudit({ actor: o.actor, action: "calendar.group.member.remove", permission: o.permission, targetType: "club_group", targetId: g.id, ip: o.ip,
          before: { group: g.name, studentId: s.id, student: s.name, addedBy: gone.addedBy } }, tx);
      } else {
        const [made] = await tx.insert(clubGroupMember).values({ groupId: g.id, studentId: s.id, addedBy: o.actor.id }).onConflictDoNothing().returning();
        if (!made) continue;
        joined.push(g);
        await writeAudit({ actor: o.actor, action: "calendar.group.member.add", permission: o.permission, targetType: "club_group", targetId: g.id, ip: o.ip,
          after: { group: g.name, studentId: s.id, student: s.name } }, tx);
      }
    }
    if (joined.length + left.length === 0) return { ok: true as const, message: STUDENT_GROUPS_COPY.same };
    const after = await askedThroughGroups(tx, s), name = recordNameWords(s.name, "student");
    const named = (list: typeof groups) => groupsWords(list.map((g) => ({ name: g.name, active: true })));
    const did = [joined.length ? `added to ${named(joined)}` : "", left.length ? `removed from ${named(left)}` : ""].filter(Boolean).join(" and ");
    return { ok: true as const, message: [`${name} ${did}.`, nowAskedWords(name, countLeft(after, before)), stopsWords(name, countLeft(before, after))].filter(Boolean).join(" ") };
  });
}
