/**
 * "Maya can't make it", and who came, as pure functions (docs/superpowers/specs/2026-12-22-cant-make-it-design.md): when
 * a family may say it, when staff may mark who came, when a family reads the mark, and the words of each. Nothing here
 * reads the clock or the database: callers pass the instant and the club's zone. The parent's pages, the staff's and the
 * mail all use it, so it reads nothing of any family.
 */
import { clockWords, daysAfter, nextDay, wallTimeToInstant } from "@/lib/volunteer/clock";
import type { EventFacts } from "./rules";

export type AbsenceWhen = Pick<EventFacts, "startsOn" | "endsOn" | "allDay" | "startsAt" | "endsAt">;

/** A reason is one short line of at most this many characters (`event_absence_reason_length`). */
export const REASON_MAX = 200;
/** Staff may mark who came, and a reason is kept, until this many days after the event's last day. */
export const LIST_DAYS = 14;
/** What families said and who came are kept this many days after the event's last day: a year. */
export const ATTENDANCE_DAYS = 365;

/** When an event starts: its time on the club's clock, or the beginning of its first day when it is all day. */
export const startsAtInstant = (e: AbsenceWhen, zone: string): Date => wallTimeToInstant(e.startsOn, e.startsAt ?? "00:00", zone);
/** When an event has ended: its end on the club's clock, or the end of its last day when it is all day. */
export const endsAtInstant = (e: AbsenceWhen, zone: string): Date => (e.allDay ? wallTimeToInstant(nextDay(e.endsOn), "00:00", zone) : wallTimeToInstant(e.endsOn, e.endsAt!, zone));

/** Whether a family may still say it, take it back or write a reason: until the event starts, or the end of the first day of an all-day one. */
export const maySay = (e: AbsenceWhen, now: Date, zone: string): boolean =>
  now.getTime() < (e.allDay ? wallTimeToInstant(nextDay(e.startsOn), "00:00", zone) : startsAtInstant(e, zone)).getTime();

export const hasEnded = (e: AbsenceWhen, now: Date, zone: string): boolean => now.getTime() >= endsAtInstant(e, zone).getTime();

/** Whether the event's list is still open to changes, and its reasons still kept, on the club's date: up to 14 days after its last day. */
export const listOpen = (e: Pick<AbsenceWhen, "endsOn">, now: Date, zone: string): boolean =>
  now.getTime() < wallTimeToInstant(daysAfter(e.endsOn, LIST_DAYS + 1), "00:00", zone).getTime();

/** Whether staff may mark who came: from the moment the event starts (its first day, when all day) until the list closes. */
export const mayMark = (e: AbsenceWhen, now: Date, zone: string): boolean => now.getTime() >= startsAtInstant(e, zone).getTime() && listOpen(e, now, zone);

/**
 * How a student starts on Mark who came: as they were marked; ticked, or not for one said to be out, while nobody has
 * been marked; and null, not marked, once anyone has been, or when they joined after the event had ended.
 */
export const startingMark = (s: { came: boolean | null; out: boolean; joinedAt: Date }, anyMarked: boolean, endedAt: Date): boolean | null =>
  s.came ?? (anyMarked || s.joinedAt.getTime() >= endedAt.getTime() ? null : !s.out);

/** A calendar date as these pages and emails say it, without its year: "Thursday, January 14". */
export function dayWords(onDate: string): string {
  const [y, m, d] = onDate.split("-").map(Number) as [number, number, number];
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** An event's start in words, for the staff's email: "Tuesday, January 12, 6:00 pm", or its day alone when all day. */
export const startWords = (e: AbsenceWhen): string => (e.startsAt === null ? dayWords(e.startsOn) : `${dayWords(e.startsOn)}, ${clockWords(e.startsAt)}`);

/** A reason as typed, on one line; null for an empty one, which takes the reason away. */
export const cleanReason = (raw: string): string | null => raw.trim().replace(/\s+/g, " ") || null;

/** "2 of 38 can't make it." */
export const outWords = (out: number, of: number): string => `${out} of ${of} can't make it.`;

/** A calendar date without its weekday or year: "January 12". */
export const monthDayWords = (onDate: string): string => dayWords(onDate).replace(/^[^,]+, /, "");

/** Where a family's student stands, on the parent's page. */
export const standingWords = (name: string, s: { out: boolean; dayMoved: boolean }): string =>
  s.out ? `The club knows ${name} can't make it.` : s.dayMoved ? `Expected. The day changed. If ${name} can't make the new one, please tell us again.` : "Expected";
