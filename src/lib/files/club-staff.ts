// Staff only: club files (docs/superpowers/specs/2026-12-22-club-files-design.md), the short list of papers families
// can open, each for every family or for chosen groups of students. Parent code reads them through ./club-parent.ts and never imports this (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts). Every write takes one lock, so two staff at once are counted one after the
// other, and writes its audit row in the same transaction. The audit row keeps the file's name, which only an
// Admin reads there, with its type and size, and never its bytes; an add's and a remove's also who it was for.
import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { clubFile, clubFileGroup, clubGroup } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { checkAudience, type Audience } from "@/lib/calendar/rules";
import { groupsStand } from "@/lib/groups/groups";
import { isUuid } from "@/lib/seasons/ids";
import { checkFile } from "./check";
import { CLUB_FILE_MAX_BYTES, CLUB_FILE_NAME_MAX, CLUB_FILES_MAX, CLUB_FILES_TOTAL_BYTES, FILE_CHANGED, FILE_GONE, groupsGoneWords, NAME_IT, NAME_TOO_LONG, tidyName, TOO_MANY_FILES, TOO_MUCH_IN_ALL } from "./club-rules";
import type { FileType } from "./types";

export const FILES_PERMISSION = "Files.Club.ReadWrite" as const;

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
/** Who asks, from the session alone. */
export type FilesOp = { staffUserId: string; actor: Actor; ip: string | null };
const refuse = (error: string): { ok: false; errors: string[] } => ({ ok: false, errors: [error] });

/** Every column but the bytes, which are read only when a file is opened. */
const SHOWN = { id: clubFile.id, name: clubFile.name, type: clubFile.type, size: clubFile.size, audience: clubFile.audience, revision: clubFile.revision, addedAt: clubFile.addedAt, replacedAt: clubFile.replacedAt };
type Listed = { id: string; name: string; type: FileType; size: number; audience: Audience["audience"]; revision: number; addedAt: Date; replacedAt: Date | null };
/** A file as the staff page lists it: `forGroups` is null for everyone, else its groups by name, an inactive one among them. */
export type StaffClubFile = Omit<Listed, "audience"> & { forGroups: { name: string; active: boolean }[] | null };

const listed = (q: Tx | typeof db): Promise<Listed[]> => q.select(SHOWN).from(clubFile).orderBy(asc(clubFile.position), asc(clubFile.id));
const LOCK = sql`SELECT pg_advisory_xact_lock(hashtext('booster.club_files'))`;

/** Every club file, in the order families see them, with who each is for. */
export async function clubFilesForStaff(): Promise<StaffClubFile[]> {
  const files = await listed(db);
  const rows = await db.select({ fileId: clubFileGroup.fileId, name: clubGroup.name, active: clubGroup.active }).from(clubFileGroup)
    .innerJoin(clubGroup, eq(clubGroup.id, clubFileGroup.groupId)).orderBy(asc(sql`lower(${clubGroup.name})`), asc(clubGroup.id));
  return files.map(({ audience, ...f }) => ({ ...f, forGroups: audience === "everyone" ? null : rows.filter((r) => r.fileId === f.id).map(({ name, active }) => ({ name, active })) }));
}

/** One file's bytes, for the staff route; null for an id that isn't a file's. */
export async function staffClubFile(id: string): Promise<{ type: FileType; bytes: Buffer } | null> {
  if (!isUuid(id)) return null;
  const [f] = await db.select({ type: clubFile.type, bytes: clubFile.bytes }).from(clubFile).where(eq(clubFile.id, id));
  return f ?? null;
}

/** A typed name as it is kept, or why not. */
function checkName(raw: string): { ok: true; name: string } | { ok: false; errors: string[] } {
  const name = tidyName(raw);
  if (!name) return refuse(NAME_IT);
  return [...name].length > CLUB_FILE_NAME_MAX ? refuse(NAME_TOO_LONG) : { ok: true, name };
}

/** What an audit row says of a file. */
const said = (f: { name: string; type: FileType; size: number }) => ({ name: f.name, type: f.type, size: f.size });

/**
 * Adds a file at the top of the list, for every family or for the groups ticked, each one of the club's active groups,
 * read again in the transaction (groupsStand()): one gone or inactive refuses the add. Who it is for is never changed
 * after. `fileName` is the file's own name, used only to say what is wrong with it.
 */
export async function addClubFile(o: FilesOp & { name: string; fileName: string; bytes: Uint8Array; audience: string; groupIds: readonly string[] }): Promise<Done> {
  const name = checkName(o.name);
  if (!name.ok) return name;
  const whoFor = checkAudience(o.audience, o.groupIds.map((id) => id.toLowerCase()));
  if (!whoFor.ok) return refuse(whoFor.error);
  const { audience, groupIds } = whoFor.value;
  const checked = checkFile(o.fileName, o.bytes, CLUB_FILE_MAX_BYTES);
  if (!checked.ok) return refuse(checked.error);
  return db.transaction(async (tx) => {
    await tx.execute(LOCK);
    if (audience === "groups" && !(await groupsStand(tx, groupIds))) {
      const off = await tx.select({ name: clubGroup.name }).from(clubGroup).where(and(inArray(clubGroup.id, groupIds), eq(clubGroup.active, false))).orderBy(asc(clubGroup.name));
      return refuse(groupsGoneWords(off.map((g) => g.name)));
    }
    const files = await listed(tx);
    if (files.length >= CLUB_FILES_MAX) return refuse(TOO_MANY_FILES);
    const size = o.bytes.byteLength;
    if (files.reduce((sum, f) => sum + f.size, size) > CLUB_FILES_TOTAL_BYTES) return refuse(TOO_MUCH_IN_ALL);
    await tx.update(clubFile).set({ position: sql`${clubFile.position} + 1` });
    const [f] = await tx.insert(clubFile).values({ name: name.name, type: checked.type, size, bytes: Buffer.from(o.bytes), audience, position: 1, addedBy: o.staffUserId }).returning({ id: clubFile.id });
    if (groupIds.length) await tx.insert(clubFileGroup).values(groupIds.map((groupId) => ({ fileId: f!.id, groupId })));
    await writeAudit({ actor: o.actor, action: "files.add", permission: FILES_PERMISSION, targetType: "club_file", targetId: f!.id, after: { ...said({ name: name.name, type: checked.type, size }), audience, groupIds }, ip: o.ip }, tx);
    return { ok: true as const, message: `Added ${name.name}. ${audience === "everyone" ? "Every family" : "Families in the groups you chose"} can open it now.` };
  });
}

/** Puts a new copy in a file's place: its name, its place, its address and who it is for stay, and the old copy's bytes are gone. */
export async function replaceClubFile(o: FilesOp & { id: string; revision: number; fileName: string; bytes: Uint8Array }): Promise<Done> {
  const checked = checkFile(o.fileName, o.bytes, CLUB_FILE_MAX_BYTES);
  if (!checked.ok) return refuse(checked.error);
  return db.transaction(async (tx) => {
    await tx.execute(LOCK);
    const files = await listed(tx);
    const was = files.find((f) => f.id === o.id);
    if (!was) return refuse(FILE_GONE);
    if (was.revision !== o.revision) return refuse(FILE_CHANGED);
    const size = o.bytes.byteLength;
    if (files.reduce((sum, f) => sum + f.size, size - was.size) > CLUB_FILES_TOTAL_BYTES) return refuse(TOO_MUCH_IN_ALL);
    await tx.update(clubFile).set({ type: checked.type, size, bytes: Buffer.from(o.bytes), revision: was.revision + 1, replacedBy: o.staffUserId, replacedAt: new Date() }).where(eq(clubFile.id, was.id));
    await writeAudit({ actor: o.actor, action: "files.replace", permission: FILES_PERMISSION, targetType: "club_file", targetId: was.id, before: said(was), after: said({ name: was.name, type: checked.type, size }), ip: o.ip }, tx);
    return { ok: true as const, message: `Replaced ${was.name}. Families get the new copy from now on.` };
  });
}

/** Changes the name families see. */
export async function renameClubFile(o: FilesOp & { id: string; revision: number; name: string }): Promise<Done> {
  const name = checkName(o.name);
  if (!name.ok) return name;
  return db.transaction(async (tx) => {
    await tx.execute(LOCK);
    const was = (await listed(tx)).find((f) => f.id === o.id);
    if (!was) return refuse(FILE_GONE);
    if (was.revision !== o.revision) return refuse(FILE_CHANGED);
    if (was.name === name.name) return { ok: true as const, message: "Nothing to change: that's its name already." };
    await tx.update(clubFile).set({ name: name.name, revision: was.revision + 1 }).where(eq(clubFile.id, was.id));
    await writeAudit({ actor: o.actor, action: "files.rename", permission: FILES_PERMISSION, targetType: "club_file", targetId: was.id, before: said(was), after: said({ ...was, name: name.name }), ip: o.ip }, tx);
    return { ok: true as const, message: `Saved. Families see it as ${name.name}.` };
  });
}

/** Moves a file one place up or down the list. */
export async function moveClubFile(o: FilesOp & { id: string; way: "up" | "down" }): Promise<Done> {
  return db.transaction(async (tx) => {
    await tx.execute(LOCK);
    const files = await listed(tx);
    const at = files.findIndex((f) => f.id === o.id);
    if (at < 0) return refuse(FILE_GONE);
    const to = o.way === "up" ? at - 1 : at + 1;
    if (to < 0 || to >= files.length) return refuse("That file can't move that way. Reload the page and try again.");
    const file = files[at]!;
    const order = files.map((f) => f.id);
    [order[at], order[to]] = [order[to]!, order[at]!];
    for (let i = 0; i < order.length; i++) await tx.update(clubFile).set({ position: i + 1 }).where(eq(clubFile.id, order[i]!));
    await writeAudit({ actor: o.actor, action: "files.move", permission: FILES_PERMISSION, targetType: "club_file", targetId: file.id, after: { ...said(file), way: o.way }, ip: o.ip }, tx);
    return { ok: true as const, message: `Moved ${file.name} ${o.way}: ${to + 1} of ${files.length} now.` };
  });
}

/** Deletes a file for good, and with it the rows of its groups (on delete cascade), which the audit row keeps. */
export async function removeClubFile(o: FilesOp & { id: string }): Promise<Done> {
  return db.transaction(async (tx) => {
    await tx.execute(LOCK);
    const groups = await tx.select({ groupId: clubFileGroup.groupId }).from(clubFileGroup).where(eq(clubFileGroup.fileId, o.id)).orderBy(asc(clubFileGroup.groupId));
    const [was] = await tx.delete(clubFile).where(eq(clubFile.id, o.id)).returning({ name: clubFile.name, type: clubFile.type, size: clubFile.size, audience: clubFile.audience });
    if (!was) return refuse(FILE_GONE);
    await writeAudit({ actor: o.actor, action: "files.remove", permission: FILES_PERMISSION, targetType: "club_file", targetId: o.id, before: { ...said(was), audience: was.audience, groupIds: groups.map((g) => g.groupId) }, ip: o.ip }, tx);
    return { ok: true as const, message: `Removed ${was.name}. Families can't open it any more.` };
  });
}
