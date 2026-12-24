import { describe, it, expect, beforeEach, vi } from "vitest";

type Msg = { to: string; subject: string; text: string; html: string; attachments?: { filename: string; contentType: string; content: string | Buffer }[] };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[], refuse: new Set<string>(), down: false, during: null as null | (() => Promise<void>) }));
vi.mock("@/lib/mail/senders", async () => {
  const { MailSendError } = await import("@/lib/mail/types");
  return {
    SMTP_PASSWORD_AAD: "mail:smtp-password",
    buildSender: async () => async (m: Msg) => {
      if (mail.down) throw new MailSendError("The mail server couldn't be reached. (ECONNREFUSED)");
      if (mail.refuse.has(m.to)) throw new MailSendError("The mail server refused this address. (550)", true);
      const during = mail.during; mail.during = null;
      await during?.();
      mail.outbox.push(m);
    },
  };
});

import { and, asc, eq } from "drizzle-orm";
import { asStaff, renderPage } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, calendarMail, clubEvent, clubEventGroup, clubGroup, family, guardian, parent, role, roleAssignment, roleRule, setting } from "@/lib/db/schema";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { MESSAGES_SETTING } from "@/lib/settings/messages";
import { eventEmailReach, sendCalendarMail } from "@/lib/calendar/mail";
import { whenWords, type EventInput } from "@/lib/calendar/rules";
import { MESSAGE_MAIL_BATCH } from "@/lib/mail/queue";
import { addGroupStudentsAction, createGroupAction } from "@/app/staff/(app)/groups/actions";
import { cancelClubEventAction, createClubEventAction, updateClubEventAction } from "@/app/staff/(app)/calendar/actions";
import StaffCalendarEventPage from "@/app/staff/(app)/calendar/[id]/page";
import { runDueJobs } from "@/lib/jobs/runner";
import { env } from "@/env";
import { resetDb, seedGuardian, seedParent, seedStaff, seedWorkingMail } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedParentIn, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { studentRecord } from "../helpers/volunteer";

/**
 * The calendar's slice C5 (docs/superpowers/specs/2026-11-29-calendar-design.md, section 6): when staff cancel an event
 * or change its day, time or place, with "Email the families" ticked and the club's email switch on, one email per
 * address in the families the event is for is queued in the write's own transaction, audited with how many, and sent by
 * the worker a batch at each wake with the queue's tries and waits. The privacy boundary: family A is never mailed about
 * an event for a group only B's student is in. No real mail: the sender is replaced above.
 */
type Staff = { id: string; name: string; email: string };
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const allowEmail = (on: boolean) => db.insert(setting).values({ key: MESSAGES_SETTING, value: { emailAllowed: on } })
  .onConflictDoUpdate({ target: setting.key, set: { value: { emailAllowed: on } } });
const queued = async () => (await db.select({ address: calendarMail.address, kind: calendarMail.kind, status: calendarMail.status }).from(calendarMail).orderBy(asc(calendarMail.address)));
const addresses = async () => (await queued()).map((r) => r.address);
const seenOf = async (id: string) => (await db.select({ at: clubEvent.updatedAt }).from(clubEvent).where(eq(clubEvent.id, id)))[0]!.at.toISOString();

let staff: Staff, a: SeededParent, b: SeededParent, today: string;
/** A's addresses: its parent and a second guardian. B's: its parent. One person is a guardian of both. */
let aAll: string[], bAll: string[];
const BOTH = "bo.both@families.example";

const form = (over: Partial<EventInput> = {}): EventInput => ({
  title: "Home game vs. Central", kind: "game", startsOn: daysAfter(today, 3), endsOn: "", allDay: false, startsAt: "19:00", endsAt: "21:30",
  place: "Lakeside stadium", details: "Wear blue.", staffNote: "Bus 14 confirmed", repeatsUntil: "", audience: "everyone", groupIds: [], ...over,
});
async function added(over: Partial<EventInput> = {}): Promise<string> {
  const r = await createClubEventAction(form(over));
  if (!r.ok || !r.eventId) expect.fail(`the event must be added: ${JSON.stringify(r)}`);
  return r.eventId;
}
/** A group only B's first student is in, and an event for it. */
async function bOnlyEvent(over: Partial<EventInput> = {}): Promise<string> {
  const g = await createGroupAction("Wrenhallow tubas");
  if (!g.ok || !g.groupId) expect.fail("the group must be made");
  await addGroupStudentsAction(g.groupId, [String(await studentRecord(FAMILY_B.students[0]!.qboId))]);
  return added({ title: "Tuba sectional", audience: "groups", groupIds: [g.groupId], ...over });
}

beforeEach(async () => {
  await resetDb();
  mail.outbox.length = 0; mail.refuse.clear(); mail.down = false; mail.during = null;
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Sigrid Second", email: "sigrid.second@family-a.example" });
  const both = (await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Bo Both", email: BOTH })).identity;
  await seedGuardian({ parentId: both.parentId, familyQboId: FAMILY_B.family.qboId, status: "active" });
  // A blocked person in B: never emailed.
  const blocked = await seedParent({ name: "Blake Blocked", email: "blake.blocked@family-b.example", blocked: true });
  await seedGuardian({ parentId: blocked.id, familyQboId: FAMILY_B.family.qboId, status: "active" });
  aAll = [a.spec.parent.email, "sigrid.second@family-a.example", BOTH].sort();
  bAll = [b.spec.parent.email, BOTH].sort();
  const s = await seedStaff({ email: "director@club.example", name: "Dana Director" });
  const [r] = await db.insert(role).values({ key: "director", name: "Director" }).returning();
  await db.insert(roleRule).values(["Calendar.Event.ReadWrite", "Calendar.Groups.ReadWrite", "Roster.Read"].map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  staff = s;
  asStaff(staff);
  today = await clubToday();
  await seedWorkingMail();
});

describe("emailing families about a cancelled event", () => {
  it("queues nothing while the club's switch is off, whatever the action was sent, and the page offers no box", async () => {
    const id = await added();
    expect(await eventEmailReach([id])).toBeNull();
    const page = await renderPage(StaffCalendarEventPage, { params: { id } });
    expect(page).toContain("Cancel this event");
    expect(page).not.toContain("Email the families");
    expect(await cancelClubEventAction(id, false, "Rained out.", true)).toEqual({ ok: true, message: "Event cancelled. Families see it marked Cancelled." });
    expect(await queued()).toEqual([]);
    expect((await audits("calendar.event.cancel"))[0]!.after).toMatchObject({ emailed: false, addresses: 0 });
    await sendCalendarMail();
    expect(mail.outbox).toEqual([]);
  });

  it("with the switch on and the box ticked, queues each address of every family once, audited, and the worker sends it", async () => {
    await allowEmail(true);
    const id = await added();
    const everyone = [...new Set([...aAll, ...bAll])].sort();
    // One of them turned club messages' emails off: a cancelled event's still goes to them (issue #281).
    await db.update(parent).set({ messageEmails: false }).where(eq(parent.id, a.identity.parentId));
    expect(await eventEmailReach([id])).toBe(everyone.length);
    const page = await renderPage(StaffCalendarEventPage, { params: { id } });
    expect(page).toContain("Email the families");
    expect(page).toContain(`Goes to ${everyone.length} addresses.`);
    expect(await cancelClubEventAction(id, false, "The field is flooded.", true))
      .toEqual({ ok: true, message: `Event cancelled. Families see it marked Cancelled, and ${everyone.length} addresses are being emailed.` });
    expect(await addresses()).toEqual(everyone);
    const [row] = await audits("calendar.event.cancel");
    expect(row!.after).toMatchObject({ emailed: true, addresses: everyone.length });
    expect(JSON.stringify(row!.after)).not.toContain("@");

    expect(await sendCalendarMail()).toEqual({ sent: everyone.length, failed: 0, retrying: 0 });
    expect(mail.outbox.map((m) => m.to).sort()).toEqual(everyone);
    const m = mail.outbox[0]!;
    expect(m.subject).toBe("Cancelled: Home game vs. Central");
    expect(m.text).toContain("The club has cancelled Home game vs. Central.");
    expect(m.text).toContain("Where: Lakeside stadium");
    expect(m.text).toContain("The club says: “The field is flooded.”");
    expect(m.text).toContain(`${env.APP_URL.replace(/\/+$/, "")}/calendar/${id}`);
    expect(m.text).not.toContain("Bus 14");
    expect(m.html).not.toContain("Bus 14");
    const ics = String(m.attachments![0]!.content);
    expect(m.attachments![0]).toMatchObject({ filename: "club-event.ics", contentType: "text/calendar; charset=utf-8; method=CANCEL" });
    expect(ics).toContain(`UID:club-event-${id}@booster-rocket`);
    expect(ics).toContain("STATUS:CANCELLED");
    expect(ics).toContain("SEQUENCE:1");
    expect(ics).not.toContain("Bus 14");
    expect(await queued()).toEqual(everyone.map((address) => ({ address, kind: "cancelled", status: "sent" })));
    expect((await audits("calendar.mail.sent"))[0]!.after).toEqual({ sent: everyone.length, failed: 0, retrying: 0 });
  });

  it("never mails family A about an event for a group only B's student is in", async () => {
    await allowEmail(true);
    const id = await bOnlyEvent();
    expect(await eventEmailReach([id])).toBe(bAll.length);
    expect(await cancelClubEventAction(id, false, "", true)).toMatchObject({ ok: true });
    expect(await addresses()).toEqual(bAll);
    await sendCalendarMail();
    const to = mail.outbox.map((m) => m.to).sort();
    expect(to).toEqual(bAll);
    for (const address of [a.spec.parent.email, "sigrid.second@family-a.example"]) expect(to).not.toContain(address);
  });

  it("mails a change to a B-only event to B alone too", async () => {
    await allowEmail(true);
    const id = await bOnlyEvent();
    const [e] = await db.select().from(clubEvent).where(eq(clubEvent.id, id));
    const groupIds = (await db.select({ groupId: clubEventGroup.groupId }).from(clubEventGroup).where(eq(clubEventGroup.eventId, id))).map((g) => g.groupId);
    expect(await updateClubEventAction(id, await seenOf(id), form({ title: e!.title, audience: "groups", groupIds, startsAt: "18:00" }), true)).toMatchObject({ ok: true });
    expect(await addresses()).toEqual(bAll);
    await sendCalendarMail();
    expect(mail.outbox.map((m) => m.to).sort()).toEqual(bAll);
  });

  it("cancels a series' later ones in one email per address, listing each day", async () => {
    await allowEmail(true);
    const id = await added({ title: "Drumline practice", kind: "practice", repeatsUntil: daysAfter(today, 3 + 14) });
    expect(await cancelClubEventAction(id, true, "Season over.", true)).toMatchObject({ ok: true });
    const rows = await db.select().from(calendarMail);
    expect(rows.every((r) => r.eventIds.length === 3 && r.eventIds[0] === id)).toBe(true);
    await sendCalendarMail();
    const everyone = [...new Set([...aAll, ...bAll])];
    expect(mail.outbox).toHaveLength(everyone.length);
    expect(mail.outbox[0]!.text).toContain("These 3 days are cancelled:");
    expect((String(mail.outbox[0]!.attachments![0]!.content).match(/BEGIN:VEVENT/g) ?? [])).toHaveLength(3);
    expect((await audits("calendar.event.cancel")).map((r) => r.after)).toEqual(expect.arrayContaining([expect.objectContaining({ emailed: true, addresses: everyone.length })]));
  });

  it("leaves the email out when the box is unticked", async () => {
    await allowEmail(true);
    const id = await added();
    expect(await cancelClubEventAction(id, false, "", false)).toEqual({ ok: true, message: "Event cancelled. Families see it marked Cancelled." });
    expect(await queued()).toEqual([]);
    expect((await audits("calendar.event.cancel"))[0]!.after).toMatchObject({ emailed: false, addresses: 0 });
  });

  it("refuses an email choice no page sends", async () => {
    const id = await added();
    expect(await cancelClubEventAction(id, false, "", "yes")).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect(await updateClubEventAction(id, await seenOf(id), form(), 1)).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    expect((await db.select().from(clubEvent))[0]!.cancelledAt).toBeNull();
  });
});

describe("who is mailed: only the families an event is for, read again at the send", () => {
  it("counts no one in a group made inactive, a student made inactive or one who moved away, and follows a student who moved in", async () => {
    await allowEmail(true);
    const id = await bOnlyEvent();
    expect(await eventEmailReach([id])).toBe(bAll.length);
    const barnaby = await studentRecord(FAMILY_B.students[0]!.qboId);
    // The student moves to A: A's addresses now, B's no longer (but Bo, a guardian of A too).
    const { student } = await import("@/lib/db/schema");
    await db.update(student).set({ familyId: a.identity.familyId }).where(eq(student.id, barnaby as never));
    await cancelClubEventAction(id, false, "", true);
    expect(await addresses()).toEqual(aAll);
    await db.update(student).set({ active: false }).where(eq(student.id, barnaby as never));
    expect(await eventEmailReach([id])).toBe(0);
    await db.update(student).set({ active: true, familyId: b.identity.familyId }).where(eq(student.id, barnaby as never));
    await db.update(clubGroup).set({ active: false, inactiveSince: today });
    expect(await eventEmailReach([id])).toBe(0);
  });

  it("leaves out an inactive family and a guardian row that doesn't count, for Everyone", async () => {
    await allowEmail(true);
    const id = await added();
    await db.update(family).set({ active: false }).where(eq(family.id, b.identity.familyId));
    await db.update(guardian).set({ status: "disabled" }).where(and(eq(guardian.parentId, a.identity.parentId), eq(guardian.familyId, a.identity.familyId)));
    await cancelClubEventAction(id, false, "", true);
    expect(await addresses()).toEqual(aAll.filter((x) => x !== a.spec.parent.email));
  });

  it("tells each address of a series' cancel only of the events its families are for", async () => {
    await allowEmail(true);
    const first = await added({ title: "Drumline practice", kind: "practice", repeatsUntil: daysAfter(today, 3 + 14) });
    const series = await db.select().from(clubEvent).where(eq(clubEvent.seriesId, first)).orderBy(asc(clubEvent.startsOn));
    // The second of the three is made for a group only B's student is in, in a room of its own.
    const g = await createGroupAction("Wrenhallow tubas");
    if (!g.ok || !g.groupId) expect.fail("the group must be made");
    await addGroupStudentsAction(g.groupId, [String(await studentRecord(FAMILY_B.students[0]!.qboId))]);
    const second = series[1]!;
    expect(await updateClubEventAction(second.id, await seenOf(second.id), form({ title: "Drumline practice", kind: "practice", startsOn: second.startsOn,
      audience: "groups", groupIds: [g.groupId] }), false)).toMatchObject({ ok: true });
    await db.update(clubEvent).set({ place: "The secret tuba room" }).where(eq(clubEvent.id, second.id));
    expect(await cancelClubEventAction(first, true, "", true)).toMatchObject({ ok: true });
    const rows = await db.select().from(calendarMail);
    const onlyA = rows.find((r) => r.address === a.spec.parent.email)!;
    expect(onlyA.eventIds).toEqual([series[0]!.id, series[2]!.id]);
    expect(rows.find((r) => r.address === b.spec.parent.email)!.eventIds).toEqual(series.map((e) => e.id));
    await sendCalendarMail();
    const toA = mail.outbox.find((m) => m.to === a.spec.parent.email)!;
    expect(toA.text).toContain("These 2 days are cancelled:");
    expect(toA.text + String(toA.attachments![0]!.content)).not.toContain("secret tuba room");
    expect(toA.text + String(toA.attachments![0]!.content)).not.toContain(second.id);
    expect(mail.outbox.find((m) => m.to === b.spec.parent.email)!.text).toContain("These 3 days are cancelled:");
  });

  it("drops a change's email to families an event is no longer for, when its audience changes before it goes", async () => {
    await allowEmail(true);
    const id = await added();
    await updateClubEventAction(id, await seenOf(id), form({ startsAt: "18:00" }), true);
    expect(await addresses()).toEqual([...new Set([...aAll, ...bAll])].sort());
    const g = await createGroupAction("Wrenhallow tubas");
    if (!g.ok || !g.groupId) expect.fail("the group must be made");
    await addGroupStudentsAction(g.groupId, [String(await studentRecord(FAMILY_B.students[0]!.qboId))]);
    // A quiet change of who it's for, the time kept.
    expect(await updateClubEventAction(id, await seenOf(id), form({ startsAt: "18:00", audience: "groups", groupIds: [g.groupId] }), false)).toMatchObject({ ok: true });
    await sendCalendarMail();
    expect(mail.outbox.map((m) => m.to).sort()).toEqual(bAll);
    expect((await queued()).filter((r) => r.status === "queued")).toEqual([]);
  });
});

describe("emailing families about a changed event", () => {
  it("queues only for a new day, time or place, saying what it was, and replaces an earlier change's email still waiting", async () => {
    await allowEmail(true);
    const id = await added();
    const everyone = [...new Set([...aAll, ...bAll])].sort();
    // A change of details alone sends nothing, box or not.
    expect(await updateClubEventAction(id, await seenOf(id), form({ details: "Wear blue and white." }), true)).toEqual({ ok: true, message: "Saved. Families see the change on their calendar now." });
    expect(await queued()).toEqual([]);
    expect((await audits("calendar.event.update"))[0]!.after).toMatchObject({ emailed: false, addresses: 0 });
    // A new time: emailed.
    expect(await updateClubEventAction(id, await seenOf(id), form({ details: "Wear blue and white.", startsAt: "18:00" }), true))
      .toEqual({ ok: true, message: `Saved. Families see the change on their calendar now, and ${everyone.length} addresses are being emailed.` });
    expect(await addresses()).toEqual(everyone);
    // A new place before it went: one email each, saying the time as it was first told.
    expect(await updateClubEventAction(id, await seenOf(id), form({ details: "Wear blue and white.", startsAt: "18:00", place: "Central gym" }), true)).toMatchObject({ ok: true });
    expect(await addresses()).toEqual(everyone);
    expect((await audits("calendar.event.update"))[2]!.after).toMatchObject({ emailed: true, addresses: everyone.length, revision: 3 });
    await sendCalendarMail();
    expect(mail.outbox).toHaveLength(everyone.length);
    const m = mail.outbox[0]!;
    expect(m.subject).toBe("Changed: Home game vs. Central");
    expect(m.text).toMatch(/When: .*6:00 pm to 9:30 pm \(it was .*7:00 pm to 9:30 pm\)/);
    expect(m.text).toContain("Where: Central gym (it was Lakeside stadium)");
    const ics = String(m.attachments![0]!.content);
    expect(m.attachments![0]!.contentType).toBe("text/calendar; charset=utf-8; method=PUBLISH");
    expect(ics).toContain("SEQUENCE:3");
    expect(ics).toContain("LOCATION:Central gym");
    expect(m.text + m.html + ics).not.toContain("Bus 14");
  });

  it("sends nothing when staff put the change back before it went", async () => {
    await allowEmail(true);
    const id = await added();
    expect(await updateClubEventAction(id, await seenOf(id), form({ startsOn: daysAfter(today, 4) }), true)).toMatchObject({ ok: true });
    expect(await updateClubEventAction(id, await seenOf(id), form(), true)).toMatchObject({ ok: true });
    expect(await sendCalendarMail()).toEqual({ sent: 0, failed: 0, retrying: 0 });
    expect(mail.outbox).toEqual([]);
    expect(await queued()).toEqual([]);
  });

  it("tells only those the first email reached when the change is put back between two batches", async () => {
    await allowEmail(true);
    for (let i = 0; i < MESSAGE_MAIL_BATCH; i++) await seedParentIn({ familyQboId: FAMILY_B.family.qboId, name: `Extra ${i}`, email: `extra.${i}@family-b.example` });
    const id = await added();
    const moved = daysAfter(today, 4);
    await updateClubEventAction(id, await seenOf(id), form({ startsOn: moved }), true);
    expect((await sendCalendarMail()).sent).toBe(MESSAGE_MAIL_BATCH);
    const told = mail.outbox.map((m) => m.to).sort();
    mail.outbox.length = 0;
    await updateClubEventAction(id, await seenOf(id), form(), true);
    await sendCalendarMail(); await sendCalendarMail();
    expect(mail.outbox.map((m) => m.to).sort()).toEqual(told);
    const was = whenWords({ startsOn: moved, endsOn: moved, allDay: false, startsAt: "19:00", endsAt: "21:30" });
    for (const m of mail.outbox) expect(m.text).toContain(`(it was ${was})`);
    expect((await queued()).filter((r) => r.status === "queued")).toEqual([]);
  });

  it("still puts right an address whose email was going as staff put the change back", async () => {
    await allowEmail(true);
    const id = await added();
    const moved = daysAfter(today, 4);
    await updateClubEventAction(id, await seenOf(id), form({ startsOn: moved }), true);
    mail.during = async () => { expect(await updateClubEventAction(id, await seenOf(id), form(), true)).toMatchObject({ ok: true }); };
    await sendCalendarMail();
    expect(mail.outbox).toHaveLength(1);
    await sendCalendarMail();
    expect(mail.outbox).toHaveLength(2);
    expect(mail.outbox[1]!.to).toBe(mail.outbox[0]!.to);
    expect(mail.outbox[1]!.text).toContain(`(it was ${whenWords({ startsOn: moved, endsOn: moved, allDay: false, startsAt: "19:00", endsAt: "21:30" })})`);
  });

  it("queues nothing for a change with the box unticked or the switch off", async () => {
    const id = await added();
    expect(await updateClubEventAction(id, await seenOf(id), form({ startsAt: "18:00" }), true)).toMatchObject({ ok: true });
    await allowEmail(true);
    expect(await updateClubEventAction(id, await seenOf(id), form({ startsAt: "17:00" }), false)).toMatchObject({ ok: true });
    expect(await updateClubEventAction(id, await seenOf(id), form({ startsAt: "16:00" }))).toMatchObject({ ok: true });
    expect(await queued()).toEqual([]);
  });

  it("drops a change's email still waiting when the event is cancelled, and sends nothing about it", async () => {
    await allowEmail(true);
    const id = await added();
    await updateClubEventAction(id, await seenOf(id), form({ startsAt: "18:00" }), true);
    expect((await queued()).every((r) => r.kind === "changed")).toBe(true);
    await cancelClubEventAction(id, false, "", false);
    expect(await queued()).toEqual([]);
    await sendCalendarMail();
    expect(mail.outbox).toEqual([]);
  });
});

describe("the worker", () => {
  it("waits while the switch is off, then sends once it is on again", async () => {
    await allowEmail(true);
    const id = await added();
    await cancelClubEventAction(id, false, "", true);
    await allowEmail(false);
    expect(await sendCalendarMail()).toEqual({ sent: 0, failed: 0, retrying: 0 });
    expect((await queued()).every((r) => r.status === "queued")).toBe(true);
    await allowEmail(true);
    expect((await sendCalendarMail()).sent).toBeGreaterThan(0);
  });

  it("tries a refused address three times, then counts it failed; an outage counts no try and puts the queue off", async () => {
    await allowEmail(true);
    const id = await bOnlyEvent();
    await cancelClubEventAction(id, false, "", true);
    mail.refuse.add(b.spec.parent.email);
    await sendCalendarMail();
    await sendCalendarMail();
    await sendCalendarMail();
    const [refused] = await db.select().from(calendarMail).where(eq(calendarMail.address, b.spec.parent.email));
    expect(refused).toMatchObject({ status: "failed", tries: 3, reason: "The mail server refused this address. (550)" });
    // An outage: a new email waits, its tries untouched, and is not asked again before five minutes.
    mail.refuse.clear();
    const other = await added({ title: "Booster meeting", kind: "meeting" });
    await cancelClubEventAction(other, false, "", true);
    mail.down = true;
    const now = new Date();
    expect((await sendCalendarMail(now)).retrying).toBe(1);
    const waiting = await db.select().from(calendarMail).where(eq(calendarMail.eventId, other));
    expect(waiting.every((r) => r.status === "queued" && r.tries === 0 && r.nextTryAt !== null)).toBe(true);
    mail.down = false;
    expect(await sendCalendarMail(new Date(now.getTime() + 60_000))).toEqual({ sent: 0, failed: 0, retrying: 0 });
    expect((await sendCalendarMail(new Date(now.getTime() + 5 * 60_000))).sent).toBe(waiting.length);
  });

  it("shows the staff event page how the last email has gone, in counts alone", async () => {
    await allowEmail(true);
    const everyone = [...new Set([...aAll, ...bAll])].sort();
    const line = async (id: string) => {
      const page = await renderPage(StaffCalendarEventPage, { params: { id } });
      for (const address of everyone) expect(page).not.toContain(address);
      return /The (?:cancel email to families|change email to families|change email from before it was cancelled): [^<]*/.exec(page)?.[0] ?? null;
    };
    const id = await added({ title: "Drumline practice", kind: "practice", repeatsUntil: daysAfter(today, 3 + 14) });
    const later = (await db.select({ id: clubEvent.id }).from(clubEvent).where(eq(clubEvent.seriesId, id)).orderBy(asc(clubEvent.startsOn))).map((e) => e.id);
    expect(later).toHaveLength(3);
    // Nothing emailed yet: no line.
    expect(await line(id)).toBeNull();
    // A new time for the first, emailed: all waiting.
    expect(await updateClubEventAction(id, await seenOf(id), form({ title: "Drumline practice", kind: "practice", startsAt: "18:00" }), true)).toMatchObject({ ok: true });
    expect(await line(id)).toBe(`The change email to families: 0 sent, ${everyone.length} waiting, 0 failed.`);
    expect(await line(later[1]!)).toBeNull();
    // Sent, one address refused three times.
    mail.refuse.add(b.spec.parent.email);
    for (let i = 0; i < 3; i++) await sendCalendarMail();
    expect(await line(id)).toBe(`The change email to families: ${everyone.length - 1} sent, 0 waiting, 1 failed. Tell anyone it didn&#x27;t reach another way.`);
    // Then it and the later ones cancelled, the email still to go: the cancel is now the last, on each of their pages.
    mail.refuse.clear();
    expect(await cancelClubEventAction(id, true, "Season over.", true)).toMatchObject({ ok: true });
    for (const e of later) expect(await line(e)).toBe(`The cancel email to families: 0 sent, ${everyone.length} waiting, 0 failed.`);
    // While the club's email is off, the page says why they wait.
    await allowEmail(false);
    expect(await line(id)).toBe(`The cancel email to families: 0 sent, ${everyone.length} waiting, 0 failed. Email to families is off, so these wait until it&#x27;s on again.`);
    await allowEmail(true);
    await sendCalendarMail();
    expect(await line(later[2]!)).toBe(`The cancel email to families: ${everyone.length} sent, 0 waiting, 0 failed.`);
    // Another event's email is not this one's.
    const other = await added({ title: "Booster meeting", kind: "meeting" });
    expect(await line(other)).toBeNull();
    // Changed with an email, then cancelled with none: the change's counts, said to be from before the cancel.
    expect(await updateClubEventAction(other, await seenOf(other), form({ title: "Booster meeting", kind: "meeting", place: "Library" }), true)).toMatchObject({ ok: true });
    await sendCalendarMail();
    expect(await cancelClubEventAction(other, false, "", false)).toMatchObject({ ok: true });
    expect(await line(other)).toBe(`The change email from before it was cancelled: ${everyone.length} sent, 0 waiting, 0 failed.`);
  });

  it("runs at a wake of the worker", async () => {
    await allowEmail(true);
    const id = await added();
    await cancelClubEventAction(id, false, "", true);
    const r = await runDueJobs();
    expect(r.ran).toEqual(expect.arrayContaining([{ job: "calendar.mail", ok: true }]));
    expect(mail.outbox.length).toBeGreaterThan(0);
  });
});
