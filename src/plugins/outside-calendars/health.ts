// Outside calendars' line on the Health page (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, section 9),
// only while the plugin is on. It names a calendar and its host, never its address. Staff only.
import "server-only";
import { asc } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { outsideCalendar } from "@/lib/db/schema";
import type { HealthLine } from "@/lib/health/report";
import { READ_EVERY_MS, type ReadFailure } from "./job";

const HOUR = 3_600_000;
/** Two days without a read of a calendar families see. */
export const COPY_OLD_MS = 48 * HOUR;
/** A calendar waits for its turn, one at each wake, so its read is a few minutes past the 6 hours. */
const TURN_MS = 15 * 60_000;
/** A read is marked as unfinished until it ends, well within this: until then there is nothing to say of it. */
const UNDER_WAY_MS = 5 * 60_000;

const age = (at: Date | null, now: Date) => (at ? now.getTime() - at.getTime() : Infinity);
/**
 * Whether a calendar families see has gone two days without a read: this line's "Needs attention" and the staff pages'
 * "Can't be read". One never read has waited since it was added. A read dated ahead by a clock since put right is as old as it gets.
 */
export function isLate(c: { shownAt: Date | null; readAt: Date | null; createdAt: Date }, now: Date): boolean {
  const since = age(c.readAt ?? c.createdAt, now);
  return c.shownAt !== null && (since > COPY_OLD_MS || since < -HOUR);
}
/** A read that is still going, which is marked as failed until it ends. */
export const underWay = (c: { lastCode: string | null; triedAt: Date | null }, now: Date) => c.lastCode === "interrupted" && age(c.triedAt, now) < UNDER_WAY_MS;

/** Why the last read failed, and what to do where waiting won't mend it. The same words head the runbook's list. */
const NEW_ADDRESS = "Ask whoever runs it for its new address.", SMALLER = "Ask whoever runs it for a smaller calendar.";
const WORDS: Record<ReadFailure, string> = {
  bad_address: `Its address leads somewhere the portal doesn't go. ${NEW_ADDRESS}`, too_many_redirects: `Its address leads from place to place. ${NEW_ADDRESS}`,
  no_such_name: `There is no site at its address. ${NEW_ADDRESS}`, bad_status: `Its site has no calendar to give at its address. If that lasts a day, ask whoever runs it for its new address.`,
  not_calendar: `Its address opens something that isn't a calendar. ${NEW_ADDRESS}`, not_public: `Its address isn't open to everyone on the internet. ${NEW_ADDRESS}`,
  secret_address: "Its address is a secret one. Use its public address.", own_address: "Its address is this portal's own. Use the calendar's address.",
  bad_encoding: `Its site sends it in a way the portal can't read. ${NEW_ADDRESS}`, unreadable: "The portal can't make sense of it. Ask whoever runs it to check it.",
  too_big: `It is over 2 MB. ${SMALLER}`, too_many_events: `It has more than 5,000 events. ${SMALLER}`, too_many_dates: `It names more than 20,000 dates. ${SMALLER}`,
  parse_too_slow: `It takes too long to read. ${SMALLER}`, parse_too_big: `It takes too much memory to read. ${SMALLER}`,
  too_slow: "Its site took too long to answer. The portal will try again.", unreachable: "Its site couldn't be reached. The portal will try again.", cut_short: "Only part of it arrived. The portal will try again.",
  address_sealed: "The portal can't open its saved address. Give its address again.", interrupted: "The last read didn't finish. The portal will try again.", unexpected: "Something went wrong in the portal. It will try again.",
};
const wordsOf = (code: string) => WORDS[code as ReadFailure] ?? WORDS.unreadable;

export async function outsideCalendarsHealthLines(now: Date): Promise<HealthLine[]> {
  const all = await db.select({ id: outsideCalendar.id, name: outsideCalendar.name, host: outsideCalendar.host, shownAt: outsideCalendar.shownAt, triedAt: outsideCalendar.triedAt, readAt: outsideCalendar.readAt, createdAt: outsideCalendar.createdAt, lastCode: outsideCalendar.lastCode })
    .from(outsideCalendar).orderBy(asc(outsideCalendar.createdAt), asc(outsideCalendar.id));
  const base = { key: "outside_calendars" as const, title: "Outside calendars", fix: null };
  if (all.length === 0) return [{ ...base, state: "off", word: "None yet", says: "On, with no calendar added yet.", times: [], notes: [] }];
  const recent = all.filter((c) => Math.abs(age(c.readAt, now)) <= READ_EVERY_MS + TURN_MS).length;
  const late = all.filter((c) => isLate(c, now));
  const last = all.reduce<Date | null>((at, c) => (c.readAt && (!at || c.readAt > at) ? c.readAt : at), null);
  const notes = all.filter((c) => c.lastCode && !underWay(c, now)).map((c) => `${c.name} (${c.host}): ${wordsOf(c.lastCode!)}`);
  if (late.length > 0) {
    const names = new Intl.ListFormat("en-US").format(late.map((c) => c.name)), one = late.length === 1;
    const fix = one ? { href: `/staff/settings/outside-calendars/${late[0]!.id}`, label: "Open this calendar" } : { href: "/staff/settings/outside-calendars", label: "Open outside calendars" };
    return [{ ...base, fix, state: "attention", word: "Needs attention", notes, times: late.map((c) => ({ label: `${c.name} last read`, at: c.readAt?.toISOString() ?? null })),
      says: `${names} ${one ? "hasn't" : "haven't"} been read for over two days.${late.every((c) => c.readAt) ? ` Families still see ${one ? "its last copy" : "their last copies"}.` : ""}` }];
  }
  return [{ ...base, state: "ok", word: "Working", notes, times: [{ label: "Last read", at: last?.toISOString() ?? null }], says: recent === 0 ? "None read in the last 6 hours. The portal will try again." : `${recent} read in the last 6 hours.` }];
}
