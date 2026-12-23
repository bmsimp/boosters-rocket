import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { secretBox } from "@/lib/crypto/secret-box";
import { db } from "@/lib/db/client";
import { outsideCalendar, outsideCalendarEvent, outsideCalendarLeftOut, setting } from "@/lib/db/schema";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { seedStaff } from "./db";

/** A key as src/plugins/outside-calendars/parse-thread.ts makes one: 40 hex digits. */
export const outsideKey = (name: string) => createHash("sha256").update(name).digest("hex").slice(0, 40);

export type OutsideRow = Partial<Omit<typeof outsideCalendarEvent.$inferInsert, "calendarId">> & { key: string; startsOn: string };

/** A calendar as the portal keeps one after a good read, with its events. Its address is sealed and never asked for. */
export async function seedOutsideCalendar(o: { name: string; shown?: boolean; readAt?: Date; events: OutsideRow[]; leftOut?: string[] }): Promise<string> {
  const id = randomUUID(), { id: addedBy } = await seedStaff({ email: `calendars-${id}@club.example` });
  const sealed = secretBox().seal(`https://calendar.example.org/${id}.ics`, `outside-calendar:${id}`), readAt = o.readAt ?? new Date();
  await db.insert(outsideCalendar).values({ id, name: o.name, host: "calendar.example.org", addressCiphertext: sealed.ciphertext, addressKeyId: sealed.keyId,
    shownAt: o.shown === false ? null : readAt, triedAt: readAt, readAt, eventsFound: o.events.length, addedBy });
  for (let i = 0; i < o.events.length; i += 500) {
    await db.insert(outsideCalendarEvent).values(o.events.slice(i, i + 500).map((e) => ({ calendarId: id, title: "Outside event", place: "", details: "", endsOn: e.startsOn,
      allDay: !e.startsAt, cancelled: false, ...e })));
  }
  for (const title of o.leftOut ?? []) await db.insert(outsideCalendarLeftOut).values({ calendarId: id, title });
  return id;
}

/** The plugins that are on, set outright. */
export async function pluginsAre(...on: string[]): Promise<void> {
  await db.insert(setting).values({ key: PLUGINS_ON_KEY, value: on }).onConflictDoUpdate({ target: setting.key, set: { value: on } });
}
/** The plugins that are on now, to put back. */
export async function pluginsNow(): Promise<string[]> {
  return ((await db.select().from(setting).where(eq(setting.key, PLUGINS_ON_KEY)))[0]?.value as string[] | undefined) ?? [];
}

/** What families see and never see of the two calendars below. */
export const SHOWN = { calendar: "Lakeside High School", title: "Senior night assembly", key: outsideKey("shown") };
export const LEFT_OUT = { title: "Cafeteria menu posted", key: outsideKey("left out") };
export const NOT_SHOWN = { calendar: "District office draft", title: "Board work session", key: outsideKey("not shown") };
/** Every word and key no family may see. */
export const HIDDEN_WORDS = [LEFT_OUT.title, LEFT_OUT.key, NOT_SHOWN.calendar, NOT_SHOWN.title, NOT_SHOWN.key];

/** One calendar families are shown, with one of its titles left out, and one they aren't, each with an event tomorrow. */
export async function seedOutsideCalendars(): Promise<void> {
  const day = daysAfter(await clubToday(), 1);
  await seedOutsideCalendar({ name: SHOWN.calendar, leftOut: [LEFT_OUT.title], events: [
    { key: SHOWN.key, title: SHOWN.title, startsOn: day, startsAt: "09:30", endsAt: "10:15", place: "Main gym", details: "Guests sign in at the front office." },
    { key: LEFT_OUT.key, title: LEFT_OUT.title, startsOn: day },
  ] });
  await seedOutsideCalendar({ name: NOT_SHOWN.calendar, shown: false, events: [{ key: NOT_SHOWN.key, title: NOT_SHOWN.title, startsOn: day }] });
}
