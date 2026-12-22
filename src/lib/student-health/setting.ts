// Staff only: the club's switch for students' health details, its delete date and its readers, each changed by an Admin
// (Settings.StudentHealth.ReadWrite). It turns on only with all three: a lawyer has answered, a date, a reader.
import "server-only";
import { eq } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { healthReader, setting } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { clubToday } from "@/lib/settings/club";
import { tellAdminsOfDeletion, tellAdminsOfReaders } from "./admin-mail";
import { deleteAllHealth } from "./delete";
import { isRealDay, NOT_FROM_PAGE } from "./rules";
import { readerChoices } from "./readers";
import { HEALTH_OFF, HEALTH_SETTING, storedHealth, type StoredHealth } from "./state";

export const HEALTH_PERMISSION = "Settings.StudentHealth.ReadWrite" as const;
export type HealthOp = { staffUserId: string; name: string; actor: Actor; ip: string | null };
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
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

/** Makes the readers exactly these active staff, each change audited. Answers who was added, or what is wrong. None at all is allowed: after a leak the only reader may have to go. */
async function setReaders(tx: Tx, raw: unknown, op: HealthOp): Promise<{ added: { id: string; name: string }[]; changed: boolean } | { error: string }> {
  if (!Array.isArray(raw) || raw.length > 1000 || raw.some((x) => typeof x !== "string")) return { error: NOT_FROM_PAGE };
  const ids = new Set(raw as string[]);
  const people = await readerChoices(tx);
  if ([...ids].some((id) => !people.some((p) => p.id === id))) return { error: "Someone you ticked isn't active staff any more. Reload the page and tick them again." };
  const added = people.filter((p) => ids.has(p.id) && !p.reader), removed = people.filter((p) => !ids.has(p.id) && p.reader);
  for (const p of added) {
    await tx.insert(healthReader).values({ staffUserId: p.id, addedBy: op.staffUserId });
    await writeAudit({ actor: op.actor, action: "health.reader.add", permission: HEALTH_PERMISSION, targetType: "staff_user", targetId: p.id, ip: op.ip }, tx);
  }
  for (const p of removed) {
    await tx.delete(healthReader).where(eq(healthReader.staffUserId, p.id));
    await writeAudit({ actor: op.actor, action: "health.reader.remove", permission: HEALTH_PERMISSION, targetType: "staff_user", targetId: p.id, ip: op.ip }, tx);
  }
  return { added: added.map(({ id, name }) => ({ id, name })), changed: added.length + removed.length > 0 };
}

const auditChange = (tx: Tx, op: HealthOp, before: StoredHealth, after: StoredHealth) =>
  writeAudit({ actor: op.actor, action: "settings.health.change", permission: HEALTH_PERMISSION, targetType: "setting", targetId: HEALTH_SETTING, before, after, ip: op.ip }, tx);

const isOn = (s: StoredHealth, today: string) => s.on && s.deletesOn! > today;

/** Thrown to undo a transaction whose later part was refused. */
class Refused extends Error {}
async function whole<T>(work: (tx: Tx) => Promise<T>): Promise<T | { refused: string }> {
  try { return await db.transaction(work); } catch (e) { if (e instanceof Refused) return { refused: e.message }; throw e; }
}

export async function turnOnHealth(raw: { lawyer: unknown; deletesOn: unknown; readers: unknown }, op: HealthOp): Promise<Done> {
  const today = await clubToday();
  const r = await whole(async (tx) => {
    const before = await held(tx);
    if (isOn(before, today)) throw new Refused("Student health details are on already. Reload the page.");
    if (raw.lawyer !== true) throw new Refused("Tick that a lawyer has answered the club's questions first.");
    const wrong = dayError(raw.deletesOn, today);
    if (wrong) throw new Refused(wrong);
    if (Array.isArray(raw.readers) && raw.readers.length === 0) throw new Refused("Tick at least one person who can read them.");
    const readers = await setReaders(tx, raw.readers, op);
    if ("error" in readers) throw new Refused(readers.error);
    // Nothing kept from before its date is ever shown again, even when the worker hasn't deleted it yet.
    await deleteAllHealth(tx, { reason: "date", actor: op.actor, permission: HEALTH_PERMISSION, ip: op.ip });
    const after: StoredHealth = { on: true, deletesOn: raw.deletesOn as string, lawyer: { by: op.staffUserId, name: op.name, on: today } };
    // The club's date passed while the worker was stopped, or it hasn't told the Admins yet: they are told now.
    const passed = before.on ? before.deletesOn : before.tell ?? null;
    await putHealthSetting(tx, after);
    await auditChange(tx, op, before, after);
    return { ...readers, passed };
  });
  if ("refused" in r) return refuse(r.refused);
  if (r.passed) await tellAdminsOfDeletion(r.passed, true);
  await tellAdminsOfReaders(r.added, op);
  return { ok: true, message: "Student health details are on. Families can add them now." };
}

export async function changeHealthReaders(raw: unknown, op: HealthOp): Promise<Done> {
  const today = await clubToday();
  const r = await whole(async (tx) => {
    if (!isOn(await held(tx), today)) throw new Refused(NOT_FROM_PAGE);
    const readers = await setReaders(tx, raw, op);
    if ("error" in readers) throw new Refused(readers.error);
    return readers;
  });
  if ("refused" in r) return refuse(r.refused);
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
