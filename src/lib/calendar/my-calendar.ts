// Privacy: the one reader of a family's calendar (docs/superpowers/specs/2026-11-29-calendar-design.md, section 3).
// The family is given by the caller from the session (ctx.familyId, on a page) or, in slice C3, from a calendar link's
// own row; nothing in an address or a form names one. One event's page alone also goes by the person (ctx.parentId), as
// a message's does (seenByParent(), ../messages/audience.ts): someone emailed for one of their families opens the link
// while the other is showing (myClubEvent(), myOtherFamilies()). It reads only while the family's record is active, and only:
// the club events this family may see (./audience.ts), its own volunteer sign-ups (never who else filled a place), and
// its season's due dates for the students it covers (loadMySeason(), which drops a requirement covering nobody in the
// family, title and all); and the dates the plugins that are on add for it (`calendar.items`: QuickBooks' invoice due
// dates, slice C6), asked of the plugin with this family alone; and the days its students' lent pieces go back
// (../lent/my-lent.ts), counted and never named. Never another family, a staff note, a waiver's reason,
// an amount, or who else is in a group or a shift: each item carries a title and words, and the event's own id. It
// never imports a staff-only module (./staff.ts among them): tests/integration/page-guards.test.ts scans this file.
import "server-only";
import { and, asc, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { absenceMail, clubEvent, eventAbsence, eventAttendance, requirement, volunteerEvent, volunteerShift, volunteerSignup } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { activeFamilyOf, studentsStillIn } from "@/lib/families/session-family";
import { bringBackWords } from "@/lib/lent/family-words";
import { myLent, type MyLentRow } from "@/lib/lent/my-lent";
import { ownLines, SORTS_LENT, type ReturnAsked } from "@/lib/lent/return-rules";
import { myFamilyNames } from "@/lib/parents/my-family-names";
import { enterableGuardianRows } from "@/lib/parents/sessions";
import { loadMySeason } from "@/lib/seasons/my-season";
import type { LineState } from "@/lib/seasons/progress";
import { isUuid } from "@/lib/seasons/ids";
import { clubToday, getClubSettings } from "@/lib/settings/club";
import { clockOf, nextDay } from "@/lib/volunteer/clock";
import { pluginCalendarItems } from "@/plugins/index";
import { hasEnded, listOpen, maySay } from "./absence-rules";
import { toldName } from "./absence-told";
import { myForWords, myStudentsFor, seenBy } from "./audience";
import { KIND_WORDS, type ClubEventKind } from "./rules";

/** Whose calendar: the session's family, and the guardian looking (their own sign-ups read "You"). */
export type CalendarReader = { familyId: AppFamilyId; parentId: string };

type Timed = { startsOn: string; endsOn: string; allDay: boolean; startsAt: string | null; endsAt: string | null };
/**
 * For the family's calendar file alone (./ics.ts, which writes them as SEQUENCE and LAST-MODIFIED, so a calendar app
 * takes a renamed or moved item in place of the copy it holds): how many times the item has changed, and when it last
 * did. The pages never show them, and the views' items (src/app/(parent)/calendar/items.ts) never carry them.
 */
type Versioned = { modified?: Date };

/** A club event this family may see. A cancelled one stays until its last day has passed, marked so, with the club's words. */
export type ClubItem = Timed & Versioned & {
  type: "club"; id: string; title: string; kind: ClubEventKind; kindWords: string; place: string; details: string;
  /** "Everyone", or by name the event's groups that the family's own students are in, never another. */
  forWords: string;
  cancelled: boolean; cancelWords: string | null; revision: number;
};
/** A place on a volunteer shift the family holds, taken by the guardian looking ("You") or someone else in the family. */
export type SignupItem = Timed & Versioned & { type: "signup"; key: string; title: string; eventName: string; place: string; who: string; revision?: number };
/**
 * A season requirement's due date, for the family or one of its students, a date a plugin adds (an invoice's, kind
 * "payment"), or the day a student's lent pieces go back (kind "lent"), with where it stands in words.
 */
export type DueItem = Timed & Versioned & {
  type: "due"; key: string; title: string; requirementKind: string; state: LineState; stateWords: string; href: string;
  /**
   * A season's due date or a back-by day only: which it is, as record ids (`<requirement>:family` or
   * `<requirement>:<student>`; `lent:<student>:<day>`), for the file's UID, the same while the requirement stands
   * however it is renamed or moved, and while pieces of that day come back; and its SEQUENCE.
   */
  record?: string; sequence?: number;
};
export type CalendarItem = ClubItem | SignupItem | DueItem;

const STATE_WORDS: Record<LineState, string> = { done: "Done", waived: "Waived", todo: "To do" };
/** Where a due date opens: what it is due for. */
const DUE_HREF: Record<string, string> = { form: "/forms", volunteer: "/volunteer", payment: "/season", checklist: "/season", question: "/season/questions", return: "/family" };

const allDayOn = (onDate: string): Timed => ({ startsOn: onDate, endsOn: onDate, allDay: true, startsAt: null, endsAt: null });

type EventRow = typeof clubEvent.$inferSelect;
function clubItem(e: EventRow, words: Map<string, string>): ClubItem {
  return {
    type: "club", id: e.id, title: e.title, kind: e.kind, kindWords: KIND_WORDS[e.kind], place: e.place, details: e.details,
    forWords: words.get(e.id) ?? "Everyone", cancelled: e.cancelledAt !== null, cancelWords: e.cancelWords, revision: e.revision, modified: e.updatedAt,
    startsOn: e.startsOn, endsOn: e.endsOn, allDay: e.allDay, startsAt: e.startsAt && clockOf(e.startsAt), endsAt: e.endsAt && clockOf(e.endsAt),
  };
}

/** The club events this family may see that touch these days, soonest first; a cancelled one only until its day has passed. */
async function clubEventsFor(familyId: AppFamilyId, from: string, to: string, today: string): Promise<ClubItem[]> {
  const rows = await db.select().from(clubEvent)
    .where(and(seenBy(familyId), lte(clubEvent.startsOn, to), gte(clubEvent.endsOn, from)))
    .orderBy(asc(clubEvent.startsOn), asc(clubEvent.startsAt), asc(clubEvent.createdAt), asc(clubEvent.id));
  const shown = rows.filter((e) => e.cancelledAt === null || e.endsOn >= today);
  const words = await myForWords(shown, [familyId]);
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
      // The shift's revision, as its emailed file gives it (src/lib/volunteer/notices.ts), so the two never disagree.
      revision: shift.revision, modified: latest(shift.updatedAt, event.updatedAt, s.createdAt),
      startsOn: event.onDate, endsOn: end <= start ? nextDay(event.onDate) : event.onDate, allDay: false, startsAt: start, endsAt: end,
    };
  });
}

const latest = (...at: Date[]): Date => new Date(Math.max(...at.map((d) => d.getTime())));

/**
 * The family's due dates on these days, from its own standing in the current season: done, waived or to do, in words;
 * and `returns`, what it asks its students to bring back, which speaks for the pieces due the same day (bringBackFor()).
 */
async function dueDatesFor(who: CalendarReader, from: string, to: string): Promise<{ due: DueItem[]; returns: ReturnAsked[] }> {
  const season = await loadMySeason(who);
  if (!season) return { due: [], returns: [] };
  const lines = season.steps.flatMap((step) => [
    ...step.family.map((l) => ({ l, title: `${l.title} due`, subject: "family" })),
    ...step.students.flatMap((s) => s.lines.map((l) => ({ l, title: `${l.title} due for ${s.name}`, subject: String(s.id) }))),
  ]);
  const ids = [...new Set(lines.map((x) => x.l.requirementId))];
  // The due dates of the family's own requirements: the standing leaves a date off a line that is done.
  const dates = ids.length === 0 ? [] : await db.select({ id: requirement.id, dueOn: requirement.dueOn, returnOf: requirement.returnOf, createdAt: requirement.createdAt, updatedAt: requirement.updatedAt })
    .from(requirement).where(inArray(requirement.id, ids));
  const byId = new Map(dates.map((d) => [d.id, d]));
  const returns = lines.flatMap(({ l, subject }): ReturnAsked[] => {
    const r = byId.get(l.requirementId);
    return r?.returnOf ? [{ studentId: subject, returnOf: r.returnOf, dueOn: r.dueOn, required: l.required, waived: l.state === "waived" }] : [];
  });
  const seen = new Set<string>();
  const due = lines.flatMap(({ l, title, subject }, n) => {
    const r = byId.get(l.requirementId), on = r?.dueOn;
    const record = `${l.requirementId}:${subject}`;
    if (!r || !on || on < from || on > to || seen.has(record)) return [];
    seen.add(record);
    // Its SEQUENCE: the seconds from the requirement's making to its last change, so it only ever goes up as staff
    // rename it or move its day, and starts at 0.
    const sequence = Math.max(0, Math.floor((r.updatedAt.getTime() - r.createdAt.getTime()) / 1000));
    return [{ type: "due" as const, key: `due-${n}-${subject === "family" ? "f" : "s"}`, title, requirementKind: l.kind, state: l.state, stateWords: STATE_WORDS[l.state],
      href: DUE_HREF[l.kind] ?? "/season", record, sequence, modified: r.updatedAt, ...allDayOn(on) }];
  });
  return { due, returns };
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

/**
 * The days the family's lent pieces go back: one line for each student and day, gone once nothing of that day is out. It
 * leaves out the pieces a return requirement due that day speaks for (ownLines()): that due date is on the calendar. The
 * record says which sorts are left out, so a line keeps its identity, and its version only goes up, while they stay the
 * same: a calendar app sees another line when a requirement starts or stops speaking, never an old version of this one.
 */
async function bringBackFor(familyId: AppFamilyId, from: string, to: string, returns: readonly ReturnAsked[]): Promise<DueItem[]> {
  const days = new Map<string, { on: string; pieces: MyLentRow[] }>();
  for (const p of ownLines(await myLent(familyId), returns, "calendar")) {
    if (p.backBy === null || p.backBy < from || p.backBy > to) continue;
    const spokenFor = SORTS_LENT.filter((sort) => ownLines([{ ...p, sort }], returns, "calendar").length === 0);
    const record = ["lent", p.studentId, p.backBy, ...spokenFor].join(":"), day = days.get(record) ?? { on: p.backBy, pieces: [] };
    day.pieces.push(p);
    days.set(record, day);
  }
  return [...days].map(([record, { on, pieces }], n) => ({ type: "due" as const, key: `lent-${n}`, title: bringBackWords(pieces[0]!.call, pieces.length), requirementKind: "lent",
    state: "todo" as const, stateWords: STATE_WORDS.todo, href: "/family", record, sequence: pieces[0]!.sequence, modified: pieces[0]!.modified, ...allDayOn(on) }));
}

const order = (a: CalendarItem, b: CalendarItem) =>
  a.startsOn.localeCompare(b.startsOn) || Number(b.allDay) - Number(a.allDay) || (a.startsAt ?? "").localeCompare(b.startsAt ?? "");

/**
 * Everything on this family's calendar that touches the days from `from` to `to` (YYYY-MM-DD, the club's dates), by
 * day: the club events it may see, its own sign-ups, its due dates, the plugins' dates for it and the days its lent pieces go back. Nothing for a family
 * whose record is not active.
 */
export async function myCalendar(who: CalendarReader, from: string, to: string): Promise<CalendarItem[]> {
  const familyId = await activeFamilyOf(who.familyId);
  if (familyId === null) return [];
  const today = await clubToday();
  const [club, signups, { due, returns }, plugins] = await Promise.all([clubEventsFor(familyId, from, to, today), signupsFor({ ...who, familyId }, from, to),
    dueDatesFor({ ...who, familyId }, from, to), pluginDatesFor(familyId, from, to)]);
  const back = await bringBackFor(familyId, from, to, returns);
  return [...club, ...signups, ...due, ...plugins, ...back].sort(order);
}

/** The person's guardian rows in families other than the one showing, by the rows that count at the gate, in the chooser's order. */
const otherRows = async (who: CalendarReader) => (await enterableGuardianRows(who.parentId)).filter((r) => r.familyId !== who.familyId);

/**
 * One club event, found among the events the family showing may see, else among those of the person's other families,
 * so an emailed link opens whichever is showing; its groups are named for the family it was found for. Null for any
 * other id, an event that doesn't exist, one cancelled whose day has passed, or a family showing whose record is not
 * active: the page answers each the same, Not found.
 */
export async function myClubEvent(who: CalendarReader, id: unknown): Promise<ClubItem | null> {
  if (!isUuid(id)) return null;
  const familyId = await activeFamilyOf(who.familyId);
  if (familyId === null) return null;
  const seenByAny = async (families: AppFamilyId[]): Promise<ClubItem | null> => {
    if (families.length === 0) return null;
    const [e] = await db.select().from(clubEvent).where(and(eq(clubEvent.id, id), or(...families.map((f) => seenBy(f)))));
    if (!e || (e.cancelledAt !== null && e.endsOn < (await clubToday()))) return null;
    return clubItem(e, await myForWords([e], families));
  };
  return (await seenByAny([familyId])) ?? seenByAny((await otherRows(who)).map((r) => r.familyId));
}

/** One of the family's own students on Who can't make it. */
export type MyAnswer = {
  studentId: string; name: string; out: boolean;
  /** The reason either guardian wrote, for the family itself and staff alone. */
  reason: string | null;
  /** The email about it is on its way, or went, to the person named, who may still be told. */
  emailing: boolean;
  /** It was said for a day the event has moved from, so they are expected again. */
  dayMoved: boolean;
};
/**
 * What the event's page says of the family's own students (docs/superpowers/specs/2026-12-22-cant-make-it-design.md,
 * section 2). `ask`: Who can't make it; while `open` every student the event is for, with `told` the person each answer is
 * emailed to, and once the event has started only those who were said to be out. `came`: Who came, once the event has
 * ended and staff have marked them; `mayCorrect` while staff can still change it.
 */
export type MyAnswers =
  | { card: "ask"; open: boolean; told: string | null; students: MyAnswer[] }
  | { card: "came"; mayCorrect: boolean; students: { studentId: string; name: string; came: boolean; saidOut: boolean }[] };

/**
 * The family's own students on one event that asks, or null when there is nothing to say: an event this family may not
 * see, one that doesn't ask or is cancelled, or none of its students the event is for. Never another family's student,
 * how many are out, or a mark before the event has ended.
 */
export async function myEventAnswers(who: Pick<CalendarReader, "familyId">, id: unknown, now: Date = new Date()): Promise<MyAnswers | null> {
  if (!isUuid(id)) return null;
  const familyId = await activeFamilyOf(who.familyId);
  if (familyId === null) return null;
  const [e] = await db.select().from(clubEvent).where(and(eq(clubEvent.id, id), seenBy(familyId)));
  if (!e || !e.asksAbsence || e.cancelledAt !== null) return null;
  const mine = await myStudentsFor(familyId, e.id);
  if (mine.length === 0) return null;
  const ids = mine.map((s) => s.id);
  // With the email made in the same press (its row has the same time), to the person the event names now, unless it failed for good.
  const said = await db.select({ studentId: eventAbsence.studentId, reason: eventAbsence.reason, dayMovedAt: eventAbsence.dayMovedAt, mailId: absenceMail.id })
    .from(eventAbsence).leftJoin(absenceMail, and(eq(absenceMail.eventId, eventAbsence.eventId), eq(absenceMail.studentId, eventAbsence.studentId), eq(absenceMail.kind, "said"),
      ne(absenceMail.status, "failed"), e.absenceToldTo === null ? sql`false` : eq(absenceMail.toStaffId, e.absenceToldTo), gte(absenceMail.createdAt, eventAbsence.saidAt)))
    .where(and(eq(eventAbsence.eventId, e.id), inArray(eventAbsence.studentId, ids)));
  const saidOf = new Map(said.map((r) => [String(r.studentId), r]));
  const isOut = (studentId: string) => saidOf.get(studentId)?.dayMovedAt === null;
  const zone = (await getClubSettings()).timeZone;
  const kept = listOpen(e, now, zone);
  if (hasEnded(e, now, zone)) {
    const marks = await db.select({ studentId: eventAttendance.studentId, came: eventAttendance.came }).from(eventAttendance)
      .where(and(eq(eventAttendance.eventId, e.id), inArray(eventAttendance.studentId, ids)));
    const cameOf = new Map(marks.map((m) => [String(m.studentId), m.came]));
    const marked = mine.flatMap((s) => { const came = cameOf.get(String(s.id)); return came === undefined ? [] : [{ studentId: String(s.id), name: s.name, came, saidOut: isOut(String(s.id)) }]; });
    if (marked.length > 0) return { card: "came", mayCorrect: kept, students: marked };
  }
  const open = maySay(e, now, zone);
  const told = open ? await toldName(e.absenceToldTo) : null;
  const students = mine.map((s): MyAnswer => {
    const row = saidOf.get(String(s.id)), out = isOut(String(s.id));
    return { studentId: String(s.id), name: s.name, out, reason: out && kept ? row!.reason : null, emailing: out && told !== null && row!.mailId !== null, dayMoved: open && !!row && !out };
  }).filter((s) => open || s.out);
  return students.length === 0 ? null : { card: "ask", open, told, students };
}

/** One of the person's other families on an event still open to answers: where each of its students stands, to read alone. */
export type OtherFamily = { guardianId: string; name: string; students: Pick<MyAnswer, "studentId" | "name" | "out" | "dayMoved">[] };

/**
 * The person's families other than the one showing whose students this event asks about and can still be answered for,
 * by name as the chooser says it. The presses take the family from the session, so the page offers to switch to one
 * (its own guardian row, which chooseFamily() checks again) and never an answer from here; a reason isn't among them.
 */
export async function myOtherFamilies(who: CalendarReader, id: unknown, now: Date = new Date()): Promise<OtherFamily[]> {
  const found: OtherFamily[] = [];
  const rows = await enterableGuardianRows(who.parentId);
  for (const row of rows.filter((r) => r.familyId !== who.familyId)) {
    const a = await myEventAnswers({ familyId: row.familyId }, id, now);
    if (a?.card !== "ask" || !a.open) continue;
    found.push({ guardianId: row.id, name: "", students: a.students.map(({ studentId, name, out, dayMoved }) => ({ studentId, name, out, dayMoved })) });
  }
  if (found.length === 0) return found;
  // Named among all of them, as the chooser and "Viewing" are, so two of one name keep their numbers.
  const names = await myFamilyNames(who.parentId, rows.map((r) => r.id));
  return found.map((f) => ({ ...f, name: names.get(f.guardianId)! }));
}
