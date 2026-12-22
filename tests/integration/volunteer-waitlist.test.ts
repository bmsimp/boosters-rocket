import { describe, it, expect, beforeEach, vi } from "vitest";
import { asParent, renderPage, revalidatedPaths } from "../helpers/signed-in";

type Msg = { to: string; subject: string; text: string; html: string; attachments?: { filename: string; content: string }[] };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[], failing: false }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => {
  if (mail.failing) throw new Error("refused");
  mail.outbox.push(m);
} }));

import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, guardian, parent, requirement, setting, volunteerEvent, volunteerShift, volunteerShiftRequirement, volunteerSignup, volunteerWaitlist } from "@/lib/db/schema";
import type { ParentIdentity } from "@/lib/auth/resolve";
import type { ParentCtx } from "@/lib/guards";
import { getParentSettings, putParentSettings } from "@/lib/parents/settings";
import { patchMailStatus } from "@/lib/mail/settings";
import { setPartInUse } from "@/lib/settings/parts";
import { runDueJobs } from "@/lib/jobs/runner";
import { cancelMySignup, loadMyVolunteering, loadShiftForMe, NOT_OFFERED, signUpForShift } from "@/lib/volunteer/my-volunteer";
import { joinWaitlist, leaveWaitlist, loadMyWaits } from "@/lib/volunteer/my-waitlist";
import { volunteerForMovedStudent } from "@/lib/volunteer/moved-student";
import { cancelEvent, cancelShift, copyEvent, getEventSetup, updateEvent, updateShift } from "@/lib/volunteer/setup";
import { waitlistEndedMessage, waitlistOpenedMessage } from "@/lib/mail/messages";
import { ordinal } from "@/lib/volunteer/rules";
import { VOLUNTEER_SETTINGS_KEY } from "@/lib/volunteer/settings";
import { removeSignup } from "@/lib/volunteer/staff-credit";
import { runWaitlist, WAITLIST_JOB, WAITLIST_RETRY_MS } from "@/lib/volunteer/waitlist";
import { turnoverAt } from "@/lib/volunteer/waitlist-line";
import VolunteerPage from "@/app/(parent)/volunteer/page";
import ShiftPage from "@/app/(parent)/volunteer/shifts/[id]/page";
import { joinWaitlistAction, leaveWaitlistAction, signUpAction } from "@/app/(parent)/volunteer/actions";
import { resetDb, seedWorkingMail } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { recordOfCustomer } from "../helpers/app-records";
import { moveInCache } from "../helpers/roster-cache";
import { seedEvent, seedShift, seedSignup, seedWait } from "../helpers/volunteer";

/**
 * The waitlist for a full volunteer shift (docs/superpowers/specs/2026-12-21-volunteer-waitlist-design.md): joining and
 * leaving, the worker's step that gives a place that opened to the next in line before the turnover and tells everyone
 * waiting after it, and what each way a place opens, a staff change and a pause do to the line. The shift of most tests
 * is on Wednesday, March 10, 2027, 6:00 pm in UTC: with the 48-hour cut-off its turnover is Sunday, March 7, 6:00 pm.
 */
const ctxOf = (identity: ParentIdentity): ParentCtx => ({ ...identity, ip: "203.0.113.50" });
const textOf = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'");
const audits = async (action: string) => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action === action);
const at = (iso: string) => new Date(iso);
const DAY = "2027-03-10", BEFORE = at("2027-03-01T12:00:00Z"), AFTER = at("2027-03-08T12:00:00Z"), TURNOVER = at("2027-03-07T18:00:00Z");
const NO_SUCH = "5b0e7f0a-3c1d-4a52-9f0e-3a1b2c3d4e5f";
const [AURELIO, AZALEA] = FAMILY_A.students, [BARNABY, BEATRIX] = FAMILY_B.students;
const studentId = async (s: { qboId: string }) => String(await recordOfCustomer(s.qboId, "student"));
const STAFF = { actor: { door: "staff" as const, id: "00000000-0000-4000-8000-00000000c0de", label: "staff@club.example" }, ip: null, permission: "Volunteer.Event.ReadWrite" };
const FULL = { ok: false, errors: ["Sorry, that shift is full now."] };
const later = (from: Date, ms: number) => new Date(from.getTime() + ms);
/** One wake's waitlist step at a fixed time. */
const wake = (now: Date = new Date()) => runWaitlist(() => now);
const wait = async (id: string) => (await db.select().from(volunteerWaitlist).where(eq(volunteerWaitlist.id, id)))[0]!;
const holders = async (shiftId: string) => (await db.select().from(volunteerSignup).where(and(eq(volunteerSignup.shiftId, shiftId), isNull(volunteerSignup.cancelledAt))).orderBy(asc(volunteerSignup.createdAt))).map((s) => s.fillerName);
const waitsOn = async (shiftId: string) => db.select().from(volunteerWaitlist).where(eq(volunteerWaitlist.shiftId, shiftId)).orderBy(asc(volunteerWaitlist.createdAt));
const mailTo = (who: SeededParent) => mail.outbox.filter((m) => m.to === who.spec.parent.email);

vi.setConfig({ testTimeout: 30_000 });
beforeEach(async () => { await resetDb(); mail.outbox.length = 0; mail.failing = false; });

/** Both families, working mail, and a shift of one place that A's first student holds. The waits the fixture seeds are cleared. */
async function full(o: { places?: number; onDate?: string; inDays?: number } = {}) {
  const { a, b } = await seedTwoFamilies();
  await seedWorkingMail();
  await db.delete(volunteerWaitlist);
  const { event, shifts: [shift] } = await seedEvent({ name: "Fall Festival", location: "Main gym", ...(o.inDays ? { inDays: o.inDays } : { onDate: o.onDate ?? DAY }), shifts: [{ startsAt: "18:00", endsAt: "21:00", places: o.places ?? 1 }] });
  const held = await seedSignup({ shiftId: shift!.id, familyQboId: FAMILY_A.family.qboId, signedUpBy: a.identity.parentId, student: AURELIO! });
  const A = ctxOf(a.identity), B = ctxOf(b.identity);
  return { a, b, A, B, event, shift: shift!, held };
}
const free = (signupId: string) => db.update(volunteerSignup).set({ cancelledAt: new Date(), cancelledByDoor: "staff" }).where(eq(volunteerSignup.id, signupId));
const waitB = (s: Awaited<ReturnType<typeof full>>, student?: { qboId: string; name: string }) =>
  seedWait({ shiftId: s.shift.id, familyQboId: FAMILY_B.family.qboId, askedBy: s.b.identity.parentId, ...(student ? { student } : { guardianName: FAMILY_B.parent.name }) });
const waitA = (s: Awaited<ReturnType<typeof full>>, student?: { qboId: string; name: string }) =>
  seedWait({ shiftId: s.shift.id, familyQboId: FAMILY_A.family.qboId, askedBy: s.a.identity.parentId, ...(student ? { student } : { guardianName: FAMILY_A.parent.name }) });

describe("joining and leaving", () => {
  it("puts a guardian and then a student in line, says their place, and never signs anyone up", async () => {
    const s = await full();
    expect(await joinWaitlist(s.B, s.shift.id, "me", BEFORE)).toEqual({ ok: true, message: "You're on the waitlist, 1st in line. You don't have a place yet: we'll email you if you get one." });
    const joined = await joinWaitlist(s.A, s.shift.id, await studentId(AZALEA!), BEFORE);
    expect(joined).toEqual({ ok: true, message: `${AZALEA!.name} is on the waitlist, 2nd in line. ${AZALEA!.name} doesn't have a place yet: we'll email you if they get one.` });
    expect(await holders(s.shift.id)).toEqual([AURELIO!.name]);
    const joins = await audits("volunteer.waitlist.join");
    expect(joins).toHaveLength(2);
    expect(joins[0]!.targetId).toBe((await waitsOn(s.shift.id))[0]!.id);
    expect(mail.outbox).toEqual([]);
    // Twice, or while holding the place, is refused in words.
    expect(await joinWaitlist(s.B, s.shift.id, "me", BEFORE)).toEqual({ ok: false, errors: ["You're on the waitlist for this shift already."] });
    expect(await joinWaitlist(s.A, s.shift.id, await studentId(AURELIO!), BEFORE)).toEqual({ ok: false, errors: [`${AURELIO!.name} is signed up for this shift already.`] });
  });

  it("leaves out the place in line after the turnover, and closes at the start", async () => {
    const s = await full();
    expect(await joinWaitlist(s.B, s.shift.id, "me", AFTER)).toEqual({ ok: true, message: "You're on the waitlist. You don't have a place yet: we'll email you if you get one." });
    expect((await loadMyWaits(s.B, {}, AFTER))[0]!.words).toBe("You don't have a place yet. If one opens, we'll email you, and the first to sign up gets it.");
    expect(await joinWaitlist(s.A, s.shift.id, "me", at("2027-03-10T18:00:00Z"))).toMatchObject({ ok: false });
    const [w] = await waitsOn(s.shift.id);
    expect(await leaveWaitlist(s.B, w!.id, at("2027-03-10T18:00:00Z"))).toMatchObject({ ok: false });
  });

  it("refuses a shift with a free place, a cancelled one, and anything a page doesn't send", async () => {
    const s = await full({ places: 2 });
    expect(await joinWaitlist(s.B, s.shift.id, "me", BEFORE)).toEqual({ ok: false, errors: ["A place has opened on this shift, so there's no waitlist for it right now. You can sign up."] });
    for (const bad of [null, 7, {}, "nope"]) expect(await joinWaitlist(s.B, bad, "me", BEFORE)).toMatchObject({ ok: false });
    expect(await joinWaitlist(s.B, NO_SUCH, "me", BEFORE)).toMatchObject({ ok: false });
    await db.update(volunteerShift).set({ cancelledAt: new Date() }).where(eq(volunteerShift.id, s.shift.id));
    expect(await joinWaitlist(s.B, s.shift.id, "me", BEFORE)).toMatchObject({ ok: false });
    expect(await waitsOn(s.shift.id)).toEqual([]);
  });

  it("moves everyone behind up a place when someone leaves", async () => {
    const s = await full();
    const first = await waitB(s), second = await waitB(s, BARNABY), third = await waitA(s);
    expect((await loadMyWaits(s.A, {}, BEFORE)).map((w) => w.words)).toEqual(["You're 3rd in line. You don't have a place yet. We'll email you if you get one."]);
    expect(await leaveWaitlist(s.B, first.id, BEFORE)).toEqual({ ok: true, message: "You're off the waitlist." });
    expect((await loadMyWaits(s.A, {}, BEFORE))[0]!.words).toContain("You're 2nd in line.");
    expect(await leaveWaitlist(s.B, second.id, BEFORE)).toEqual({ ok: true, message: `${BARNABY!.name} is off the waitlist.` });
    expect((await loadMyWaits(s.A, {}, BEFORE))[0]).toMatchObject({ id: third.id, words: expect.stringContaining("You're 1st in line.") });
    expect((await audits("volunteer.waitlist.leave")).map((r) => r.targetId)).toEqual([first.id, second.id]);
    expect(await leaveWaitlist(s.B, first.id, BEFORE)).toMatchObject({ ok: false });
  });

  it("answers family A with B's wait, or B's student, as one that isn't there, and changes nothing", async () => {
    const s = await full();
    const theirs = await waitB(s);
    const unknown = await leaveWaitlist(s.A, NO_SUCH, BEFORE);
    expect(await leaveWaitlist(s.A, theirs.id, BEFORE)).toEqual(unknown);
    asParent(s.a.identity);
    expect(await leaveWaitlistAction(theirs.id)).toEqual(unknown);
    const student = await joinWaitlistAction(s.shift.id, await studentId(BARNABY!));
    expect(student).toEqual(await joinWaitlistAction(s.shift.id, NO_SUCH));
    expect((await wait(theirs.id)).endedAt).toBeNull();
    expect(await waitsOn(s.shift.id)).toHaveLength(1);
    // Of B's wait A learns nothing: not that anyone waits, only their own place once they join.
    expect(await loadMyWaits(s.A, {}, BEFORE)).toEqual([]);
    const shown = async () => [await loadShiftForMe(s.A, s.shift.id, BEFORE), await loadMyVolunteering(s.A, BEFORE)];
    const withTheirs = await shown();
    await db.delete(volunteerWaitlist);
    expect(await shown()).toEqual(withTheirs);
  });
});

describe("a page left open", () => {
  it("draws a refused sign-up again, so the full shift offers its waitlist", async () => {
    const s = await full({ inDays: 30 });
    asParent(s.b.identity);
    const before = revalidatedPaths().length;
    expect(await signUpAction(s.shift.id, "me")).toEqual(FULL);
    expect(revalidatedPaths().length).toBeGreaterThan(before);
  });

  it("keeps the reason on screen when the club has cancelled the shift, whose page is not found by now", async () => {
    const s = await full({ inDays: 30 });
    asParent(s.b.identity);
    await db.update(volunteerShift).set({ cancelledAt: new Date() }).where(eq(volunteerShift.id, s.shift.id));
    const before = revalidatedPaths().length;
    for (const press of [signUpAction, joinWaitlistAction]) expect(await press(s.shift.id, "me")).toEqual({ ok: false, errors: [NOT_OFFERED] });
    expect(revalidatedPaths().length).toBe(before);
  });

  it("tells someone who leaves after they were given the place that they hold it, and names who is emailed", async () => {
    const s = await full();
    const mine = await waitB(s), student = await waitB(s, BARNABY);
    await db.update(volunteerWaitlist).set({ askedBy: s.a.identity.parentId }).where(eq(volunteerWaitlist.id, student.id));
    expect((await loadMyWaits(s.B, {}, BEFORE)).at(-1)!.words).toBe(`${BARNABY!.name} is 2nd in line. ${BARNABY!.name} doesn't have a place yet. We'll email ${FAMILY_A.parent.name} if ${BARNABY!.name} gets one.`);
    await free(s.held.id);
    await wake(BEFORE);
    expect(await leaveWaitlist(s.B, mine.id, BEFORE)).toEqual({ ok: false, errors: ["You have a place on this shift now. You can cancel it on the Volunteer page, under Your sign-ups."] });
    expect(await leaveWaitlist(s.A, mine.id, BEFORE)).toEqual(await leaveWaitlist(s.A, NO_SUCH, BEFORE));
  });
});

describe("a place that opens before the turnover", () => {
  it("goes to the next in line at the next wake, who is emailed the place with its calendar file, once", async () => {
    const s = await full();
    const first = await waitB(s), second = await waitA(s, AZALEA);
    expect(await cancelMySignup(s.A, s.held.id, BEFORE)).toMatchObject({ ok: true });
    expect(await wake(BEFORE)).toEqual({ given: 1, sent: 1, failed: 0 });
    expect(await holders(s.shift.id)).toEqual([FAMILY_B.parent.name]);
    const given = await wait(first.id);
    expect(given).toMatchObject({ endedWhy: "given", tell: "place", outcome: "sent" });
    expect((await db.select().from(volunteerSignup).where(eq(volunteerSignup.id, given.signupId!)))[0]).toMatchObject({ signedUpBy: s.b.identity.parentId, fillerKind: "guardian" });
    expect((await wait(second.id)).endedAt).toBeNull();
    const [m] = mailTo(s.b);
    expect(m!.subject).toBe("You have a place: Fall Festival");
    expect(m!.text).toContain("Good news! A place opened up, and it's yours. You're helping at Fall Festival (Concessions).");
    expect(m!.text).toContain("You can cancel on the portal until Monday, March 8, 6:00 pm");
    expect(m!.attachments).toHaveLength(1);
    expect((await audits("volunteer.waitlist.given")).map((r) => r.targetId)).toEqual([first.id]);
    expect(await wake(later(BEFORE, 60_000))).toEqual({ given: 0, sent: 0, failed: 0 });
    expect(mail.outbox).toHaveLength(1);
  });

  it("opens each way: staff take someone off, staff add places, a student moves away", async () => {
    const s = await full();
    await waitB(s); await waitB(s, BARNABY); await waitB(s, BEATRIX);
    expect(await removeSignup(s.held.id, STAFF, BEFORE)).toMatchObject({ ok: true, toNext: true });
    expect((await wake(BEFORE)).given).toBe(1);
    expect(await updateShift(s.shift.id, { startsAt: "18:00", endsAt: "21:00", places: 2, role: "Concessions", requirementIds: [] }, STAFF)).toMatchObject({ ok: true });
    expect((await wake(BEFORE)).given).toBe(1);
    expect(await holders(s.shift.id)).toEqual([FAMILY_B.parent.name, BARNABY!.name]);
    const [studentMoved, fromFamilyId, toFamilyId] = [await recordOfCustomer(BARNABY!.qboId, "student"), await recordOfCustomer(FAMILY_B.family.qboId, "family"), await recordOfCustomer(FAMILY_A.family.qboId, "family")];
    await moveInCache([BARNABY!.qboId], FAMILY_A.family.qboId);
    expect((await db.transaction((tx) => volunteerForMovedStudent(tx, { studentId: studentMoved, fromFamilyId, toFamilyId }, { now: BEFORE }))).cancelled).toBe(1);
    expect((await wake(BEFORE)).given).toBe(1);
    expect(await holders(s.shift.id)).toEqual([FAMILY_B.parent.name, BEATRIX!.name]);
    expect(mailTo(s.b).at(-1)!.text).toContain(`Good news! A place opened up, and ${BEATRIX!.name} has the place.`);
  });

  it("is full to a newcomer until the line has had it, and only as many places are held as people wait", async () => {
    const s = await full({ places: 3 });
    const w = await waitB(s);
    // Two free, one waiting: a newcomer can take one of them, and not the other.
    expect((await loadMyVolunteering(s.A, BEFORE)).events.find((e) => e.name === "Fall Festival")!.shifts[0]).toMatchObject({ state: "open", filled: 1 });
    expect(await signUpForShift(s.A, s.shift.id, "me", BEFORE)).toMatchObject({ ok: true });
    expect((await loadShiftForMe(s.A, s.shift.id, BEFORE))!.shift).toMatchObject({ state: "full", filled: 2 });
    expect(await signUpForShift(s.A, s.shift.id, await studentId(AZALEA!), BEFORE)).toEqual(FULL);
    expect(await joinWaitlist(s.A, s.shift.id, await studentId(AZALEA!), BEFORE)).toMatchObject({ ok: true });
    // The one whose turn it is may take it themselves; their wait ends with it.
    expect(await signUpForShift(s.B, s.shift.id, "me", BEFORE)).toMatchObject({ ok: true });
    expect(await wait(w.id)).toMatchObject({ endedWhy: "signed_up", tell: null });
    expect((await audits("volunteer.waitlist.ended")).map((r) => [r.targetId, (r.after as { ended: string }).ended])).toEqual([[w.id, "signed_up"]]);
  });

  it("never gives one place twice: the worker and a newcomer at the same moment", async () => {
    const s = await full();
    await waitB(s);
    await free(s.held.id);
    const [, r] = await Promise.all([wake(BEFORE), signUpForShift(s.A, s.shift.id, "me", BEFORE), wake(BEFORE)]);
    expect(r).toEqual(FULL);
    expect(await holders(s.shift.id)).toEqual([FAMILY_B.parent.name]);
  });

  it("never puts one person on two shifts at the same time, given one while they take the other", async () => {
    const s = await full();
    const w = await waitB(s);
    const other = await seedShift(s.event.id, { startsAt: "19:00", endsAt: "20:00", places: 5 });
    for (let i = 0; i < 4; i++) {
      await db.delete(volunteerWaitlist); await db.delete(volunteerSignup).where(eq(volunteerSignup.shiftId, other.id));
      await db.delete(volunteerSignup).where(eq(volunteerSignup.shiftId, s.shift.id));
      await db.insert(volunteerWaitlist).values(w);
      await Promise.all([wake(BEFORE), signUpForShift(s.B, other.id, "me", BEFORE)]);
      expect([...(await holders(s.shift.id)), ...(await holders(other.id))]).toEqual([FAMILY_B.parent.name]);
    }
  });

  it("passes over, and keeps in line, someone blocked, someone whose guardian row is off, and someone busy then", async () => {
    const s = await full();
    const first = await waitB(s), second = await waitA(s, AZALEA);
    const reasons: [() => Promise<unknown>, () => Promise<unknown>][] = [
      [() => db.update(parent).set({ blocked: true }).where(eq(parent.id, s.b.identity.parentId)), () => db.update(parent).set({ blocked: false }).where(eq(parent.id, s.b.identity.parentId))],
      [() => db.update(guardian).set({ status: "disabled" }).where(eq(guardian.parentId, s.b.identity.parentId)), () => db.update(guardian).set({ status: "active" }).where(eq(guardian.parentId, s.b.identity.parentId))],
      [async () => { const x = await seedShift(s.event.id, { startsAt: "20:00", endsAt: "22:00" }); await seedSignup({ shiftId: x.id, familyQboId: FAMILY_B.family.qboId, signedUpBy: s.b.identity.parentId, guardianName: FAMILY_B.parent.name }); }, async () => undefined],
    ];
    await free(s.held.id);
    for (const [off, on] of reasons) {
      await off();
      expect((await wake(BEFORE)).given).toBe(1);
      expect(await holders(s.shift.id)).toEqual([AZALEA!.name]);
      expect((await wait(first.id)).endedAt).toBeNull();
      await on();
      await db.update(volunteerWaitlist).set({ endedAt: null, endedWhy: null, signupId: null, tell: null, triedAt: null, outcome: null }).where(eq(volunteerWaitlist.id, second.id));
      await db.delete(volunteerSignup).where(eq(volunteerSignup.shiftId, s.shift.id));
    }
  });

  it("ends the wait of a student who has moved, and never gives them the place under the old family", async () => {
    const s = await full();
    const w = await waitB(s, BARNABY);
    await moveInCache([BARNABY!.qboId], FAMILY_A.family.qboId);
    await free(s.held.id);
    expect((await wake(BEFORE)).given).toBe(0);
    expect(await wait(w.id)).toMatchObject({ endedWhy: "moved", tell: null });
    expect(mail.outbox).toEqual([]);
  });

  it("sends the email at the next wake when a wake stopped between the place and its email, and after a failure 15 minutes on", async () => {
    const s = await full();
    const w = await waitB(s);
    await free(s.held.id);
    mail.failing = true;
    expect(await wake(BEFORE)).toEqual({ given: 1, sent: 0, failed: 1 });
    mail.failing = false;
    expect(await wake(later(BEFORE, 60_000))).toEqual({ given: 0, sent: 0, failed: 0 });
    expect((await wake(later(BEFORE, WAITLIST_RETRY_MS + 1))).sent).toBe(1);
    // As a wake cut off right after the place was given leaves it: owed, never tried.
    await db.update(volunteerWaitlist).set({ triedAt: null, outcome: null }).where(eq(volunteerWaitlist.id, w.id));
    expect((await wake(later(BEFORE, WAITLIST_RETRY_MS + 2))).sent).toBe(1);
    // A place given up before its email went is never announced.
    await db.update(volunteerWaitlist).set({ triedAt: null, outcome: null }).where(eq(volunteerWaitlist.id, w.id));
    await free((await wait(w.id)).signupId!);
    expect(await wake(later(BEFORE, WAITLIST_RETRY_MS + 3))).toEqual({ given: 0, sent: 0, failed: 0 });
  });
});

describe("many at once", () => {
  it("answers more presses at one moment than the pool has connections, without waiting for a lock to time out", async () => {
    const s = await full({ places: 3 });
    await waitB(s);
    const began = Date.now(); // the pool is 10; one place is open to a newcomer and one is held for the wait
    const all = await Promise.all(Array.from({ length: 14 }, (_, i) => (i % 2 ? signUpForShift(s.A, s.shift.id, "me", BEFORE) : signUpForShift(s.B, s.shift.id, "me", BEFORE))));
    expect(Date.now() - began).toBeLessThan(9_000);
    expect(all.filter((r) => r.ok)).toHaveLength(2);
    expect(JSON.stringify(all)).not.toContain("updating its list of families");
  });

  it("gives places to people who wait for another shift too while staff cancel it, and neither fails", async () => {
    const s = await full({ places: 2, inDays: 30 });
    const other = await seedShift(s.event.id, { startsAt: "19:00", endsAt: "20:00", places: 1 });
    await db.delete(volunteerSignup).where(eq(volunteerSignup.shiftId, s.shift.id));
    // On the other shift they joined in the opposite order.
    await waitB(s, BARNABY); await waitB(s, BEATRIX);
    for (const student of [BEATRIX!, BARNABY!]) await seedWait({ shiftId: other.id, familyQboId: FAMILY_B.family.qboId, askedBy: s.b.identity.parentId, student });
    const [r, c] = await Promise.all([wake(), cancelShift(other.id, STAFF)]);
    expect(r.given).toBe(2);
    expect(c).toMatchObject({ ok: true });
    expect((await waitsOn(other.id)).every((w) => w.endedAt !== null)).toBe(true);
  });
});

describe("the turnover", () => {
  it("is read when the shift is reached, not when the wake began", async () => {
    const s = await full();
    await waitB(s);
    await free(s.held.id);
    let asked = 0;
    await runWaitlist(() => (asked++ === 0 ? TURNOVER : later(TURNOVER, 1000)));
    expect(await holders(s.shift.id)).toEqual([]);
    const spy = vi.spyOn(Date, "now");
    const real = Date.now();
    spy.mockReturnValueOnce(real).mockReturnValue(real + 120_000); // the wake's other jobs took two minutes
    try { await runDueJobs(later(TURNOVER, -60_000)); } finally { spy.mockRestore(); }
    expect(await holders(s.shift.id)).toEqual([]);
  });

  it("is to the second: a second before, the next in line gets the place; at it, everyone is told and nobody is signed up", async () => {
    const s = await full();
    const first = await waitB(s), second = await waitA(s);
    await free(s.held.id);
    expect(await wake(TURNOVER)).toEqual({ given: 0, sent: 2, failed: 0 });
    expect(await holders(s.shift.id)).toEqual([]);
    expect(mailTo(s.b)[0]).toMatchObject({ subject: "A place has opened: Fall Festival" });
    expect(mailTo(s.b)[0]!.text).toContain("A place has opened on a shift you're on the waitlist for. The first to sign up gets it.");
    expect(mailTo(s.b)[0]!.text).toContain(`/volunteer/shifts/${s.shift.id}`);
    // Told once for one opening.
    expect((await wake(later(TURNOVER, 60_000))).sent).toBe(0);
    await db.update(volunteerWaitlist).set({ tell: null, triedAt: null, outcome: null });
    expect(await wake(later(TURNOVER, -1000))).toEqual({ given: 1, sent: 1, failed: 0 });
    expect(await wait(first.id)).toMatchObject({ endedWhy: "given" });
    expect((await wait(second.id)).endedAt).toBeNull();
  });

  it("counts real hours across a change of the clocks, and moves with the cut-off", async () => {
    await db.insert(setting).values({ key: "club", value: { timeZone: "America/New_York" } }).onConflictDoUpdate({ target: setting.key, set: { value: { timeZone: "America/New_York" } } });
    // March 15, 6:00 pm Eastern is 22:00Z in summer time; 72 real hours before it is March 12, 22:00Z, which reads 6:00 pm still. Across March 14's change, March 16 6:00 pm less 72 hours reads 5:00 pm.
    const s = await full({ onDate: "2027-03-16" });
    const start = at("2027-03-16T22:00:00Z");
    expect(turnoverAt(start, 48).toISOString()).toBe("2027-03-13T22:00:00.000Z");
    expect((await loadShiftForMe(s.B, s.shift.id, BEFORE))!.givenUntil).toBe("Saturday, March 13, 5:00 pm");
    const w = await waitB(s);
    await free(s.held.id);
    await db.insert(setting).values({ key: VOLUNTEER_SETTINGS_KEY, value: { cutoffHours: 72 } }).onConflictDoUpdate({ target: setting.key, set: { value: { cutoffHours: 72 } } });
    expect((await wake(at("2027-03-13T21:59:59Z"))).given).toBe(0);
    expect((await wait(w.id)).endedAt).toBeNull();
  });

  it("lets the first press win after it, and tells those left again once the shift fills and opens again", async () => {
    const s = await full();
    await waitB(s); await waitA(s);
    await free(s.held.id);
    expect((await wake(AFTER)).sent).toBe(2);
    // Any newcomer may take it, first press first: nothing is held back now.
    const results = await Promise.all([signUpForShift(s.A, s.shift.id, await studentId(AZALEA!), AFTER), signUpForShift(s.B, s.shift.id, "me", AFTER)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([FULL]);
    const [holder] = await db.select().from(volunteerSignup).where(and(eq(volunteerSignup.shiftId, s.shift.id), isNull(volunteerSignup.cancelledAt)));
    mail.outbox.length = 0;
    expect((await wake(later(AFTER, 60_000))).sent).toBe(0);
    await free(holder!.id);
    const stillWaiting = (await waitsOn(s.shift.id)).filter((w) => w.endedAt === null).length;
    expect(stillWaiting).toBeGreaterThan(0);
    expect((await wake(later(AFTER, 120_000))).sent).toBe(stillWaiting);
  });

  it("ends the waits at the start, with no email", async () => {
    const s = await full();
    const w = await waitB(s);
    await free(s.held.id);
    expect(await wake(at("2027-03-10T18:00:00Z"))).toEqual({ given: 0, sent: 0, failed: 0 });
    expect(await wait(w.id)).toMatchObject({ endedWhy: "started", tell: null });
  });
});

describe("paused", () => {
  const causes: Record<string, () => Promise<unknown>> = {
    "parent sign-ins are off": async () => { const settings = await getParentSettings(); await db.transaction((tx) => putParentSettings(tx, { ...settings, signin: false })); },
    "mail isn't working": () => patchMailStatus({ verifiedHash: null }),
    "volunteering is coming soon": () => setPartInUse("volunteering", false, { actor: STAFF.actor, ip: null }),
  };
  it.each(Object.keys(causes))("gives no place and holds none back while %s", async (cause) => {
    const s = await full();
    const w = await waitB(s);
    await free(s.held.id);
    await causes[cause]!();
    expect(await wake(BEFORE)).toEqual({ given: 0, sent: 0, failed: 0 });
    expect(await wake(AFTER)).toEqual({ given: 0, sent: 0, failed: 0 });
    expect(await wait(w.id)).toMatchObject({ endedAt: null, tell: null });
    expect((await loadShiftForMe(s.A, s.shift.id, BEFORE))!.shift.state).toBe("open");
    expect(await signUpForShift(s.A, s.shift.id, "me", BEFORE)).toMatchObject({ ok: true });
  });
});

describe("staff change the shift", () => {
  it("ends the waits on a new time or day and emails the new one; a new place alone keeps the line", async () => {
    const s = await full({ inDays: 30 });
    const w = await waitB(s);
    const e = { name: s.event.name, onDate: s.event.onDate, location: "Cafeteria", description: "", contactName: s.event.contactName, contactEmail: s.event.contactEmail ?? "" };
    expect(await updateEvent(s.event.id, e, STAFF)).toMatchObject({ ok: true });
    expect((await wait(w.id)).endedAt).toBeNull();
    expect(await updateShift(s.shift.id, { startsAt: "17:00", endsAt: "20:00", places: 1, role: "Concessions", requirementIds: [] }, STAFF)).toMatchObject({ ok: true });
    expect(await wait(w.id)).toMatchObject({ endedWhy: "shift_changed", tell: "changed", outcome: null });
    mail.outbox.length = 0;
    expect((await wake()).sent).toBe(1);
    const [m] = mailTo(s.b);
    expect(m!.subject).toBe("You're off the waitlist: Fall Festival");
    expect(m!.text).toContain("The club changed when this shift is, so you're no longer on its waitlist.");
    expect(m!.text).toContain("5:00 pm to 8:00 pm, at Cafeteria.");
    // Someone who joined again before the email went isn't told they are off it.
    const again = await waitB(s);
    const next = new Date(Date.parse(`${s.event.onDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    expect(await updateEvent(s.event.id, { ...e, onDate: next }, STAFF)).toMatchObject({ ok: true });
    expect(await wait(again.id)).toMatchObject({ endedWhy: "shift_changed" });
    const third = await waitB(s);
    expect((await wake()).sent).toBe(0);
    // Changed again before that went, then off for good: one email for the two, about how the shift is now.
    await db.update(volunteerWaitlist).set({ tell: "changed", triedAt: null, outcome: null }).where(eq(volunteerWaitlist.id, again.id));
    mail.outbox.length = 0;
    expect(await updateEvent(s.event.id, e, STAFF)).toMatchObject({ ok: true });
    expect((await wait(third.id)).tell).toBe("changed");
    mail.outbox.length = 0;
    expect((await wake()).sent).toBe(1);
  });

  it("ends them on a cancelled shift or event, with its email, and copies no wait", async () => {
    const s = await full({ inDays: 30 });
    const one = await waitB(s);
    const copied = await copyEvent(s.event.id, s.event.onDate, STAFF);
    expect((await db.select().from(volunteerWaitlist))).toHaveLength(1);
    const copy = (await db.select().from(volunteerShift).where(eq(volunteerShift.eventId, (copied as { eventId: string }).eventId)))[0]!;
    const two = await seedWait({ shiftId: copy.id, familyQboId: FAMILY_A.family.qboId, askedBy: s.a.identity.parentId, student: AZALEA! });
    expect(await cancelShift(s.shift.id, STAFF)).toMatchObject({ ok: true });
    expect(await cancelEvent(copy.eventId, STAFF)).toMatchObject({ ok: true });
    for (const id of [one.id, two.id]) expect(await wait(id)).toMatchObject({ endedWhy: "cancelled", tell: "cancelled" });
    mail.outbox.length = 0;
    expect((await wake()).sent).toBe(2);
    for (const m of mail.outbox) expect(m.text).toContain("The club cancelled this shift, so its waitlist is closed. There's nothing you need to do.");
    expect((await db.select().from(volunteerEvent)).length).toBeGreaterThan(1);
  });

  it("shows staff who waits, first in line first, and whether a freed place goes to them", async () => {
    const s = await full();
    await waitB(s, BARNABY); await waitA(s);
    const [shift] = (await getEventSetup(s.event.id, BEFORE))!.shifts;
    expect(shift!.waiting.map((w) => [w.fillerName, w.askedByName])).toEqual([[BARNABY!.name, FAMILY_B.parent.name], [FAMILY_A.parent.name, FAMILY_A.parent.name]]);
    expect(shift!.nextGets).toBe(true);
    expect((await getEventSetup(s.event.id, AFTER))!.shifts[0]!.nextGets).toBe(false);
  });
});

describe("the words", () => {
  const brand = { clubName: "Lakeside Band Boosters", portal: "https://portal.example.org", contact: "help@club.example" } as Parameters<typeof waitlistOpenedMessage>[0];
  const shift = { event: "Fall Festival", role: null, when: "Saturday, October 9, 2027, 5:00 pm to 8:00 pm", location: "Main gym" }, link = "https://portal.example.org/volunteer/shifts/x", contact = "Dana Lee";
  const maya = { self: false as const, name: "Maya" };

  it("name a student in each email, and offer no link to a cancelled shift", () => {
    expect(waitlistOpenedMessage(brand, "a@b.example", { who: maya, shift, contact, link }).text).toContain("A place has opened on a shift Maya is on the waitlist for.");
    expect(waitlistEndedMessage(brand, "a@b.example", { who: maya, shift, why: "changed", contact, link }).text).toContain("so Maya is no longer on its waitlist.");
    const cancelled = waitlistEndedMessage(brand, "a@b.example", { who: maya, shift, why: "cancelled", contact, link }).text;
    expect(cancelled).toContain("The shift was: Saturday, October 9, 2027, 5:00 pm to 8:00 pm, at Main gym.");
    expect(cancelled).not.toContain(link);
  });

  it("count places in line as people say them", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "101st", "111th"]);
  });
});

describe("the pages and the worker", () => {
  it("finds the waits that count toward one requirement, for the pay-instead page", async () => {
    const s = await full();
    const w = await waitB(s);
    const [requirementRow] = await db.select({ id: requirement.id }).from(requirement).where(eq(requirement.kind, "volunteer"));
    expect(await loadMyWaits(s.B, { requirementId: requirementRow!.id }, BEFORE)).toEqual([]);
    await db.insert(volunteerShiftRequirement).values({ shiftId: s.shift.id, requirementId: requirementRow!.id });
    expect((await loadMyWaits(s.B, { requirementId: requirementRow!.id }, BEFORE)).map((x) => x.id)).toEqual([w.id]);
    expect(await loadMyWaits(s.A, { requirementId: requirementRow!.id }, BEFORE)).toEqual([]);
  });

  it("draws the row, its button and the full shift's card in the approved words", async () => {
    const s = await full({ inDays: 30 });
    await waitB(s);
    asParent(s.b.identity);
    const page = textOf(await renderPage(VolunteerPage));
    expect(page).toContain("On the waitlist");
    expect(page).toContain("You're 1st in line. You don't have a place yet. We'll email you if you get one.");
    expect(page).toContain("Leave the waitlist");
    expect(page).toContain("Join the waitlist");
    const shift = textOf(await renderPage(() => ShiftPage({ params: Promise.resolve({ id: s.shift.id }) })));
    expect(shift).toMatch(/This shift is full\. If a place opens by \w+, \w+ \d+, 6:00 pm, the next person in line gets it, and we'll email you if that's you\./);
    expect(shift).toContain("(on the waitlist already)");
    expect(shift).toContain("Waiting doesn't count toward what the club asks until you get a place.");
  });

  it("runs at each wake, beside the other jobs", async () => {
    const s = await full();
    await waitB(s);
    await free(s.held.id);
    expect((await runDueJobs(BEFORE)).ran).toContainEqual({ job: WAITLIST_JOB, ok: true });
    expect(await holders(s.shift.id)).toEqual([FAMILY_B.parent.name]);
  });
});
