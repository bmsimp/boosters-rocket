// A family's calendar as an iCalendar file (RFC 5545), for its private link (the calendar spec, section 5; slice C3).
// Pure: the caller passes the family's items from the one reader (./my-calendar.ts), the club's name and zone, the
// portal's address and the time of writing. Written with ical-generator, so every word staff or the club wrote goes in
// through the library's escaping, as text. What goes in is chosen here, item by item, and nothing else: a title, a
// place, the words the family's pages show, the day and time. No staff note (the reader never reads one), no amount (a
// payment's due date says "Payment due"), no id of anything but the club event the item is, no other family. An item
// of a kind this file does not know (a plugin's, slice C6) is left out until it is taught it.
import { createHash } from "node:crypto";
import ical, { ICalEventStatus, type ICalEventData } from "ical-generator";
import { nextDay, wallTimeToInstant } from "@/lib/volunteer/clock";
import type { CalendarItem, ClubItem, DueItem, SignupItem } from "./my-calendar";

export type FeedFile = { clubName: string; timeZone: string; appUrl: string; stamp: Date };

/** How often a calendar service is asked to fetch the link again. */
export const FEED_REFRESH_SECONDS = 4 * 60 * 60;

type Timed = Pick<CalendarItem, "startsOn" | "endsOn" | "allDay" | "startsAt" | "endsAt">;

/** An item's start and end: all-day as dates (the end the day after its last), timed as instants of the club's wall clock. */
function when(i: Timed, zone: string): Pick<ICalEventData, "start" | "end" | "allDay"> {
  if (i.allDay || !i.startsAt || !i.endsAt) return { start: i.startsOn, end: nextDay(i.endsOn), allDay: true };
  return { start: wallTimeToInstant(i.startsOn, i.startsAt, zone), end: wallTimeToInstant(i.endsOn, i.endsAt, zone), allDay: false };
}

const lines = (...parts: (string | null | undefined)[]): string => parts.filter((p): p is string => !!p && p.trim() !== "").join("\n");

/** An item's last change, when the reader knows it: a calendar app that keeps copies by UID compares it with its own. */
const modified = (i: CalendarItem): Pick<ICalEventData, "lastModified"> => (i.modified ? { lastModified: i.modified } : {});

/**
 * A club event's SEQUENCE: its revision, which goes up with anything a calendar shows of it (shownChanged(),
 * ./rules.ts), and one more once cancelled, as the cancel's emailed file gives it (./mail-file.ts), so the feed is
 * never behind a copy the mail put in a calendar.
 */
function clubEvent(i: ClubItem, f: FeedFile): ICalEventData {
  return {
    id: `club-event-${i.id}@booster-rocket`, sequence: i.revision + (i.cancelled ? 1 : 0), ...modified(i), ...when(i, f.timeZone),
    summary: i.cancelled ? `Cancelled: ${i.title}` : i.title,
    location: i.place || null,
    description: lines(i.cancelled ? `Cancelled. ${i.cancelWords ?? ""}`.trim() : null, `${i.kindWords}, for ${i.forWords}`, i.details),
    status: i.cancelled ? ICalEventStatus.CANCELLED : ICalEventStatus.CONFIRMED,
    url: `${f.appUrl}/calendar/${i.id}`,
  };
}

/** A sign-up keeps the UID and SEQUENCE its own emailed file gives it (src/lib/volunteer/calendar.ts): the shift's revision. */
function signup(i: SignupItem, f: FeedFile): ICalEventData {
  return {
    id: `volunteer-signup-${i.key.replace(/^signup-/, "")}@booster-rocket`, sequence: i.revision ?? 0, ...modified(i), ...when(i, f.timeZone),
    summary: i.title, location: i.place || null, description: i.eventName, url: `${f.appUrl}/volunteer`,
  };
}

/**
 * "Payment due" in place of the reader's "<title> due": the words of a payment's due date never carry more than the
 * requirement's name and the student's ("Payment due: Spring trip deposit for Maya").
 */
export function paymentWords(title: string): string {
  // A plugin's payment (slice C6's invoices) comes already in these words: "Payment due: Invoice 1042".
  if (/^Payment due(: .+)?$/.test(title)) return title;
  const m = /^(.*) due( for .+)?$/.exec(title);
  return m && m[1]!.trim() !== "" ? `Payment due: ${m[1]}${m[2] ?? ""}` : "Payment due";
}

/**
 * A due date's UID. A plugin's item (key `plugin-<plugin>-<its record>`, slice C6) keeps its key, built from the
 * record's own id. A season's due date is named by its records (`record`: the requirement, and the family or the
 * student it is for), hashed so the file carries no id: the same while it stands, however staff rename it or move its
 * day, so a calendar app replaces the copy it holds (its SEQUENCE having gone up) rather than keeping the old title.
 * A student's lent pieces of one day are named the same way (the student and the day), however many are still out.
 * An item the reader gives no record falls back to a hash of what it is: its kind, words and day.
 */
const hashed = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 32);
const dueUid = (i: DueItem): string => /^plugin-[a-z0-9-]+$/i.test(i.key) && i.key.length <= 200
  ? `${i.key}@booster-rocket`
  : i.record ? `due-${hashed(`season-due\n${i.record}`)}@booster-rocket`
  : `due-${hashed(`${i.requirementKind}\n${i.title}\n${i.startsOn}`)}@booster-rocket`;

function due(i: DueItem, f: FeedFile): ICalEventData {
  return {
    id: dueUid(i), sequence: i.sequence ?? 0, ...modified(i), ...when(i, f.timeZone),
    summary: i.requirementKind === "payment" ? paymentWords(i.title) : i.title,
    description: i.stateWords, url: `${f.appUrl}${i.href}`,
  };
}

function eventOf(i: CalendarItem, f: FeedFile): ICalEventData | null {
  switch (i.type) {
    case "club": return clubEvent(i, f);
    case "signup": return signup(i, f);
    case "due": return due(i, f);
    default: return null;
  }
}

/** The family's calendar file, as text. */
export function feedFile(items: readonly CalendarItem[], f: FeedFile): string {
  const cal = ical({
    // The library writes a calendar's name as given, so it is made one line of escaped text here.
    name: f.clubName.replace(/[\r\n]+/g, " ").replace(/[\\;,]/g, (c) => `\\${c}`), prodId: { company: "Boosters Rocket", product: "Family calendar", language: "EN" }, ttl: FEED_REFRESH_SECONDS,
  });
  for (const i of items) {
    const e = eventOf(i, f);
    if (e) cal.createEvent({ ...e, stamp: f.stamp });
  }
  return cal.toString();
}
