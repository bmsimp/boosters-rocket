import { randomUUID } from "node:crypto";
import { db } from "@/lib/db/client";
import { healthReader, setting, studentHealth } from "@/lib/db/schema";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import { clubToday } from "@/lib/settings/club";
import { sealHealth } from "@/lib/student-health/seal";
import { HEALTH_SETTING } from "@/lib/student-health/state";
import type { HealthDetails } from "@/lib/student-health/rules";
import { daysAfter } from "@/lib/volunteer/clock";

/** Students' health details switched on as an Admin would leave them, with these staff as readers. Answers the delete date. */
export async function healthSwitchedOn(o: { readers?: { id: string }[]; deletesOn?: string } = {}): Promise<string> {
  const today = await clubToday(), deletesOn = o.deletesOn ?? daysAfter(today, 200);
  const value = { on: true, deletesOn, lawyer: { by: "00000000-0000-4000-8000-000000000001", name: "Ada Admin", on: today } };
  await db.insert(setting).values({ key: HEALTH_SETTING, value }).onConflictDoUpdate({ target: setting.key, set: { value } });
  if (o.readers?.length) await db.insert(healthReader).values(o.readers.map((r) => ({ staffUserId: r.id, addedBy: r.id }))).onConflictDoNothing();
  return deletesOn;
}

/** Details whose every string is found nowhere else: `word` is the family's or student's own. */
export const detailsOf = (word: string): HealthDetails => ({
  nothing: false, allergies: `${word}-cashews: give the pen in the red pouch`, medicines: `${word}-inhaler before running`, other: `${word}-faints at needles`,
  contacts: [{ name: `${word} Contactperson`, relation: `${word}'s neighbor`, phone: "512-555-0147" }],
});
/** The strings of detailsOf() that a page, a mail, an audit row or a log would give them away by. */
export const healthWords = (word: string) => [`${word}-cashews`, "the red pouch", `${word}-inhaler`, `${word}-faints`, `${word} Contactperson`, `${word}&#x27;s neighbor`, `${word}'s neighbor`, "512-555-0147"];

export async function seedHealth(who: { familyId: AppFamilyId; studentId: AppStudentId; parentId: string; checkedAt?: Date }, details: HealthDetails): Promise<void> {
  const sealed = sealHealth(details, who.studentId, who.familyId);
  await db.insert(studentHealth).values({ studentId: who.studentId, familyId: who.familyId, detailsCiphertext: sealed.ciphertext, detailsKeyId: sealed.keyId,
    checkedAt: who.checkedAt ?? new Date(), checkedBy: who.parentId, version: randomUUID() });
}
