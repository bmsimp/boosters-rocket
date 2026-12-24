// Privacy: who a club message is for (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md, sections 3 and 5),
// decided here and nowhere else, so a parent's list, a message's page, its poster's profile, its files, its email and
// its push can never disagree. A message for everyone is for every parent; one for groups is for each person who is a
// guardian, by a row that counts at the gate (guardianRowCounts()), of a family with an active student in one of its
// groups; one for a family (docs/superpowers/specs/2026-12-21-messages-next-design.md, section 3) is for that family's
// guardians, by such a row, while its record is active, which the row's own rule asks. It asks about any family the person guards, not the one on screen: someone emailed for one family opens the
// link while the other is showing. The groups are read as they are now, and an inactive one keeps its messages.
// Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts): a page passes the session's own parent
// (`ctx.parentId`), never an id from the address, and is told nothing of a group none of their students is in.
import "server-only";
import { and, eq, exists, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { clubGroup, clubGroupMember, clubMessage, family, guardian, messageGroup, parent, student } from "@/lib/db/schema";
import { guardianRowCounts, studentsRuleInForce } from "@/lib/parents/sessions";
import { theFamily } from "./family-words";

/**
 * The condition on `message` that holds for the messages this person may see, deleted or not: the caller leaves those
 * out. `parentId` is one person's id, or `parent.id` in a query that reads `parent` beside `message` (the email and push
 * queues). Whether a person can sign in at all (not blocked, a row that counts) is the caller's too, as it is for a
 * message for everyone.
 */
export async function seenByParent(parentId: string | typeof parent.id, tx?: Tx): Promise<SQL> {
  const rule = await studentsRuleInForce(tx);
  const throughAGroup = db.select({ one: sql`1` }).from(messageGroup)
    .innerJoin(clubGroupMember, eq(clubGroupMember.groupId, messageGroup.groupId))
    .innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true)))
    .innerJoin(guardian, and(eq(guardian.familyId, student.familyId), eq(guardian.parentId, parentId)))
    .where(and(eq(messageGroup.messageId, clubMessage.id), guardianRowCounts(rule)));
  const ofTheFamily = db.select({ one: sql`1` }).from(guardian)
    .where(and(eq(guardian.familyId, clubMessage.familyId), eq(guardian.parentId, parentId), guardianRowCounts(rule)));
  return or(eq(clubMessage.audience, "everyone"), and(eq(clubMessage.audience, "groups"), exists(throughAGroup)),
    and(eq(clubMessage.audience, "family"), exists(ofTheFamily)))!;
}

/**
 * For the club's own list of who has opened a message (./readers.ts): of the families a guardian row is in, the ones the
 * message reaches them through, by the same three rules. In a query that reads `message`, `guardian` and its `family`.
 */
export function reachedThrough(): SQL {
  const inAGroup = db.select({ one: sql`1` }).from(messageGroup)
    .innerJoin(clubGroupMember, eq(clubGroupMember.groupId, messageGroup.groupId))
    .innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true)))
    .where(and(eq(messageGroup.messageId, clubMessage.id), eq(student.familyId, guardian.familyId)));
  return or(eq(clubMessage.audience, "everyone"), and(eq(clubMessage.audience, "groups"), exists(inAGroup)),
    and(eq(clubMessage.audience, "family"), eq(clubMessage.familyId, guardian.familyId)))!;
}

/** Whether this person may see this message now, read again just before a push about it goes. */
export async function mayStillSee(parentId: string, messageId: string): Promise<boolean> {
  const rows = await db.select({ id: clubMessage.id }).from(clubMessage)
    .where(and(eq(clubMessage.id, messageId), isNull(clubMessage.deletedAt), await seenByParent(parentId)));
  return rows.length > 0;
}

/**
 * The groups a message is for that this person's own students are in, by name: what its page says under the title.
 * Empty for a message for everyone. A group none of their students is in is never among them, though the message is for
 * it too: a parent isn't told it exists.
 */
export async function myGroupsOf(parentId: string, messageId: string): Promise<string[]> {
  const rule = await studentsRuleInForce();
  const rows = await db.selectDistinct({ id: clubGroup.id, name: clubGroup.name }).from(messageGroup)
    .innerJoin(clubGroup, eq(clubGroup.id, messageGroup.groupId))
    .innerJoin(clubGroupMember, eq(clubGroupMember.groupId, clubGroup.id))
    .innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true)))
    .innerJoin(guardian, and(eq(guardian.familyId, student.familyId), eq(guardian.parentId, parentId)))
    .where(and(eq(messageGroup.messageId, messageId), guardianRowCounts(rule)));
  return rows.map((r) => r.name).sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
}

/**
 * The one family a message is for, as its page says it under the title ("the Rivera family", "your family" with no name
 * known); null for any other message. Asked of the person, as every read here is, so a name is told only to its guardian.
 */
export async function myFamilyOf(parentId: string, messageId: string): Promise<string | null> {
  const [m] = await db.select({ name: family.name }).from(clubMessage).innerJoin(family, eq(family.id, clubMessage.familyId))
    .where(and(eq(clubMessage.id, messageId), eq(clubMessage.audience, "family"), await seenByParent(parentId)));
  return m ? theFamily(m.name) ?? "your family" : null;
}
