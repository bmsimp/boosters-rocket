// Privacy: which club files a family may see (docs/superpowers/specs/2026-12-22-club-files-design.md, section 8, slice
// F2), decided here and nowhere else, so the list, Home's card and the bytes can never disagree. A file for everyone is
// for every family; one for groups is for a family with an active student in one of its groups. It asks about the
// session's family (ctx.familyId), not the person as a message does: a file has no email whose link must open while
// another family is showing. The groups are read as they are now, and an inactive one keeps its files.
// Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts): the caller passes the session's own
// family, never an id from the address, and is told nothing of a group none of its students is in.
import "server-only";
import { and, eq, exists, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { clubFile, clubFileGroup, clubGroup, clubGroupMember, family, student } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { memberIsAsked } from "@/lib/groups/rule";

/** The condition on `club_file` that holds for the files this family may see. */
export function fileIsFor(familyId: AppFamilyId): SQL {
  const throughAGroup = db.select({ one: sql`1` }).from(clubFileGroup)
    .innerJoin(clubGroupMember, eq(clubGroupMember.groupId, clubFileGroup.groupId))
    .innerJoin(student, eq(student.id, clubGroupMember.studentId))
    .innerJoin(family, eq(family.id, student.familyId))
    .where(and(eq(clubFileGroup.fileId, clubFile.id), eq(student.familyId, familyId), memberIsAsked()));
  return or(eq(clubFile.audience, "everyone"), and(eq(clubFile.audience, "groups"), exists(throughAGroup)))!;
}

/**
 * For each of these files, the groups it is for that this family's own students are in, by name. A group none of them is
 * in is never named, though the file is for it too: a parent isn't told it exists.
 */
export async function familyGroupsOf(familyId: AppFamilyId, fileIds: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (fileIds.length === 0) return out;
  const rows = await db.selectDistinct({ fileId: clubFileGroup.fileId, groupId: clubGroup.id, name: clubGroup.name }).from(clubFileGroup)
    .innerJoin(clubGroup, eq(clubGroup.id, clubFileGroup.groupId))
    .innerJoin(clubGroupMember, eq(clubGroupMember.groupId, clubGroup.id))
    .innerJoin(student, eq(student.id, clubGroupMember.studentId))
    .innerJoin(family, eq(family.id, student.familyId))
    .where(and(inArray(clubFileGroup.fileId, [...fileIds]), eq(student.familyId, familyId), memberIsAsked()));
  rows.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
  for (const r of rows) out.set(r.fileId, [...(out.get(r.fileId) ?? []), r.name]);
  return out;
}
