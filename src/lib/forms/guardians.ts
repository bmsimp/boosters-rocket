// Which guardians of a family can sign its forms, for the two ways a form is signed: a signing service (./signing.ts) and the
// portal (./sign-here.ts). The family is always the caller's own, from the session or the request. Imports no
// staff-only module (tests/integration/page-guards.test.ts scans this folder).
import "server-only";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { guardian, parent } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import type { SignerIdentity } from "./states";

/**
 * The guardians with a sign-in for an app family, the primary first: people whose membership of the family
 * (guardian.family_id) isn't closed and who aren't blocked. Names and addresses are the portal's own records of them.
 */
export async function familyGuardians(familyId: AppFamilyId, tx?: Tx): Promise<SignerIdentity[]> {
  return (tx ?? db).select({ parentId: parent.id, name: parent.name, email: parent.email }).from(guardian).innerJoin(parent, eq(guardian.parentId, parent.id))
    .where(and(eq(guardian.familyId, familyId), ne(guardian.status, "disabled"), eq(parent.blocked, false)))
    .orderBy(desc(guardian.isPrimary), asc(guardian.createdAt), asc(guardian.id));
}

/**
 * Which of these people can no longer sign for the family at this moment: not an open guardian of it, or blocked. Read
 * FOR SHARE, each person's row first and then their guardian row in the family, the order in which a remove
 * (removeGuardian(), closeMembership()) takes them FOR UPDATE and a block (blockPerson()) takes the person's: so either
 * the close or block waits for this transaction and then finds the document it stored (formsForGoneSigner() starts it
 * again), or this read waits for the close or block and sees it. Empty when every one can still sign.
 */
export async function goneSigners(tx: Tx, familyId: AppFamilyId, parentIds: readonly string[]): Promise<string[]> {
  const ids = [...new Set(parentIds)].sort();
  if (ids.length === 0) return [];
  const people = await tx.select({ id: parent.id, blocked: parent.blocked }).from(parent).where(inArray(parent.id, ids)).orderBy(asc(parent.id)).for("share");
  const open = await tx.select({ parentId: guardian.parentId }).from(guardian)
    .where(and(eq(guardian.familyId, familyId), inArray(guardian.parentId, ids), ne(guardian.status, "disabled"))).orderBy(asc(guardian.id)).for("share");
  return ids.filter((id) => !people.some((p) => p.id === id && !p.blocked) || !open.some((g) => g.parentId === id));
}
