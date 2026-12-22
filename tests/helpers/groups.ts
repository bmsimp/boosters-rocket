import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { clubGroupMember, requirement, requirementCover, requirementCoverGroup } from "@/lib/db/schema";
import { studentRecord } from "./volunteer";

/** Has a requirement asked of these groups, as Change who it is asked of leaves it: any chosen list cleared. */
export async function askGroups(requirementId: string, groupIds: string[]): Promise<void> {
  await db.delete(requirementCover).where(eq(requirementCover.requirementId, requirementId));
  await db.delete(requirementCoverGroup).where(eq(requirementCoverGroup.requirementId, requirementId));
  await db.update(requirement).set({ covers: "groups" }).where(eq(requirement.id, requirementId));
  if (groupIds.length) await db.insert(requirementCoverGroup).values(groupIds.map((groupId) => ({ requirementId, groupId })));
}
/** A student put in a group, or taken out of it, by their customer's id. */
export const join = async (groupId: string, studentQboId: string) => db.insert(clubGroupMember).values({ groupId, studentId: await studentRecord(studentQboId) });
export const leave = async (groupId: string, studentQboId: string) =>
  db.delete(clubGroupMember).where(and(eq(clubGroupMember.groupId, groupId), eq(clubGroupMember.studentId, await studentRecord(studentQboId))));
