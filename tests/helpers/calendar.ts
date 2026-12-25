import { db } from "@/lib/db/client";
import { calendarFeed, clubEvent, clubEventGroup, clubGroup, clubGroupMember, eventAbsence, eventAttendance } from "@/lib/db/schema";
import { feedTokenColumns, newFeedToken } from "@/lib/calendar/feed";
import type { AppFamilyId } from "@/lib/families/ids";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import type { ClubEventKind } from "@/lib/calendar/rules";
import { seedStaff } from "./db";
import { studentRecord } from "./volunteer";

/** One club event, as staff add one: on a day `inDays` after the club's today unless `on` is given, 6:00 to 8:00 pm unless all day. */
export async function seedClubEvent(o: {
  title: string; createdBy: string; inDays?: number; on?: string; endsOn?: string; kind?: ClubEventKind; allDay?: boolean; startsAt?: string; endsAt?: string;
  place?: string; details?: string; staffNote?: string; groups?: string[]; seriesId?: string;
  cancelled?: { by: string; words?: string };
  /** It asks families to say if a student can't make it; a staff member's id is emailed each time. */
  asks?: true | string;
}): Promise<string> {
  const startsOn = o.on ?? daysAfter(await clubToday(), o.inDays ?? 3);
  const allDay = o.allDay ?? false;
  const id = crypto.randomUUID();
  await db.insert(clubEvent).values({
    id, seriesId: o.seriesId ?? id, title: o.title, kind: o.kind ?? "practice", startsOn, endsOn: o.endsOn ?? startsOn, allDay,
    startsAt: allDay ? null : (o.startsAt ?? "18:00"), endsAt: allDay ? null : (o.endsAt ?? "20:00"),
    place: o.place ?? "", details: o.details ?? "", staffNote: o.staffNote ?? "", audience: o.groups ? "groups" : "everyone", createdBy: o.createdBy,
    asksAbsence: o.asks !== undefined, absenceToldTo: typeof o.asks === "string" ? o.asks : null,
    ...(o.cancelled ? { cancelledAt: new Date(), cancelledBy: o.cancelled.by, cancelWords: o.cancelled.words ?? null } : {}),
  });
  if (o.groups?.length) await db.insert(clubEventGroup).values(o.groups.map((groupId) => ({ eventId: id, groupId })));
  return id;
}

/** A group of students, by their customers' ids (the app's records are found for them). */
export async function seedClubGroup(name: string, studentQboIds: string[], o: { active?: boolean } = {}): Promise<string> {
  const [g] = await db.insert(clubGroup).values({ name, active: o.active ?? true, inactiveSince: o.active === false ? "2026-01-01" : null }).returning({ id: clubGroup.id });
  for (const qboId of studentQboIds) await db.insert(clubGroupMember).values({ groupId: g!.id, studentId: await studentRecord(qboId) });
  return g!.id;
}

/** This family's part of the club calendar seedTwoFamilies() seeds: its own group's event, and the words its pages must show. */
export type FamilyCalendar = {
  /** The group only this family's first student is in. */
  groupId: string;
  /** The event for a group only this family's student is in: its id opens /calendar/[id] for this family alone. */
  groupEventId: string;
  /** Its title, its group's name and the reason the family gave for a student who can't make it: this family's alone. */
  markers: string[];
  /** The event for both families' groups: each family is told of its own group alone. */
  sharedEventId: string;
  /** The Everyone event's title, this family's group event's and the one for both groups', which /calendar must show it. */
  page: string[];
  /** The notes for staff on the events this family sees: no parent page shows them. */
  staffOnly: string[];
  /** With seedTwoFamilies(): this family's guardian's calendar link, whose token is this family's marker. */
  feed?: { id: string; token: string };
};

/**
 * The club calendar for family A and family B (tests/helpers/parent.ts): an Everyone event, the same for both, with a
 * note for staff; and for each family a group only its first student is in, with an event for that group alone and a
 * note for staff on it. That event asks who can't make it: the family has said its student can't, with a reason, and
 * staff have marked them (a mark no family reads before the event ends). Each group's name, its event's title and the
 * reason are that family's markers. And one event for both groups, which neither page nor link may say to either.
 */
export async function seedTwoFamilyCalendar(a: { studentQboId: string; parentId: string }, b: { studentQboId: string; parentId: string }): Promise<{ everyoneId: string; a: FamilyCalendar; b: FamilyCalendar }> {
  const staff = await seedStaff({ email: "calendar.keeper@club.example", name: "Calla Calendarkeeper" });
  const everyone = "Spring concert dress rehearsal";
  const everyoneNote = "Staff only: the piano tuner comes at 3 QR-CAL-STAFF-01";
  const everyoneId = await seedClubEvent({ title: everyone, kind: "concert", inDays: 2, place: "Fine Arts Center", details: "Wear concert black.", staffNote: everyoneNote, createdBy: staff.id });
  const both = "Combined ensembles run-through";
  const own = async (family: "A" | "B", who: { studentQboId: string; parentId: string }, title: string, group: string, note: string, reason: string): Promise<Omit<FamilyCalendar, "sharedEventId">> => {
    const groupId = await seedClubGroup(group, [who.studentQboId]);
    const groupEventId = await seedClubEvent({ title, kind: "practice", inDays: family === "A" ? 4 : 5, place: "Band room", staffNote: note, groups: [groupId], createdBy: staff.id, asks: true });
    const studentId = await studentRecord(who.studentQboId);
    await db.insert(eventAbsence).values({ eventId: groupEventId, studentId, saidBy: who.parentId, reason });
    await db.insert(eventAttendance).values({ eventId: groupEventId, studentId, came: false, markedBy: staff.id });
    return { groupId, groupEventId, markers: [title, group, reason], page: [everyone, title, both], staffOnly: [everyoneNote, note] };
  };
  const mine = {
    a: await own("A", a, "Quillfeather sectional rehearsal", "Quillfeather ensemble", "Staff only: Quillfeather bus QR-CAL-STAFF-A", "Quillfeather reunion upstate"),
    b: await own("B", b, "Wrenhallow sectional rehearsal", "Wrenhallow ensemble", "Staff only: Wrenhallow bus QR-CAL-STAFF-B", "Wrenhallow reunion downstate"),
  };
  const sharedEventId = await seedClubEvent({ title: both, kind: "practice", inDays: 6, place: "Main gym", groups: [mine.a.groupId, mine.b.groupId], createdBy: staff.id });
  return { everyoneId, a: { ...mine.a, sharedEventId }, b: { ...mine.b, sharedEventId } };
}

/** A guardian's calendar link for a family, as Make my calendar link stores it (no audit row): its token, which only its address holds. */
export async function seedFeed(familyId: AppFamilyId, parentId: string): Promise<{ id: string; token: string }> {
  const id = crypto.randomUUID(), token = newFeedToken();
  await db.insert(calendarFeed).values({ id, familyId, parentId, ...feedTokenColumns(id, familyId, parentId, token) });
  return { id, token };
}
