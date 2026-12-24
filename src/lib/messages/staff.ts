import { and, asc, count, desc, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, type Tx } from "@/lib/db/client";
import { clubGroup, clubMessage, family, messageFile, messageGroup, messageMail, messageRead, messageScheduled, messageVersion, messageVersionFile, staffUser } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { checkAudience, type Audience } from "@/lib/calendar/rules";
import { groupsStand } from "@/lib/groups/groups";
import { groupsWords } from "@/lib/groups/words";
import { asAppFamilyId, type AppFamilyId } from "@/lib/families/ids";
import { can, type Effective } from "@/lib/permissions/effective";
import { isUuid } from "@/lib/seasons/ids";
import { checkBody, hasContent, NO_BODY, storedBody, type MessageBody } from "./body";
import { isPicture, MESSAGE_FILES_MAX, MESSAGE_HELD_MAX_BYTES, type MessageFileType } from "./file-types";
import { foundBy, searchText } from "./search";
import { theFamily } from "./family-words";
import { checkUpload } from "./files";
import { carryUnsentMail, queueMail } from "./mail";
import { queueMessagePush } from "@/lib/push/queue";
import { messagesEmailAllowed } from "@/lib/settings/messages";

/**
 * Club messages for staff (spec sections 4, 7 and 9): the list, one message with its versions, a post, an edit that
 * adds a version, and the files a form holds before it saves. Staff only (STAFF_ONLY_IMPORTS in
 * tests/integration/page-guards.test.ts): a held file is another staff member's draft, and slice 4 reads every parent's
 * address here. Every write is audited in its own transaction, and no audit row holds a title, a body or a file's name:
 * an Admin's delete erases those, and the audit log keeps what it is given.
 *
 * A message to one family (docs/superpowers/specs/2026-12-21-messages-next-design.md, section 3) is there only for staff
 * who may message one family (seesOneFamily()). Every read and write here is told whether its caller may, and for anyone
 * else such a message, its poster's own included, is what an id that isn't a message is.
 */
export const POST_PERMISSION = "Messages.Post.ReadWrite" as const;
/** With POST_PERMISSION: one without the other opens no message to one family. */
export const FAMILY_PERMISSION = "Messages.Family.ReadWrite" as const;
export const DELETE_PERMISSION = "Messages.Delete.ReadWrite" as const;
export const TITLE_MAX = 120;

export type Fail = { ok: false; errors: string[] };
/** `oneFamily`: whether this person may message one family, and so see those messages (seesOneFamily()). */
export type Who = { staffUserId: string; actor: Actor; ip: string | null; oneFamily: boolean };

/** Whether this person sends and reads messages to one family: both permissions, since the pages are the messages' own. */
export const seesOneFamily = (e: Effective): boolean => can(e, POST_PERMISSION) && can(e, FAMILY_PERMISSION);
/** The messages this person may see, deleted or not: every one, or every one but those to one family. */
const visible = (oneFamily: boolean) => (oneFamily ? undefined : ne(clubMessage.audience, "family"));

export const NOT_FROM_PAGE: Fail = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
export const FILE_GONE: Fail = { ok: false, errors: ["One of the files is no longer here: a file not posted or scheduled within a day is removed. Add it again, then save."] };
const TOO_MANY: Fail = { ok: false, errors: [`A message can hold at most ${MESSAGE_FILES_MAX} files, its pictures included. Remove one to add another.`] };
const HELD_TOO_MUCH: Fail = { ok: false, errors: ["Your files waiting to post, scheduled messages' included, come to more than 100 MB. Remove some, or delete a scheduled message, then add this one."] };
const NOT_POSTER: Fail = { ok: false, errors: ["Only the person who posted a message can edit it."] };
export const NOT_WRITER: Fail = { ok: false, errors: ["Only the person who wrote a scheduled message can edit it."] };
export const ALREADY_POSTED: Fail = { ok: false, errors: ["This message has already posted or was deleted, so nothing was saved."] };
/** Never "reload the page": that would lose the message written. The form keeps it, and the group can be unticked there. */
const groupsGone = (inactive: string[]): Fail => ({ ok: false, errors: [inactive.length === 0
  ? "One of the groups ticked isn't there any more. Untick it, then try again."
  : `${groupsWords(inactive.map((name) => ({ name, active: true })))} ${inactive.length === 1 ? "is inactive now. Untick it" : "are inactive now. Untick them"}, then try again.`] });
const familyInactive = (name: string | null): Fail => ({ ok: false, errors: [`${theFamily(name)?.replace(/^t/, "T") ?? "This family"} is inactive now, so this message can't be posted.`] });
const DELETED: Fail = { ok: false, errors: ["This message was deleted, so it can't be changed."] };

export type StaffFile = { id: string; name: string; type: MessageFileType; size: number; picture: boolean };
export type StaffVersion = { id: string; n: number; title: string; body: MessageBody; savedAt: Date; files: StaffFile[] };
/** Who a message is for: null for everyone, else its groups by name, an inactive one among them. */
export type ForGroups = { name: string; active: boolean }[] | null;
/** The one family a message is for, by the name it has now; both null once the message is deleted, and null for any other message. */
export type ForFamily = { id: string | null; name: string | null } | null;
export type StaffMessage = {
  id: string; postedBy: { id: string; name: string }; postedAt: Date; forGroups: ForGroups; forFamily: ForFamily;
  deleted: { at: Date; by: string | null } | null; pinned: boolean;
  /** Newest first: the first is the current version. Empty for a deleted message, whose content is gone. */
  versions: StaffVersion[];
};
export type StaffMessageRow = {
  id: string; title: string | null; poster: string; postedAt: Date; versions: number; editedAt: Date | null; forGroups: ForGroups; forFamily: ForFamily;
  deleted: { at: Date; by: string | null } | null; pinned: boolean;
};

export const fileOf = (f: { id: string; name: string; type: MessageFileType; size: number }): StaffFile =>
  ({ id: f.id, name: f.name, type: f.type, size: f.size, picture: isPicture(f.type) });

/** Who each of these messages is for, by its id. */
async function forGroupsOf(messages: readonly { id: string; audience: Audience["audience"] | "family" }[]): Promise<Map<string, ForGroups>> {
  const grouped = messages.filter((m) => m.audience === "groups").map((m) => m.id);
  const rows = grouped.length === 0 ? [] : await db.select({ messageId: messageGroup.messageId, name: clubGroup.name, active: clubGroup.active }).from(messageGroup)
    .innerJoin(clubGroup, eq(clubGroup.id, messageGroup.groupId)).where(inArray(messageGroup.messageId, grouped)).orderBy(asc(sql`lower(${clubGroup.name})`), asc(clubGroup.id));
  return new Map(messages.map((m) => [m.id, m.audience !== "groups" ? null : rows.filter((r) => r.messageId === m.id).map(({ name, active }) => ({ name, active }))]));
}

const forFamilyOf = (m: { audience: string; familyId: AppFamilyId | null; familyName: string | null }): ForFamily =>
  (m.audience === "family" ? { id: m.familyId === null ? null : String(m.familyId), name: m.familyName } : null);

/**
 * Every message this person may see, the pinned one first and the rest newest first, with its current title, poster, who
 * it is for and whether it was edited or deleted. With words `typed`, those that have every one: a deleted one has none.
 */
export async function listMessages(oneFamily: boolean, typed = ""): Promise<StaffMessageRow[]> {
  const deleter = alias(staffUser, "deleter");
  const rows = await db.select({ id: clubMessage.id, postedAt: clubMessage.postedAt, audience: clubMessage.audience, familyId: clubMessage.familyId, familyName: family.name, poster: staffUser.name, pinnedAt: clubMessage.pinnedAt, deletedAt: clubMessage.deletedAt, deletedBy: deleter.name })
    .from(clubMessage).innerJoin(staffUser, eq(staffUser.id, clubMessage.postedBy)).leftJoin(deleter, eq(deleter.id, clubMessage.deletedBy))
    .leftJoin(family, eq(family.id, clubMessage.familyId)).where(and(visible(oneFamily), foundBy(typed)));
  const versions = await db.select({ messageId: messageVersion.messageId, n: messageVersion.n, title: messageVersion.title, savedAt: messageVersion.savedAt })
    .from(messageVersion).orderBy(asc(messageVersion.n));
  const groups = await forGroupsOf(rows);
  const byMessage = new Map<string, typeof versions>();
  for (const v of versions) byMessage.set(v.messageId, [...(byMessage.get(v.messageId) ?? []), v]);
  return rows.map((r) => {
    const vs = byMessage.get(r.id) ?? [], last = vs.at(-1);
    return {
      id: r.id, title: r.deletedAt ? null : last?.title ?? null, poster: r.poster, postedAt: r.postedAt, versions: vs.length,
      editedAt: vs.length > 1 ? last!.savedAt : null, forGroups: groups.get(r.id) ?? null, forFamily: forFamilyOf(r),
      deleted: r.deletedAt ? { at: r.deletedAt, by: r.deletedBy } : null, pinned: isPinned(r),
    };
  }).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.postedAt.getTime() - a.postedAt.getTime() || (a.id < b.id ? 1 : -1));
}

/** One at the top of the list now: a release before pins deletes a message without taking it down. */
const isPinned = (m: { pinnedAt: Date | null; deletedAt: Date | null }) => m.pinnedAt !== null && m.deletedAt === null;

/** The files each version lists, in order. */
async function filesOfVersions(ids: string[], tx: Tx | typeof db = db): Promise<Map<string, StaffFile[]>> {
  const out = new Map<string, StaffFile[]>();
  if (!ids.length) return out;
  const rows = await tx.select({ versionId: messageVersionFile.versionId, id: messageFile.id, name: messageFile.name, type: messageFile.type, size: messageFile.size })
    .from(messageVersionFile).innerJoin(messageFile, eq(messageFile.id, messageVersionFile.fileId))
    .where(inArray(messageVersionFile.versionId, ids)).orderBy(asc(messageVersionFile.position));
  for (const r of rows) out.set(r.versionId, [...(out.get(r.versionId) ?? []), fileOf(r)]);
  return out;
}

/** One message with every version, newest first, or null for an id that isn't one, or is one to a family this person may not see. */
export async function staffMessage(id: unknown, oneFamily: boolean): Promise<StaffMessage | null> {
  if (!isUuid(id)) return null;
  const deleter = alias(staffUser, "deleter");
  const [m] = await db.select({ id: clubMessage.id, postedAt: clubMessage.postedAt, audience: clubMessage.audience, familyId: clubMessage.familyId, familyName: family.name, posterId: staffUser.id, poster: staffUser.name, pinnedAt: clubMessage.pinnedAt, deletedAt: clubMessage.deletedAt, deletedBy: deleter.name })
    .from(clubMessage).innerJoin(staffUser, eq(staffUser.id, clubMessage.postedBy)).leftJoin(deleter, eq(deleter.id, clubMessage.deletedBy))
    .leftJoin(family, eq(family.id, clubMessage.familyId)).where(and(eq(clubMessage.id, id), visible(oneFamily)));
  if (!m) return null;
  const versions = m.deletedAt ? [] : await db.select().from(messageVersion).where(eq(messageVersion.messageId, id)).orderBy(asc(messageVersion.n));
  const files = await filesOfVersions(versions.map((v) => v.id));
  return {
    id: m.id, postedBy: { id: m.posterId, name: m.poster }, postedAt: m.postedAt, forGroups: (await forGroupsOf([m])).get(m.id) ?? null, forFamily: forFamilyOf(m),
    deleted: m.deletedAt ? { at: m.deletedAt, by: m.deletedBy } : null, pinned: isPinned(m),
    versions: versions.reverse().map((v) => {
      const fs = files.get(v.id) ?? [];
      return { id: v.id, n: v.n, title: v.title, savedAt: v.savedAt, files: fs, body: storedBody(v.body, fs.filter((f) => f.picture).map((f) => f.id)) };
    }),
  };
}

/** For the form of a message to one family: its name as it is now (null with none known), or null for one that isn't active. */
export async function familyToMessage(familyId: AppFamilyId): Promise<{ name: string | null } | null> {
  const [f] = await db.select({ name: family.name }).from(family).where(and(eq(family.id, familyId), eq(family.active, true)));
  return f ?? null;
}

/** How many families a message for everyone goes to: every active family in the club. */
export async function familiesReached(): Promise<number> {
  const [r] = await db.select({ n: count() }).from(family).where(eq(family.active, true));
  return r?.n ?? 0;
}

/** The message at the top of everyone's list, or null. Never one to a single family, so any staff member who posts may be told its title. */
export async function pinnedMessage(tx: Tx | typeof db = db): Promise<{ id: string; title: string } | null> {
  const [m] = await tx.select({ id: clubMessage.id, title: messageVersion.title }).from(clubMessage).innerJoin(messageVersion, eq(messageVersion.messageId, clubMessage.id))
    .where(and(isNotNull(clubMessage.pinnedAt), isNull(clubMessage.deletedAt))).orderBy(desc(messageVersion.n)).limit(1);
  return m ?? null;
}

/** How many messages this person may see are posted and not deleted, and when the newest was: the Settings Overview's Messages card. */
export async function messageCounts(oneFamily: boolean): Promise<{ posted: number; latestAt: Date | null }> {
  const [r] = await db.select({ n: count(), at: sql<Date | null>`max(${clubMessage.postedAt})` }).from(clubMessage).where(and(isNull(clubMessage.deletedAt), visible(oneFamily)));
  return { posted: r?.n ?? 0, latestAt: r?.at ? new Date(r.at) : null };
}

/**
 * A file for the staff file route: a posted file of a message that isn't deleted, for anyone who may see messages, or
 * a held one for the staff member whose form holds it alone, or, once saved with a scheduled message, for anyone who may
 * open that one. Null for anything else, a file of a message to one family
 * this person may not see among them, held for its edit or posted.
 */
export async function staffFile(id: unknown, staffUserId: string, oneFamily: boolean): Promise<{ type: MessageFileType; bytes: Uint8Array } | null> {
  if (!isUuid(id)) return null;
  const [f] = await db.select({ type: messageFile.type, bytes: messageFile.bytes, heldBy: messageFile.heldBy, messageId: messageFile.messageId, deletedAt: clubMessage.deletedAt,
    scheduledFor: messageScheduled.audience, scheduledFiles: messageScheduled.fileIds })
    .from(messageFile).leftJoin(clubMessage, eq(clubMessage.id, messageFile.messageId)).leftJoin(messageScheduled, eq(messageScheduled.id, messageFile.scheduledId))
    .where(and(eq(messageFile.id, id), oneFamily ? undefined : or(isNull(messageFile.messageId), visible(false)))); // a new message's held file has no message yet
  if (!f || f.deletedAt || (f.scheduledFor === "family" && !oneFamily)) return null;
  if (f.scheduledFiles?.includes(id.toLowerCase())) return { type: f.type, bytes: f.bytes };
  if (f.heldBy !== null ? f.heldBy !== staffUserId : f.messageId === null) return null;
  return { type: f.type, bytes: f.bytes };
}

// --- writes ----------------------------------------------------------------------------------------------------

/** A title as it is kept: trimmed, control characters gone, 1 to 120 characters; or why it can't be. */
export function checkTitle(raw: unknown): { ok: true; title: string } | Fail {
  if (typeof raw !== "string" || raw.length > 2000) return NOT_FROM_PAGE;
  const title = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!title) return { ok: false, errors: ["Give the message a title."] };
  if ([...title].length > TITLE_MAX) return { ok: false, errors: [`A title can be at most ${TITLE_MAX} characters.`] };
  return { ok: true, title };
}

/** The files a form lists: distinct ids, at most MESSAGE_FILES_MAX. */
function checkFileList(raw: unknown): { ok: true; ids: string[] } | Fail {
  if (!Array.isArray(raw) || raw.length > 100 || !raw.every(isUuid)) return NOT_FROM_PAGE;
  const ids = [...new Set(raw as string[])];
  return ids.length > MESSAGE_FILES_MAX ? TOO_MANY : { ok: true, ids };
}

/** Who a message is stored as being for. */
export type For = { audience: "everyone" | "groups" | "family"; groupIds: string[]; familyId: string | null };

/**
 * Who the form says a message is for: everyone, at least one group, or one family. Never taken as everyone when it
 * doesn't say, and a family's id beside anything but `family` is refused: whichever the browser meant, someone would read it who shouldn't.
 */
function checkFor(audience: unknown, groupIds: unknown, familyId: unknown): { ok: true; value: For } | Fail {
  if (audience === "family") return isUuid(familyId) && Array.isArray(groupIds) && groupIds.length === 0 ? { ok: true, value: { audience, groupIds: [], familyId: familyId.toLowerCase() } } : NOT_FROM_PAGE;
  if (familyId !== undefined && familyId !== null) return NOT_FROM_PAGE;
  if (typeof audience !== "string" || !Array.isArray(groupIds) || groupIds.length > 1000 || !groupIds.every(isUuid)) return NOT_FROM_PAGE;
  const r = checkAudience(audience, (groupIds as string[]).map((id) => id.toLowerCase()));
  return r.ok ? { ok: true, value: { ...r.value, familyId: null } } : { ok: false, errors: [r.error] };
}

/** The poster's message, locked, for an edit or a file held for one, and the one family it is for; or why it can't be. */
async function ownMessage(tx: Tx, messageId: string, { staffUserId, oneFamily }: Who): Promise<{ ok: true; toFamily: boolean; familyId: string | null } | Fail> {
  const [m] = await tx.select({ postedBy: clubMessage.postedBy, deletedAt: clubMessage.deletedAt, audience: clubMessage.audience, familyId: clubMessage.familyId }).from(clubMessage)
    .where(and(eq(clubMessage.id, messageId), visible(oneFamily))).for("update");
  if (!m) return NOT_FROM_PAGE;
  if (m.deletedAt) return DELETED;
  if (m.postedBy !== staffUserId) return NOT_POSTER;
  return { ok: true, toFamily: m.audience === "family", familyId: m.familyId === null ? null : String(m.familyId) };
}

/** The writer's scheduled message, its row locked, for an edit or a file held for one; or why it can't be: one that has posted, was deleted or isn't theirs to see is simply gone. */
export async function ownScheduled(tx: Tx, scheduledId: string, { staffUserId, oneFamily }: Who): Promise<{ ok: true; row: typeof messageScheduled.$inferSelect } | Fail> {
  const [row] = await tx.select().from(messageScheduled)
    .where(and(eq(messageScheduled.id, scheduledId), oneFamily ? undefined : ne(messageScheduled.audience, "family"))).for("update");
  if (!row) return ALREADY_POSTED;
  return row.writtenBy === staffUserId ? { ok: true, row } : NOT_WRITER;
}

/** The current (highest) version of a message, with its files. */
async function currentVersion(tx: Tx, messageId: string) {
  const [cur] = await tx.select().from(messageVersion).where(eq(messageVersion.messageId, messageId)).orderBy(desc(messageVersion.n)).limit(1);
  if (!cur) throw new Error(`message ${messageId} has no version`);
  const files = (await filesOfVersions([cur.id], tx)).get(cur.id) ?? [];
  return { ...cur, files };
}

/**
 * Keeps an uploaded file, held against the staff member until their post or edit saves it (spec section 7): at most
 * 10 MB, of an allowed type by its bytes. The limits are counted here, from what the database holds, never from what
 * the browser says its form lists: fewer than MESSAGE_FILES_MAX files held by this staff member for this message (for
 * a new message, every file they hold for no message yet, those of their scheduled messages left out; for a scheduled
 * one's edit, those not saved with it), and at most MESSAGE_HELD_MAX_BYTES held by them in all,
 * counted under a lock of theirs so two uploads at once can't both pass. For an edit (`messageId`), only the message's
 * poster may upload, to a message that isn't deleted, and for a scheduled message's (`scheduledId`) only its writer. Audited `message.file.upload` with its type and size, never its
 * name.
 */
export async function uploadFile(o: Who & { messageId: string | null; scheduledId?: string | null; name: string; bytes: Uint8Array }):
  Promise<{ ok: true; message: string; file: StaffFile } | Fail> {
  const checked = checkUpload(o.name, o.bytes);
  if (!checked.ok) return { ok: false, errors: [checked.error] };
  const scheduledId = o.scheduledId ?? null;
  return db.transaction(async (tx) => {
    if (o.messageId !== null) {
      const own = await ownMessage(tx, o.messageId, o);
      if (!own.ok) return own;
    }
    const saved = scheduledId === null ? null : await ownScheduled(tx, scheduledId, o);
    if (saved && !saved.ok) return saved;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`booster.message_held:${o.staffUserId}`}))`);
    const [forThis] = await tx.select({ n: count() }).from(messageFile).where(and(eq(messageFile.heldBy, o.staffUserId),
      o.messageId === null ? isNull(messageFile.messageId) : eq(messageFile.messageId, o.messageId),
      scheduledId === null ? isNull(messageFile.scheduledId) : and(eq(messageFile.scheduledId, scheduledId), saved?.ok ? notInArray(messageFile.id, saved.row.fileIds) : undefined)));
    if ((forThis?.n ?? 0) >= MESSAGE_FILES_MAX) return TOO_MANY;
    const [inAll] = await tx.select({ bytes: sql<string>`coalesce(sum(${messageFile.size}), 0)` }).from(messageFile).where(eq(messageFile.heldBy, o.staffUserId));
    if (Number(inAll?.bytes ?? 0) + o.bytes.byteLength > MESSAGE_HELD_MAX_BYTES) return HELD_TOO_MUCH;
    const [f] = await tx.insert(messageFile).values({ messageId: o.messageId, scheduledId, heldBy: o.staffUserId, name: checked.name, type: checked.type, size: o.bytes.byteLength, bytes: Buffer.from(o.bytes) })
      .returning({ id: messageFile.id, name: messageFile.name, type: messageFile.type, size: messageFile.size });
    await writeAudit({ actor: o.actor, action: "message.file.upload", permission: POST_PERMISSION, targetType: "message_file", targetId: f!.id,
      after: { type: checked.type, size: o.bytes.byteLength, messageId: o.messageId, ...(scheduledId ? { scheduledId } : {}) }, ip: o.ip }, tx);
    return { ok: true as const, message: `Added ${checked.name}.`, file: fileOf(f!) };
  });
}

/**
 * Removes a file the staff member's form holds and no version lists (they took it out before saving), audited
 * `message.file.remove`. A file that isn't theirs, or is posted, is left as it is: a posted file stays with the versions
 * that have it, and an edit simply leaves it out of the next one. A file saved with a scheduled message stays too, until
 * its edit is saved without it. So is one held for a message to one family this
 * person may no longer see: the daily clean-up takes it.
 */
export async function removeHeldFile(o: Who & { fileId: unknown }): Promise<{ ok: true; message: string } | Fail> {
  if (!isUuid(o.fileId)) return NOT_FROM_PAGE;
  const fileId = o.fileId;
  return db.transaction(async (tx) => {
    const [f] = await tx.select({ id: messageFile.id, messageId: messageFile.messageId, scheduledId: messageFile.scheduledId, type: messageFile.type, size: messageFile.size, audience: clubMessage.audience }).from(messageFile)
      .leftJoin(clubMessage, eq(clubMessage.id, messageFile.messageId))
      .where(and(eq(messageFile.id, fileId), eq(messageFile.heldBy, o.staffUserId))).for("update", { of: messageFile });
    const listed = f ? await tx.select({ id: messageVersionFile.id }).from(messageVersionFile).where(eq(messageVersionFile.fileId, fileId)).limit(1) : [];
    // Read after the file's lock, so a save that listed it a moment ago is seen.
    const [scheduled] = f?.scheduledId ? await tx.select({ audience: messageScheduled.audience, fileIds: messageScheduled.fileIds }).from(messageScheduled).where(eq(messageScheduled.id, f.scheduledId)) : [];
    if (f && listed.length === 0 && !scheduled?.fileIds.includes(f.id) && ((f.audience !== "family" && scheduled?.audience !== "family") || o.oneFamily)) {
      await tx.delete(messageFile).where(eq(messageFile.id, fileId));
      await writeAudit({ actor: o.actor, action: "message.file.remove", permission: POST_PERMISSION, targetType: "message_file", targetId: fileId,
        before: { type: f.type, size: f.size, messageId: f.messageId, ...(f.scheduledId ? { scheduledId: f.scheduledId } : {}) }, ip: o.ip }, tx);
    }
    return { ok: true as const, message: "Removed." };
  });
}

/** Key order doesn't count: jsonb keeps its own. */
const canonical = (v: unknown): string => JSON.stringify(v, (_, x) => (x && typeof x === "object" && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]])) : x));

/** Saves a version's files: clears the hold on those still held and lists them all, in the form's order. */
async function saveFiles(tx: Tx, versionId: string, messageId: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await tx.update(messageFile).set({ heldBy: null, messageId, scheduledId: null }).where(inArray(messageFile.id, ids));
  await tx.insert(messageVersionFile).values(ids.map((fileId, position) => ({ versionId, fileId, position })));
}

export type Draft = { title: unknown; body: unknown; files: unknown; audience: unknown; groupIds: unknown; familyId?: unknown };
/**
 * What a new or scheduled message's form sent, checked before any transaction: its title, its files' ids and who it is
 * for. One family only for staff who may message one, asked here whatever the caller asked, and refused, audited, before
 * the id is looked at.
 */
export async function readDraft(o: Who & Draft): Promise<{ ok: true; title: string; files: string[]; who: For } | Fail> {
  const title = checkTitle(o.title);
  if (!title.ok) return title;
  const list = checkFileList(o.files);
  if (!list.ok) return list;
  const who = checkFor(o.audience, o.groupIds, o.familyId);
  if (!who.ok) return who;
  if (who.value.familyId !== null && !o.oneFamily) {
    await writeAudit({ actor: o.actor, action: "access.refused", permission: FAMILY_PERMISSION, ip: o.ip });
    return NOT_FROM_PAGE;
  }
  return { ok: true, title: title.title, files: list.ids, who: who.value };
}

/**
 * Whether who a message is for still stands, read in the caller's transaction and held until it commits: each group one
 * of the club's active groups (groupsStand()), the family there and active. Null when it does, else why not, in words.
 */
export async function whoForStands(tx: Tx, { audience, groupIds, familyId }: For): Promise<Fail | null> {
  if (audience === "groups" && !(await groupsStand(tx, groupIds))) {
    const off = await tx.select({ name: clubGroup.name }).from(clubGroup).where(and(inArray(clubGroup.id, groupIds), eq(clubGroup.active, false))).orderBy(asc(clubGroup.name));
    return groupsGone(off.map((g) => g.name));
  }
  if (familyId !== null) {
    const [f] = await tx.select({ name: family.name, active: family.active }).from(family).where(eq(family.id, asAppFamilyId(familyId))).for("share");
    if (!f) return NOT_FROM_PAGE;
    if (!f.active) return familyInactive(f.name);
  }
  return null;
}

/** The files a new message's form holds, locked: held by this person, for no message and no scheduled one. Null when one isn't there. */
export async function newlyHeld(tx: Tx, ids: string[], staffUserId: string): Promise<{ id: string; type: MessageFileType }[] | null> {
  const files = ids.length ? await tx.select({ id: messageFile.id, type: messageFile.type }).from(messageFile)
    .where(and(inArray(messageFile.id, ids), eq(messageFile.heldBy, staffUserId), isNull(messageFile.messageId), isNull(messageFile.scheduledId))).for("update") : [];
  return files.length === ids.length ? files : null;
}

/** A form's body as checkBody() rebuilds it, its pictures among these files: one with no words and no picture is refused. */
export function readBody(raw: unknown, files: readonly { id: string; type: MessageFileType }[]): { ok: true; body: MessageBody } | Fail {
  const body = checkBody(raw, new Set(files.filter((f) => isPicture(f.type)).map((f) => f.id)));
  if (!body.ok) return { ok: false, errors: [body.error] };
  return hasContent(body.body) ? body : { ok: false, errors: [NO_BODY] };
}

/**
 * Writes a new message in the caller's transaction, once everything about it has been checked there: a press of Post
 * and the worker's post of a scheduled one (./scheduled.ts) both come here, so its version, its files, its email queue,
 * its push queue and its audit row are written together or not at all. With `email`, and only while the club allows it
 * (read in this transaction), its email is queued (./mail.ts). `scheduledId`: the scheduled message it was, named in the
 * audit row with who wrote it, since the worker is then the one who posts.
 */
export async function writePost(tx: Tx, o: { writtenBy: string; actor: Actor; ip: string | null; title: string; body: MessageBody; files: string[]; who: For; email: boolean; scheduledId?: string }):
  Promise<{ id: string; emailed: boolean; addresses: number }> {
  const { audience, groupIds } = o.who;
  const familyId = o.who.familyId === null ? null : asAppFamilyId(o.who.familyId);
  const emailed = o.email && (await messagesEmailAllowed(tx));
  const [m] = await tx.insert(clubMessage).values({ postedBy: o.writtenBy, audience, familyId }).returning({ id: clubMessage.id });
  if (groupIds.length) await tx.insert(messageGroup).values(groupIds.map((groupId) => ({ messageId: m!.id, groupId })));
  const [v] = await tx.insert(messageVersion).values({ messageId: m!.id, n: 1, title: o.title, body: o.body, searchText: searchText(o.title, o.body), emailed }).returning({ id: messageVersion.id });
  await saveFiles(tx, v!.id, m!.id, o.files);
  const addresses = emailed ? await queueMail(tx, m!.id, v!.id) : 0;
  // Every new message is pushed to the devices of those it is for that chose messages, emailed or not (docs/agents/push.md).
  await queueMessagePush(tx, m!.id, false);
  await writeAudit({ actor: o.actor, action: "message.post", permission: POST_PERMISSION, targetType: "message", targetId: m!.id,
    after: { version: 1, audience, groupIds, ...(familyId ? { familyId } : {}), files: o.files.length, emailed, ...(emailed ? { addresses } : {}),
      ...(o.scheduledId ? { scheduledId: o.scheduledId, writtenBy: o.writtenBy } : {}) }, ip: o.ip }, tx);
  return { id: m!.id, emailed, addresses };
}

/** What a press that posted answers. */
export const postedWords = (audience: For["audience"], p: { emailed: boolean; addresses: number }): string =>
  `Posted. ${audience === "everyone" ? "Every family" : audience === "family" ? "This family" : "Families in the groups you chose"} can read it in the portal${p.emailed ? `, and it is being emailed to ${addressWords(p.addresses)}` : ""}.`;

/**
 * Posts a message to everyone or to the groups ticked, each one of the club's active groups, read again in the
 * transaction (whoForStands()): one gone refuses the whole post. Who it is for is never changed after
 * (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md, section 5). It has (spec section 4): version 1 with
 * its title, its body as checkBody() rebuilt it (some words or a picture: a body with neither is refused, NO_BODY,
 * however many files it has), and the files the form holds, each held by the poster for a new message. Audited
 * `message.post` with its version, who it is for (the audience and the groups' ids), how many files it has and how many
 * addresses it is emailed to, never its title. An edit's body is held to the same.
 *
 * Or to one family, from its page alone (`familyId`, untrusted): the family is read again in the transaction, its row
 * held until the post commits: one that isn't there is refused as a bad request is, an inactive one in words, and the
 * form keeps what was written.
 */
export async function postMessage(o: Who & Draft & { email?: unknown }): Promise<{ ok: true; message: string; id: string } | Fail> {
  const draft = await readDraft(o);
  if (!draft.ok) return draft;
  return db.transaction(async (tx) => {
    const gone = await whoForStands(tx, draft.who);
    if (gone) return gone;
    const files = await newlyHeld(tx, draft.files, o.staffUserId);
    if (!files) return FILE_GONE;
    const body = readBody(o.body, files);
    if (!body.ok) return body;
    const p = await writePost(tx, { writtenBy: o.staffUserId, actor: o.actor, ip: o.ip, title: draft.title, body: body.body, files: draft.files, who: draft.who, email: o.email === true });
    return { ok: true as const, message: postedWords(draft.who.audience, p), id: p.id };
  });
}

/**
 * Saves an edit as the next version (spec section 9): only the message's poster, checked against the session's staff
 * member whatever their permissions (an Admin's edit of someone else's message is refused and audited
 * `access.refused`). The files may be those of the current version and those the poster holds for this message. A
 * version is never changed: the earlier ones stay as they were, and so does who the message is for. Audited `message.edit` with the version number and
 * whether it was emailed, never its title. With `email` true, and only while the club allows it, the new version is
 * emailed as an update, queued in the same transaction, and the message is new again for every parent (./parent.ts); a
 * quiet edit leaves read messages read.
 */
export async function editMessage(o: Who & { messageId: unknown; title: unknown; body: unknown; files: unknown; email?: unknown }): Promise<{ ok: true; message: string; n: number } | Fail> {
  if (!isUuid(o.messageId)) return NOT_FROM_PAGE;
  const messageId = o.messageId;
  const title = checkTitle(o.title);
  if (!title.ok) return title;
  const list = checkFileList(o.files);
  if (!list.ok) return list;
  return db.transaction(async (tx) => {
    const own = await ownMessage(tx, messageId, o);
    if (!own.ok) {
      if (own === NOT_POSTER) {
        await writeAudit({ actor: o.actor, action: "access.refused", permission: POST_PERMISSION, targetType: "message", targetId: messageId,
          after: { reason: "not_poster" }, ip: o.ip }, tx);
      }
      return own;
    }
    const cur = await currentVersion(tx, messageId);
    const held = list.ids.length ? await tx.select({ id: messageFile.id, type: messageFile.type }).from(messageFile)
      .where(and(inArray(messageFile.id, list.ids), eq(messageFile.heldBy, o.staffUserId), eq(messageFile.messageId, messageId))).for("update") : [];
    const allowed = new Map<string, MessageFileType>([...cur.files.map((f) => [f.id, f.type] as const), ...held.map((f) => [f.id, f.type] as const)]);
    if (!list.ids.every((id) => allowed.has(id))) return FILE_GONE;
    const body = checkBody(o.body, new Set(list.ids.filter((id) => isPicture(allowed.get(id)!))));
    if (!body.ok) return { ok: false as const, errors: [body.error] };
    if (!hasContent(body.body)) return { ok: false as const, errors: [NO_BODY] };
    if (title.title === cur.title && canonical(body.body) === canonical(cur.body) && list.ids.join() === cur.files.map((f) => f.id).join()) {
      return { ok: false as const, errors: ["Nothing has changed since the last version, so nothing was saved."] };
    }
    const n = cur.n + 1;
    const emailed = o.email === true && (await messagesEmailAllowed(tx));
    const [v] = await tx.insert(messageVersion).values({ messageId, n, title: title.title, body: body.body, searchText: searchText(title.title, body.body), emailed }).returning({ id: messageVersion.id });
    await saveFiles(tx, v!.id, messageId, list.ids);
    // Email still queued for an earlier version never sends what the message no longer says: dropped, or moved onto this one.
    await carryUnsentMail(tx, messageId, v!.id, emailed);
    const addresses = emailed ? await queueMail(tx, messageId, v!.id) : 0;
    // An edit is pushed only when it is emailed, which marks the message new again for everyone it is for.
    if (emailed) await queueMessagePush(tx, messageId, true);
    await writeAudit({ actor: o.actor, action: "message.edit", permission: POST_PERMISSION, targetType: "message", targetId: messageId,
      after: { version: n, ...(own.familyId ? { familyId: own.familyId } : {}), files: list.ids.length, emailed, ...(emailed ? { addresses } : {}) }, ip: o.ip }, tx);
    const see = own.toFamily ? "This family now sees" : "Families now see";
    return { ok: true as const, n, message: emailed
      ? `Saved. ${see} this version, marked new again, and it is being emailed to ${addressWords(addresses)} as an update.`
      : `Saved. ${see} this version, and can still open the earlier ones.` };
  });
}

const addressWords = (n: number) => `${n} ${n === 1 ? "address" : "addresses"}`;

/**
 * An Admin's delete of a message (spec section 9), in one transaction: every version's content and their files' bytes
 * erased (the versions and files themselves removed, and with them the mail rows, sent or still queued, so nothing more
 * is sent, and every parent's read row), the message row kept with who deleted it and when, so the staff list can say
 * so. Audited `message.delete` with the number of versions, files and emails not yet sent: never its title or any of
 * its content, since a title can hold what had to be removed. The row of a message to one family names it no more: the
 * audit row keeps its id. A pinned one leaves the top with it. No mail is sent. There is no undo.
 */
export async function deleteMessage(o: Who & { messageId: unknown }): Promise<{ ok: true; message: string } | Fail> {
  if (!isUuid(o.messageId)) return NOT_FROM_PAGE;
  const messageId = o.messageId;
  return db.transaction(async (tx) => {
    const [m] = await tx.select({ deletedAt: clubMessage.deletedAt, audience: clubMessage.audience, familyId: clubMessage.familyId }).from(clubMessage)
      .where(and(eq(clubMessage.id, messageId), visible(o.oneFamily))).for("update");
    if (!m) return NOT_FROM_PAGE;
    if (m.deletedAt) return { ok: false as const, errors: ["This message was already deleted."] };
    const versions = await tx.select({ id: messageVersion.id }).from(messageVersion).where(eq(messageVersion.messageId, messageId));
    const ids = versions.map((v) => v.id);
    const [unsent] = ids.length ? await tx.select({ n: count() }).from(messageMail).where(and(inArray(messageMail.versionId, ids), eq(messageMail.status, "queued"))) : [{ n: 0 }];
    // The versions go with their file lists and mail rows (on delete cascade); then the files, posted or held for an edit.
    await tx.delete(messageVersion).where(eq(messageVersion.messageId, messageId));
    const files = await tx.delete(messageFile).where(eq(messageFile.messageId, messageId)).returning({ id: messageFile.id });
    await tx.delete(messageRead).where(eq(messageRead.messageId, messageId));
    await tx.update(clubMessage).set({ deletedAt: new Date(), deletedBy: o.staffUserId, familyId: null, pinnedAt: null, pinnedBy: null }).where(eq(clubMessage.id, messageId));
    await writeAudit({ actor: o.actor, action: "message.delete", permission: DELETE_PERMISSION, targetType: "message", targetId: messageId,
      before: { versions: versions.length, files: files.length, ...(m.familyId ? { familyId: m.familyId } : {}) }, after: { unsentEmails: unsent?.n ?? 0 }, ip: o.ip }, tx);
    return { ok: true as const, message: `Deleted. ${m.audience === "family" ? "This family no longer sees" : "Families no longer see"} it, and no more of its email is sent.` };
  });
}

/** Pins and take-downs go one at a time, so of two people at once the second is told what the first did. */
const holdThePin = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('booster.message.pin'))`);

/** A message that may be pinned, its row locked, or why it can't be: one to a single family is what an id that isn't a message is. */
async function pinnable(tx: Tx, messageId: string): Promise<{ pinnedAt: Date | null } | Fail> {
  const [m] = await tx.select({ pinnedAt: clubMessage.pinnedAt, deletedAt: clubMessage.deletedAt }).from(clubMessage)
    .where(and(eq(clubMessage.id, messageId), visible(false))).for("update");
  if (!m) return NOT_FROM_PAGE;
  return m.deletedAt ? DELETED : { pinnedAt: m.pinnedAt };
}

/**
 * Pins a message to the top of everyone's list, for anyone who may post, in place of any other: `replaces` is the one the
 * press was told it takes the place of (null for none), and one it wasn't told of is left there, in words. Nothing is
 * emailed or pushed, and the message is new again to nobody. Audited `message.pin` with the ids alone.
 */
export async function pinMessage(o: Who & { messageId: unknown; replaces: unknown }): Promise<{ ok: true; message: string } | Fail> {
  const { messageId, replaces } = o;
  if (!isUuid(messageId) || (replaces !== null && !isUuid(replaces))) return NOT_FROM_PAGE;
  return db.transaction(async (tx) => {
    await holdThePin(tx);
    const m = await pinnable(tx, messageId);
    if ("ok" in m) return m;
    const now = await pinnedMessage(tx);
    if (now?.id !== messageId.toLowerCase()) {
      if (now && now.id !== replaces?.toLowerCase()) return { ok: false as const, errors: [`"${now.title}" is pinned at the top now. Pin this one again to replace it.`] };
      await tx.update(clubMessage).set({ pinnedAt: null, pinnedBy: null }).where(isNotNull(clubMessage.pinnedAt));
      await tx.update(clubMessage).set({ pinnedAt: new Date(), pinnedBy: o.staffUserId }).where(eq(clubMessage.id, messageId));
      await writeAudit({ actor: o.actor, action: "message.pin", permission: POST_PERMISSION, targetType: "message", targetId: messageId,
        before: { pinned: now?.id ?? null }, after: { pinned: messageId }, ip: o.ip }, tx);
    }
    return { ok: true as const, message: "Pinned to the top of Messages." };
  });
}

/** Takes a pinned message down from the top, for anyone who may post. One that isn't there is left as it is. Audited `message.unpin`. */
export async function unpinMessage(o: Who & { messageId: unknown }): Promise<{ ok: true; message: string } | Fail> {
  const { messageId } = o;
  if (!isUuid(messageId)) return NOT_FROM_PAGE;
  return db.transaction(async (tx) => {
    await holdThePin(tx);
    const m = await pinnable(tx, messageId);
    if ("ok" in m) return m;
    if (m.pinnedAt) {
      await tx.update(clubMessage).set({ pinnedAt: null, pinnedBy: null }).where(eq(clubMessage.id, messageId));
      await writeAudit({ actor: o.actor, action: "message.unpin", permission: POST_PERMISSION, targetType: "message", targetId: messageId,
        before: { pinned: messageId }, after: { pinned: null }, ip: o.ip }, tx);
    }
    return { ok: true as const, message: "Taken down from the top of Messages." };
  });
}
