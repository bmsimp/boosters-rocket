import { describe, it, expect, vi, beforeEach } from "vitest";

// The portal's box while SETTINGS_ENCRYPTION_KEY is being replaced: a new current key, and the tests' own key kept as the
// previous one. Its own file, so no other test meets this box.
const NEXT_KEY = vi.hoisted(() => Buffer.alloc(32, 9).toString("base64"));
vi.mock("@/lib/crypto/secret-box", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/crypto/secret-box")>();
  const { env } = await import("@/env");
  const box = actual.createSecretBox({ current: NEXT_KEY, previous: env.SETTINGS_ENCRYPTION_KEY });
  return { ...actual, secretBox: () => box };
});

import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { studentHealth } from "@/lib/db/schema";
import { createSecretBox } from "@/lib/crypto/secret-box";
import { env } from "@/env";
import { runHealthJob } from "@/lib/student-health/job";
import { resetDb } from "../helpers/db";
import { recordOfCustomer } from "../helpers/app-records";
import { FAMILY_A, seedSignedInParent } from "../helpers/parent";
import { detailsOf, healthSwitchedOn, seedHealth } from "../helpers/student-health";

/** A change of the server's key (the health details spec, section 6): the worker seals every student's again under the new one. */
beforeEach(resetDb);

describe("after a change of the server's key", () => {
  it("seals again what the previous key opens, the date and version unchanged, and counts what no key opens", async () => {
    const a = await seedSignedInParent(FAMILY_A);
    await healthSwitchedOn();
    const [one, two] = await Promise.all(FAMILY_A.students.map((s) => recordOfCustomer(s.qboId, "student")));
    for (const studentId of [one!, two!]) await seedHealth({ familyId: a.identity.familyId, studentId, parentId: a.identity.parentId }, detailsOf("Quandelberry"));
    const aad = `student_health:${String(one)}:${String(a.identity.familyId)}`;
    const old = createSecretBox({ current: env.SETTINGS_ENCRYPTION_KEY }).seal(JSON.stringify(detailsOf("Oldkey")), aad);
    await db.update(studentHealth).set({ detailsCiphertext: old.ciphertext, detailsKeyId: old.keyId }).where(eq(studentHealth.studentId, one!));
    await db.update(studentHealth).set({ detailsKeyId: "00000000" }).where(eq(studentHealth.studentId, two!));
    const row = async () => (await db.select().from(studentHealth).where(eq(studentHealth.studentId, one!)))[0]!;
    const before = await row();
    expect(await runHealthJob()).toEqual({ deleted: 0, resealed: 1, unreadable: 1 });
    const after = await row();
    expect(after).toMatchObject({ version: before.version, checkedAt: before.checkedAt });
    // The new key alone opens it, so the old one can go.
    expect(JSON.parse(createSecretBox({ current: NEXT_KEY }).open({ ciphertext: after.detailsCiphertext, keyId: after.detailsKeyId }, aad))).toEqual(detailsOf("Oldkey"));
    expect(await runHealthJob()).toEqual({ deleted: 0, resealed: 0, unreadable: 1 });
  });
});
