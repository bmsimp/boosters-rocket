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

/** Why the last read failed, in words an Admin can act on. The code follows them, for the runbook. */
const WORDS: Record<ReadFailure, string> = {
  bad_address: "its address, or one it leads to, isn't one the portal reads", secret_address: "its address is a secret one", own_address: "its address is the portal's own",
  no_such_name: "there is no site at its address", not_public: "its address isn't on the public internet", too_many_redirects: "its address leads to too many others",
  bad_status: "its site answered with an error", bad_encoding: "its site sent it in a form the portal can't unpack", too_big: "it is over 2 MB", too_slow: "its site took too long",
  unreachable: "its site couldn't be reached", not_calendar: "its address opens something that isn't a calendar", cut_short: "it arrived cut short",
  too_many_events: "it has more than 5,000 events", unreadable: "it couldn't be read", parse_too_slow: "it took too long to read", parse_too_big: "it took too much memory to read",
  address_sealed: "its saved address can't be opened with this server's encryption key", interrupted: "the last read didn't finish", unexpected: "something went wrong in the portal",
};
const wordsOf = (code: string) => `${WORDS[code as ReadFailure] ?? "it couldn't be read"} (${code})`;

export async function outsideCalendarsHealthLines(now: Date): Promise<HealthLine[]> {
  const all = await db.select({ name: outsideCalendar.name, host: outsideCalendar.host, shownAt: outsideCalendar.shownAt, triedAt: outsideCalendar.triedAt, readAt: outsideCalendar.readAt, createdAt: outsideCalendar.createdAt, lastCode: outsideCalendar.lastCode })
    .from(outsideCalendar).orderBy(asc(outsideCalendar.createdAt), asc(outsideCalendar.id));
  const base = { key: "outside_calendars" as const, title: "Outside calendars", fix: null };
  if (all.length === 0) return [{ ...base, state: "off", word: "None yet", says: "On, with no calendar added yet.", times: [], notes: [] }];
  type Row = (typeof all)[number];
  const since = (at: Date | null) => (at ? now.getTime() - at.getTime() : Infinity);
  const recent = all.filter((c) => Math.abs(since(c.readAt)) <= READ_EVERY_MS + TURN_MS).length;
  // One never read has waited since it was added. A read dated ahead by a clock since put right is as old as it gets.
  const late = all.filter((c) => { const age = since(c.readAt ?? c.createdAt); return c.shownAt && (age > COPY_OLD_MS || age < -HOUR); });
  const old = late.length;
  const underWay = (c: Row) => c.lastCode === "interrupted" && since(c.triedAt) < UNDER_WAY_MS;
  const last = all.reduce<Date | null>((at, c) => (c.readAt && (!at || c.readAt > at) ? c.readAt : at), null);
  const count = `${recent === 0 ? "None" : recent} read in the last 6 hours.`;
  return [{
    ...base, times: [{ label: "Last read", at: last?.toISOString() ?? null }],
    notes: all.filter((c) => c.lastCode && !underWay(c)).map((c) => `${c.name} (${c.host}): ${wordsOf(c.lastCode!)}.`),
    ...(old > 0
      ? { state: "attention", word: "Needs attention", says: `${count} ${old === 1 ? "A calendar families see hasn't" : `${old} calendars families see haven't`} been read for two days. ${late.some((c) => c.readAt) ? "Families still see the last copy, and the portal" : "The portal"} keeps trying.` }
      : { state: "ok", word: "Working", says: count }),
  }];
}
