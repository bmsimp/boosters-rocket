/**
 * Club events as pure functions (docs/superpowers/specs/2026-11-29-calendar-design.md, section 2): the words of a
 * kind, what staff send checked and cleaned, the days a weekly repeat makes, and an event's time in words. An event's
 * day and times are the club's own wall-clock time, as a volunteer shift's are (src/lib/volunteer/clock.ts). Nothing
 * here reads the clock or the database: callers pass the club's today. Both the staff pages and the parent's reader
 * use it, so it reads nothing of any family.
 */
import { CLUB_EVENT_KINDS } from "./kinds";
import { isCalendarDate } from "@/lib/seasons/progress";
import { clockOf, clockWords, dateWords, daysAfter, isClockTime } from "@/lib/volunteer/clock";

export type ClubEventKind = (typeof CLUB_EVENT_KINDS)[number];
export const isClubEventKind = (v: unknown): v is ClubEventKind => typeof v === "string" && (CLUB_EVENT_KINDS as readonly string[]).includes(v);

/** A kind in the words a page shows beside its icon. */
export const KIND_WORDS: Record<ClubEventKind, string> = { practice: "Practice", game: "Game", concert: "Concert", meeting: "Meeting", other: "Other" };

export const TITLE_MAX = 120;
export const PLACE_MAX = 200;
export const DETAILS_MAX = 2000;
export const NOTE_MAX = 500;
export const CANCEL_WORDS_MAX = 500;
/** The most days one event can last (band camp is a week or two). */
export const DAYS_MAX = 31;
/** A weekly repeat makes at most a year of events. */
export const REPEATS_MAX = 53;
/** The most groups one event can be for. */
export const GROUPS_MAX = 50;

/** Who an event is for: every family, or the families with an active student in one of these groups (src/lib/calendar/audience.ts). */
export type Audience = { audience: "everyone"; groupIds: string[] } | { audience: "groups"; groupIds: string[] };

/** The Who it's for choice of an event's, a message's or a club file's form: Everyone, or at least one group; else why not, in words. */
export function checkAudience(audience: string, ticked: readonly string[]): { ok: true; value: Audience } | { ok: false; error: string } {
  if (audience === "everyone") return { ok: true, value: { audience: "everyone", groupIds: [] } };
  if (audience !== "groups") return { ok: false, error: "Choose who it's for." };
  const groupIds = [...new Set(ticked)];
  if (groupIds.length === 0) return { ok: false, error: "Tick at least one group, or choose Everyone." };
  if (groupIds.length > GROUPS_MAX) return { ok: false, error: `Choose ${GROUPS_MAX} groups at most.` };
  return { ok: true, value: { audience: "groups", groupIds } };
}

/** What the Add an event and Change this event form sends: every field a string or a tick, as typed. */
export type EventInput = {
  title: string; kind: string; startsOn: string;
  /** The last day of an event over several days; "" for one day. */
  endsOn: string;
  allDay: boolean; startsAt: string; endsAt: string;
  place: string; details: string; staffNote: string;
  /** The last week's day of a weekly repeat; "" for one that doesn't repeat. Only an added event repeats. */
  repeatsUntil: string;
  /** Who it's for: "everyone", or "groups" with the groups ticked (their ids, checked again in the write). */
  audience: string; groupIds: string[];
  /** Whether it asks families to say if a student can't make it, and the staff member emailed each time ("" for nobody). Left out: it doesn't ask. */
  asksAbsence?: boolean; absenceToldTo?: string;
};

/** Whether an event asks who can't make it, and whom each answer is emailed to: a staff member's id, or null for nobody. */
export type Asks = { asksAbsence: boolean; absenceToldTo: string | null };

/** An event's facts as they are stored. */
export type EventFacts = {
  title: string; kind: ClubEventKind; startsOn: string; endsOn: string; allDay: boolean;
  startsAt: string | null; endsAt: string | null; place: string; details: string; staffNote: string;
};

export type Checked = { ok: true; value: EventFacts; repeats: string[]; audience: Audience; asks: Asks } | { ok: false; errors: string[] };

const line = (raw: string) => raw.trim().replace(/\s+/g, " ");
const lines = (raw: string) => raw.replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/[ \t]+/g, " ").trimEnd()).join("\n").trim();

/** The number of days from one calendar date to another (0 for the same day). */
export function daysBetween(from: string, to: string): number {
  const at = (d: string) => { const [y, m, day] = d.split("-").map(Number) as [number, number, number]; return Date.UTC(y, m - 1, day); };
  return Math.round((at(to) - at(from)) / 86_400_000);
}

/**
 * What staff sent for an event, checked and cleaned, with the first day of each week a repeat adds after it. Every
 * refusal is a sentence saying what to put right. `today` is the club's date: a new event, and a changed one, are
 * never in the past. `startedOn`, for a change: the event's first day as it is stored, which may stay where it is
 * once the event has begun (band camp's Wednesday change of place), so long as its last day hasn't passed.
 */
export function checkEvent(input: EventInput, today: string, o: { repeats: boolean; startedOn?: string }): Checked {
  const errors: string[] = [];
  const title = line(input.title), place = line(input.place), details = lines(input.details), staffNote = line(input.staffNote);
  if (!title) errors.push("Give the event a title.");
  else if (title.length > TITLE_MAX) errors.push(`Make the title ${TITLE_MAX} characters or fewer.`);
  if (!isClubEventKind(input.kind)) errors.push("Choose what kind of event it is.");
  if (place.length > PLACE_MAX) errors.push(`Make the place ${PLACE_MAX} characters or fewer.`);
  if (details.length > DETAILS_MAX) errors.push(`Make the details for families ${DETAILS_MAX} characters or fewer.`);
  if (staffNote.length > NOTE_MAX) errors.push(`Make the note for staff ${NOTE_MAX} characters or fewer.`);

  const startsOn = input.startsOn;
  const endsOn = input.endsOn === "" ? startsOn : input.endsOn;
  const daysOk = isCalendarDate(startsOn) && isCalendarDate(endsOn);
  if (!isCalendarDate(startsOn)) errors.push("Choose the day it is on.");
  else if (startsOn < today && startsOn !== o.startedOn) errors.push("Choose a day that hasn't passed.");
  if (input.endsOn !== "" && !isCalendarDate(input.endsOn)) errors.push("Choose the last day as a day on the calendar, or leave it empty for one day.");
  else if (daysOk && endsOn < startsOn) errors.push("Make the last day the first day or later.");
  else if (daysOk && daysBetween(startsOn, endsOn) >= DAYS_MAX) errors.push(`Make it last ${DAYS_MAX} days at most.`);
  else if (daysOk && startsOn < today && startsOn === o.startedOn && endsOn < today) errors.push("Choose a last day that hasn't passed.");

  let startsAt: string | null = null, endsAt: string | null = null;
  if (!input.allDay) {
    if (!isClockTime(input.startsAt) || !isClockTime(input.endsAt)) errors.push("Enter when it starts and ends, or tick All day.");
    else if (daysOk && endsOn === startsOn && input.endsAt <= input.startsAt) errors.push("Make it end after it starts, or give it a last day.");
    else { startsAt = input.startsAt; endsAt = input.endsAt; }
  }

  const repeats: string[] = [];
  if (input.repeatsUntil !== "") {
    if (!o.repeats) errors.push("Only a new event can repeat.");
    else if (!isCalendarDate(input.repeatsUntil)) errors.push("Choose the day of the last one as a day on the calendar.");
    else if (isCalendarDate(startsOn) && input.repeatsUntil < daysAfter(startsOn, 7)) errors.push("Make the last one at least a week after the first.");
    else if (isCalendarDate(startsOn)) {
      // Stopped one past the most, so a far-off day costs nothing before it is refused.
      for (let week = 1; repeats.length < REPEATS_MAX && daysAfter(startsOn, 7 * week) <= input.repeatsUntil; week += 1) repeats.push(daysAfter(startsOn, 7 * week));
      if (repeats.length + 1 > REPEATS_MAX) errors.push("Make the last one within a year of the first.");
    }
  }
  const whoFor = checkAudience(input.audience, input.groupIds);
  const audience: Audience = whoFor.ok ? whoFor.value : { audience: "everyone", groupIds: [] };
  if (!whoFor.ok) errors.push(whoFor.error);

  // The person is read again in the write (./absence-told.ts); an event that doesn't ask emails nobody.
  const asks: Asks = { asksAbsence: input.asksAbsence === true, absenceToldTo: (input.asksAbsence === true && input.absenceToldTo) || null };

  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { title, kind: input.kind as ClubEventKind, startsOn, endsOn, allDay: input.allDay, startsAt, endsAt, place, details, staffNote }, repeats, audience, asks };
}

/** The same event, moved by a number of days: a repeat of a week. */
export const movedBy = (e: EventFacts, days: number): EventFacts => ({ ...e, startsOn: daysAfter(e.startsOn, days), endsOn: daysAfter(e.endsOn, days) });

/** Whether two versions of an event differ in what families are emailed about: the day, the times or the place. */
export const whenOrWhereChanged = (a: Pick<EventFacts, "startsOn" | "endsOn" | "allDay" | "startsAt" | "endsAt" | "place">, b: typeof a): boolean =>
  a.startsOn !== b.startsOn || a.endsOn !== b.endsOn || a.allDay !== b.allDay || (a.startsAt && clockOf(a.startsAt)) !== (b.startsAt && clockOf(b.startsAt))
  || (a.endsAt && clockOf(a.endsAt)) !== (b.endsAt && clockOf(b.endsAt)) || a.place !== b.place;

/**
 * Whether two versions of an event differ in anything a family's calendar shows of it, so its revision (the feed's
 * SEQUENCE) goes up and a calendar app takes the new copy, renamed or moved, in place of the one it holds: the day,
 * the times, the place, the title, the kind, the details, or who it's for (its groups' ids, in any order). Never the
 * note for staff, which no calendar shows.
 */
export function shownChanged(a: EventFacts & { audience: string; groupIds: readonly string[] }, b: typeof a): boolean {
  const groups = (g: readonly string[]) => [...g].sort().join(",");
  return whenOrWhereChanged(a, b) || a.title !== b.title || a.kind !== b.kind || a.details !== b.details
    || a.audience !== b.audience || groups(a.groupIds) !== groups(b.groupIds);
}

type When = Pick<EventFacts, "startsOn" | "endsOn" | "allDay" | "startsAt" | "endsAt">;

/**
 * An event's day and time in words: "Saturday, November 28, 2026, 7:00 pm to 9:30 pm", "…, all day", or its first and last
 * days. An outside calendar's event may have no end: its start alone, "…, 7:00 pm".
 */
export function whenWords(e: When): string {
  const oneDay = e.endsOn === e.startsOn;
  if (e.allDay) return oneDay ? `${dateWords(e.startsOn)}, all day` : `${dateWords(e.startsOn)} to ${dateWords(e.endsOn)}`;
  const from = clockWords(e.startsAt!);
  if (e.endsAt === null) return `${dateWords(e.startsOn)}, ${from}`;
  const to = clockWords(e.endsAt);
  return oneDay ? `${dateWords(e.startsOn)}, ${from} to ${to}` : `${dateWords(e.startsOn)}, ${from} to ${dateWords(e.endsOn)}, ${to}`;
}

/** An event's time of day in words, for a list that already says the day: "7:00 pm to 9:30 pm", "All day", or "7:00 pm" for one with no end. */
export function timeWords(e: When): string {
  if (e.allDay) return "All day";
  if (e.endsAt === null) return clockWords(e.startsAt!);
  return e.endsOn === e.startsOn ? `${clockWords(e.startsAt!)} to ${clockWords(e.endsAt)}` : `${clockWords(e.startsAt!)} to ${dateWords(e.endsOn)}, ${clockWords(e.endsAt)}`;
}

/** Whether an event's last day is before the club's today: it can no longer be changed or cancelled. */
export const isPast = (e: Pick<EventFacts, "endsOn">, today: string): boolean => e.endsOn < today;

/**
 * The staff event page's line on the last email to families about the event (lastEventMail(), ./mail.ts), in counts
 * only: "The cancel email to families: 58 sent, 2 waiting, 1 failed." An event cancelled with no email whose last was
 * a change's says so, so the counts never read as the cancel's. Then what to do about it, in one sentence: any failed
 * address won't be tried again, and while the club's email is off what waits stays waiting.
 */
export function mailCountWords(m: { kind: "cancelled" | "changed"; sent: number; waiting: number; failed: number }, o: { eventCancelled?: boolean; emailOff?: boolean } = {}): string {
  const what = m.kind === "cancelled" ? "The cancel email to families" : o.eventCancelled ? "The change email from before it was cancelled" : "The change email to families";
  const next = m.failed > 0 ? " Tell anyone it didn't reach another way." : m.waiting > 0 && o.emailOff ? " Email to families is off, so these wait until it's on again." : "";
  return `${what}: ${m.sent} sent, ${m.waiting} waiting, ${m.failed} failed.${next}`;
}
