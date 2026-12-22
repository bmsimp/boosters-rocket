// Outside calendars: the worker's read of each calendar into the portal's own copy
// (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, sections 5 to 7). One calendar at each wake, the one that
// has waited longest, so a slow site holds up the worker's other jobs by one read at most. A copy is replaced whole, in
// one transaction, and only by a file read to its end; anything else leaves the last good one. Staff and worker only.
import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { outsideCalendar, outsideCalendarEvent } from "@/lib/db/schema";
import { secretBox } from "@/lib/crypto/secret-box";
import { clubToday, getClubSettings } from "@/lib/settings/club";
import type { JobRan } from "@/plugins/types";
import type { FetchFailure } from "./address";
import { fetchCalendar } from "./fetch";
import { parseCalendar, type ParseAnswer, type ParseFailure } from "./parse";

export const OUTSIDE_CALENDARS_JOB = "outside_calendars.read";
/** Why a read failed, kept as a short code for Health and never what came back. `interrupted`: one that never finished. */
export type ReadFailure = FetchFailure | ParseFailure | "address_sealed" | "interrupted" | "unexpected";

const HOUR = 3_600_000;
export const READ_EVERY_MS = 6 * HOUR;
/** The wait after a failure: an hour, then 6, then a day until a read works. */
const waitAfter = (failures: number) => (failures === 0 ? READ_EVERY_MS : failures === 1 ? HOUR : failures === 2 ? 6 * HOUR : 24 * HOUR);

/** What a calendar's address is sealed under: its own row, so one can never be opened as another's. */
export const addressLabel = (id: string) => `outside-calendar:${id}`;

type Row = typeof outsideCalendar.$inferSelect;

/** A try later than now was dated by a clock since put right: due, or it would wait for that clock. An hour ahead is another wake's. */
function isDue(c: Row, now: Date): boolean {
  if (!c.triedAt) return true;
  const since = now.getTime() - c.triedAt.getTime();
  return since >= waitAfter(c.failures) || since < -HOUR;
}

/**
 * Marks the read begun, and counts it as failed until it is known to have worked, so a read that takes the whole app
 * down with it waits longer each time instead of coming back every minute. Null when another wake has it.
 */
async function begin(c: Row, now: Date): Promise<Row | null> {
  const [claimed] = await db.update(outsideCalendar).set({ triedAt: now, failures: c.failures + 1, lastCode: "interrupted" satisfies ReadFailure, updatedAt: new Date() })
    .where(and(eq(outsideCalendar.id, c.id), // By the millisecond, as this process holds a time: a finer one, set by the database itself, would never match.
      sql`date_trunc('milliseconds', ${outsideCalendar.triedAt}) is not distinct from ${c.triedAt?.toISOString() ?? null}::timestamptz`, eq(outsideCalendar.failures, c.failures)))
    .returning();
  return claimed ?? null;
}

/** Only the read that marked the row may finish it, and only for the address it read: staff may have changed it meanwhile. */
const stillMine = (c: Row) => and(eq(outsideCalendar.id, c.id), eq(outsideCalendar.triedAt, c.triedAt!), eq(outsideCalendar.addressCiphertext, c.addressCiphertext));

async function read(c: Row): Promise<ParseAnswer | { ok: false; code: ReadFailure }> {
  let address: string;
  try { address = secretBox().open({ ciphertext: c.addressCiphertext, keyId: c.addressKeyId }, addressLabel(c.id)); } catch { return { ok: false, code: "address_sealed" }; }
  const file = await fetchCalendar(address);
  if (!file.ok) return file;
  const [club, today] = await Promise.all([getClubSettings(), clubToday()]);
  return parseCalendar(file.text, { calendarId: c.id, zone: club.timeZone, today });
}

/** Puts a file's events in place of the calendar's copy, whole. */
async function replaceCopy(c: Row, found: Extract<ParseAnswer, { ok: true }>, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const [mine] = await tx.update(outsideCalendar).set({ readAt: now, failures: 0, lastCode: null, eventsFound: found.rows.length, eventsLeftOff: found.leftOff, updatedAt: new Date() })
      .where(stillMine(c)).returning({ id: outsideCalendar.id });
    if (!mine) return;
    await tx.delete(outsideCalendarEvent).where(eq(outsideCalendarEvent.calendarId, c.id));
    for (let i = 0; i < found.rows.length; i += 500) await tx.insert(outsideCalendarEvent).values(found.rows.slice(i, i + 500).map((r) => ({ ...r, calendarId: c.id })));
  });
}

const noteFailure = async (c: Row, code: ReadFailure) => { await db.update(outsideCalendar).set({ lastCode: code, updatedAt: new Date() }).where(stillMine(c)); };

/** One wake's share: the calendar due that has waited longest, if one is. In the wake's answer only when it read one. */
export async function runOutsideCalendarsJob(now: Date): Promise<JobRan[]> {
  try {
    const all = await db.select().from(outsideCalendar).orderBy(sql`${outsideCalendar.triedAt} asc nulls first`, asc(outsideCalendar.createdAt), asc(outsideCalendar.id));
    const next = all.find((c) => isDue(c, now));
    const mine = next && (await begin(next, now));
    if (!mine) return [];
    try {
      const found = await read(mine);
      if (found.ok) await replaceCopy(mine, found, now);
      else await noteFailure(mine, found.code);
      return [{ job: OUTSIDE_CALENDARS_JOB, ok: found.ok }];
    } catch {
      // Nothing of the error is kept: it could quote the file.
      await noteFailure(mine, "unexpected");
      return [{ job: OUTSIDE_CALENDARS_JOB, ok: false }];
    }
  } catch {
    return [{ job: OUTSIDE_CALENDARS_JOB, ok: false }];
  }
}
