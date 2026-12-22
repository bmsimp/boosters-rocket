// The worker's part of students' health details, at every wake: on the club's date everything is deleted, the switch
// goes off and the Admins are told; a row whose student isn't active in its family any more is deleted (a restored
// backup can bring one back); and a row sealed under the server key before the current one is sealed again.
import "server-only";
import { and, eq, exists, ne, not, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { family, student, studentHealth } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { secretBox } from "@/lib/crypto/secret-box";
import { clubToday } from "@/lib/settings/club";
import { tellAdminsOfDeletion } from "./admin-mail";
import { deleteAllHealth, deleteHealthOf } from "./delete";
import { resealHealth } from "./seal";
import { putHealthSetting } from "./setting";
import { HEALTH_OFF, HEALTH_SETTING, storedHealth, type StoredHealth } from "./state";

export const HEALTH_JOB = "student_health.daily";
/** What it last did, for the Health page. */
export const HEALTH_MARK = "worker.mark.student_health";
const WORKER: Actor = { door: "system", id: null, label: "worker" };

export type HealthJobRun = { deleted: number; resealed: number; unreadable: number };

export async function runHealthJob(now: Date = new Date()): Promise<HealthJobRun> {
  const out: HealthJobRun = { deleted: 0, resealed: 0, unreadable: 0 };
  const today = await clubToday(now);
  const first = await storedHealth();
  if (!first.on || first.deletesOn! <= today) {
    out.deleted += await db.transaction(async (tx) => {
      const s = await storedHealth(tx, "update");
      if (s.on && s.deletesOn! > today) return 0; // turned on, or a later date picked, since
      const n = await deleteAllHealth(tx, { reason: s.on ? "date" : "turned_off", actor: WORKER });
      if (s.on) {
        const after: StoredHealth = { ...HEALTH_OFF, tell: s.deletesOn! };
        await putHealthSetting(tx, after);
        await writeAudit({ actor: WORKER, action: "settings.health.change", targetType: "setting", targetId: HEALTH_SETTING, before: s, after }, tx);
      }
      return n;
    });
  }
  // Told once: the note is taken first, so a mail that fails (audited by the sender) isn't sent again at every wake.
  const tell = await db.transaction(async (tx) => {
    const s = await storedHealth(tx, "update");
    if (!s.tell) return null;
    const { tell: on, ...rest } = s;
    await putHealthSetting(tx, rest);
    return on;
  });
  if (tell) await tellAdminsOfDeletion(tell);

  const stands = db.select({ one: sql`1` }).from(student).innerJoin(family, and(eq(family.id, student.familyId), eq(family.active, true)))
    .where(and(eq(student.id, studentHealth.studentId), eq(student.familyId, studentHealth.familyId), eq(student.active, true)));
  out.deleted += await db.transaction(async (tx) => {
    const stray = await tx.select({ id: studentHealth.studentId }).from(studentHealth).where(not(exists(stands)));
    return deleteHealthOf(tx, stray.map((r) => r.id), { reason: "no_longer_in_family", actor: WORKER });
  });

  const old = await db.select().from(studentHealth).where(ne(studentHealth.detailsKeyId, secretBox().currentKeyId));
  for (const r of old) {
    const again = resealHealth({ ciphertext: r.detailsCiphertext, keyId: r.detailsKeyId }, r.studentId, r.familyId);
    if (!again) { out.unreadable++; continue; }
    // Only the value as it was read: a guardian's save meanwhile stands.
    const [done] = await db.update(studentHealth).set({ detailsCiphertext: again.ciphertext, detailsKeyId: again.keyId })
      .where(and(eq(studentHealth.studentId, r.studentId), eq(studentHealth.detailsCiphertext, r.detailsCiphertext))).returning({ id: studentHealth.studentId });
    if (done) out.resealed++;
  }
  return out;
}
