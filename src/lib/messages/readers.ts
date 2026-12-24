import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { clubMessage, family, guardian, messageRead, messageVersion, parent } from "@/lib/db/schema";
import { guardianRowCounts, studentsRuleInForce } from "@/lib/parents/sessions";
import { reachedThrough, seenByParent } from "./audience";
import { stillNew } from "./read-state";

/**
 * Who has opened a message in the portal (docs/superpowers/specs/2026-12-21-messages-next-design.md, section 8). Staff
 * only (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it names parents of every family.
 */

/** `families`: the names of those the message reaches this person through. `openedAt`: when they last opened it; null while it is new to them. */
export type MessageReader = { id: string; name: string; families: string[]; openedAt: Date | null };

/**
 * Everyone who can sign in now and may see this message now (seenByParent()), each once, whether they get its email or
 * not: those who haven't opened it first, then those who have, each by name. Opened is what their own list calls read
 * (stillNew()), so an emailed edit starts it again. Someone who opened it and can no longer see it isn't here. Empty for
 * a deleted message, and for an id that isn't one.
 */
export async function messageReaders(messageId: string): Promise<MessageReader[]> {
  const rule = await studentsRuleInForce();
  const rows = await db.select({ id: parent.id, name: parent.name, familyName: family.name, readN: messageRead.versionN, readAt: messageRead.readAt }).from(clubMessage)
    .innerJoin(parent, and(eq(parent.blocked, false), await seenByParent(parent.id)))
    .innerJoin(guardian, and(eq(guardian.parentId, parent.id), guardianRowCounts(rule)))
    .innerJoin(family, eq(family.id, guardian.familyId))
    .leftJoin(messageRead, and(eq(messageRead.messageId, clubMessage.id), eq(messageRead.parentId, parent.id)))
    .where(and(eq(clubMessage.id, messageId), isNull(clubMessage.deletedAt), reachedThrough()));
  if (!rows.length) return [];
  const [edit] = await db.select({ n: sql<number | null>`max(${messageVersion.n})` }).from(messageVersion)
    .where(and(eq(messageVersion.messageId, messageId), eq(messageVersion.emailed, true), sql`${messageVersion.n} > 1`));
  const readers = new Map<string, MessageReader>();
  for (const r of rows) {
    const at = readers.get(r.id) ?? { id: r.id, name: r.name, families: [], openedAt: stillNew(r.readN, edit?.n) ? null : r.readAt };
    if (r.familyName && !at.families.includes(r.familyName)) at.families.push(r.familyName);
    readers.set(r.id, at);
  }
  for (const r of readers.values()) r.families.sort(byName);
  return [...readers.values()].sort((a, b) => Number(a.openedAt !== null) - Number(b.openedAt !== null) || byName(a.name, b.name) || (a.id < b.id ? -1 : 1));
}
const byName = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" });

/** The count above the list and on the message's page: "Opened in the portal by 41 of 142 parents." */
export const openedWords = (readers: readonly MessageReader[]): string => (readers.length === 0 ? "No parents can read this message yet."
  : `Opened in the portal by ${readers.filter((r) => r.openedAt).length} of ${readers.length} ${readers.length === 1 ? "parent" : "parents"}.`);
