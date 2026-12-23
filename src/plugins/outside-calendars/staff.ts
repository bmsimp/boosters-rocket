// Outside calendars for staff (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, section 4): the list, one
// calendar's next events, and every press on them. An address is asked at once, outside any transaction, through
// ./fetch.ts and ./parse.ts alone (readAddress(), ./job.ts); what it holds is saved with the audit row in one transaction,
// and a read that fails saves nothing. The audit log and the pages name a calendar's host, never its address. Staff only:
// the pages guard the permission, and the actions check every argument.
import "server-only";
import { and, asc, eq, gte, isNotNull, sql } from "drizzle-orm";
import { env } from "@/env";
import { db, type Tx } from "@/lib/db/client";
import { outsideCalendar, outsideCalendarEvent, outsideCalendarLeftOut } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { secretBox } from "@/lib/crypto/secret-box";
import { giveBackRateLimit, takeRateLimit, takeRateLimitPlace } from "@/lib/parents/rate-limit";
import { clubToday } from "@/lib/settings/club";
import { pluginsOn } from "@/plugins";
import type { SettingsStatus } from "@/plugins/types";
import { checkAddress, googleFile } from "./address";
import { isLate, underWay } from "./health";
import { addressLabel, putCopy, readAddress, readCalendar, type Found, type ReadFailure, type Row } from "./job";
import { CALENDARS_MAX, NAME_MAX } from "./limits";

const PERMISSION = "Settings.OutsideCalendars.ReadWrite";
type Op = { actor: { door: "staff"; id: string; label: string }; ip: string | null };
type Refused = { ok: false; errors: string[] };
type Done = { ok: true; message: string } | Refused;
const refused = (words: string): Refused => ({ ok: false, errors: [words] });
const GONE = refused("This calendar isn't here any more. Go back to Outside calendars.");
const MEANWHILE = refused("This calendar was changed while it was being read. Reload the page and look again.");
const FULL = refused(`The portal keeps ${CALENDARS_MAX} outside calendars at most. Stop showing and remove one to add another.`);
const READING = refused("The portal is reading this calendar now. Reload the page in a minute.");
const BUSY = refused("The portal is reading another calendar now. Try again in a minute.");
const OFF = refused("Outside calendars were turned off meanwhile, so nothing was saved.");

const COULD_NOT = "We couldn't read a calendar at that address. Check that it's public, then try again.";
const TOO_BIG = "That calendar is too big to show here.", TOO_MANY = "That calendar has too many events to show here.";
/** An address refused as it was typed, before anything was asked. */
const TYPED: Partial<Record<ReadFailure, string>> = {
  secret_address: "This is the calendar's secret address. In Google Calendar, make the calendar public, then copy its public address in iCal format.",
  own_address: "That's this portal's own address. Paste the address of the calendar you want to show.",
};
const NOT_AN_ADDRESS = "Paste the calendar's address. It starts with https:// or webcal://.";
/**
 * Once something was asked, every refusal of the fetch gets the same words, whichever check it was, so the form can't be
 * used to look around the server's own network (section 5). Only what the file itself was is told apart.
 */
const ASKED: Partial<Record<ReadFailure, string>> = {
  not_calendar: "That address opens a web page, not a calendar. Look for a link named iCal, Subscribe or .ics.",
  too_big: TOO_BIG, parse_too_big: TOO_BIG, parse_too_slow: TOO_BIG, too_many_events: TOO_MANY, too_many_dates: TOO_MANY,
  address_sealed: "The portal can't open this calendar's saved address. Change this calendar and give its address again.",
};
const askedWords = (code: string): string => ASKED[code as ReadFailure] ?? COULD_NOT;
/** The audit log's reason for a refused address: told apart only where the form's words are, and one for all the rest. */
const auditCode = (code: ReadFailure): string => (ASKED[code] ? code : "not_read");
/** The same on a calendar's own page, where nothing was typed: what to press there. */
function failingWords(code: string, shown: boolean): string {
  const said = ASKED[code as ReadFailure];
  if (code === "address_sealed") return "Change this calendar and give its address again.";
  if (said === TOO_BIG || said === TOO_MANY) return "It has grown too big to read, so ask whoever runs it for a smaller one.";
  return shown ? "Read it again, or change its address if it has moved." : "Change its address if it has moved.";
}

/** The name families will see: one line, with nothing invisible in it. */
const oneLine = (raw: string) => raw.replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
function nameOf(raw: string): { ok: true; name: string } | Refused {
  const name = oneLine(raw);
  if (!name) return refused("Give the calendar a name families will know.");
  return [...name].length > NAME_MAX ? refused(`Make the name ${NAME_MAX} characters or fewer.`) : { ok: true, name };
}

const about = (o: Op, id: string) => ({ actor: o.actor, permission: PERMISSION, targetType: "outside_calendar", targetId: id, ip: o.ip }) as const;

/** Counts a press that reads: once a minute for the calendar (a new one has none yet), 20 an hour for the club. Null when it may go on. */
async function overLimit(id: string | null, o: Op): Promise<Refused | null> {
  const own = id ? await takeRateLimitPlace("outside_calendar_read", id) : null;
  if (own && own.take !== "taken") return refused("This calendar was read less than a minute ago. Wait a minute, then try again.");
  const club = await takeRateLimit("outside_calendar_reads_club", "club");
  if (club === "taken") return null;
  await giveBackRateLimit(own?.placeId ?? null);
  if (club === "first_refusal") await writeAudit({ ...about(o, id ?? "new"), action: "outside_calendar.refused", after: { code: "rate_limited" } });
  return refused("The portal has read 20 calendars for staff in the last hour. Try again in an hour.");
}

let reading = false;
/**
 * One read of staff's at a time in this process: each holds a file and a thread of its own, and the hour's count alone
 * would let 20 run together. Another press meanwhile is refused before anything is counted.
 */
async function alone<T>(read: () => Promise<T>): Promise<T | Refused> {
  if (reading) return BUSY;
  reading = true;
  try { return await read(); } finally { reading = false; }
}

type Asked = { ok: true; found: Found; host: string; sealed: { addressCiphertext: string; addressKeyId: string } } | Refused;

/** Checks a typed address, asks it and reads what came back. Saves nothing but the count, and an audit row when it was refused. */
async function ask(typed: string, id: string, isNew: boolean, o: Op): Promise<Asked> {
  const checked = checkAddress(googleFile(typed), env.APP_URL);
  if (!checked.ok) return refused(TYPED[checked.code] ?? NOT_AN_ADDRESS);
  const over = await overLimit(isNew ? null : id, o);
  if (over) return over;
  const address = checked.url.href, host = checked.url.hostname;
  // Nothing of an error is kept or shown: it could quote the file.
  const found = await readAddress(address, id).catch(() => ({ ok: false as const, code: "unexpected" as const }));
  if (!found.ok) {
    await writeAudit({ ...about(o, isNew ? "new" : id), action: "outside_calendar.refused", after: { host, code: auditCode(found.code) } });
    return refused(askedWords(found.code));
  }
  const sealed = secretBox().seal(address, addressLabel(id));
  return { ok: true, found, host, sealed: { addressCiphertext: sealed.ciphertext, addressKeyId: sealed.keyId } };
}

const lockList = (tx: Tx) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('booster.outside_calendars'))`);
/** Whether the plugin was turned off while the address was read. Held as it is until the save ends. */
const turnedOff = async (tx: Tx) => !(await pluginsOn(tx, { hold: true })).some((p) => p.key === "outside-calendars");
const full = async (tx: Tx | typeof db) => (await tx.$count(outsideCalendar)) >= CALENDARS_MAX;

/** Find its events, for a new calendar: read at once and kept with its copy, shown to no family yet. */
export async function addCalendar(f: { name: string; address: string }, o: Op): Promise<{ ok: true; message: string; calendarId: string } | Refused> {
  const named = nameOf(f.name);
  if (!named.ok) return named;
  if (await full(db)) return FULL;
  const id = crypto.randomUUID(), a = await alone(() => ask(f.address, id, true, o));
  if (!a.ok) return a;
  return db.transaction(async (tx) => {
    if (await turnedOff(tx)) return OFF;
    await lockList(tx); // two added at once are counted in turn
    if (await full(tx)) return FULL;
    const now = new Date();
    await tx.insert(outsideCalendar).values({ id, name: named.name, host: a.host, ...a.sealed, triedAt: now, readAt: now, eventsFound: a.found.rows.length, eventsLeftOff: a.found.leftOff, addedBy: o.actor.id });
    await putCopy(tx, id, a.found.rows);
    await writeAudit({ ...about(o, id), action: "outside_calendar.add", after: { name: named.name, host: a.host, events: a.found.rows.length } }, tx);
    return { ok: true as const, message: "Added. Look over its events, then show it to families.", calendarId: id };
  });
}

const lockCalendar = async (tx: Tx, id: string) => (await tx.select().from(outsideCalendar).where(eq(outsideCalendar.id, id)).for("update"))[0];

/**
 * Change this calendar. With no address typed, its name alone. With one, that address is read first and takes the old
 * one's place only once it worked, with its copy: until then families keep what they see. The new one owes nothing to the
 * old one's failures, so the worker reads it at its next wake. `was` is the name the Drawer opened with: a name left as
 * it was is not written, so it never undoes a rename made meanwhile.
 */
export async function changeCalendar(id: string, f: { name: string; address: string; was?: string }, o: Op): Promise<Done> {
  const named = nameOf(f.name);
  if (!named.ok) return named;
  const [was] = await db.select().from(outsideCalendar).where(eq(outsideCalendar.id, id));
  if (!was) return GONE;
  const a = f.address.trim() ? await alone(() => ask(f.address, id, false, o)) : null;
  if (a && !a.ok) return a;
  return db.transaction(async (tx) => {
    if (await turnedOff(tx)) return OFF;
    const c = await lockCalendar(tx, id);
    if (!c) return GONE;
    const name = f.was !== undefined && oneLine(f.was) === named.name ? c.name : named.name;
    if (a && c.addressCiphertext !== was.addressCiphertext) return MEANWHILE;
    if (!a && c.name === name) return { ok: true as const, message: "Nothing changed." };
    const now = new Date();
    await tx.update(outsideCalendar).set({ name, updatedAt: now,
      ...(a ? { host: a.host, ...a.sealed, triedAt: null, readAt: now, failures: 0, lastCode: null, eventsFound: a.found.rows.length, eventsLeftOff: a.found.leftOff } : {}) }).where(eq(outsideCalendar.id, id));
    if (a) await putCopy(tx, id, a.found.rows);
    await writeAudit({ ...about(o, id), action: "outside_calendar.change", before: { name: c.name, host: c.host }, after: { name, host: a?.host ?? c.host, addressChanged: a !== null } }, tx);
    return { ok: true as const, message: a ? "Saved. These are the events at the new address." : "Saved." };
  });
}

/** Read it again: the worker's own read, now. Not audited, as the worker's isn't: Health holds the reads. */
export async function readAgain(id: string, o: Op): Promise<Done> {
  const [c] = await db.select().from(outsideCalendar).where(eq(outsideCalendar.id, id));
  if (!c) return GONE;
  if (underWay(c, new Date())) return READING; // the worker has it: taking it over would throw its read away
  const r = await alone(async () => (await overLimit(id, o)) ?? readCalendar(c, new Date()));
  if (r === null) return READING;
  if ("errors" in r) return r;
  if (!r.ok) return refused(askedWords(r.code));
  return r.kept ? { ok: true, message: "Read. These are its events now." } : MEANWHILE;
}

export async function showCalendar(id: string, o: Op): Promise<Done> {
  return db.transaction(async (tx) => {
    const c = await lockCalendar(tx, id);
    if (!c) return GONE;
    if (!c.shownAt) {
      await tx.update(outsideCalendar).set({ shownAt: new Date(), updatedAt: new Date() }).where(eq(outsideCalendar.id, id));
      await writeAudit({ ...about(o, id), action: "outside_calendar.show", after: { name: c.name, host: c.host } }, tx);
    }
    return { ok: true as const, message: `${c.name} is shown to families.` };
  });
}

/** Families stop seeing it; the calendar, its copy and the titles left out are kept. */
export async function stopCalendar(id: string, o: Op): Promise<Done> {
  return db.transaction(async (tx) => {
    const c = await lockCalendar(tx, id);
    if (!c) return GONE;
    if (c.shownAt) {
      await tx.update(outsideCalendar).set({ shownAt: null, updatedAt: new Date() }).where(eq(outsideCalendar.id, id));
      await writeAudit({ ...about(o, id), action: "outside_calendar.stop", after: { name: c.name, host: c.host } }, tx);
    }
    return { ok: true as const, message: `${c.name} is no longer shown to families.` };
  });
}

/** Removes a calendar no family sees, with its copy and the titles left out. */
export async function removeCalendar(id: string, o: Op): Promise<Done> {
  return db.transaction(async (tx) => {
    const c = await lockCalendar(tx, id);
    if (!c) return GONE;
    if (c.shownAt) return refused("Families see this calendar. Stop showing it, then remove it.");
    await tx.delete(outsideCalendar).where(eq(outsideCalendar.id, id));
    await writeAudit({ ...about(o, id), action: "outside_calendar.remove", before: { name: c.name, host: c.host } }, tx);
    return { ok: true as const, message: `${c.name} is removed.` };
  });
}

/** What a title is called on the page: an event may have none. */
export const titleWords = (title: string) => title || "No title";

/** Leave out: every event of this calendar with this title, the ones a later read brings too. */
export async function leaveOut(id: string, title: string, o: Op): Promise<Done> {
  return db.transaction(async (tx) => {
    const c = await lockCalendar(tx, id);
    if (!c) return GONE;
    const [there] = await tx.select({ key: outsideCalendarEvent.key }).from(outsideCalendarEvent).where(and(eq(outsideCalendarEvent.calendarId, id), eq(outsideCalendarEvent.title, title))).limit(1);
    if (!there) return refused("That event isn't in this calendar any more. Reload the page and look again.");
    const [added] = await tx.insert(outsideCalendarLeftOut).values({ calendarId: id, title }).onConflictDoNothing().returning({ title: outsideCalendarLeftOut.title });
    if (added) await writeAudit({ ...about(o, id), action: "outside_calendar.leave_out", after: { name: c.name, host: c.host, title } }, tx);
    return { ok: true as const, message: `Left out: every "${titleWords(title)}".` };
  });
}

export async function putBack(id: string, title: string, o: Op): Promise<Done> {
  return db.transaction(async (tx) => {
    const c = await lockCalendar(tx, id);
    if (!c) return GONE;
    const [gone] = await tx.delete(outsideCalendarLeftOut).where(and(eq(outsideCalendarLeftOut.calendarId, id), eq(outsideCalendarLeftOut.title, title))).returning({ title: outsideCalendarLeftOut.title });
    if (gone) await writeAudit({ ...about(o, id), action: "outside_calendar.put_back", after: { name: c.name, host: c.host, title } }, tx);
    return { ok: true as const, message: `Put back: every "${titleWords(title)}".` };
  });
}

export type CalendarState = "shown" | "not_shown" | "late";
const stateOf = (c: Row, now: Date): CalendarState => (!c.shownAt ? "not_shown" : isLate(c, now) ? "late" : "shown");

export type CalendarRow = { id: string; name: string; host: string; readAt: Date | null; state: CalendarState };
export async function listCalendars(now = new Date()): Promise<CalendarRow[]> {
  const all = await db.select().from(outsideCalendar).orderBy(asc(outsideCalendar.createdAt), asc(outsideCalendar.id));
  return all.map((c) => ({ id: c.id, name: c.name, host: c.host, readAt: c.readAt, state: stateOf(c, now) }));
}

export const EVENTS_A_PAGE = 50;
export type EventRow = Pick<typeof outsideCalendarEvent.$inferSelect, "key" | "title" | "place" | "startsOn" | "endsOn" | "allDay" | "startsAt" | "endsAt" | "cancelled"> & {
  /** Null while families would see it; left out, how many more of the events to come have its title. */
  leftOutWith: number | null;
};
export type CalendarPage = CalendarRow & { found: number; leftOff: number; /** Why the last read failed, in staff's words. */ failing: string | null; events: EventRow[]; page: number; pages: number };

/** One calendar with a page of its events still to come, soonest first, those left out among them; null for an unknown id. */
export async function calendarPage(id: string, page: number, now = new Date()): Promise<CalendarPage | null> {
  const [c] = await db.select().from(outsideCalendar).where(eq(outsideCalendar.id, id));
  if (!c) return null;
  const e = outsideCalendarEvent, today = await clubToday();
  const [all, out] = await Promise.all([
    db.select({ key: e.key, title: e.title, place: e.place, startsOn: e.startsOn, endsOn: e.endsOn, allDay: e.allDay, startsAt: e.startsAt, endsAt: e.endsAt, cancelled: e.cancelled }).from(e)
      .where(and(eq(e.calendarId, id), gte(e.endsOn, today))).orderBy(asc(e.startsOn), sql`${e.startsAt} asc nulls first`, asc(e.title), asc(e.key)),
    db.select({ title: outsideCalendarLeftOut.title }).from(outsideCalendarLeftOut).where(eq(outsideCalendarLeftOut.calendarId, id)),
  ]);
  const left = new Set(out.map((o) => o.title)), of = new Map<string, number>();
  for (const r of all) of.set(r.title, (of.get(r.title) ?? 0) + 1);
  const pages = Math.max(1, Math.ceil(all.length / EVENTS_A_PAGE)), at = Math.min(Math.max(1, page), pages);
  return { id: c.id, name: c.name, host: c.host, readAt: c.readAt, state: stateOf(c, now), found: c.eventsFound, leftOff: c.eventsLeftOff,
    failing: c.lastCode && !underWay(c, now) ? failingWords(c.lastCode, c.shownAt !== null) : null, page: at, pages,
    events: all.slice((at - 1) * EVENTS_A_PAGE, at * EVENTS_A_PAGE).map((r) => ({ ...r, leftOutWith: left.has(r.title) ? of.get(r.title)! - 1 : null })) };
}

/** How many calendars families see: what turning the plugin off takes away. */
export const shownCount = () => db.$count(outsideCalendar, isNotNull(outsideCalendar.shownAt));

/** The slot `settings.status`: its row on Integrations and the mark on its own page. None yet, or none shown, may be by choice. */
export async function outsideCalendarsStatus(now = new Date()): Promise<SettingsStatus> {
  const all = await listCalendars(now), late = all.filter((c) => c.state === "late").length, shown = all.filter((c) => c.state !== "not_shown").length;
  return { badge: null, status: late > 0 ? { tone: "due", words: `${late} can't be read` } : shown > 0 ? { tone: "done", words: `${shown} shown to families` }
    : { tone: "neutral", words: all.length === 0 ? "None added yet" : "None shown yet" } };
}
