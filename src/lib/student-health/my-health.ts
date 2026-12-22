// Privacy: a guardian's way to their own students' health details. The family is the session's and nothing else; a
// student's id from the page is looked up within it, active, every time (studentsStillIn(), and the locked read of a
// write). It reads only that family, so parent code may import it (PARENT_CODE_ELSEWHERE, tests/integration/page-guards.test.ts).
import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { family, student, studentHealth } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { asAppStudentId, type AppFamilyId, type AppStudentId } from "@/lib/families/ids";
import { sessionFamily, studentsStillIn } from "@/lib/families/session-family";
import { firstName } from "@/lib/parents/first-name";
import { isUuid } from "@/lib/seasons/ids";
import { calendarDayIn, getClubSettings } from "@/lib/settings/club";
import { deleteHealthOf } from "./delete";
import { checkHealth, NOT_FROM_PAGE, type HealthDetails } from "./rules";
import { canOpen, openHealth, sealHealth } from "./seal";
import { healthUntil } from "./state";

type Who = { familyId: AppFamilyId; parentId: string; email: string; ip: string | null };
const actorOf = (w: Who): Actor => ({ door: "parent", id: w.parentId, label: w.email });

/** What a page calls a student: their first name where it can be told. */
const called = (name: string | null) => (name?.trim() ? firstName(name) ?? name : "your student");

/**
 * Each active student of the family and the day a guardian last checked theirs: null when there is nothing the portal
 * can open, with `again` when something was added under a key that is gone. Null while the club has health details off.
 */
export type MyHealthRow = { studentId: string; name: string; call: string; checkedOn: string | null; again: boolean };
export async function myHealthRows(familyId: AppFamilyId): Promise<MyHealthRow[] | null> {
  if ((await healthUntil()) === null) return null;
  const [mine, rows, club] = await Promise.all([sessionFamily(familyId),
    db.select({ id: studentHealth.studentId, at: studentHealth.checkedAt, keyId: studentHealth.detailsKeyId }).from(studentHealth).where(eq(studentHealth.familyId, familyId)), getClubSettings()]);
  const added = new Map(rows.map((r) => [String(r.id), r]));
  return (mine?.students ?? []).map((s) => {
    const r = added.get(String(s.id)), opens = r !== undefined && canOpen(r.keyId);
    return { studentId: String(s.id), name: s.name, call: called(s.name), checkedOn: opens ? calendarDayIn(club.timeZone, r.at) : null, again: r !== undefined && !opens };
  });
}

/** What a guardian has saved: `details` null when it can't be opened, which the page says and asks for again. */
export type MySaved = { version: string; checkedOn: string; details: HealthDetails | null };
export type MyHealth = { studentId: string; call: string; deletesOn: string; saved: MySaved | null };

async function savedOf(familyId: AppFamilyId, studentId: AppStudentId, zone: string, tx?: Tx): Promise<MySaved | null> {
  const [r] = await (tx ?? db).select().from(studentHealth).where(and(eq(studentHealth.studentId, studentId), eq(studentHealth.familyId, familyId)));
  if (!r) return null;
  return { version: r.version, checkedOn: calendarDayIn(zone, r.checkedAt),
    details: openHealth({ ciphertext: r.detailsCiphertext, keyId: r.detailsKeyId }, studentId, familyId) };
}

/** One of the session family's students with what is saved; null for any other id, and while health details are off. */
export async function myStudentHealth(familyId: AppFamilyId, rawId: unknown): Promise<MyHealth | null> {
  if (!isUuid(rawId)) return null;
  const studentId = asAppStudentId(rawId), deletesOn = await healthUntil();
  if (deletesOn === null || !(await studentsStillIn(familyId, [studentId])).has(rawId.toLowerCase())) return null;
  const zone = (await getClubSettings()).timeZone;
  const [[s], saved] = await Promise.all([db.select({ name: student.name }).from(student).where(and(eq(student.id, studentId), eq(student.familyId, familyId))), savedOf(familyId, studentId, zone)]);
  return s ? { studentId: rawId.toLowerCase(), call: called(s.name), deletesOn, saved } : null;
}

/** `current`: what another guardian saved meanwhile (null: they deleted it), which the form shows beside the words it keeps. */
export type HealthAnswer = { ok: true; message: string; saved: MySaved | null } | { ok: false; errors: string[]; current?: MySaved | null };
const gone = (): HealthAnswer => ({ ok: false, errors: [NOT_FROM_PAGE] });

/** The club's zone and day, read before a write's transaction: inside one, each read would wait for a second connection. */
async function clock(): Promise<{ zone: string; today: string }> {
  const { timeZone: zone } = await getClubSettings();
  return { zone, today: calendarDayIn(zone) };
}

/**
 * The student, held for the transaction: active, in this active family, with health details on. The family is held
 * first and then the student, as every write that makes either inactive or moves one takes them, so a save and a delete
 * are taken in turn, and what is saved after is refused here.
 */
async function hold(tx: Tx, familyId: AppFamilyId, rawId: unknown, today: string): Promise<AppStudentId | null> {
  if (!isUuid(rawId) || (await healthUntil({ tx, today })) === null) return null;
  const [f] = await tx.select({ id: family.id }).from(family).where(and(eq(family.id, familyId), eq(family.active, true))).for("share");
  if (!f) return null;
  const [s] = await tx.select({ id: student.id }).from(student)
    .where(and(eq(student.id, asAppStudentId(rawId)), eq(student.familyId, familyId), eq(student.active, true))).for("update");
  return s?.id ?? null;
}

const sameVersion = (raw: unknown, saved: MySaved | null) => (saved === null ? raw === null : raw === saved.version);
const CHANGED = "Another guardian saved these first, so yours aren't saved. What you typed is still here. Read theirs below, then save again to replace them.";
const DELETED = "Another guardian deleted these first, so yours aren't saved. What you typed is still here. Save again to add them.";

/** Saves the whole of one student's details, read at `version` (null: none were there). The audit row names the student and nothing written. */
export async function saveMyHealth(who: Who, rawId: unknown, version: unknown, raw: unknown): Promise<HealthAnswer> {
  const checked = checkHealth(raw);
  if (!checked.ok) return checked;
  const { zone, today } = await clock();
  return db.transaction(async (tx) => {
    const studentId = await hold(tx, who.familyId, rawId, today);
    if (!studentId) return gone();
    const before = await savedOf(who.familyId, studentId, zone, tx);
    if (!sameVersion(version, before)) return { ok: false as const, errors: [before ? CHANGED : DELETED], current: before };
    const sealed = sealHealth(checked.details, studentId, who.familyId), now = new Date();
    const row = { familyId: who.familyId, detailsCiphertext: sealed.ciphertext, detailsKeyId: sealed.keyId, checkedAt: now, checkedBy: who.parentId, version: randomUUID(), updatedAt: now };
    await tx.insert(studentHealth).values({ studentId, ...row }).onConflictDoUpdate({ target: studentHealth.studentId, set: row });
    await writeAudit({ actor: actorOf(who), action: "health.save", targetType: "student", targetId: String(studentId), ip: who.ip }, tx);
    return { ok: true as const, message: "Saved. Thank you!", saved: await savedOf(who.familyId, studentId, zone, tx) };
  });
}

/** Moves the date alone: the guardian has read what is there, at this version, and it is still right. */
export async function confirmMyHealth(who: Who, rawId: unknown, version: unknown): Promise<HealthAnswer> {
  const { zone, today } = await clock();
  return db.transaction(async (tx) => {
    const studentId = await hold(tx, who.familyId, rawId, today);
    if (!studentId) return gone();
    const before = await savedOf(who.familyId, studentId, zone, tx);
    if (!before?.details) return gone();
    if (!sameVersion(version, before)) return { ok: false as const, errors: ["Another guardian changed these since you opened them. Read them again, then confirm."], current: before };
    const now = new Date();
    await tx.update(studentHealth).set({ checkedAt: now, checkedBy: who.parentId, updatedAt: now }).where(eq(studentHealth.studentId, studentId));
    await writeAudit({ actor: actorOf(who), action: "health.check", targetType: "student", targetId: String(studentId), ip: who.ip }, tx);
    return { ok: true as const, message: "Confirmed. Thank you!", saved: await savedOf(who.familyId, studentId, zone, tx) };
  });
}

export async function deleteMyHealth(who: Who, rawId: unknown): Promise<HealthAnswer> {
  const { today } = await clock();
  return db.transaction(async (tx) => {
    const studentId = await hold(tx, who.familyId, rawId, today);
    if (!studentId) return gone();
    await deleteHealthOf(tx, [studentId], { reason: "guardian", actor: actorOf(who), ip: who.ip });
    return { ok: true as const, message: "Deleted.", saved: null };
  });
}
