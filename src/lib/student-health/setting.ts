// Staff only: the club's switch for students' health details, its delete date and its readers, each changed by an Admin
// (Settings.StudentHealth.ReadWrite). It turns on only with all three: a lawyer has answered, a date, a reader.
import "server-only";
import { asc, eq, inArray } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { healthReader, setting, staffUser } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { isUuid } from "@/lib/seasons/ids";
import { clubToday } from "@/lib/settings/club";
import { tellAdminsOfDeletion, tellAdminsOfReaders } from "./admin-mail";
import { deleteAllHealth } from "./delete";
import { isRealDay, NOT_FROM_PAGE } from "./rules";
import { dropHealthReader } from "./readers";
import { HEALTH_OFF, HEALTH_SETTING, storedHealth, type StoredHealth } from "./state";

export const HEALTH_PERMISSION = "Settings.StudentHealth.ReadWrite" as const;
export type HealthOp = { staffUserId: string; name: string; actor: Actor; ip: string | null };
/** `changed`: refused because the page is older than the list, so the page is drawn again. */
export type Done = { ok: true; message: string } | { ok: false; errors: string[]; changed?: true };
const READERS_CHANGED = "Who can read them changed since you opened this page, so nothing was saved. Check the ticks above, which show the list as it is now, then try again.";
const refuse = (...errors: string[]): Done => ({ ok: false, errors });

/** The last day that can be picked: the same day next year (February 28 for the 29th). */
export function lastDeleteDay(today: string): string {
  const next = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;
  return next.endsWith("-02-29") ? next.replace("-02-29", "-02-28") : next;
}

function dayError(day: unknown, today: string): string | null {
  if (!isRealDay(day)) return "Pick the day all health details are deleted.";
  return day > today && day <= lastDeleteDay(today) ? null : "Pick a day after today, within the next 12 months.";
}

export async function putHealthSetting(tx: Tx, value: StoredHealth): Promise<void> {
  await tx.insert(setting).values({ key: HEALTH_SETTING, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
}

/** The setting, held for the transaction: its row is made first, so two Admins are taken in turn even the first time. */
async function held(tx: Tx): Promise<StoredHealth> {
  await tx.insert(setting).values({ key: HEALTH_SETTING, value: HEALTH_OFF }).onConflictDoNothing();
  return storedHealth(tx, "update");
}

const readerIds = async (tx: Tx) => (await tx.select({ id: healthReader.staffUserId }).from(healthReader)).map((r) => r.id);
const isIdList = (x: unknown): x is string[] => Array.isArray(x) && x.length <= 1000 && x.every(isUuid);

/**
 * Makes the readers exactly the ticked active staff, each change audited. Refused, with nothing written, when the list is
 * no longer the one the form was drawn with (`seen`): an older page would put back whoever was taken off since, or take
 * off whoever was added. None at all is allowed: after a leak the only reader may have to go.
 *
 * Called with the setting held, so two saves are taken in turn. Then everyone it could write about is held (`for share`,
 * in id order) before `health_reader` is touched. What turns a sign-in off holds the person's row before it calls
 * dropHealthReader() too, so each waits for the other at that row and never in a ring, and whoever goes second sees what
 * the first one did. The Admin who presses is held with them, as `added_by` points at their row.
 */
async function setReaders(tx: Tx, raw: { ticked: unknown; seen: unknown }, op: HealthOp): Promise<{ added: { id: string; name: string }[]; changed: boolean }> {
  if (!isIdList(raw.ticked) || !isIdList(raw.seen)) throw new Refused(NOT_FROM_PAGE);
  const ids = new Set(raw.ticked), seen = new Set(raw.seen);
  const rows = await tx.select({ id: staffUser.id, name: staffUser.name, email: staffUser.email, status: staffUser.status }).from(staffUser)
    .where(inArray(staffUser.id, [...new Set([...ids, ...(await readerIds(tx)), op.staffUserId])])).orderBy(asc(staffUser.id)).for("share");
  const listed = new Set(await readerIds(tx)); // read again: a turn-off this waited for has taken its person off
  const people = rows.filter((p) => p.status === "active").map((p) => ({ id: p.id, name: p.name || p.email, reader: listed.has(p.id) })).sort((x, y) => x.name.localeCompare(y.name));
  if (!people.some((p) => p.id === op.staffUserId)) throw new Refused(NOT_FROM_PAGE); // the Admin who pressed was turned off meanwhile
  const now = people.filter((p) => p.reader);
  if (now.length !== seen.size || now.some((p) => !seen.has(p.id))) throw new Refused(READERS_CHANGED, true);
  if ([...ids].some((id) => !people.some((p) => p.id === id))) throw new Refused("Someone you ticked isn't active staff any more. Reload the page and tick them again.");
  const added = people.filter((p) => ids.has(p.id) && !p.reader), removed = now.filter((p) => !ids.has(p.id));
  for (const p of added) {
    await tx.insert(healthReader).values({ staffUserId: p.id, addedBy: op.staffUserId });
    await writeAudit({ actor: op.actor, action: "health.reader.add", permission: HEALTH_PERMISSION, targetType: "staff_user", targetId: p.id, ip: op.ip }, tx);
  }
  for (const p of removed) {
    await tx.delete(healthReader).where(eq(healthReader.staffUserId, p.id));
    await writeAudit({ actor: op.actor, action: "health.reader.remove", permission: HEALTH_PERMISSION, targetType: "staff_user", targetId: p.id, ip: op.ip }, tx);
  }
  // Someone turned off who was left on the list before these locks were taken: never a reader again by being let back in.
  for (const p of rows) if (p.status !== "active") await dropHealthReader(tx, p.id, op);
  return { added: added.map(({ id, name }) => ({ id, name })), changed: added.length + removed.length > 0 };
}

const auditChange = (tx: Tx, op: HealthOp, before: StoredHealth, after: StoredHealth) =>
  writeAudit({ actor: op.actor, action: "settings.health.change", permission: HEALTH_PERMISSION, targetType: "setting", targetId: HEALTH_SETTING, before, after, ip: op.ip }, tx);

const isOn = (s: StoredHealth, today: string) => s.on && s.deletesOn! > today;

/** Thrown to undo a transaction whose later part was refused. */
class Refused extends Error { constructor(words: string, readonly changed = false) { super(words); } }
async function whole<T>(work: (tx: Tx) => Promise<T>): Promise<T | { refused: Done }> {
  try { return await db.transaction(work); } catch (e) { if (e instanceof Refused) return { refused: { ok: false, errors: [e.message], ...(e.changed ? { changed: true as const } : {}) } }; throw e; }
}

export async function turnOnHealth(raw: { lawyer: unknown; deletesOn: unknown; readers: unknown; seen: unknown }, op: HealthOp): Promise<Done> {
  const today = await clubToday();
  const r = await whole(async (tx) => {
    const before = await held(tx);
    if (isOn(before, today)) throw new Refused("Student health details are on already. Reload the page.");
    if (raw.lawyer !== true) throw new Refused("Tick that a lawyer has answered the club's questions first.");
    const wrong = dayError(raw.deletesOn, today);
    if (wrong) throw new Refused(wrong);
    if (Array.isArray(raw.readers) && raw.readers.length === 0) throw new Refused("Tick at least one person who can read them.");
    const readers = await setReaders(tx, { ticked: raw.readers, seen: raw.seen }, op);
    // Nothing kept from before its date is ever shown again, even when the worker hasn't deleted it yet.
    await deleteAllHealth(tx, { reason: "date", actor: op.actor, permission: HEALTH_PERMISSION, ip: op.ip });
    const after: StoredHealth = { on: true, deletesOn: raw.deletesOn as string, lawyer: { by: op.staffUserId, name: op.name, on: today } };
    // The club's date passed while the worker was stopped, or it hasn't told the Admins yet: they are told now.
    const passed = before.on ? before.deletesOn : before.tell ?? null;
    await putHealthSetting(tx, after);
    await auditChange(tx, op, before, after);
    return { ...readers, passed };
  });
  if ("refused" in r) return r.refused;
  if (r.passed) await tellAdminsOfDeletion(r.passed, true);
  await tellAdminsOfReaders(r.added, op);
  return { ok: true, message: "Student health details are on. Families can add them now." };
}

export async function changeHealthReaders(raw: { ticked: unknown; seen: unknown }, op: HealthOp): Promise<Done> {
  const today = await clubToday();
  const r = await whole(async (tx) => {
    if (!isOn(await held(tx), today)) throw new Refused(NOT_FROM_PAGE);
    return setReaders(tx, raw, op);
  });
  if ("refused" in r) return r.refused;
  await tellAdminsOfReaders(r.added, op);
  return { ok: true, message: r.changed ? "Saved." : "Nothing changed." };
}

export async function changeHealthDate(raw: unknown, op: HealthOp): Promise<Done> {
  const today = await clubToday();
  const wrong = dayError(raw, today);
  if (wrong) return refuse(wrong);
  return db.transaction(async (tx) => {
    const before = await held(tx);
    if (!isOn(before, today)) return refuse(NOT_FROM_PAGE);
    const after: StoredHealth = { ...before, deletesOn: raw as string };
    if (after.deletesOn !== before.deletesOn) { await putHealthSetting(tx, after); await auditChange(tx, op, before, after); }
    return { ok: true as const, message: "Saved." };
  });
}

/** Off, and every student's details deleted, in one transaction. The readers stay on the list: a printed sheet is still theirs to mark destroyed. */
export async function turnOffHealth(op: HealthOp): Promise<Done> {
  return db.transaction(async (tx) => {
    const before = await held(tx);
    await deleteAllHealth(tx, { reason: "turned_off", actor: op.actor, permission: HEALTH_PERMISSION, ip: op.ip });
    if (before.on) { await putHealthSetting(tx, HEALTH_OFF); await auditChange(tx, op, before, HEALTH_OFF); }
    return { ok: true as const, message: "Student health details are off, and every student's are deleted." };
  });
}
