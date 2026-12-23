// Outside calendars: the worker's read of each calendar into the portal's own copy
// (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, sections 5 to 7). One calendar at each wake, the one that
// has waited longest, so a slow site holds up the worker's other jobs by one read at most. A copy is replaced whole, in
// one transaction, and only by a file read to its end; anything else leaves the last good one. Staff and worker only.
import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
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

export type Row = typeof outsideCalendar.$inferSelect;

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
  return readAddress(address, c.id);
}

/** Asks one address, through ./fetch.ts, and reads what came back in its own thread, for the calendar `id`. It saves nothing. */
export async function readAddress(address: string, id: string): Promise<ParseAnswer | { ok: false; code: ReadFailure }> {
  const file = await fetchCalendar(address);
  if (!file.ok) return file;
  const [club, today] = await Promise.all([getClubSettings(), clubToday()]);
  return parseCalendar(file.text, { calendarId: id, zone: club.timeZone, today });
}

export type Found = Extract<ParseAnswer, { ok: true }>;

/** A calendar's copy, whole, in place of the one before, in the transaction that says when it was read. */
export async function putCopy(tx: Tx, id: string, rows: Found["rows"]): Promise<void> {
  await tx.delete(outsideCalendarEvent).where(eq(outsideCalendarEvent.calendarId, id));
  for (let i = 0; i < rows.length; i += 500) await tx.insert(outsideCalendarEvent).values(rows.slice(i, i + 500).map((r) => ({ ...r, calendarId: id })));
}

/** Puts a file's events in place of the calendar's copy. False when the calendar was changed or removed meanwhile, and nothing is kept. */
async function replaceCopy(c: Row, found: Found, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [mine] = await tx.update(outsideCalendar).set({ readAt: now, failures: 0, lastCode: null, eventsFound: found.rows.length, eventsLeftOff: found.leftOff, updatedAt: new Date() })
      .where(stillMine(c)).returning({ id: outsideCalendar.id });
    if (!mine) return false;
    await putCopy(tx, c.id, found.rows);
    return true;
  });
}

const noteFailure = async (c: Row, code: ReadFailure) => { await db.update(outsideCalendar).set({ lastCode: code, updatedAt: new Date() }).where(stillMine(c)); };

/**
 * One read of a calendar from its mark to its end: the worker's, and staff's Read it again. Null when another read took
 * it first; `kept` false when staff changed or removed it while it was read.
 */
export async function readCalendar(c: Row, now: Date): Promise<{ ok: true; kept: boolean } | { ok: false; code: ReadFailure } | null> {
  const mine = await begin(c, now);
  if (!mine) return null;
  try {
    const found = await read(mine);
    if (found.ok) return { ok: true, kept: await replaceCopy(mine, found, now) };
    await noteFailure(mine, found.code);
    return { ok: false, code: found.code };
  } catch {
    // Nothing of the error is kept: it could quote the file.
    await noteFailure(mine, "unexpected");
    return { ok: false, code: "unexpected" };
  }
}

/** One wake's share: the calendar due that has waited longest, if one is. In the wake's answer only when it read one. */
export async function runOutsideCalendarsJob(now: Date): Promise<JobRan[]> {
  try {
    const all = await db.select().from(outsideCalendar).orderBy(sql`${outsideCalendar.triedAt} asc nulls first`, asc(outsideCalendar.createdAt), asc(outsideCalendar.id));
    const next = all.find((c) => isDue(c, now));
    const r = next ? await readCalendar(next, now) : null;
    return r ? [{ job: OUTSIDE_CALENDARS_JOB, ok: r.ok }] : [];
  } catch {
    return [{ job: OUTSIDE_CALENDARS_JOB, ok: false }];
  }
}
