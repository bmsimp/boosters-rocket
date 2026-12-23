// Privacy: what families read of the outside calendars (docs/superpowers/specs/2026-12-21-outside-calendars-design.md,
// sections 2, 3 and 8): the slot `calendar.sources`. It reads the portal's stored copy alone: the calendars staff show, less the
// titles they leave out, the same for every family. It is told nothing of who is asking, so it can keep and send
// nothing of theirs. It asks the outside nothing, and never reads a calendar's address. Parent code: it imports none of
// ./fetch.ts, ./parse.ts, ./job.ts, ./staff.ts and ./health.ts (tests/unit/outside-calendars-shown.test.ts).
import "server-only";
import { and, asc, eq, gte, isNotNull, lte, notExists, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { outsideCalendar, outsideCalendarEvent, outsideCalendarLeftOut } from "@/lib/db/schema";
import { clockOf } from "@/lib/volunteer/clock";
import type { OutsideEvent } from "../types";

const e = outsideCalendarEvent, c = outsideCalendar, out = outsideCalendarLeftOut;

/** The one condition a family sees an event by: its calendar is shown, and staff haven't left its title out of it. */
const shown = (): SQL => and(isNotNull(c.shownAt), isNotNull(c.readAt),
  notExists(db.select({ one: sql`1` }).from(out).where(and(eq(out.calendarId, e.calendarId), eq(out.title, e.title)))))!;

async function read(which: SQL, withDetails: boolean): Promise<OutsideEvent[]> {
  const rows = await db.select({
    key: e.key, calendar: c.name, title: e.title, place: e.place, details: withDetails ? e.details : sql<string>`''`, startsOn: e.startsOn, endsOn: e.endsOn,
    allDay: e.allDay, startsAt: e.startsAt, endsAt: e.endsAt, cancelled: e.cancelled, readAt: c.readAt,
  }).from(e).innerJoin(c, eq(c.id, e.calendarId)).where(and(shown(), which))
    .orderBy(asc(e.startsOn), sql`${e.startsAt} asc nulls first`, asc(e.title), asc(e.key));
  return rows.map((r) => ({ ...r, startsAt: r.startsAt && clockOf(r.startsAt), endsAt: r.endsAt && clockOf(r.endsAt), readAt: r.readAt! }));
}

/**
 * The events that touch the days from `from` to `to` (YYYY-MM-DD, both included), soonest first. Their details are left
 * empty: no list draws them, and a big calendar's are megabytes.
 */
export const shownEvents = (ask: { from: string; to: string }): Promise<OutsideEvent[]> => read(and(lte(e.startsOn, ask.to), gte(e.endsOn, ask.from))!, false);

/** One event by its key (the hash parse-thread.ts makes); null for any other, and for one families aren't shown. */
export async function shownEvent(key: string): Promise<OutsideEvent | null> {
  if (!/^[0-9a-f]{40}$/.test(key)) return null;
  return (await read(eq(e.key, key), true))[0] ?? null;
}
