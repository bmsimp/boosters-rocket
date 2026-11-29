/**
 * A calendar file (iCalendar, RFC 5545) for one sign-up, as text: one event with the shift's start and end in UTC, so
 * every calendar shows it at the right moment wherever the reader is. Its UID is the sign-up's, and SEQUENCE the
 * shift's revision, so a later copy (sent when staff change the time or place) replaces the first in the reader's
 * calendar. Pure: the caller passes every value. Written with ical-generator (the calendar spec, section 7), as the
 * family's feed is (src/lib/calendar/ics.ts), so staff's words and names go in through the library's escaping, as text.
 * It is sent only to the guardian whose sign-up it is, attached as `volunteer-shift.ics` (a fixed name: no one's words
 * in it).
 */
import ical, { ICalCalendarMethod, ICalEventStatus } from "ical-generator";

export type CalendarShift = {
  signupId: string; revision: number; start: Date; end: Date; stamp: Date;
  summary: string; location: string; description: string; cancelled?: boolean;
};

// The club event emails' calendar file (src/lib/calendar/mail-file.ts) is still written by hand, with these three.

/** Text escaped for an iCalendar value: backslash, semicolon, comma and line breaks. */
export const icsText = (s: string): string => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n");

/** An instant as iCalendar's UTC form: 20261121T000000Z. */
export const icsInstant = (d: Date): string => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/** Lines longer than 75 octets folded onto continuation lines that start with a space, never splitting a character. */
export function foldLine(line: string): string {
  const out: string[] = [];
  let current = "", size = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, "utf8");
    if (size + n > (out.length === 0 ? 75 : 74)) { out.push(current); current = ""; size = 0; }
    current += ch; size += n;
  }
  out.push(current);
  return out.join("\r\n ");
}

export function calendarFile(s: CalendarShift): string {
  const cal = ical({ prodId: { company: "Boosters Rocket", product: "Volunteer sign-up", language: "EN" }, method: s.cancelled ? ICalCalendarMethod.CANCEL : ICalCalendarMethod.PUBLISH });
  cal.createEvent({
    id: `volunteer-signup-${s.signupId}@booster-rocket`, sequence: s.revision, stamp: s.stamp, start: s.start, end: s.end,
    summary: s.summary, location: s.location, description: s.description,
    status: s.cancelled ? ICalEventStatus.CANCELLED : ICalEventStatus.CONFIRMED,
  });
  // Ended by a line break, as every iCalendar line is (RFC 5545, 3.1); the library leaves the last one off.
  return `${cal.toString()}\r\n`;
}
