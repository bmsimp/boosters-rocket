// Privacy: the one reader of a family's calendar (docs/superpowers/specs/2026-11-29-calendar-design.md, section 3).
// The family is given by the caller from the session (ctx.familyId, on a page) or, in slice C3, from a calendar link's
// own row; nothing in an address or a form names one. It reads only while the family's record is active, and only:
// the club events this family may see (./audience.ts), its own volunteer sign-ups (never who else filled a place), and
// its season's due dates for the students it covers (loadMySeason(), which drops a requirement covering nobody in the
// family, title and all); and the dates the plugins that are on add for it (`calendar.items`: QuickBooks' invoice due
// dates, slice C6), asked of the plugin with this family alone. Never another family, a staff note, a waiver's reason,
// an amount, or who else is in a group or a shift: each item carries a title and words, and the event's own id. It
// never imports a staff-only module (./staff.ts among them): tests/integration/page-guards.test.ts scans this file.
import "server-only";
import { and, asc, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { clubEvent, requirement, volunteerEvent, volunteerShift, volunteerSignup } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { activeFamilyOf, studentsStillIn } from "@/lib/families/session-family";
import { loadMySeason } from "@/lib/seasons/my-season";
import type { LineState } from "@/lib/seasons/progress";
import { isUuid } from "@/lib/seasons/ids";
import { clubToday } from "@/lib/settings/club";
import { clockOf, nextDay } from "@/lib/volunteer/clock";
import { pluginCalendarItems } from "@/plugins/index";
import { forWords, seenBy } from "./audience";
import { KIND_WORDS, type ClubEventKind } from "./rules";

/** Whose calendar: the session's family, and the guardian looking (their own sign-ups read "You"). */
export type CalendarReader = { familyId: AppFamilyId; parentId: string };

type Timed = { startsOn: string; endsOn: string; allDay: boolean; startsAt: string | null; endsAt: string | null };

/** A club event this family may see. A cancelled one stays until its last day has passed, marked so, with the club's words. */
export type ClubItem = Timed & {
  type: "club"; id: string; title: string; kind: ClubEventKind; kindWords: string; place: string; details: string;
  /** "Everyone", or the event's groups by name. */
  forWords: string;
  cancelled: boolean; cancelWords: string | null; revision: number;
};
/** A place on a volunteer shift the family holds, taken by the guardian looking ("You") or someone else in the family. */
export type SignupItem = Timed & { type: "signup"; key: string; title: string; eventName: string; place: string; who: string };
/**
 * A season requirement's due date, for the family or one of its students, or a date a plugin adds (an invoice's, kind
 * "payment"), with where it stands in words.
 */
export type DueItem = Timed & { type: "due"; key: string; title: string; requirementKind: string; state: LineState; stateWords: string; href: string };
export type CalendarItem = ClubItem | SignupItem | DueItem;

const STATE_WORDS: Record<LineState, string> = { done: "Done", waived: "Waived", todo: "To do" };
/** Where a due date opens: what it is due for. */
const DUE_HREF: Record<string, string> = { form: "/forms", volunteer: "/volunteer", payment: "/season", checklist: "/season" };

const allDayOn = (onDate: string): Timed => ({ startsOn: onDate, endsOn: onDate, allDay: true, startsAt: null, endsAt: null });

type EventRow = typeof clubEvent.$inferSelect;
function clubItem(e: EventRow, words: Map<string, string>): ClubItem {
  return {
    type: "club", id: e.id, title: e.title, kind: e.kind, kindWords: KIND_WORDS[e.kind], place: e.place, details: e.details,
    forWords: words.get(e.id) ?? "Everyone", cancelled: e.cancelledAt !== null, cancelWords: e.cancelWords, revision: e.revision,
    startsOn: e.startsOn, endsOn: e.endsOn, allDay: e.allDay, startsAt: e.startsAt && clockOf(e.startsAt), endsAt: e.endsAt && clockOf(e.endsAt),
  };
}

/** The club events this family may see that touch these days, soonest first; a cancelled one only until its day has passed. */
async function clubEventsFor(familyId: AppFamilyId, from: string, to: string, today: string): Promise<ClubItem[]> {
  const rows = await db.select().from(clubEvent)
    .where(and(seenBy(familyId), lte(clubEvent.startsOn, to), gte(clubEvent.endsOn, from)))
    .orderBy(asc(clubEvent.startsOn), asc(clubEvent.startsAt), asc(clubEvent.createdAt), asc(clubEvent.id));
  const shown = rows.filter((e) => e.cancelledAt === null || e.endsOn >= today);
  const words = await forWords(shown);
  return shown.map((e) => clubItem(e, words));
}

/** The family's own places on shifts on these days, on shifts and events still on, only while their student is still in the family. */
async function signupsFor(who: CalendarReader, from: string, to: string): Promise<SignupItem[]> {
  const mine = await db.select({ s: volunteerSignup, shift: volunteerShift, event: volunteerEvent }).from(volunteerSignup)
    .innerJoin(volunteerShift, eq(volunteerShift.id, volunteerSignup.shiftId)).innerJoin(volunteerEvent, eq(volunteerEvent.id, volunteerShift.eventId))
    .where(and(eq(volunteerSignup.familyId, who.familyId), isNull(volunteerSignup.cancelledAt), isNull(volunteerShift.cancelledAt), isNull(volunteerEvent.cancelledAt),
      gte(volunteerEvent.onDate, from), lte(volunteerEvent.onDate, to)))
    .orderBy(asc(volunteerEvent.onDate), asc(volunteerShift.startsAt), asc(volunteerSignup.createdAt));
  // A student who has moved to another family, or is no longer active, takes their places with them.
  const stillOurs = await studentsStillIn(who.familyId, mine.flatMap(({ s }) => (s.studentId ? [s.studentId] : [])));
  return mine.filter(({ s }) => s.studentId === null || stillOurs.has(String(s.studentId))).map(({ s, shift, event }) => {
    const you = s.fillerKind === "guardian" && s.fillerParentId === who.parentId;
    const what = shift.role ?? event.name;
    // A shift that ends at or before its start runs into the next morning, as the Volunteer pages read it.
    const start = clockOf(shift.startsAt), end = clockOf(shift.endsAt);
    return {
      type: "signup" as const, key: `signup-${s.id}`, title: you ? `You're signed up: ${what}` : `${s.fillerName} is signed up: ${what}`,
      eventName: event.name, place: event.location, who: you ? "You" : s.fillerName,
      startsOn: event.onDate, endsOn: end <= start ? nextDay(event.onDate) : event.onDate, allDay: false, startsAt: start, endsAt: end,
    };
  });
}

/** The family's due dates on these days, from its own standing in the current season: done, waived or to do, in words. */
async function dueDatesFor(who: CalendarReader, from: string, to: string): Promise<DueItem[]> {
  const season = await loadMySeason(who);
  if (!season) return [];
  const lines = season.steps.flatMap((step) => [
    ...step.family.map((l) => ({ l, title: `${l.title} due`, subject: "family" })),
    ...step.students.flatMap((s) => s.lines.map((l) => ({ l, title: `${l.title} due for ${s.name}`, subject: String(s.id) }))),
  ]);
  const ids = [...new Set(lines.map((x) => x.l.requirementId))];
  // The due dates of the family's own requirements: the standing leaves a date off a line that is done.
  const dates = ids.length === 0 ? [] : await db.select({ id: requirement.id, dueOn: requirement.dueOn }).from(requirement).where(inArray(requirement.id, ids));
  const dueOn = new Map(dates.map((d) => [d.id, d.dueOn]));
  return lines.flatMap(({ l, title, subject }, n) => {
    const on = dueOn.get(l.requirementId);
    if (!on || on < from || on > to) return [];
    return [{ type: "due" as const, key: `due-${n}-${subject === "family" ? "f" : "s"}`, title, requirementKind: l.kind, state: l.state, stateWords: STATE_WORDS[l.state],
      href: DUE_HREF[l.kind] ?? "/season", ...allDayOn(on) }];
  });
}

/**
 * The dates the plugins that are on add for this family on these days (`calendar.items`), as due dates: words and where
 * they open. Each is checked again here: a day in range, in the form a day takes, and a key of the plugin's own.
 */
async function pluginDatesFor(familyId: AppFamilyId, from: string, to: string): Promise<DueItem[]> {
  const items = await pluginCalendarItems({ familyId, from, to });
  return items.filter((i) => /^\d{4}-\d{2}-\d{2}$/.test(i.on) && i.on >= from && i.on <= to).map((i) => ({
    type: "due" as const, key: `plugin-${i.key}`, title: i.title, requirementKind: i.kind, state: i.state, stateWords: i.stateWords, href: i.href, ...allDayOn(i.on),
  }));
}

const order = (a: CalendarItem, b: CalendarItem) =>
  a.startsOn.localeCompare(b.startsOn) || Number(b.allDay) - Number(a.allDay) || (a.startsAt ?? "").localeCompare(b.startsAt ?? "");

/**
 * Everything on this family's calendar that touches the days from `from` to `to` (YYYY-MM-DD, the club's dates), by
 * day: the club events it may see, its own sign-ups, its due dates and the plugins' dates for it. Nothing for a family
 * whose record is not active.
 */
export async function myCalendar(who: CalendarReader, from: string, to: string): Promise<CalendarItem[]> {
  const familyId = await activeFamilyOf(who.familyId);
  if (familyId === null) return [];
  const today = await clubToday();
  const [club, signups, due, plugins] = await Promise.all([clubEventsFor(familyId, from, to, today), signupsFor({ ...who, familyId }, from, to),
    dueDatesFor({ ...who, familyId }, from, to), pluginDatesFor(familyId, from, to)]);
  return [...club, ...signups, ...due, ...plugins].sort(order);
}

/**
 * One club event, found among the events this family may see; null for any other id, an event that doesn't exist, one
 * cancelled whose day has passed, or a family whose record is not active: the page answers each the same, Not found.
 */
export async function myClubEvent(who: Pick<CalendarReader, "familyId">, id: unknown): Promise<ClubItem | null> {
  if (!isUuid(id)) return null;
  const familyId = await activeFamilyOf(who.familyId);
  if (familyId === null) return null;
  const [e] = await db.select().from(clubEvent).where(and(eq(clubEvent.id, id), seenBy(familyId)));
  if (!e || (e.cancelledAt !== null && e.endsOn < (await clubToday()))) return null;
  return clubItem(e, await forWords([e]));
}
