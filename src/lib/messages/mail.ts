import { and, asc, count, desc, eq, exists, inArray, ne, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { clubGroup, clubGroupMember, clubMessage, guardian, messageFile, messageMail, messageVersion, messageVersionFile, parent, staffUser, student } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { env } from "@/env";
import { clubMessageMail } from "@/lib/mail/messages";
import { currentBrand, sendMail } from "@/lib/mail/send";
import { startMailRun } from "@/lib/mail/queue";
import { mailWorking } from "@/lib/mail/settings";
import { messagesEmailAllowed } from "@/lib/settings/messages";
import { stopEmailsLink } from "@/lib/parents/message-emails";
import { shownContactEmail } from "@/lib/staff/contact-email";
import { guardianRowCounts, studentsRuleInForce } from "@/lib/parents/sessions";
import { dealtOut } from "@/lib/groups/groups";
import type { AppFamilyId } from "@/lib/families/ids";
import { seenByParent } from "./audience";
import { bodyMail, storedBody } from "./body";
import { isPicture } from "./file-types";

/**
 * The mail of club messages (spec section 8): the queue, written in a post's or an edit's own transaction when the club
 * allows email and the poster left the box ticked, and the worker's job that sends it a batch at each wake. Staff only
 * (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it reads every parent's sign-in address, and the
 * results it gives (which addresses got it, which failed) are other families' addresses.
 */
export const MESSAGES_MAIL_JOB = "messages.mail";
/** Only one wake sends at a time: a second finds the lock taken and sends nothing, so an email is never sent twice at once. */
const SEND_LOCK = 7461057;
const ACTOR: Actor = { door: "system", id: null, label: "club messages mail" };

/**
 * Who a message is emailed to: the sign-in address of every parent who isn't blocked and has a guardian row that counts
 * at the gate (an active membership of an active family: guardianRowCounts()), so nobody is asked to open a message
 * they couldn't sign in to read, who hasn't turned these emails off (`parent.message_emails`), and who may see it (seenByParent(), ./audience.ts: a message for groups goes to its
 * groups' families alone). With no message (null), who a message for everyone would go to. Each address once, however
 * many families it is in, with whose it is: no two people hold one. The portal's own addresses, never QuickBooks'.
 * `address` asks about that one alone.
 */
async function recipients(messageId: string | null, { tx, address }: { tx?: Tx; address?: string } = {}): Promise<{ parentId: string; address: string }[]> {
  const rule = await studentsRuleInForce(tx);
  const q = tx ?? db;
  const email = sql<string>`lower(btrim(${parent.email}))`;
  const canSignIn = and(eq(parent.blocked, false), eq(parent.messageEmails, true), address === undefined ? undefined : eq(email, address),
    exists(q.select({ id: guardian.id }).from(guardian).where(and(eq(guardian.parentId, parent.id), guardianRowCounts(rule)))));
  const rows = messageId === null ? await q.select({ id: parent.id, email }).from(parent).where(canSignIn)
    : await q.select({ id: parent.id, email }).from(parent).innerJoin(clubMessage, eq(clubMessage.id, messageId)).where(and(canSignIn, await seenByParent(parent.id, tx)));
  return rows.filter((r) => r.email.length > 0).sort((a, b) => (a.email < b.email ? -1 : 1)).map((r) => ({ parentId: r.id, address: r.email }));
}

/**
 * For the form: how many addresses a message for everyone would be emailed to, or, for an edit, this message's; null
 * while the club doesn't allow messages to be emailed.
 */
export async function emailReach(messageId: string | null = null): Promise<number | null> {
  return (await messagesEmailAllowed()) ? (await recipients(messageId)).length : null;
}

/**
 * For the form of a message to one family: how many of its guardians can sign in and so read it, by the rule its email
 * goes by, and how many addresses it would be emailed to; null while the club doesn't allow it, or with nobody to email.
 * `allStopped`: the club allows it, and each of them has turned these emails off.
 */
export async function familyReach(familyId: AppFamilyId): Promise<{ parents: number; addresses: number | null; allStopped: boolean }> {
  const rule = await studentsRuleInForce();
  const rows = await db.selectDistinct({ id: parent.id, emails: parent.messageEmails, email: sql<string>`lower(btrim(${parent.email}))` }).from(guardian)
    .innerJoin(parent, and(eq(parent.id, guardian.parentId), eq(parent.blocked, false)))
    .where(and(eq(guardian.familyId, familyId), guardianRowCounts(rule)));
  const addresses = new Set(rows.filter((r) => r.emails && r.email.length > 0).map((r) => r.email)).size;
  const allowed = await messagesEmailAllowed();
  return { parents: new Set(rows.map((r) => r.id)).size, addresses: addresses > 0 && allowed ? addresses : null, allStopped: allowed && rows.length > 0 && rows.every((r) => !r.emails) };
}

/**
 * For the new message form: the addresses a message for each active group would be emailed to, by the group's id, as
 * numbers that stand for nothing outside this answer (dealtOut()): the same number for the same address in every group,
 * so the form counts those the groups ticked reach, each once, without being sent an address.
 */
export async function groupAddresses(): Promise<Map<string, number[]>> {
  const rule = await studentsRuleInForce();
  const rows = await db.selectDistinct({ groupId: clubGroupMember.groupId, email: sql<string>`lower(btrim(${parent.email}))` }).from(clubGroupMember)
    .innerJoin(clubGroup, and(eq(clubGroup.id, clubGroupMember.groupId), eq(clubGroup.active, true)))
    .innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true)))
    .innerJoin(guardian, eq(guardian.familyId, student.familyId))
    .innerJoin(parent, and(eq(parent.id, guardian.parentId), eq(parent.blocked, false), eq(parent.messageEmails, true)))
    .where(guardianRowCounts(rule));
  const some = rows.filter((r) => r.email.length > 0), number = dealtOut(some.map((r) => r.email));
  const out = new Map<string, number[]>();
  for (const r of some) out.set(r.groupId, [...(out.get(r.groupId) ?? []), number.get(r.email)!]);
  for (const reached of out.values()) reached.sort((a, b) => a - b);
  return out;
}

/**
 * Queues a version's email, in the post's or edit's own transaction: one row per address of those the message is for,
 * each once. Returns how many. The caller has checked the club allows it and the box was ticked, and has stored who the
 * message is for.
 */
export async function queueMail(tx: Tx, messageId: string, versionId: string): Promise<number> {
  const addresses = (await recipients(messageId, { tx })).map((r) => r.address);
  for (let i = 0; i < addresses.length; i += 1000) {
    await tx.insert(messageMail).values(addresses.slice(i, i + 1000).map((address) => ({ versionId, address }))).onConflictDoNothing();
  }
  return addresses.length;
}

/**
 * In an edit's own transaction, after its new version is written: what becomes of the email still queued for the
 * message's earlier versions, which would otherwise send content the message no longer has. An emailed edit drops it,
 * since the edit queues every address again: each gets this edit's email alone. A quiet edit moves it onto the new
 * version, so they get the message as it now is: as an update when the address has had an earlier version by email
 * (hadEarlier()), else as an ordinary first email. A failure that may have been the old words' own is forgotten. An address is kept once. Returns how many rows it dropped
 * and moved.
 */
export async function carryUnsentMail(tx: Tx, messageId: string, versionId: string, emailed: boolean): Promise<{ dropped: number; moved: number }> {
  const unsent = await tx.select({ id: messageMail.id, address: messageMail.address }).from(messageMail)
    .innerJoin(messageVersion, eq(messageVersion.id, messageMail.versionId))
    .where(and(eq(messageVersion.messageId, messageId), ne(messageMail.versionId, versionId), eq(messageMail.status, "queued")))
    .orderBy(asc(messageMail.createdAt), asc(messageMail.id)).for("update", { of: messageMail });
  if (!unsent.length) return { dropped: 0, moved: 0 };
  const seen = new Set<string>(), keep: string[] = [], drop: string[] = [];
  for (const r of unsent) {
    if (emailed || seen.has(r.address)) drop.push(r.id); else { seen.add(r.address); keep.push(r.id); }
  }
  for (let i = 0; i < drop.length; i += 1000) await tx.delete(messageMail).where(inArray(messageMail.id, drop.slice(i, i + 1000)));
  for (let i = 0; i < keep.length; i += 1000) await tx.update(messageMail).set({ versionId, lastTriedAt: null, tryUncounted: false }).where(inArray(messageMail.id, keep.slice(i, i + 1000)));
  return { dropped: drop.length, moved: keep.length };
}

// --- results -----------------------------------------------------------------------------------------------------

export type MailCounts = { sent: number; failed: number; queued: number };
export type VersionMail = MailCounts & { versionId: string; n: number; failures: { address: string; reason: string }[] };

/** A version that has mail: emailed, or holding email a quiet edit moved onto it (carryUnsentMail()). */
const hasMail = () => exists(db.select({ id: messageMail.id }).from(messageMail).where(eq(messageMail.versionId, messageVersion.id)));

/** One message's mail, per version that has any, newest first: delivered, failed and waiting, and each failed address with its reason. */
export async function mailResults(messageId: string): Promise<VersionMail[]> {
  const versions = await db.select({ id: messageVersion.id, n: messageVersion.n }).from(messageVersion)
    .where(and(eq(messageVersion.messageId, messageId), hasMail())).orderBy(desc(messageVersion.n));
  if (!versions.length) return [];
  const rows = await db.select({ versionId: messageMail.versionId, status: messageMail.status, n: count() }).from(messageMail)
    .where(inArray(messageMail.versionId, versions.map((v) => v.id))).groupBy(messageMail.versionId, messageMail.status);
  const failures = await db.select({ versionId: messageMail.versionId, address: messageMail.address, reason: messageMail.reason }).from(messageMail)
    .where(and(inArray(messageMail.versionId, versions.map((v) => v.id)), eq(messageMail.status, "failed"))).orderBy(asc(messageMail.address));
  return versions.map((v) => ({
    versionId: v.id, n: v.n, ...countsOf(rows.filter((r) => r.versionId === v.id)),
    failures: failures.filter((f) => f.versionId === v.id).map((f) => ({ address: f.address, reason: f.reason ?? "It couldn't be delivered." })),
  }));
}

const countsOf = (rows: { status: "queued" | "sent" | "failed"; n: number }[]): MailCounts => ({
  sent: rows.find((r) => r.status === "sent")?.n ?? 0, failed: rows.find((r) => r.status === "failed")?.n ?? 0, queued: rows.find((r) => r.status === "queued")?.n ?? 0,
});

/** For the staff list: the counts of each message's latest version that has mail. A message never emailed has none. */
export async function latestMailCounts(): Promise<Map<string, MailCounts>> {
  const latest = db.select({ messageId: messageVersion.messageId, maxN: sql<number>`max(${messageVersion.n})`.as("max_n") }).from(messageVersion)
    .where(hasMail()).groupBy(messageVersion.messageId).as("latest");
  const rows = await db.select({ messageId: messageVersion.messageId, status: messageMail.status, n: count() }).from(messageVersion)
    .innerJoin(latest, and(eq(latest.messageId, messageVersion.messageId), eq(latest.maxN, messageVersion.n)))
    .innerJoin(messageMail, eq(messageMail.versionId, messageVersion.id))
    .groupBy(messageVersion.messageId, messageMail.status);
  const out = new Map<string, MailCounts>();
  for (const id of new Set(rows.map((r) => r.messageId))) out.set(id, countsOf(rows.filter((r) => r.messageId === id)));
  return out;
}

/** A version's mail in words, for the staff pages: "Emailed 142 · 3 couldn't be delivered", or how far it has got. */
export function mailWords(c: MailCounts): string {
  const failed = c.failed ? ` · ${c.failed} couldn't be delivered` : "";
  if (c.queued) return `Emailing: ${c.sent} sent, ${c.queued} waiting${failed}`;
  return `Emailed ${c.sent}${failed}`;
}

// --- the worker ----------------------------------------------------------------------------------------------------

/**
 * What one email says, read once per version in a wake: null when its message was deleted (its versions are gone), and
 * "stale" when the version is no longer the message's newest (an edit moves or drops such email in its own
 * transaction, carryUnsentMail(); this is the worker's own check). `update`: the version is an emailed edit. Email a quiet
 * edit moved onto its version is an update only for an address that had an earlier one (hadEarlier()).
 */
async function mailOf(versionId: string) {
  const [v] = await db.select({ id: messageVersion.id, n: messageVersion.n, emailed: messageVersion.emailed, title: messageVersion.title, body: messageVersion.body,
    messageId: clubMessage.id, audience: clubMessage.audience, posterId: staffUser.id, poster: staffUser.name, deletedAt: clubMessage.deletedAt })
    .from(messageVersion).innerJoin(clubMessage, eq(clubMessage.id, messageVersion.messageId)).innerJoin(staffUser, eq(staffUser.id, clubMessage.postedBy))
    .where(eq(messageVersion.id, versionId));
  if (!v || v.deletedAt) return null;
  const [newest] = await db.select({ n: messageVersion.n }).from(messageVersion).where(eq(messageVersion.messageId, v.messageId)).orderBy(desc(messageVersion.n)).limit(1);
  if (newest && v.n < newest.n) return "stale" as const;
  const files = await db.select({ id: messageFile.id, name: messageFile.name, type: messageFile.type }).from(messageVersionFile)
    .innerJoin(messageFile, eq(messageFile.id, messageVersionFile.fileId)).where(eq(messageVersionFile.versionId, versionId)).orderBy(asc(messageVersionFile.position));
  const body = storedBody(v.body, files.filter((f) => isPicture(f.type)).map((f) => f.id));
  const inBody = new Set<string>();
  const walk = (blocks: typeof body.content) => { for (const b of blocks) { if (b.type === "image") inBody.add(b.attrs.attachment); else if (b.type === "bulletList" || b.type === "orderedList") for (const li of b.content) walk(li.content); } };
  walk(body.content);
  return {
    messageId: v.messageId, update: v.n > 1 && v.emailed, oneFamily: v.audience === "family", posterId: v.posterId, poster: v.poster, title: v.title, body: bodyMail(body),
    // The files a parent downloads: every file of the version but the pictures already shown, as lines, in the body.
    files: files.filter((f) => !inBody.has(f.id)).map((f) => f.name),
    link: `${env.APP_URL.replace(/\/+$/, "")}/messages/${v.messageId}`,
  };
}

/**
 * Where an answer to the email goes: the address its poster shows families (their contact email, else their sign-in
 * address), read just before each send. None for one who can no longer sign in: an answer then goes to the portal's own mailbox.
 */
async function answersTo(posterId: string): Promise<string | null> {
  const [s] = await db.select({ email: staffUser.email, contactEmail: staffUser.contactEmail }).from(staffUser).where(and(eq(staffUser.id, posterId), eq(staffUser.status, "active")));
  return s ? shownContactEmail(s) : null;
}

/** Whether this address was already sent another version of the message: what it gets now is then an update, whatever kind of edit it waited through. */
async function hadEarlier(messageId: string, versionId: string, address: string): Promise<boolean> {
  const [had] = await db.select({ id: messageMail.id }).from(messageMail).innerJoin(messageVersion, eq(messageVersion.id, messageMail.versionId))
    .where(and(eq(messageVersion.messageId, messageId), ne(messageMail.versionId, versionId), eq(messageMail.address, address), eq(messageMail.status, "sent"))).limit(1);
  return had !== undefined;
}

/** Reads one queued email again right before it is sent: none when it was sent, failed or dropped by a delete in the meantime. */
async function claim(id: string): Promise<{ versionId: string; address: string; nextTryAt: Date | null; createdAt: Date } | null> {
  const [row] = await db.select({ versionId: messageMail.versionId, address: messageMail.address, nextTryAt: messageMail.nextTryAt, createdAt: messageMail.createdAt })
    .from(messageMail).where(and(eq(messageMail.id, id), eq(messageMail.status, "queued")));
  return row ?? null;
}

/** When any email still queued for the same version last failed: what it says is the same for every address, so they take their turn together. */
const versionLastTried = sql`(select max(t.last_tried_at) from message_mail t where t.version_id = ${messageMail.versionId} and t.status = 'queued')`;

/**
 * One wake's share of the club messages' mail, while outgoing mail works and the club allows messages to be emailed
 * (read again at each wake: while an Admin has it off, every queued email waits, unsent, undropped, its tries as they
 * were, and goes once it is on again): the emails that are due, in turn, each read again before it is sent. The order,
 * the batch, the tries and the waits are every queue's (startMailRun(), src/lib/mail/queue.ts). Who the message is for is asked again just before each email: an
 * address that is no longer the sign-in address of someone who may see it (their student left the group, they were
 * blocked, they sign in with another address, they turned these emails off) has its row dropped, unsent. A message deleted in the meantime sends nothing more: its queued rows
 * are gone. Audited once per wake that sent, tried or dropped something, with counts, never an address. `now` is for tests.
 */
export async function sendMessageMail(now: Date = new Date()): Promise<{ sent: number; failed: number; retrying: number }> {
  const none = { sent: 0, failed: 0, retrying: 0 };
  // While the club's switch is off, the queue waits: nothing is sent or dropped, and no try is counted.
  if (!(await mailWorking()) || !(await messagesEmailAllowed())) return none;
  return db.transaction(async (lockTx) => {
    const [lock] = (await lockTx.execute(sql`select pg_try_advisory_xact_lock(${SEND_LOCK}) as locked`)) as unknown as { locked: boolean }[];
    if (!lock?.locked) return none;
    const run = await startMailRun(messageMail, now, [versionLastTried, sql`${messageMail.lastTriedAt}`]);
    if (run.idle) return none;
    const brand = await currentBrand();
    const mails = new Map<string, Awaited<ReturnType<typeof mailOf>>>();
    let dropped = 0;
    for (const id of run.due) {
      const row = await claim(id);
      if (!row) continue;
      if (!mails.has(row.versionId)) mails.set(row.versionId, await mailOf(row.versionId));
      const m = mails.get(row.versionId);
      if (!m) continue; // its message was deleted: the delete drops its rows
      if (m === "stale") { await run.drop(id); continue; }
      const [reader] = await recipients(m.messageId, { address: row.address });
      if (!reader) {
        dropped++;
        await run.drop(id);
        continue;
      }
      const update = m.update || (await hadEarlier(m.messageId, row.versionId, row.address));
      const out = await sendMail(clubMessageMail(brand, row.address, { ...m, update, stop: stopEmailsLink(reader.parentId), replyTo: await answersTo(m.posterId) }), { purpose: update ? "club_message_update" : "club_message", actor: ACTOR });
      if (out.ok) await run.went(id);
      else if (await run.didntGo({ id, ...row }, out)) break;
    }
    const { sent, failed, retrying } = await run.end();
    if (sent + failed + retrying + dropped > 0) {
      await writeAudit({ actor: ACTOR, action: "message.mail.sent", targetType: "message_mail", after: { sent, failed, retrying, dropped } });
    }
    return { sent, failed, retrying };
  });
}
