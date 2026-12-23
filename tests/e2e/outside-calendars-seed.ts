import type postgres from "postgres";

/**
 * Outside calendars as families meet them (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, slice 3): off in
 * the seed, put there for one test at a time. One calendar staff show, with an event tomorrow, one cancelled, one over
 * two days, one with no end, and a title staff leave out; and one they don't show. Every read is a moment ago and the
 * browser run has no worker, so nothing is asked of any address: the one stored here is no sealed address at all.
 */
export const E2E_OUTSIDE = {
  shown: "0ca1e000-0000-4000-8000-0000000000e1",
  notShown: "0ca1e000-0000-4000-8000-0000000000e2",
  /** Added by a test of its own. */
  extra: "0ca1e000-0000-4000-8000-0000000000e3",
  calendar: "Westfield Schools",
  play: "e2e0000000000000000000000000000000000001", playTitle: "Fall play: Our Town",
  picnic: "e2e0000000000000000000000000000000000002", picnicTitle: "All-school picnic",
  leftOut: "e2e0000000000000000000000000000000000005", leftOutTitle: "Cafeteria menu posted",
  hidden: "e2e0000000000000000000000000000000000006", hiddenTitle: "Board work session", hiddenCalendar: "District office draft",
} as const;
/** What no page may send a family: the calendar that isn't shown and the title left out. */
export const OUTSIDE_HIDDEN: readonly string[] = [E2E_OUTSIDE.leftOutTitle, E2E_OUTSIDE.hiddenTitle, E2E_OUTSIDE.hiddenCalendar];

export type OutsideSeedEvent = { key: string; title: string; day: number; days?: number; place?: string; details?: string; from?: string; to?: string; cancelled?: boolean };

/** One calendar read a moment ago, `day` counted from today. */
export async function addOutsideCalendar(sql: postgres.Sql | postgres.TransactionSql, id: string, name: string, shown: boolean, events: OutsideSeedEvent[]): Promise<void> {
  await sql`INSERT INTO outside_calendar (id, name, address_ciphertext, address_key_id, host, shown_at, tried_at, read_at, events_found, added_by)
    VALUES (${id}, ${name}, 'none', 'none', 'calendar.example', ${shown ? sql`now()` : null}, now(), now(), ${events.length}, (SELECT id FROM staff_user ORDER BY created_at LIMIT 1))`;
  for (let i = 0; i < events.length; i += 500) {
    await sql`INSERT INTO outside_calendar_event (key, calendar_id, title, place, details, starts_on, ends_on, all_day, starts_at, ends_at, cancelled)
      SELECT e.key, ${id}, e.title, coalesce(e.place, ''), coalesce(e.details, ''), current_date + e.day, current_date + e.day + coalesce(e.days, 1) - 1, e."from" IS NULL, e."from"::time, e."to"::time, coalesce(e.cancelled, false)
      FROM jsonb_to_recordset(${sql.json(events.slice(i, i + 500))}) AS e(key text, title text, day int, days int, place text, details text, "from" text, "to" text, cancelled boolean)`;
  }
}

/** Makes every read of the calendars' events fail, as a database in trouble would, until the answer is called. */
export async function breakOutsideCalendars(sql: postgres.Sql): Promise<() => Promise<void>> {
  await sql`ALTER TABLE outside_calendar_left_out RENAME TO outside_calendar_left_out_e2e_away`;
  return () => mend(sql);
}
const mend = async (sql: postgres.Sql) => { await sql.unsafe("SET client_min_messages = error; ALTER TABLE IF EXISTS outside_calendar_left_out_e2e_away RENAME TO outside_calendar_left_out"); };

/** Turns the plugin on with the calendars above. Hands back what puts the seed as it was. */
export async function openOutsideCalendars(sql: postgres.Sql): Promise<() => Promise<void>> {
  const o = E2E_OUTSIDE;
  const close = async () => {
    await mend(sql);
    await sql`DELETE FROM outside_calendar WHERE id IN (${o.shown}, ${o.notShown}, ${o.extra})`; // its events and titles go with it
    await sql`UPDATE setting SET value = value - 'outside-calendars' WHERE key = 'plugins.on'`;
  };
  await close(); // what a run cut off left behind
  await sql.begin(async (tx) => {
    await addOutsideCalendar(tx, o.shown, o.calendar, true, [
      { key: o.play, title: o.playTitle, day: 1, from: "19:00", to: "21:00", place: "Westfield High School auditorium", details: "Doors open at 6:30 pm.\nTickets: https://www.westfield.example/tickets" },
      { key: o.picnic, title: o.picnicTitle, day: 2, from: "12:00", place: "Lower field", cancelled: true },
      { key: "e2e0000000000000000000000000000000000003", title: "No school: teacher work days", day: 3, days: 2 },
      { key: "e2e0000000000000000000000000000000000004", title: "Kindergarten open house", day: 4, from: "17:30", place: "All elementary schools" },
      { key: o.leftOut, title: o.leftOutTitle, day: 1 },
    ]);
    await tx`INSERT INTO outside_calendar_left_out (calendar_id, title) VALUES (${o.shown}, ${o.leftOutTitle})`;
    await addOutsideCalendar(tx, o.notShown, o.hiddenCalendar, false, [{ key: o.hidden, title: o.hiddenTitle, day: 1 }]);
    await tx`UPDATE setting SET value = value || '["outside-calendars"]'::jsonb WHERE key = 'plugins.on'`;
  });
  return close;
}
