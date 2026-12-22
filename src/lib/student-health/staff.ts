// Staff only: what a reader sees. The list says who has added details and when, never what they hold. One student's are
// opened only after an audit row for it is written.
import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { family, student, studentHealth } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { asAppStudentId } from "@/lib/families/ids";
import { recordNameWords } from "@/lib/families/words";
import { isUuid } from "@/lib/seasons/ids";
import { calendarDayIn, getClubSettings } from "@/lib/settings/club";
import type { HealthDetails } from "./rules";
import { canOpen, openHealth } from "./seal";

export type ReaderOp = { actor: Actor; ip: string | null };

/** `state`: "unreadable" when what a guardian added can't be opened, which is never shown as nothing. */
export type ReadHealth = { id: string; name: string } & (
  { state: "none" } | { state: "unreadable"; checkedOn: string } | { state: "added"; checkedOn: string; details: HealthDetails });

/** A student's row beside their details, only while the details are of the family they are active in now. */
const active = and(eq(student.active, true), eq(family.active, true));
const theirs = and(eq(studentHealth.studentId, student.id), eq(studentHealth.familyId, student.familyId));

/** `unreadable`: added, under a key the server no longer has. */
export type RosterRow = { id: string; name: string; checkedOn: string | null; unreadable: boolean };
export async function healthRoster(): Promise<RosterRow[]> {
  const [rows, club] = await Promise.all([db.select({ id: student.id, name: student.name, at: studentHealth.checkedAt, keyId: studentHealth.detailsKeyId }).from(student)
    .innerJoin(family, eq(family.id, student.familyId)).leftJoin(studentHealth, theirs).where(active).orderBy(asc(student.name), asc(student.id)), getClubSettings()]);
  return rows.map((r) => ({ id: String(r.id), name: recordNameWords(r.name, "student"), checkedOn: r.at && calendarDayIn(club.timeZone, r.at), unreadable: r.keyId !== null && !canOpen(r.keyId) }));
}

/**
 * These students' details, by name. The audit rows, one naming each student, are written and committed first; a
 * student who isn't active any more is left out.
 */
export async function readHealthOf(ids: readonly string[], op: ReaderOp, sheetId?: string): Promise<ReadHealth[]> {
  const asked = [...new Set(ids.filter(isUuid))].map(asAppStudentId);
  if (asked.length === 0) return [];
  const people = await db.select({ id: student.id }).from(student).innerJoin(family, eq(family.id, student.familyId)).where(and(inArray(student.id, asked), active));
  if (people.length === 0) return [];
  await db.transaction(async (tx) => {
    for (const p of people) {
      await writeAudit({ actor: op.actor, action: "health.read", targetType: "student", targetId: String(p.id), ...(sheetId ? { after: { sheet: sheetId } } : {}), ip: op.ip }, tx);
    }
  });
  const [rows, club] = await Promise.all([db.select({ id: student.id, name: student.name, familyId: studentHealth.familyId, at: studentHealth.checkedAt,
    ciphertext: studentHealth.detailsCiphertext, keyId: studentHealth.detailsKeyId }).from(student).innerJoin(family, eq(family.id, student.familyId)).leftJoin(studentHealth, theirs)
    .where(and(inArray(student.id, people.map((p) => p.id)), active)).orderBy(asc(student.name), asc(student.id)), getClubSettings()]);
  return rows.map((r): ReadHealth => {
    const who = { id: String(r.id), name: recordNameWords(r.name, "student") };
    if (!r.familyId || !r.at || !r.ciphertext || !r.keyId) return { ...who, state: "none" };
    const details = openHealth({ ciphertext: r.ciphertext, keyId: r.keyId }, r.id, r.familyId), checkedOn = calendarDayIn(club.timeZone, r.at);
    return details ? { ...who, state: "added", checkedOn, details } : { ...who, state: "unreadable", checkedOn };
  });
}
