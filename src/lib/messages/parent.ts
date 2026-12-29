import { cache } from "react";
import { and, asc, count, desc, eq, exists, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { clubMessage, messageFile, messageRead, messageVersion, messageVersionFile, staffUser } from "@/lib/db/schema";
import { isUuid } from "@/lib/seasons/ids";
import { shownContactEmail } from "@/lib/staff/contact-email";
import { myFamilyOf, myGroupsOf, seenByParent } from "./audience";
import { storedBody, type MessageBody } from "./body";
import { stillNew } from "./read-state";
import { foundBy } from "./search";
import { isPicture, type MessageFileType } from "./file-types";

/**
 * Club messages for parents (spec section 5). A message is the club's, the same for everyone it is for: everyone, or the
 * guardians of the students in its groups, or one family's guardians. Every read here goes through that one condition (seenByParent(),
 * ./audience.ts), so a message for someone else is "not found" as one that doesn't exist is, its files and its poster
 * too, and is never marked read. What is a person's is whether they have read it, and that is read and written here only for the parent the
 * caller names, which is always the session's own (`ctx.parentId`): never an id from the address. Two guardians of one
 * family each have their own. A deleted message is gone from every read: its content was erased, and a link to it, or
 * to one of its files, is "not found". Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts):
 * it imports nothing staff-only.
 */

export type ParentFile = { id: string; name: string; type: MessageFileType; size: number; picture: boolean };
export type ParentVersion = { n: number; title: string; body: MessageBody; savedAt: Date; files: ParentFile[] };
export type ParentMessageRow = {
  id: string; title: string; poster: { id: string; name: string }; postedAt: Date;
  /** When it was last edited, for a message with more than one version. */
  editedAt: Date | null;
  /**
   * New to this parent: they haven't opened it, or an edit emailed as an update was saved after the version they read
   * (a quiet edit, not emailed, leaves a read message read).
   */
  isNew: boolean;
  /** Pinned to the top of the list by the club. */
  pinned: boolean;
};
export type ParentMessage = Omit<ParentMessageRow, "isNew" | "pinned"> & {
  /** For a message for groups, those this parent's own students are in, by name; empty for one for everyone. */
  forGroups: string[];
  /** For a message to one family, that family ("the Rivera family"), since another of theirs may be showing; else null. */
  forFamily: string | null;
  /** It was new to this parent until this opening marked it read, so the counts drawn beside it are one too many. */
  wasNew: boolean;
  /** Newest first: the first is the current version, the rest its earlier ones. */
  versions: ParentVersion[];
};

/** Every message this parent may see that isn't deleted, newest first, with its current title and whether this parent has read it; or a poster's alone, or those with every word `typed`. */
async function messageRows(parentId: string, { postedBy, typed = "" }: { postedBy?: string; typed?: string } = {}): Promise<ParentMessageRow[]> {
  const rows = await db.select({ id: clubMessage.id, postedAt: clubMessage.postedAt, pinnedAt: clubMessage.pinnedAt, posterId: staffUser.id, poster: staffUser.name, readN: messageRead.versionN })
    .from(clubMessage).innerJoin(staffUser, eq(staffUser.id, clubMessage.postedBy))
    .leftJoin(messageRead, and(eq(messageRead.messageId, clubMessage.id), eq(messageRead.parentId, parentId)))
    .where(and(isNull(clubMessage.deletedAt), await seenByParent(parentId), postedBy ? eq(clubMessage.postedBy, postedBy) : undefined, foundBy(typed)))
    .orderBy(desc(clubMessage.postedAt), desc(clubMessage.id));
  if (!rows.length) return [];
  const versions = await db.select({ messageId: messageVersion.messageId, title: messageVersion.title, savedAt: messageVersion.savedAt, n: messageVersion.n, emailed: messageVersion.emailed })
    .from(messageVersion).where(inArray(messageVersion.messageId, rows.map((r) => r.id))).orderBy(asc(messageVersion.n));
  const last = new Map<string, (typeof versions)[number]>();
  const lastEmailedEdit = new Map<string, number>();
  for (const v of versions) {
    last.set(v.messageId, v);
    if (v.emailed && v.n > 1) lastEmailedEdit.set(v.messageId, v.n);
  }
  return rows.flatMap((r) => {
    const v = last.get(r.id);
    if (!v) return [];
    return [{ id: r.id, title: v.title, poster: { id: r.posterId, name: r.poster }, postedAt: r.postedAt, editedAt: v.n > 1 ? v.savedAt : null, isNew: stillNew(r.readN, lastEmailedEdit.get(r.id)), pinned: r.pinnedAt !== null }];
  });
}

/**
 * The Messages page: every message this parent may see, the pinned one first and the rest newest first, each with "new"
 * for this parent. With words `typed` (typedSearch(), ./search.ts), those of them that have every one.
 */
export async function myMessages(parentId: string, typed = ""): Promise<ParentMessageRow[]> {
  const rows = await messageRows(parentId, { typed });
  return [...rows.filter((r) => r.pinned), ...rows.filter((r) => !r.pinned)];
}

/**
 * How many messages are new to this parent, for More's count: the frame around every parent page asks, so the database
 * counts and no message is read. The rule is stillNew()'s (./read-state.ts), said in SQL, and agrees with their list
 * (tests/integration/parent-more.test.ts).
 */
export async function countMyNewMessages(parentId: string): Promise<number> {
  const editSince = db.select({ n: messageVersion.n }).from(messageVersion)
    .where(and(eq(messageVersion.messageId, clubMessage.id), eq(messageVersion.emailed, true), gt(messageVersion.n, 1), gt(messageVersion.n, messageRead.versionN)));
  const [row] = await db.select({ n: count() }).from(clubMessage)
    .leftJoin(messageRead, and(eq(messageRead.messageId, clubMessage.id), eq(messageRead.parentId, parentId)))
    .where(and(isNull(clubMessage.deletedAt), await seenByParent(parentId), or(isNull(messageRead.versionN), exists(editSince))));
  return row!.n;
}

/** Home's card: how many messages there are, how many this parent hasn't read, and the newest of those, a pinned one or not. */
export const myMessagesSummary = cache(async (parentId: string): Promise<{ total: number; fresh: number; newest: { id: string; title: string } | null }> => {
  const rows = await messageRows(parentId);
  const fresh = rows.filter((r) => r.isNew);
  return { total: rows.length, fresh: fresh.length, newest: fresh[0] ? { id: fresh[0].id, title: fresh[0].title } : null };
});

/**
 * One message as its page shows it, with every version, newest first, and each version's files, marked read for this
 * parent at its current version as it is read (markRead()); null, marking nothing, for an id that isn't a message, is
 * deleted, or is for groups none of their students is in or for a family they don't guard.
 */
export async function openMyMessage(parentId: string, id: unknown): Promise<ParentMessage | null> {
  if (!isUuid(id)) return null;
  const [m] = await db.select({ id: clubMessage.id, postedAt: clubMessage.postedAt, posterId: staffUser.id, poster: staffUser.name, readN: messageRead.versionN })
    .from(clubMessage).innerJoin(staffUser, eq(staffUser.id, clubMessage.postedBy))
    .leftJoin(messageRead, and(eq(messageRead.messageId, clubMessage.id), eq(messageRead.parentId, parentId))).where(and(eq(clubMessage.id, id), isNull(clubMessage.deletedAt), await seenByParent(parentId)));
  if (!m) return null;
  const versions = await db.select().from(messageVersion).where(eq(messageVersion.messageId, id)).orderBy(desc(messageVersion.n));
  if (!versions.length) return null;
  const files = await db.select({ versionId: messageVersionFile.versionId, id: messageFile.id, name: messageFile.name, type: messageFile.type, size: messageFile.size })
    .from(messageVersionFile).innerJoin(messageFile, eq(messageFile.id, messageVersionFile.fileId))
    .where(inArray(messageVersionFile.versionId, versions.map((v) => v.id))).orderBy(asc(messageVersionFile.position));
  const byVersion = new Map<string, ParentFile[]>();
  for (const f of files) byVersion.set(f.versionId, [...(byVersion.get(f.versionId) ?? []), { id: f.id, name: f.name, type: f.type, size: f.size, picture: isPicture(f.type) }]);
  const current = versions[0]!;
  const [forGroups, forFamily] = await Promise.all([myGroupsOf(parentId, m.id), myFamilyOf(parentId, m.id)]);
  await markRead(parentId, m.id, current.n);
  return {
    id: m.id, title: current.title, forGroups, forFamily, poster: { id: m.posterId, name: m.poster }, postedAt: m.postedAt, editedAt: versions.length > 1 ? current.savedAt : null,
    wasNew: stillNew(m.readN, versions.find((v) => v.emailed && v.n > 1)?.n),
    versions: versions.map((v) => {
      const fs = byVersion.get(v.id) ?? [];
      return { n: v.n, title: v.title, savedAt: v.savedAt, files: fs, body: storedBody(v.body, fs.filter((f) => f.picture).map((f) => f.id)) };
    }),
  };
}

/**
 * Marks a message read for this parent at the version they are shown, as its page is drawn (spec section 12: no
 * action). One row per message and parent: opening it again moves the row on to the version shown and its time.
 */
async function markRead(parentId: string, messageId: string, versionN: number): Promise<void> {
  await db.insert(messageRead).values({ messageId, parentId, versionN })
    .onConflictDoUpdate({ target: [messageRead.messageId, messageRead.parentId], set: { versionN, readAt: sql`now()` } });
}

/**
 * A staff member's profile (spec section 5): their name, the address they show families (their contact email, else
 * their sign-in address) and the messages they posted that this parent may see, each with "new" for them. Only for
 * someone with at least one such message that isn't deleted: anyone else, a staff member who never posted or who posted
 * only to other families or their groups included, is null, so a parent can't
 * list the club's staff. Newest first: a pin is for the whole list, not for one person's.
 */
export async function staffProfile(parentId: string, staffId: unknown): Promise<{ name: string; email: string; messages: ParentMessageRow[] } | null> {
  if (!isUuid(staffId)) return null;
  const messages = await messageRows(parentId, { postedBy: staffId });
  if (!messages.length) return null;
  const [s] = await db.select({ name: staffUser.name, email: staffUser.email, contactEmail: staffUser.contactEmail }).from(staffUser).where(eq(staffUser.id, staffId));
  return s ? { name: s.name, email: shownContactEmail(s), messages: messages.map((m) => ({ ...m, pinned: false })) } : null;
}

/**
 * A file for the parent file route: one a version of a message this parent may see, and that isn't deleted, lists (an earlier version's
 * included), and so posted, never one a staff member's form still holds. Null for anything else.
 */
export async function parentFile(parentId: string, id: unknown): Promise<{ type: MessageFileType; bytes: Uint8Array } | null> {
  if (!isUuid(id)) return null;
  const [f] = await db.select({ type: messageFile.type, bytes: messageFile.bytes }).from(messageFile)
    .innerJoin(messageVersionFile, eq(messageVersionFile.fileId, messageFile.id))
    .innerJoin(messageVersion, eq(messageVersion.id, messageVersionFile.versionId))
    .innerJoin(clubMessage, eq(clubMessage.id, messageVersion.messageId))
    .where(and(eq(messageFile.id, id), isNull(messageFile.heldBy), isNull(clubMessage.deletedAt), eq(messageFile.messageId, clubMessage.id), await seenByParent(parentId)))
    .limit(1);
  return f ? { type: f.type, bytes: f.bytes } : null;
}
