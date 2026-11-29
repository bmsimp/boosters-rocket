// The calendar file the mail about a cancelled or changed club event carries (the calendar spec, section 6; slice C5):
// iCalendar (RFC 5545) text, one VEVENT per event, each with the UID the family's calendar link gives it
// (`club-event-<id>@booster-rocket`, src/lib/calendar/ics.ts in slice C3), so opening the file changes the copy a
// calendar already holds. A change is PUBLISH with SEQUENCE the event's revision; a cancel is CANCEL with one more, as
// the volunteer cancel's file is (src/lib/volunteer/notices.ts). Pure: the caller passes every value. What goes in is
// the event's own title, place and the words for families, escaped as iCalendar text: never a staff note, never a family.
import { foldLine, icsInstant, icsText } from "@/lib/volunteer/calendar";
import { nextDay, wallTimeToInstant } from "@/lib/volunteer/clock";

export type MailFileEvent = {
  id: string; revision: number; title: string; place: string; details: string;
  startsOn: string; endsOn: string; allDay: boolean; startsAt: string | null; endsAt: string | null;
  cancelWords: string | null;
};

const day = (d: string) => d.replace(/-/g, "");

export function clubEventMailFile(events: readonly MailFileEvent[], o: { cancelled: boolean; timeZone: string; appUrl: string; stamp: Date }): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Boosters Rocket//Club event//EN", "CALSCALE:GREGORIAN", `METHOD:${o.cancelled ? "CANCEL" : "PUBLISH"}`];
  for (const e of events) {
    const timed = !e.allDay && e.startsAt && e.endsAt;
    const when = timed
      ? [`DTSTART:${icsInstant(wallTimeToInstant(e.startsOn, e.startsAt!, o.timeZone))}`, `DTEND:${icsInstant(wallTimeToInstant(e.endsOn, e.endsAt!, o.timeZone))}`]
      : [`DTSTART;VALUE=DATE:${day(e.startsOn)}`, `DTEND;VALUE=DATE:${day(nextDay(e.endsOn))}`];
    const description = o.cancelled ? `Cancelled.${e.cancelWords ? ` ${e.cancelWords}` : ""}` : e.details;
    lines.push(
      "BEGIN:VEVENT",
      `UID:club-event-${e.id}@booster-rocket`,
      `SEQUENCE:${e.revision + (o.cancelled ? 1 : 0)}`,
      `DTSTAMP:${icsInstant(o.stamp)}`,
      ...when,
      `SUMMARY:${icsText(o.cancelled ? `Cancelled: ${e.title}` : e.title)}`,
      ...(e.place ? [`LOCATION:${icsText(e.place)}`] : []),
      ...(description ? [`DESCRIPTION:${icsText(description)}`] : []),
      `URL:${o.appUrl}/calendar/${e.id}`,
      `STATUS:${o.cancelled ? "CANCELLED" : "CONFIRMED"}`,
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return `${lines.map(foldLine).join("\r\n")}\r\n`;
}
