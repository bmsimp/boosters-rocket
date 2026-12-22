// How a student's health details are kept: one sealed value, bound to the student and the family, so a row moved to
// another student or family can't be opened. "Nothing to tell" is sealed with the rest.
import "server-only";
import { secretBox, SecretBoxError, type SealedSecret } from "@/lib/crypto/secret-box";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import { checkHealth, type HealthDetails } from "./rules";

const aad = (studentId: AppStudentId, familyId: AppFamilyId) => `student_health:${String(studentId)}:${String(familyId)}`;

export const sealHealth = (d: HealthDetails, studentId: AppStudentId, familyId: AppFamilyId): SealedSecret =>
  secretBox().seal(JSON.stringify(d), aad(studentId, familyId));

/** The details, or null when they can't be opened (the key they were sealed under is gone, or the row isn't this student's). */
export function openHealth(sealed: SealedSecret, studentId: AppStudentId, familyId: AppFamilyId): HealthDetails | null {
  try {
    const r = checkHealth(JSON.parse(secretBox().open(sealed, aad(studentId, familyId))));
    return r.ok ? r.details : null;
  } catch (e) {
    if (e instanceof SecretBoxError || e instanceof SyntaxError) return null;
    throw e;
  }
}

/** The same value sealed again under the server's current key, or null when it can't be opened. */
export function resealHealth(sealed: SealedSecret, studentId: AppStudentId, familyId: AppFamilyId): SealedSecret | null {
  const box = secretBox(), bound = aad(studentId, familyId);
  try {
    return box.seal(box.open(sealed, bound), bound);
  } catch (e) {
    if (e instanceof SecretBoxError) return null;
    throw e;
  }
}
