import { describe, it, expect, beforeEach } from "vitest";
import { asc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { formWithdrawal, requirementProgress, signatureConsent, signatureRequest, student, volunteerSignup } from "@/lib/db/schema";
import { changeByHand, makeActiveByHand } from "@/lib/families/by-hand";
import { loadMySeason } from "@/lib/seasons/my-season";
import { freeInactivePlaces } from "@/lib/volunteer/inactive";
import { loadMyVolunteering, signUpForShift } from "@/lib/volunteer/my-volunteer";
import { accountingOff, resetDb, seedStaff } from "../helpers/db";
import { seedConsent, seedFormRequirement, seedRequest, formSetting } from "../helpers/forms";
import { FAMILY_A, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedSeason } from "../helpers/season";
import { seedEvent, seedSignup, studentRecord } from "../helpers/volunteer";

// What a student who comes back finds (issue #254): their unfinished form with its document and consent, and their
// ticks, are kept as they were and count again once they are active. Their places on shifts still to come are freed by
// the worker while they are away, and don't come back (issue #332, the owner's decision of 2026-12-22): they sign up again.
let a: SeededParent;
let op: Parameters<typeof makeActiveByHand>[1];
beforeEach(async () => {
  await resetDb();
  a = await seedSignedInParent(FAMILY_A);
  const staff = await seedStaff({ email: "registrar@club.org", admin: true });
  op = { actor: { door: "staff", id: staff.id, label: staff.email }, ip: null, permission: "Roster.Family.ReadWrite" };
});

const kept = async () => ({
  requests: await db.select().from(signatureRequest).orderBy(asc(signatureRequest.id)), consents: await db.select().from(signatureConsent),
  withdrawals: await db.select().from(formWithdrawal), ticks: await db.select().from(requirementProgress).orderBy(asc(requirementProgress.id)),
});

describe("a returning student's forms, season and volunteer places", () => {
  it("forms and season are kept and carry on, and a freed place stays freed until they sign up again, for a student alone and with their family", async () => {
    const [first, second] = a.spec.students;
    const parentId = a.identity.parentId, familyId = a.identity.familyId!;
    const season = await seedSeason({ name: "Autumn", steps: [{ name: "Join", requirements: [{ title: "Uniform fitted", appliesTo: "student", ticked: [first!.qboId] }] }] });
    const form = formSetting({ id: "envelope_seedtemplate" });
    const requirementId = await seedFormRequirement({ stepId: season.stepIds.Join!, title: "Medical form", appliesTo: "student", form });
    const requestId = await seedRequest({ requirementId, familyQboId: a.spec.family.qboId, subjectQboId: first!.qboId, state: "waiting", form });
    await seedConsent(requestId, { parentId, name: a.spec.parent.name, email: a.spec.parent.email });
    const { shifts } = await seedEvent({ shifts: [{ places: 1 }] });
    await seedSignup({ shiftId: shifts[0]!.id, familyQboId: a.spec.family.qboId, signedUpBy: parentId, student: first! });
    const firstId = await studentRecord(first!.qboId), secondId = await studentRecord(second!.qboId);
    await accountingOff();
    const me = { familyId, parentId };
    const rows = await kept(), seasonBefore = await loadMySeason(me), placesBefore = await loadMyVolunteering(me);
    expect(JSON.stringify(seasonBefore)).toContain("Medical form");
    expect(placesBefore.signups).toHaveLength(1);

    expect(await changeByHand({ op: "deactivate_student", studentId: String(firstId) }, op)).toMatchObject({ ok: true });
    expect(await kept()).toEqual(rows);
    expect(await loadMySeason(me)).not.toEqual(seasonBefore); // nothing is asked of them while they are away
    expect(await freeInactivePlaces()).toMatchObject({ freed: 1 });
    expect((await loadMyVolunteering(me)).events[0]!.shifts[0]).toMatchObject({ filled: 0, state: "open" });
    expect(await makeActiveByHand({ studentId: String(firstId) }, op)).toMatchObject({ ok: true });
    expect(await kept()).toEqual(rows);
    expect(await loadMySeason(me)).toEqual(seasonBefore);
    expect((await loadMyVolunteering(me)).signups).toEqual([]);
    expect(await signUpForShift({ ...a.identity, ip: null }, shifts[0]!.id, String(firstId))).toMatchObject({ ok: true });
    expect((await loadMyVolunteering(me)).signups).toHaveLength(1);

    expect(await changeByHand({ op: "deactivate_family", familyId: String(familyId) }, op)).toMatchObject({ ok: true });
    expect(await freeInactivePlaces()).toMatchObject({ freed: 1 });
    expect(await makeActiveByHand({ familyId: String(familyId), studentIds: [String(firstId), String(secondId)], name: null }, op)).toMatchObject({ ok: true });
    expect((await db.select().from(student).where(eq(student.familyId, familyId))).every((s) => s.active)).toBe(true);
    expect(await kept()).toEqual(rows);
    expect(await loadMySeason(me)).toEqual(seasonBefore);
    expect((await loadMyVolunteering(me)).signups).toEqual([]);
    expect(await db.select().from(volunteerSignup).where(isNull(volunteerSignup.cancelledAt))).toEqual([]);
  });
});
