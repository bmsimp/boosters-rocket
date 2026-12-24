import "server-only";
import { and, asc, eq, inArray, lte, ne, notInArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { clubGroup, family, messageFile, messageScheduled, messageScheduledGroup, staffUser } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { can, effectivePermissions } from "@/lib/permissions/effective";
import { isUuid } from "@/lib/seasons/ids";
import { getClubSettings } from "@/lib/settings/club";
import { instantWordsWithYear, isClockTime, wallClockAt, wallTimeToInstant } from "@/lib/volunteer/clock";
import { storedBody, type MessageBody } from "./body";
import { theFamily } from "./family-words";
import {
  DELETE_PERMISSION, FILE_GONE, fileOf, newlyHeld, NOT_FROM_PAGE, NOT_WRITER, ownScheduled, POST_PERMISSION, postedWords, readBody, readDraft,
  seesOneFamily, whoForStands, writePost, type Draft, type Fail, type For, type ForFamily, type ForGroups, type StaffFile, type Who,
} from "./staff";

/**
 * Scheduled messages (docs/superpowers/specs/2026-12-21-messages-next-design.md, section 4, issue #278): written now,
 * posted by the worker at a day and time on the club's clock. Staff and worker only (STAFF_ONLY_IMPORTS in
 * tests/integration/page-guards.test.ts): one is no `message` until it posts, and no parent module reads its table.
 *
 * It is posted by writePost() (./staff.ts), as a press of Post is, in the transaction that ends its row. Its row is
 * locked by whatever posts, saves or deletes it, so each of those either wins whole or finds it gone. One to a single
 * family is there only for staff who may message one family, its writer included, as a posted one is.
 */
export const SCHEDULED_JOB = "messages.scheduled";
/** One this late when the worker comes to it doesn't post: its news may be old. */
export const SCHEDULED_LATE_MS = 24 * 3_600_000;
const ACTOR: Actor = { door: "system", id: null, label: "scheduled messages" };

const NO_TIME: Fail = { ok: false, errors: ["Choose a day and a time."] };
const PASSED: Fail = { ok: false, errors: ["That time has passed. Choose a later one."] };
const TOO_FAR: Fail = { ok: false, errors: ["That's over a year away. Choose an earlier time."] };
const GONE: Fail = { ok: false, errors: ["This message has already posted or was deleted."] };

type Row = typeof messageScheduled.$inferSelect;
type Reason = NonNullable<Row["reason"]>;
/** A day and a time as the form's two fields hold them. */
export type When = { day: unknown; time: unknown };

/** The instant a form's day and time name on the club's clock: later than now, and at most the same day and time next year. */
export function checkWhen({ day, time }: When, zone: string, now: Date): { ok: true; at: Date } | Fail {
  const d = typeof day === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) : null;
  if (!d || !isClockTime(time)) return NO_TIME;
  const [y, m, n] = d.slice(1).map(Number) as [number, number, number], real = new Date(Date.UTC(y, m - 1, n));
  if (real.getUTCMonth() !== m - 1 || real.getUTCDate() !== n) return NO_TIME;
  const at = wallTimeToInstant(day as string, time, zone);
  if (at.getTime() <= now.getTime()) return PASSED;
  const today = wallClockAt(now, zone);
  const nextYear = `${Number(today.day.slice(0, 4)) + 1}${today.day.slice(4)}`;
  return at.getTime() > wallTimeToInstant(nextYear, today.clock, zone).getTime() ? TOO_FAR : { ok: true, at };
}

// --- reads -----------------------------------------------------------------------------------------------------

export type ScheduledRow = {
  id: string; title: string; writer: { id: string; name: string }; forGroups: ForGroups; forFamily: ForFamily;
  /** When it posts, or was to, on the club's clock. */
  when: string;
  /** Why it didn't post, in one sentence; null while it waits. */
  stopped: string | null;
};
export type ScheduledMessage = ScheduledRow & {
  audience: For["audience"]; body: MessageBody; files: StaffFile[]; email: boolean;
  /** Its groups that are active now, by id: what its edit starts from, since the form offers no other. */
  activeGroupIds: string[];
  /** The form's two fields. */
  day: string; time: string;
};

function whyWords(reason: Reason, writer: string, familyName: string | null): string {
  switch (reason) {
    case "signin": return `Didn't post: ${writer} can no longer sign in.`;
    case "permission": return `Didn't post: ${writer} can no longer post messages.`;
    case "groups": return "Didn't post: its groups are no longer active.";
    case "family": return `Didn't post: ${theFamily(familyName) ?? "its family"} is no longer active.`;
    case "late": return "Didn't post: the portal was off at that time.";
    case "failed": return "Didn't post: something went wrong when it was time.";
  }
}

const visible = (oneFamily: boolean) => (oneFamily ? undefined : ne(messageScheduled.audience, "family"));

/** The scheduled messages this person may see, of these ids or all: those that didn't post first, then the soonest. */
async function read(oneFamily: boolean, id?: string) {
  const rows = await db.select({ s: messageScheduled, writer: staffUser.name, familyName: family.name }).from(messageScheduled)
    .innerJoin(staffUser, eq(staffUser.id, messageScheduled.writtenBy)).leftJoin(family, eq(family.id, messageScheduled.familyId))
    .where(and(id === undefined ? undefined : eq(messageScheduled.id, id), visible(oneFamily)))
    .orderBy(asc(messageScheduled.state), asc(messageScheduled.postAt), asc(messageScheduled.id)); // "stopped" before "waiting"
  const groups = rows.length === 0 ? [] : await db.select({ scheduledId: messageScheduledGroup.scheduledId, id: clubGroup.id, name: clubGroup.name, active: clubGroup.active })
    .from(messageScheduledGroup).innerJoin(clubGroup, eq(clubGroup.id, messageScheduledGroup.groupId))
    .where(inArray(messageScheduledGroup.scheduledId, rows.map((r) => r.s.id))).orderBy(asc(sql`lower(${clubGroup.name})`), asc(clubGroup.id));
  const zone = (await getClubSettings()).timeZone, now = new Date();
  return rows.map(({ s, writer, familyName }) => {
    const mine = groups.filter((g) => g.scheduledId === s.id);
    const row: ScheduledRow = {
      id: s.id, title: s.title, writer: { id: s.writtenBy, name: writer },
      forGroups: s.audience === "groups" ? mine.map(({ name, active }) => ({ name, active })) : null,
      forFamily: s.audience === "family" ? { id: String(s.familyId), name: familyName } : null,
      when: instantWordsWithYear(s.postAt, zone, now), stopped: s.reason ? whyWords(s.reason, writer, familyName) : null,
    };
    return { s, row, activeGroupIds: mine.filter((g) => g.active).map((g) => g.id), at: wallClockAt(s.postAt, zone) };
  });
}

/** The Scheduled card's rows. */
export const listScheduled = async (oneFamily: boolean): Promise<ScheduledRow[]> => (await read(oneFamily)).map((r) => r.row);

/** One with its body and its files, or null for an id that isn't one, has posted, or is to a family this person may not see. */
export async function scheduledMessage(id: unknown, oneFamily: boolean): Promise<ScheduledMessage | null> {
  if (!isUuid(id)) return null;
  const [r] = await read(oneFamily, id);
  if (!r) return null;
  const held = r.s.fileIds.length === 0 ? [] : await db.select({ id: messageFile.id, name: messageFile.name, type: messageFile.type, size: messageFile.size }).from(messageFile)
    .where(and(eq(messageFile.scheduledId, r.s.id), inArray(messageFile.id, r.s.fileIds)));
  const files = r.s.fileIds.flatMap((f) => held.filter((h) => h.id === f)).map(fileOf);
  return { ...r.row, audience: r.s.audience, files, email: r.s.email, activeGroupIds: r.activeGroupIds, day: r.at.day, time: r.at.clock,
    body: storedBody(r.s.body, files.filter((f) => f.picture).map((f) => f.id)) };
}

/** The titles of those that didn't post, of the ones this person may see: the staff home's line. */
export async function didntPost(oneFamily: boolean): Promise<string[]> {
  const rows = await db.select({ title: messageScheduled.title }).from(messageScheduled)
    .where(and(eq(messageScheduled.state, "stopped"), visible(oneFamily))).orderBy(asc(messageScheduled.postAt), asc(messageScheduled.id));
  return rows.map((r) => r.title);
}

// --- writes ----------------------------------------------------------------------------------------------------

/** What an audit row keeps of one: never its title, its words or a file's name. */
const kept = (o: { postAt: Date; who: For; files: number; email: boolean }) => ({ postAt: o.postAt.toISOString(), audience: o.who.audience, groupIds: o.who.groupIds,
  ...(o.who.familyId ? { familyId: o.who.familyId } : {}), files: o.files, email: o.email });

/** Holds these files for a scheduled message. Their time starts again, so a clean-up that waited for them reads them as new and leaves them. */
async function keepFiles(tx: Tx, scheduledId: string, ids: string[]): Promise<void> {
  if (ids.length) await tx.update(messageFile).set({ scheduledId, uploadedAt: sql`clock_timestamp()` }).where(inArray(messageFile.id, ids));
}

/** Ends one that posted or was deleted: its row, its groups, and every file still held for it (none a posted message took). */
async function endScheduled(tx: Tx, id: string): Promise<number> {
  const files = await tx.delete(messageFile).where(eq(messageFile.scheduledId, id)).returning({ id: messageFile.id });
  await tx.delete(messageScheduled).where(eq(messageScheduled.id, id));
  return files.length;
}

/**
 * Keeps a new message to post later, after every check a post makes. The box is kept as it was ticked: whether the club
 * allows email is read when it posts. Audited `message.schedule` with when, who it is for and how many files.
 */
export async function scheduleMessage(o: Who & Draft & When & { email?: unknown }, now: Date = new Date()): Promise<{ ok: true; message: string; id: string } | Fail> {
  const draft = await readDraft(o);
  if (!draft.ok) return draft;
  const zone = (await getClubSettings()).timeZone, when = checkWhen(o, zone, now);
  if (!when.ok) return when;
  const { audience, groupIds } = draft.who;
  return db.transaction(async (tx) => {
    const gone = await whoForStands(tx, draft.who);
    if (gone) return gone;
    const files = await newlyHeld(tx, draft.files, o.staffUserId);
    if (!files) return FILE_GONE;
    const body = readBody(o.body, files);
    if (!body.ok) return body;
    const email = o.email === true;
    const [s] = await tx.insert(messageScheduled).values({ writtenBy: o.staffUserId, title: draft.title, body: body.body, audience,
      familyId: draft.who.familyId as Row["familyId"], email, fileIds: draft.files, postAt: when.at }).returning({ id: messageScheduled.id });
    if (groupIds.length) await tx.insert(messageScheduledGroup).values(groupIds.map((groupId) => ({ scheduledId: s!.id, groupId })));
    await keepFiles(tx, s!.id, draft.files);
    await writeAudit({ actor: o.actor, action: "message.schedule", permission: POST_PERMISSION, targetType: "message_scheduled", targetId: s!.id,
      after: kept({ postAt: when.at, who: draft.who, files: draft.files.length, email }), ip: o.ip }, tx);
    return { ok: true as const, message: `Scheduled. It posts ${instantWordsWithYear(when.at, zone, now)}.`, id: s!.id };
  });
}

/**
 * Saves its writer's edit, or, with `postNow`, posts it at once through the same function the worker uses. Everything but
 * a family may change, since it hasn't posted; one to a family stays to that family. A new time starts one that didn't post
 * waiting again. Files left out go with the save, and `email` null (the box wasn't shown) keeps the choice there was.
 * Audited `message.schedule.edit`, or `message.post` as the writer's own press.
 */
export async function saveScheduled(o: Who & Draft & When & { scheduledId: unknown; email: boolean | null; postNow: boolean }, now: Date = new Date()):
  Promise<{ ok: true; message: string; id: string; posted: boolean } | Fail> {
  if (!isUuid(o.scheduledId)) return NOT_FROM_PAGE;
  const id = o.scheduledId;
  const draft = await readDraft(o);
  if (!draft.ok) return draft;
  const zone = (await getClubSettings()).timeZone, when = o.postNow ? null : checkWhen(o, zone, now);
  const { audience, groupIds, familyId } = draft.who;
  return db.transaction(async (tx) => {
    const own = await ownScheduled(tx, id, o);
    if (!own.ok) {
      if (own === NOT_WRITER) {
        await writeAudit({ actor: o.actor, action: "access.refused", permission: POST_PERMISSION, targetType: "message_scheduled", targetId: id, after: { reason: "not_writer" }, ip: o.ip }, tx);
      }
      return own;
    }
    // Only now, or an edit saved after its message posted would hear that the time has passed, not that it is out.
    if (when && !when.ok) return when;
    const was = own.row;
    if ((was.familyId === null ? null : String(was.familyId)) !== familyId) return NOT_FROM_PAGE;
    const gone = await whoForStands(tx, draft.who);
    if (gone) return gone;
    const files = draft.files.length ? await tx.select({ id: messageFile.id, type: messageFile.type }).from(messageFile)
      .where(and(inArray(messageFile.id, draft.files), eq(messageFile.scheduledId, id))).for("update") : [];
    if (files.length !== draft.files.length) return FILE_GONE;
    const body = readBody(o.body, files);
    if (!body.ok) return body;
    const email = o.email ?? was.email;
    if (!when) {
      const p = await writePost(tx, { writtenBy: o.staffUserId, actor: o.actor, ip: o.ip, title: draft.title, body: body.body, files: draft.files, who: draft.who, email, scheduledId: id });
      await endScheduled(tx, id);
      return { ok: true as const, message: postedWords(audience, p), id: p.id, posted: true };
    }
    await tx.update(messageScheduled).set({ title: draft.title, body: body.body, audience, email, fileIds: draft.files, postAt: when.at,
      state: "waiting", reason: null, failedAt: null, updatedAt: new Date() }).where(eq(messageScheduled.id, id));
    await tx.delete(messageScheduledGroup).where(eq(messageScheduledGroup.scheduledId, id));
    if (groupIds.length) await tx.insert(messageScheduledGroup).values(groupIds.map((groupId) => ({ scheduledId: id, groupId })));
    await keepFiles(tx, id, draft.files);
    // Only what was saved with it and is left out now: an upload another open form hasn't saved is the clean-up's.
    if (was.fileIds.length) {
      await tx.delete(messageFile).where(and(eq(messageFile.scheduledId, id), inArray(messageFile.id, was.fileIds), draft.files.length ? notInArray(messageFile.id, draft.files) : undefined));
    }
    await writeAudit({ actor: o.actor, action: "message.schedule.edit", permission: POST_PERMISSION, targetType: "message_scheduled", targetId: id,
      before: { postAt: was.postAt.toISOString(), state: was.state }, after: kept({ postAt: when.at, who: draft.who, files: draft.files.length, email }), ip: o.ip }, tx);
    return { ok: true as const, message: `Saved. It posts ${instantWordsWithYear(when.at, zone, now)}.`, id, posted: false };
  });
}

/** Deletes one before it posts, with its files: its writer, or whoever may delete messages (`mayDelete`, an Admin). Audited `message.schedule.delete`. */
export async function deleteScheduled(o: Who & { scheduledId: unknown; mayDelete: boolean }): Promise<{ ok: true; message: string } | Fail> {
  if (!isUuid(o.scheduledId)) return NOT_FROM_PAGE;
  const id = o.scheduledId;
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(messageScheduled).where(and(eq(messageScheduled.id, id), visible(o.oneFamily))).for("update");
    if (!s) return GONE;
    const own = s.writtenBy === o.staffUserId;
    if (!own && !o.mayDelete) {
      await writeAudit({ actor: o.actor, action: "access.refused", permission: DELETE_PERMISSION, targetType: "message_scheduled", targetId: id, after: { reason: "not_writer" }, ip: o.ip }, tx);
      return { ok: false as const, errors: ["Only the person who wrote it, or an Admin, can delete it."] };
    }
    const groups = await tx.select({ id: messageScheduledGroup.groupId }).from(messageScheduledGroup).where(eq(messageScheduledGroup.scheduledId, id));
    const files = await endScheduled(tx, id);
    await writeAudit({ actor: o.actor, action: "message.schedule.delete", permission: own ? POST_PERMISSION : DELETE_PERMISSION, targetType: "message_scheduled", targetId: id,
      before: { ...kept({ postAt: s.postAt, who: { audience: s.audience, groupIds: groups.map((g) => g.id), familyId: s.familyId === null ? null : String(s.familyId) }, files, email: s.email }),
        state: s.state, writtenBy: s.writtenBy }, ip: o.ip }, tx);
    return { ok: true as const, message: "Deleted. It won't post." };
  });
}

// --- the worker ------------------------------------------------------------------------------------------------

const isLate = (postAt: Date, now: Date) => now.getTime() - postAt.getTime() > SCHEDULED_LATE_MS;

/** Marks one that doesn't post, with why. It stays so until its writer picks a new time, whatever comes back. */
async function stop(tx: Tx, s: Row, reason: Reason): Promise<void> {
  await tx.update(messageScheduled).set({ state: "stopped", reason, updatedAt: new Date() }).where(eq(messageScheduled.id, s.id));
  await writeAudit({ actor: ACTOR, action: "message.schedule.stopped", permission: POST_PERMISSION, targetType: "message_scheduled", targetId: s.id,
    after: { reason, writtenBy: s.writtenBy, postAt: s.postAt.toISOString(), audience: s.audience, ...(s.familyId ? { familyId: s.familyId } : {}) } }, tx);
}

/** A waiting one whose time has come, its row locked and read again; null for one another wake or its writer has now. */
async function dueNow(tx: Tx, id: string, now: Date): Promise<Row | null> {
  const [s] = await tx.select().from(messageScheduled)
    .where(and(eq(messageScheduled.id, id), eq(messageScheduled.state, "waiting"), lte(messageScheduled.postAt, now))).for("update", { skipLocked: true });
  return s ?? null;
}

/** Posts one, or stops it for the first reason that holds, in the spec's order (section 4). */
async function postOne(tx: Tx, id: string, now: Date): Promise<"posted" | "stopped" | null> {
  const s = await dueNow(tx, id, now);
  if (!s) return null;
  const refuse = async (reason: Reason) => { await stop(tx, s, reason); return "stopped" as const; };
  // The staff record as well as the roles: effectivePermissions() reads roles alone and doesn't notice someone disabled.
  const [writer] = await tx.select({ status: staffUser.status }).from(staffUser).where(eq(staffUser.id, s.writtenBy)).for("share");
  if (writer?.status !== "active") return refuse("signin");
  const may = await effectivePermissions(s.writtenBy);
  if (!(s.audience === "family" ? seesOneFamily(may) : can(may, POST_PERMISSION))) return refuse("permission");
  const groups = s.audience !== "groups" ? [] : await tx.select({ id: clubGroup.id }).from(messageScheduledGroup)
    .innerJoin(clubGroup, and(eq(clubGroup.id, messageScheduledGroup.groupId), eq(clubGroup.active, true)))
    .where(eq(messageScheduledGroup.scheduledId, id)).orderBy(asc(clubGroup.id)).for("share", { of: clubGroup });
  if (s.audience === "groups" && groups.length === 0) return refuse("groups");
  const familyId = s.familyId === null ? null : String(s.familyId);
  if (familyId !== null && (await whoForStands(tx, { audience: "family", groupIds: [], familyId }))) return refuse("family");
  if (isLate(s.postAt, now)) return refuse(s.failedAt ? "failed" : "late");
  await writePost(tx, { writtenBy: s.writtenBy, actor: ACTOR, ip: null, title: s.title, body: s.body as MessageBody, files: s.fileIds,
    who: { audience: s.audience, groupIds: groups.map((g) => g.id), familyId }, email: s.email, scheduledId: id });
  await endScheduled(tx, id);
  return "posted";
}

/** After a try that threw, whose transaction kept nothing: remembers it for the next wake, or, a day late, stops it. */
async function afterFailure(id: string, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const s = await dueNow(tx, id, now);
    if (!s) return;
    if (isLate(s.postAt, now)) await stop(tx, s, "failed");
    else await tx.update(messageScheduled).set({ failedAt: now }).where(eq(messageScheduled.id, id));
  });
}

/**
 * One wake's posts: every waiting message whose time has come, the earliest first, each in a transaction of its own, so
 * one that fails stops no other. A failed one is tried again at each wake for a day. `now` is for tests.
 */
export async function postScheduled(now: Date = new Date()): Promise<{ posted: number; stopped: number; failed: number }> {
  const due = await db.select({ id: messageScheduled.id }).from(messageScheduled)
    .where(and(eq(messageScheduled.state, "waiting"), lte(messageScheduled.postAt, now))).orderBy(asc(messageScheduled.postAt), asc(messageScheduled.id));
  const n = { posted: 0, stopped: 0, failed: 0 };
  for (const { id } of due) {
    try {
      const did = await db.transaction((tx) => postOne(tx, id, now));
      if (did) n[did]++;
    } catch {
      n.failed++;
      await afterFailure(id, now).catch(() => undefined); // the database itself may be what failed: the next wake tries again
    }
  }
  return n;
}
