import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { clubMessage, messageFile, messageGroup, messageMail, messageRead, messageScheduled, messageScheduledGroup, messageVersion, messageVersionFile } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import type { MessageBody } from "@/lib/messages/body";
import { searchText } from "@/lib/messages/search";
import { seedStaff } from "./db";
import { PDF } from "./message-files";

/**
 * Club messages as staff post them (src/lib/messages/staff.ts writes the same rows): a message with its versions, each
 * a plain paragraph, posted by `postedBy`, for everyone unless `groups` names the groups it is for or `family` the one
 * family (a deleted one keeps no family). `pinned`: at the top of the list, put there by its poster. Returns the message's id.
 */
export async function seedMessage(o: { postedBy: string; titles: string[]; text?: string; postedAt?: Date; deleted?: { by: string }; groups?: string[]; family?: AppFamilyId; pinned?: boolean }): Promise<string> {
  const [m] = await db.insert(clubMessage).values({ postedBy: o.postedBy, postedAt: o.postedAt ?? new Date(), audience: o.family ? "family" : o.groups ? "groups" : "everyone",
    familyId: o.family && !o.deleted ? o.family : null,
    ...(o.pinned ? { pinnedAt: new Date(), pinnedBy: o.postedBy } : {}),
    ...(o.deleted ? { deletedAt: new Date(), deletedBy: o.deleted.by } : {}) }).returning({ id: clubMessage.id });
  if (o.groups?.length) await db.insert(messageGroup).values(o.groups.map((groupId) => ({ messageId: m!.id, groupId })));
  await db.insert(messageVersion).values(o.titles.map((title, i) => {
    const body: MessageBody = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: `${o.text ?? "Practice news"} (version ${i + 1})` }] }] };
    return { messageId: m!.id, n: i + 1, title, savedAt: new Date(Date.now() + i * 60_000), body, searchText: searchText(title, body) };
  }));
  return m!.id;
}

/** A PDF posted with a message's version, as a save leaves it: held by nobody, listed by the version. Returns its id. */
export async function seedMessageFile(messageId: string, name: string, n = 1): Promise<string> {
  const [v] = await db.select({ id: messageVersion.id }).from(messageVersion).where(and(eq(messageVersion.messageId, messageId), eq(messageVersion.n, n)));
  const [f] = await db.insert(messageFile).values({ messageId, heldBy: null, name, type: "pdf", size: PDF.byteLength, bytes: Buffer.from(PDF) }).returning({ id: messageFile.id });
  await db.insert(messageVersionFile).values({ versionId: v!.id, fileId: f!.id, position: 0 });
  return f!.id;
}

/**
 * A scheduled message as staff's form leaves it (src/lib/messages/scheduled.ts writes the same rows): waiting, for an
 * hour from now unless told, with a PDF held for it when `file` names one.
 */
export async function seedScheduled(o: { writtenBy: string; title: string; text?: string; postAt?: Date; email?: boolean; groups?: string[]; family?: AppFamilyId; file?: string }): Promise<{ id: string; fileId: string | null }> {
  const [s] = await db.insert(messageScheduled).values({ writtenBy: o.writtenBy, title: o.title, email: o.email ?? false, fileIds: [], postAt: o.postAt ?? new Date(Date.now() + 3_600_000),
    audience: o.family ? "family" : o.groups ? "groups" : "everyone", familyId: o.family ?? null,
    body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: o.text ?? "Not posted yet" }] }] } }).returning({ id: messageScheduled.id });
  if (o.groups?.length) await db.insert(messageScheduledGroup).values(o.groups.map((groupId) => ({ scheduledId: s!.id, groupId })));
  if (!o.file) return { id: s!.id, fileId: null };
  const [f] = await db.insert(messageFile).values({ scheduledId: s!.id, heldBy: o.writtenBy, name: o.file, type: "pdf", size: PDF.byteLength, bytes: Buffer.from(PDF) }).returning({ id: messageFile.id });
  await db.update(messageScheduled).set({ fileIds: [f!.id] }).where(eq(messageScheduled.id, s!.id));
  return { id: s!.id, fileId: f!.id };
}

/** A family's scheduled messages, one for its student's own group and one to it alone: what no parent page may show, its own family's among them. */
export type FamilyScheduled = { ids: string[]; staffIds: string[]; fileIds: string[]; markers: string[] };

/** For seedTwoFamilies(): two messages not posted yet for each family (issue #278), each with a file, by a writer who posted nothing. */
export async function seedTwoFamilyScheduled(a: { groupId: string; familyId: AppFamilyId }, b: { groupId: string; familyId: AppFamilyId }): Promise<{ a: FamilyScheduled; b: FamilyScheduled }> {
  const own = async (word: string, f: { groupId: string; familyId: AppFamilyId }): Promise<FamilyScheduled> => {
    const writer = await seedStaff({ email: `${word.toLowerCase()}.writer@club.example`, name: `${word} Planner` });
    const group = await seedScheduled({ writtenBy: writer.id, title: `${word} sectional next month`, text: `${word} sectional details`, groups: [f.groupId], file: `${word} sectional.pdf` });
    const alone = await seedScheduled({ writtenBy: writer.id, title: `${word} balance question`, text: `${word} balance details`, family: f.familyId, file: `${word} balance.pdf` });
    return { ids: [group.id, alone.id], staffIds: [writer.id], fileIds: [group.fileId!, alone.fileId!], markers: [word, writer.id, group.id, alone.id, group.fileId!, alone.fileId!] };
  };
  return { a: await own("Thistledown", a), b: await own("Marigoldton", b) };
}

/** A family's own message, for a group only its student is in: the ids that open it, its poster's profile and its file, and what its page shows. */
export type FamilyGroupMessage = { messageId: string; staffId: string; fileId: string; title: string; poster: string; page: string[]; markers: string[] };

/**
 * For seedTwoFamilies(): a message for each family's own group (messages for groups, issue #400), with a file and a
 * poster who posted nothing else, so its title, words, file, poster and ids are that family's markers. B's parent has
 * read theirs, A's hasn't.
 */
export async function seedTwoFamilyGroupMessages(a: { groupId: string; group: string }, b: { groupId: string; group: string; parentId: string }): Promise<{ a: FamilyGroupMessage; b: FamilyGroupMessage }> {
  const own = async (word: string, g: { groupId: string; group: string }): Promise<FamilyGroupMessage> => {
    const poster = await seedStaff({ email: `${word.toLowerCase()}.poster@club.example`, name: `${word} Sectionleader` });
    const title = `${word} sectional folders`, text = `${word} folders are on the shelf`, file = `${word} parts.pdf`;
    const messageId = await seedMessage({ postedBy: poster.id, titles: [title], text, groups: [g.groupId] });
    const fileId = await seedMessageFile(messageId, file);
    return { messageId, staffId: poster.id, fileId, title, poster: poster.name, page: [`For ${g.group} · `, title, text, file, `href="/messages/files/${fileId}"`],
      markers: [messageId, poster.id, poster.name, fileId, title, text, file] };
  };
  const mine = { a: await own("Quillfeather", a), b: await own("Wrenhallow", b) };
  const [read] = await db.insert(messageRead).values({ messageId: mine.b.messageId, parentId: b.parentId, versionN: 1 }).returning({ id: messageRead.id });
  mine.b.markers.push(read!.id);
  return mine;
}

/** A message to one family: what opens it, its poster's profile and its file, and what its page shows. */
export type FamilyOwnMessage = FamilyGroupMessage;

/**
 * For seedTwoFamilies(): a message to each family alone (issue #277), with a file and a poster who posted nothing else,
 * so every word and id of it is that family's marker. B's parent has read theirs, A's hasn't.
 */
export async function seedTwoFamilyOwnMessages(a: { familyId: AppFamilyId }, b: { familyId: AppFamilyId; parentId: string }): Promise<{ a: FamilyOwnMessage; b: FamilyOwnMessage }> {
  const own = async (word: string, familyId: AppFamilyId): Promise<FamilyOwnMessage> => {
    const poster = await seedStaff({ email: `${word.toLowerCase()}.poster@club.example`, name: `${word} Treasurer` });
    const title = `${word} trip question`, text = `${word} seats on the second bus`, file = `${word} itinerary.pdf`;
    const messageId = await seedMessage({ postedBy: poster.id, titles: [title], text, family: familyId });
    const fileId = await seedMessageFile(messageId, file);
    return { messageId, staffId: poster.id, fileId, title, poster: poster.name, page: [title, text, file, `href="/messages/files/${fileId}"`],
      markers: [messageId, poster.id, poster.name, fileId, title, text, file] };
  };
  const mine = { a: await own("Larkspurling", a.familyId), b: await own("Foxgloveham", b.familyId) };
  const [read] = await db.insert(messageRead).values({ messageId: mine.b.messageId, parentId: b.parentId, versionN: 1 }).returning({ id: messageRead.id });
  mine.b.markers.push(read!.id);
  return mine;
}

/** How a family's parent stands with the club's one message: the words their pages must show, and their own markers. */
export type FamilyMessages = { home: string[]; markers: string[] };

/**
 * For seedTwoFamilies(): one message the club posted, the same for every family, which family B's parent has read and
 * family A's hasn't, and whose email couldn't be delivered to B's parent. What is B's own is that read row and that
 * failed mail row (staff only: its address and reason): their ids and the reason are B's markers (no parent page shows
 * them), and A's Home must still say the message is new to A, beside the one for A's own group (seedTwoFamilyGroupMessages())
 * and the one to A alone (seedTwoFamilyOwnMessages()). `messageId` and `staffId` (its poster) open the message
 * and the poster's profile.
 */
export async function seedTwoFamilyMessages(bParentId: string, bAddress: string): Promise<{ messageId: string; staffId: string; title: string; a: FamilyMessages; b: FamilyMessages }> {
  const poster = await seedStaff({ email: "messages.poster@club.example", name: "Marisol Messenger" });
  const title = "Clubhouse keys and the spring schedule";
  const messageId = await seedMessage({ postedBy: poster.id, titles: [title] });
  const [read] = await db.insert(messageRead).values({ messageId, parentId: bParentId, versionN: 1 }).returning({ id: messageRead.id });
  const [version] = await db.update(messageVersion).set({ emailed: true }).where(eq(messageVersion.messageId, messageId)).returning({ id: messageVersion.id });
  const reason = "Mailbox full at Brackenmoor QR-MAIL-77";
  const [failed] = await db.insert(messageMail).values({ versionId: version!.id, address: bAddress, status: "failed", tries: 3, reason }).returning({ id: messageMail.id });
  return {
    messageId, staffId: poster.id, title,
    a: { home: ["3 new messages from the club"], markers: [] },
    b: { home: ['href="/messages">Messages</a>'], markers: [read!.id, failed!.id, reason] },
  };
}
