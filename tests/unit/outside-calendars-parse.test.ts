import { afterEach, describe, expect, it, vi } from "vitest";

/** The memory a thread is given, and a smaller one for a test: no file the fetch lets through fills the real one. */
const memory = vi.hoisted(() => ({ given: [] as unknown[], small: false }));
vi.mock("node:worker_threads", async (original) => {
  const real = await original<typeof import("node:worker_threads")>();
  return { ...real, Worker: class extends real.Worker {
    constructor(from: string | URL, o: import("node:worker_threads").WorkerOptions) {
      memory.given.push({ env: o.env, limits: o.resourceLimits });
      super(from, memory.small ? { ...o, resourceLimits: { maxOldGenerationSizeMb: 6, maxYoungGenerationSizeMb: 1 } } : o);
    }
  } };
});

import { daysKept, PARSE_MS, parseCalendar, type OutsideRow } from "@/plugins/outside-calendars/parse";

// A calendar file read in its own thread (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, section 6). Every
// test runs the real thread.

const ID = "0b5e4d1c-0000-4000-8000-000000000001", ZONE = "America/Chicago", TODAY = "2026-12-22";
const cal = (...lines: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...lines, "END:VCALENDAR", ""].join("\r\n");
const event = (...lines: string[]) => ["BEGIN:VEVENT", ...(lines.some((l) => l.startsWith("UID")) ? [] : ["UID:one@school"]), ...lines, "END:VEVENT"].join("\r\n");
const parse = (text: string, o: Partial<{ calendarId: string; zone: string; today: string }> = {}) => parseCalendar(text, { calendarId: ID, zone: ZONE, today: TODAY, ...o });
async function rowsOf(text: string, o = {}): Promise<OutsideRow[]> {
  const a = await parse(text, o);
  if (!a.ok) throw new Error(a.code);
  return a.rows;
}
const when = (r: OutsideRow | undefined) => r && `${r.startsOn} ${r.startsAt ?? "all day"} to ${r.endsOn} ${r.endsAt ?? "-"}`;

afterEach(() => { vi.restoreAllMocks(); memory.small = false; });

describe("times, on the club's clock", () => {
  it.each([
    ["in UTC", ["DTSTART:20270115T010000Z", "DTEND:20270115T023000Z"], "2027-01-14 19:00 to 2027-01-14 20:30"],
    ["in a named zone", ["DTSTART;TZID=America/New_York:20270115T190000", "DTEND;TZID=America/New_York:20270115T200000"], "2027-01-15 18:00 to 2027-01-15 19:00"],
    ["under a Windows zone name", ["DTSTART;TZID=Eastern Standard Time:20270715T190000", "DTEND;TZID=Eastern Standard Time:20270715T200000"], "2027-07-15 18:00 to 2027-07-15 19:00"],
    ["under Windows' long name", ['DTSTART;TZID="(UTC-07:00) Mountain Time (US & Canada)":20270115T190000', "DURATION:PT1H"], "2027-01-15 20:00 to 2027-01-15 21:00"],
    ["under a known zone's longer name", ["DTSTART;TZID=/mozilla.org/20050126_1/America/New_York:20270115T190000"], "2027-01-15 18:00 to 2027-01-15 -"],
    ["with no zone: the club's own", ["DTSTART:20270115T190000", "DTEND:20270115T200000"], "2027-01-15 19:00 to 2027-01-15 20:00"],
    ["in a zone nobody knows: the club's own", ["DTSTART;TZID=Band Time:20270115T190000", "DTEND;TZID=Band Time:20270115T200000"], "2027-01-15 19:00 to 2027-01-15 20:00"],
    ["in Microsoft's custom zone with no rules: the club's own", ["DTSTART;TZID=Customized Time Zone:20270115T190000", "DURATION:PT30M"], "2027-01-15 19:00 to 2027-01-15 19:30"],
    ["over midnight", ["DTSTART:20270115T220000", "DTEND:20270116T010000"], "2027-01-15 22:00 to 2027-01-16 01:00"],
    ["on one whole day", ["DTSTART;VALUE=DATE:20270115", "DTEND;VALUE=DATE:20270116"], "2027-01-15 all day to 2027-01-15 -"],
    ["on one whole day with no end", ["DTSTART;VALUE=DATE:20270115"], "2027-01-15 all day to 2027-01-15 -"],
    ["over several whole days", ["DTSTART;VALUE=DATE:20270315", "DTEND;VALUE=DATE:20270320"], "2027-03-15 all day to 2027-03-19 -"],
  ])("reads one %s", async (_what, lines, expected) => { expect((await rowsOf(cal(event(...lines)))).map(when)).toEqual([expected]); });

  it("keeps an all-day event on its day, wherever the club is", async () => {
    for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC"]) expect((await rowsOf(cal(event("DTSTART;VALUE=DATE:20270115")), { zone })).map(when), zone).toEqual(["2027-01-15 all day to 2027-01-15 -"]);
  });

  it("reads a zone by the file's own rules when its name says nothing", async () => {
    const zone = ["BEGIN:VTIMEZONE", "TZID:District", "BEGIN:STANDARD", "DTSTART:16010101T020000", "TZOFFSETFROM:-0400", "TZOFFSETTO:-0500", "END:STANDARD", "BEGIN:DAYLIGHT", "DTSTART:16010101T020000", "TZOFFSETFROM:-0500", "TZOFFSETTO:-0400", "END:DAYLIGHT", "END:VTIMEZONE"];
    const rows = await rowsOf(cal(...zone, event("UID:a", "DTSTART;TZID=District:20270115T190000"), event("UID:b", "DTSTART;TZID=District:20270715T190000")));
    expect(rows.map(when)).toEqual(["2027-01-15 18:00 to 2027-01-15 -", "2027-07-15 18:00 to 2027-07-15 -"]);
  });

  it("holds a weekly event at its own clock time across a change of the clocks", async () => {
    const rows = await rowsOf(cal(event("DTSTART;TZID=America/Chicago:20270301T180000", "DTEND;TZID=America/Chicago:20270301T190000", "RRULE:FREQ=WEEKLY;COUNT=4")));
    expect(rows.map(when)).toEqual(["01", "08", "15", "22"].map((d) => `2027-03-${d} 18:00 to 2027-03-${d} 19:00`));
  });
});

describe("repeats", () => {
  const series = ["UID:s", "SUMMARY:Board meeting", "DTSTART;TZID=America/Chicago:20270104T180000", "DTEND;TZID=America/Chicago:20270104T190000"];

  it("leaves out an exception, moves a moved one, and says a cancelled one is", async () => {
    const rows = await rowsOf(cal(event(...series, "RRULE:FREQ=WEEKLY;COUNT=4", "EXDATE;TZID=America/Chicago:20270111T180000"),
      event("UID:s", "RECURRENCE-ID;TZID=America/Chicago:20270118T180000", "SUMMARY:Board meeting (moved)", "DTSTART;TZID=America/Chicago:20270119T170000", "DTEND;TZID=America/Chicago:20270119T180000"),
      event("UID:s", "RECURRENCE-ID;TZID=America/Chicago:20270125T180000", "SUMMARY:Board meeting", "STATUS:CANCELLED", "DTSTART;TZID=America/Chicago:20270125T180000")));
    expect(rows.map((r) => [when(r)!.slice(0, 16), r.title, r.cancelled])).toEqual([["2027-01-04 18:00", "Board meeting", false], ["2027-01-19 17:00", "Board meeting (moved)", false], ["2027-01-25 18:00", "Board meeting", true]]);
  });

  it("keeps each date's key when it is renamed or moved, and gives another calendar's its own", async () => {
    const before = await rowsOf(cal(event(...series, "RRULE:FREQ=WEEKLY;COUNT=3")));
    const after = await rowsOf(cal(event(...series.with(1, "SUMMARY:Renamed"), "RRULE:FREQ=WEEKLY;COUNT=3"),
      event("UID:s", "RECURRENCE-ID;TZID=America/Chicago:20270111T180000", "SUMMARY:Moved", "DTSTART;TZID=America/Chicago:20270113T090000")));
    expect(new Set(before.map((r) => r.key)).size).toBe(3);
    expect(after.map((r) => r.key)).toEqual(before.map((r) => r.key));
    expect(after[1]!.title).toBe("Moved");
    const single = (start: string) => rowsOf(cal(event(`DTSTART:${start}`, `SUMMARY:${start}`)));
    expect((await single("20270115T190000"))[0]!.key).toBe((await single("20270220T080000"))[0]!.key);
    const other = await rowsOf(cal(event(...series, "RRULE:FREQ=WEEKLY;COUNT=3")), { calendarId: ID.replace(/1$/, "2") });
    expect(other.map((r) => r.key).filter((k) => before.some((b) => b.key === k))).toEqual([]);
  });

  it("keeps every moved date of a series the file no longer holds", async () => {
    const moved = (d: string) => event("UID:s", `RECURRENCE-ID:202701${d}T180000`, `DTSTART:202701${d}T200000`);
    expect((await rowsOf(cal(moved("04"), moved("11"), moved("18")))).map((r) => r.startsOn)).toEqual(["2027-01-04", "2027-01-11", "2027-01-18"]);
  });

  it("repeats an all-day event by its day", async () => {
    const rows = await rowsOf(cal(event("DTSTART;VALUE=DATE:20270104", "RRULE:FREQ=WEEKLY;COUNT=3", "EXDATE;VALUE=DATE:20270111")));
    expect(rows.map(when)).toEqual(["2027-01-04 all day to 2027-01-04 -", "2027-01-18 all day to 2027-01-18 -"]);
  });

  it("covers the first of last month to the end of the month a year ahead", async () => {
    expect(daysKept(TODAY)).toEqual({ from: "2026-11-01", to: "2027-12-31" });
    expect(daysKept("2027-01-31")).toEqual({ from: "2026-12-01", to: "2028-01-31" });
    const on = (d: string) => event(`UID:${d}`, `DTSTART;VALUE=DATE:${d}`);
    expect((await rowsOf(cal(...["20261031", "20261101", "20271231", "20280101"].map(on)))).map((r) => r.startsOn)).toEqual(["2026-11-01", "2027-12-31"]);
    const at = (d: string) => event(`UID:${d}`, `DTSTART:${d}`);
    expect((await rowsOf(cal(...["20261031T235900", "20261101T000000", "20271231T235900", "20280101T000000"].map(at)))).map((r) => r.startsOn)).toEqual(["2026-11-01", "2027-12-31"]);
    // One under way on the first day is kept, and one that ended as it began is not.
    expect(await rowsOf(cal(event("UID:a", "DTSTART;VALUE=DATE:20261030", "DTEND;VALUE=DATE:20261102"), event("UID:b", "DTSTART;VALUE=DATE:20261030", "DTEND;VALUE=DATE:20261101")))).toHaveLength(1);
  });
});

describe("files that say things oddly", () => {
  const weekly = ["UID:s", "SUMMARY:Practice", "DTSTART;TZID=America/Chicago:20270104T180000", "DTEND;TZID=America/Chicago:20270104T190000", "RRULE:FREQ=WEEKLY;COUNT=3"];
  const days = ["UID:s", "SUMMARY:Spirit day", "DTSTART;VALUE=DATE:20270104", "RRULE:FREQ=WEEKLY;COUNT=3"];
  const whens = async (...events: string[]) => (await rowsOf(cal(...events))).map(when);

  it("read a moved date by its own kind: a timed one made all-day, and a whole day given a time", async () => {
    expect(await whens(event(...weekly), event("UID:s", "RECURRENCE-ID;TZID=America/Chicago:20270111T180000", "DTSTART;VALUE=DATE:20270111")))
      .toEqual(["2027-01-04 18:00 to 2027-01-04 19:00", "2027-01-11 all day to 2027-01-11 -", "2027-01-18 18:00 to 2027-01-18 19:00"]);
    expect(await whens(event(...days), event("UID:s", "RECURRENCE-ID;VALUE=DATE:20270111", "DTSTART;TZID=America/Chicago:20270111T180000", "DTEND;TZID=America/Chicago:20270111T190000")))
      .toEqual(["2027-01-04 all day to 2027-01-04 -", "2027-01-11 18:00 to 2027-01-11 19:00", "2027-01-18 all day to 2027-01-18 -"]);
  });

  it.each([["Central", "-0600", "-0500", "America/Chicago"], ["Pacific", "-0800", "-0700", "America/Los_Angeles"], ["Eastern", "-0500", "-0400", "America/New_York"], ["India", "+0530", null, "Asia/Kolkata"]] as const)(
    "hold a %s zone of the file's own at its clock time all year, for an event begun years ago", async (_name, standard, daylight, zone) => {
      const part = (kind: string, to: string, from: string) => [`BEGIN:${kind}`, "DTSTART:16010101T020000", `TZOFFSETFROM:${from}`, `TZOFFSETTO:${to}`, `END:${kind}`];
      const rules = ["BEGIN:VTIMEZONE", "TZID:Our Time", ...part("STANDARD", standard, daylight ?? standard), ...(daylight ? part("DAYLIGHT", daylight, standard) : []), "END:VTIMEZONE"];
      const rows = await rowsOf(cal(...rules, event("DTSTART;TZID=Our Time:20150706T180000", "RRULE:FREQ=MONTHLY")), { zone });
      expect(rows).toHaveLength(14);
      expect(new Set(rows.map((r) => r.startsAt))).toEqual(new Set(["18:00"]));
    });

  it("keep events that share an id apart, by keys that stay whatever their order, and take the last version of one", async () => {
    const concert = event("UID:x", "SUMMARY:Concert", "DTSTART:20270104T180000"), game = event("UID:x", "SUMMARY:Game", "DTSTART:20270210T180000");
    const keys = async (...e: string[]) => Object.fromEntries((await rowsOf(cal(...e))).map((r) => [r.title, r.key]));
    const both = await keys(concert, game);
    expect(Object.keys(both)).toEqual(["Concert", "Game"]);
    expect(await keys(game, concert)).toEqual(both);
    expect(await parse(cal(concert, event("UID:x", "SUMMARY:Often", "DTSTART:20270104T180000", "RRULE:FREQ=HOURLY")))).toMatchObject({ ok: true, leftOff: 1, rows: [{ title: "Concert" }] });
    expect(await parse(cal(event("UID:x", "SEQUENCE:2", "SUMMARY:New", "DTSTART:20270105T180000"), event("UID:x", "SEQUENCE:1", "SUMMARY:Old", "DTSTART:20270104T180000")))).toMatchObject({ ok: true, leftOff: 1, rows: [{ title: "New" }] });
    const noId = (place: string) => ["BEGIN:VEVENT", "SUMMARY:Game", `LOCATION:${place}`, "DTSTART:20270104T180000", "END:VEVENT"].join("\r\n");
    expect((await rowsOf(cal(noId("Gym A"), noId("Gym B")))).map((r) => r.place).sort()).toEqual(["Gym A", "Gym B"]);
  });

  it("give a moved date the words and the length it leaves out", async () => {
    const said = async (...e: string[]) => (await rowsOf(cal(...e))).map((r) => [when(r), r.title, r.place, r.cancelled]);
    expect(await said(event(...weekly, "LOCATION:Gym"), event("UID:s", "RECURRENCE-ID;TZID=America/Chicago:20270111T180000", "DTSTART;TZID=America/Chicago:20270111T200000"), event("UID:s", "RECURRENCE-ID;TZID=America/Chicago:20270118T180000", "DTSTART;TZID=America/Chicago:20270118T180000", "STATUS:CANCELLED")))
      .toEqual([["2027-01-04 18:00 to 2027-01-04 19:00", "Practice", "Gym", false], ["2027-01-11 20:00 to 2027-01-11 21:00", "Practice", "Gym", false], ["2027-01-18 18:00 to 2027-01-18 19:00", "Practice", "Gym", true]]);
    expect(await whens(event(...days, "DTEND;VALUE=DATE:20270106"), event("UID:s", "RECURRENCE-ID;VALUE=DATE:20270111", "DTSTART;VALUE=DATE:20270113"))).toEqual(["2027-01-04 all day to 2027-01-05 -", "2027-01-13 all day to 2027-01-14 -", "2027-01-18 all day to 2027-01-19 -"]);
  });

  it("read an event given twice as one, its moved date moved", async () => {
    const moved = event("UID:s", "RECURRENCE-ID;TZID=America/Chicago:20270111T180000", "DTSTART;TZID=America/Chicago:20270111T160000");
    expect((await rowsOf(cal(event(...weekly), event(...weekly), moved))).map((r) => r.startsAt)).toEqual(["18:00", "16:00", "18:00"]);
    const changed = (title: string, at: string) => event("UID:c", `SUMMARY:${title}`, "DTSTART:20270104T180000", `LAST-MODIFIED:${at}`);
    expect(await parse(cal(changed("New", "20261202T000000Z"), changed("Old", "20261201T000000Z")))).toMatchObject({ ok: true, leftOff: 1, rows: [{ title: "New" }] });
    // Two versions of a moved date, one naming it in UTC and one on its own clock: the later version.
    const version = (n: number, id: string, time: string) => event("UID:s", `SEQUENCE:${n}`, `RECURRENCE-ID${id}`, `DTSTART;TZID=America/Chicago:20270111T${time}`);
    expect((await rowsOf(cal(event(...weekly), version(2, ":20270112T000000Z", "200000"), version(1, ";TZID=America/Chicago:20270111T180000", "170000")))).map((r) => r.startsAt)).toEqual(["18:00", "20:00", "18:00"]);
  });

  it("never give one event's key to another that shares its id", async () => {
    const named = (title: string, day: string) => event("UID:x", `SUMMARY:${title}`, `DTSTART:${day}T180000`);
    const concert = named("Concert", "20270104"), game = named("Game", "20270210"), banquet = named("Banquet", "20270501");
    const keys = async (...e: string[]) => Object.fromEntries((await rowsOf(cal(...e))).map((r) => [r.title, r.key]));
    const two = await keys(concert, game), three = await keys(concert, game, banquet), left = await keys(game, banquet);
    expect(three).toMatchObject(two);
    expect(three).toMatchObject(left);
    expect(new Set(Object.values(three)).size).toBe(3);
    // One alone goes by its id, so a rename keeps its key, and that key was never another's.
    const alone = await keys(game);
    expect(Object.values(three)).not.toContain(alone.Game);
    expect((await keys(named("Big game", "20270210")))["Big game"]).toBe(alone.Game);
  });

  it("read thousands of events that share an id and a start in good time", async () => {
    const began = performance.now();
    const read = await parse(cal(...Array.from({ length: 5000 }, (_, i) => event("UID:x", `SUMMARY:Game ${i}`, "DTSTART:20270104T180000"))));
    expect(read.ok).toBe(true);
    expect(performance.now() - began).toBeLessThan(5000);
  });

  it("read EST by the summer rules the file gives it", async () => {
    const rules = ["BEGIN:VTIMEZONE", "TZID:EST", "BEGIN:STANDARD", "TZOFFSETTO:-0500", "END:STANDARD", "BEGIN:DAYLIGHT", "TZOFFSETTO:-0400", "END:DAYLIGHT", "END:VTIMEZONE"];
    expect(await whens(...rules, event("DTSTART;TZID=EST:20270715T190000"))).toEqual(["2027-07-15 18:00 to 2027-07-15 -"]);
  });

  it("lose one event for a date that can't be read, never the calendar, and take a bad end as none", async () => {
    const good = event("UID:good", "SUMMARY:Good", "DTSTART:20270104T180000");
    for (const bad of ["20270104T18", "20271304T180000", "20270230", "soon", ""]) expect(await parse(cal(good, event("UID:b", `DTSTART:${bad}`, "RRULE:FREQ=DAILY"))), bad).toMatchObject({ ok: true, leftOff: 1, rows: [{ title: "Good" }] });
    expect(await whens(event("DTSTART:20270104T1800", "DTEND:20270104T1900"))).toEqual(["2027-01-04 18:00 to 2027-01-04 19:00"]);
    for (const end of ["DTEND:later", "DTEND;VALUE=DATE:20270105", "DTEND:20270104T170000", "DURATION:P", "DURATION:long"]) expect(await whens(event("DTSTART:20270104T180000", end)), end).toEqual(["2027-01-04 18:00 to 2027-01-04 -"]);
  });

  it("add the dates named one by one, with their length", async () => {
    expect(await whens(event("DTSTART:20270104T180000", "DTEND:20270104T190000", "RDATE:20270106T180000,20270320T180000", "RDATE;VALUE=PERIOD:20270108T200000/PT5H")))
      .toEqual(["2027-01-04 18:00 to 2027-01-04 19:00", "2027-01-06 18:00 to 2027-01-06 19:00", "2027-01-08 20:00 to 2027-01-08 21:00", "2027-03-20 18:00 to 2027-03-20 19:00"]);
    expect(await whens(event("DTSTART;VALUE=DATE:20270104", "DTEND;VALUE=DATE:20270106", "RDATE;VALUE=DATE:20270313"))).toEqual(["2027-01-04 all day to 2027-01-05 -", "2027-03-13 all day to 2027-03-14 -"]);
  });

  it.each(["RRULE:FREQ=FORTNIGHTLY", "RRULE:FREQ=WEEKLY;BYDAY=XX", "RRULE:FREQ=DAILY;INTERVAL=0", "RRULE:INTERVAL=2", "RRULE:FREQ=YEARLY;BYMONTH=13", "RRULE:FREQ=DAILY;UNTIL=20270230", "RRULE:FREQ=MONTHLY;BYDAY=9MO", "RRULE:FREQ=DAILY;FREQ=WEEKLY", "RDATE:whenever"])("keep the first date of an event told to repeat by %s, and count the rest as left off", async (line) => {
    expect(await parse(cal(event("DTSTART:20270104T180000", line)))).toMatchObject({ ok: true, leftOff: 1, rows: [{ startsOn: "2027-01-04" }] });
  });

  it("count a second rule, and a change to every later date, as left off", async () => {
    expect(await parse(cal(event(...weekly, "RRULE:FREQ=MONTHLY")))).toMatchObject({ ok: true, leftOff: 1, rows: [{}, {}, {}] });
    expect(await parse(cal(event(...weekly), event("UID:s", "RECURRENCE-ID;RANGE=THISANDFUTURE;TZID=America/Chicago:20270111T180000", "DTSTART:20270111T200000")))).toMatchObject({ ok: true, leftOff: 1, rows: [{}, { startsAt: "20:00" }, {}] });
  });

  it("read a day alone, in a timed series, as the series' date of that day", async () => {
    const daily = ["UID:s", "DTSTART;TZID=America/Chicago:20270104T180000", "RRULE:FREQ=DAILY;COUNT=4"];
    expect((await rowsOf(cal(event(...daily, "EXDATE;VALUE=DATE:20270106")))).map((r) => r.startsOn)).toEqual(["2027-01-04", "2027-01-05", "2027-01-07"]);
    expect((await rowsOf(cal(event(...daily), event("UID:s", "RECURRENCE-ID;VALUE=DATE:20270106", "DTSTART:20270120T180000")))).map((r) => r.startsOn)).toEqual(["2027-01-04", "2027-01-05", "2027-01-07", "2027-01-20"]);
    expect((await rowsOf(cal(event(...days, "EXDATE:20270111T000000Z")))).map((r) => r.startsOn)).toEqual(["2027-01-04", "2027-01-18"]);
  });
});

describe("a file built to do harm", () => {
  it.each(["FREQ=SECONDLY", "FREQ=MINUTELY;INTERVAL=5", "freq=hourly", "FREQ= SECONDLY", 'FREQ="SECONDLY"', "FREQ=SECONDLY,", "INTERVAL=2;FREQ=HOURLY", "FREQ=DAILY;BYHOUR=1,2,3", "FREQ=DAILY;BYSECOND=0,1", "FREQ=YEARLY;BYMINUTE=0,30"])("leaves off an event that repeats by %s, and its moved dates, and counts it", async (rule) => {
    const a = await parse(cal(event("UID:bad", "DTSTART:20270104T180000", `RRULE:${rule}`), event("UID:bad", "RECURRENCE-ID:20270104T180000", "DTSTART:20270104T190000"), event("UID:good", "DTSTART:20270104T180000")));
    expect(a).toMatchObject({ ok: true, leftOff: 1, rows: [{ startsAt: "18:00" }] });
  });

  it("refuses 5,001 events, and reads 5,000 of which it keeps the 2,000 soonest", async () => {
    const many = (n: number) => cal(...Array.from({ length: n }, (_, i) => event(`UID:${i}`, `DTSTART:2027${String(1 + (i % 12)).padStart(2, "0")}15T180000`)));
    expect(await parse(many(5001))).toEqual({ ok: false, code: "too_many_events" });
    const a = await parse(many(5000));
    if (!a.ok) throw new Error(a.code);
    expect(a).toMatchObject({ leftOff: 3000 });
    expect(a.rows).toHaveLength(2000);
    expect(a.rows.at(-1)!.startsOn).toBe("2027-05-15");
  });

  it("keeps 400 dates of one event at most, soonest first", async () => {
    const a = await parse(cal(event("DTSTART;VALUE=DATE:20200101", "RRULE:FREQ=DAILY")));
    expect(a).toMatchObject({ ok: true, leftOff: 26 });
    if (a.ok) expect([a.rows.length, a.rows[0]!.startsOn]).toEqual([400, "2026-11-01"]);
  });

  it("reads thousands of zones no place has, and long words on many dates, without the time or memory to match", async () => {
    const zones = Array.from({ length: 4000 }, (_, i) => ["BEGIN:VTIMEZONE", `TZID:Z ${i}`, "BEGIN:STANDARD", `TZOFFSETTO:+${String(1000 + (i % 60))}`, "END:STANDARD", "END:VTIMEZONE", event(`UID:${i}`, `DTSTART;TZID=Z ${i}:20270104T180000`)].join("\r\n"));
    const before = process.memoryUsage().rss, began = performance.now();
    let most = before;
    const watch = setInterval(() => { most = Math.max(most, process.memoryUsage().rss); }, 20);
    expect(await parse(cal(...zones))).toMatchObject({ ok: true, leftOff: 2000 });
    clearInterval(watch);
    expect((most - before) / 1024 ** 2).toBeLessThan(300);
    expect(await parse(cal(event("DTSTART:20270104T180000", "RRULE:FREQ=DAILY", `DESCRIPTION:${"<script ".repeat(2480)}`)))).toMatchObject({ ok: true });
    expect(performance.now() - began).toBeLessThan(8000);
  });

  it("refuses more than 20,000 dates named one by one", async () => {
    const named = (n: number) => cal(event("DTSTART:20270104T180000", `EXDATE:${Array.from({ length: n }, () => "20270105T180000").join(",")}`));
    expect(await parse(named(20_001))).toEqual({ ok: false, code: "too_many_dates" });
    expect(await parse(named(20_000))).toMatchObject({ ok: true, rows: [{}] });
  });

  it("refuses a web page, nothing at all, and a file cut short", async () => {
    for (const text of ["<!doctype html><html><body>BEGIN:VCALENDAR</body></html>", "", "hello"]) expect(await parse(text), text).toEqual({ ok: false, code: "not_calendar" });
    const whole = cal(event("DTSTART:20270115T190000", "SUMMARY:Concert"));
    for (const cut of [whole.replace(/END:VCALENDAR\r\n$/, ""), whole.slice(0, whole.indexOf("END:VEVENT")), whole.replace("END:VEVENT\r\n", "")]) expect(await parse(cut)).toEqual({ ok: false, code: "cut_short" });
  });

  it("ends a thread that takes too long, with this one still answering", async () => {
    // Minutes of work, with the limit itself shortened from outside. The real one is timed in the built
    // image (scripts/smoke-image.sh).
    expect(PARSE_MS).toBe(10_000);
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((f: () => void, ms?: number) => real(f, ms === PARSE_MS ? 1500 : ms)) as typeof setTimeout);
    const never = Array.from({ length: 5000 }, (_, i) => event(`UID:${i}`, "DTSTART;TZID=America/Chicago:19300101T180000", "RRULE:FREQ=DAILY;BYSETPOS=1;BYDAY=SU,MO,TU,WE,TH,FR,SA;COUNT=39000"));
    let ticks = 0, longest = 0, last = performance.now();
    const beat = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; ticks += 1; }, 20);
    const began = performance.now();
    const a = await parse(cal(...never));
    clearInterval(beat);
    expect(a).toEqual({ ok: false, code: "parse_too_slow" });
    expect(performance.now() - began).toBeLessThan(5000);
    expect(ticks).toBeGreaterThan(20);
    expect(longest).toBeLessThan(1000);
  });

  it("gives the thread a memory of its own and none of the app's environment, and ends one that fills it", async () => {
    memory.given = [];
    memory.small = true;
    expect(await parse(cal(event("DTSTART:20270115T190000")))).toEqual({ ok: false, code: "parse_too_big" });
    expect(memory.given).toEqual([{ env: {}, limits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 } }]);
  });
});

describe("words", () => {
  const words = async (...lines: string[]) => { const [r] = await rowsOf(cal(event("DTSTART:20270115T190000", ...lines))); return r!; };

  it("are plain text: no tag, control character or direction mark", async () => {
    const r = await words("SUMMARY;LANGUAGE=en:<b>Winter</b> \u202econcert\u0007\u200b", "LOCATION:Gym\\, Hall <img src=x onerror=alert(1)>B",
      "DESCRIPTION:<p>Doors at 6 &amp\\; music at 7.</p><script>alert(\"x\")</script><br>Bring a <a href=\"https://x.example\">friend</a>\\n\\n\\n\\n&lt\\;3 &#8238\\;&#x41\\;");
    expect(r).toMatchObject({ title: "Winter concert", place: "Gym, Hall B" });
    expect(r.details).toBe("Doors at 6 & music at 7.\n\nBring a friend\n\n<3 A");
  });

  it("make no tag by losing one, and hold no invisible mark that tells two alike apart", async () => {
    const r = await words("SUMMARY:<scr<b></b>ipt>alert(1)</scr<b></b>ipt> Bo\u00adard\u180e meet\u{e0041}ing", "LOCATION:<<b>img src=x onerror=alert(1)>", `DESCRIPTION:${"<".repeat(30)}b${">".repeat(30)} \u{1f469}\u200d\u{1f52c}`);
    expect(r.title).toBe("alert(1) Board meeting");
    expect(r.place).toBe("");
    expect(r.details).not.toMatch(/<[a-z!/]/i);
    expect(r.details).toContain("\u{1f469}\u200d\u{1f52c}");
  });

  it("are cut to their length, never through a character", async () => {
    const r = await words(`SUMMARY:${"🎺".repeat(300)}`, `LOCATION:${"p".repeat(300)}`, `DESCRIPTION:${"d".repeat(5000)}`);
    expect([[...r.title].length, r.place.length, r.details.length]).toEqual([200, 200, 2000]);
    expect(r.title.isWellFormed()).toBe(true);
  });

  it("clean a file made to be slow to clean", async () => {
    const began = performance.now();
    await words(`SUMMARY:${"<".repeat(200_000)}`, `DESCRIPTION:${"<script ".repeat(50_000)}`, `LOCATION:${"&#".repeat(100_000)}`);
    expect(performance.now() - began).toBeLessThan(5000);
  });

  it("keep nothing else of the file: no attendee, organizer, attachment, alarm or link", async () => {
    const [r, ...rest] = await rowsOf(cal(event("DTSTART:20270115T190000", "SUMMARY:Concert", "ATTENDEE;CN=Secret Person:mailto:secret@x.example", "ORGANIZER:mailto:secret@x.example", "ATTACH:https://secret.example/a", "URL:https://secret.example/", "X-SECRET:secret", "COMMENT:secret", "BEGIN:VALARM", "DESCRIPTION:secret", "END:VALARM"),
      "BEGIN:VTODO", "UID:t", "DTSTART:20270115T190000", "SUMMARY:secret", "END:VTODO"));
    expect(rest).toEqual([]);
    expect(Object.keys(r!).sort()).toEqual(["allDay", "cancelled", "details", "endsAt", "endsOn", "key", "place", "startsAt", "startsOn", "title"]);
    expect(JSON.stringify(r)).not.toMatch(/secret/i);
  });

  it("join a line folded over several, and survive an id that is a trap for an object", async () => {
    expect((await words("SUMMARY:Winter con", " cert")).title).toBe("Winter concert");
    expect((await rowsOf(cal(...["__proto__", "constructor", "toString"].map((id) => event(`UID:${id}`, "DTSTART:20270115T190000"))))).length).toBe(3);
  });

  it("tell two events with no id apart, the same way each time", async () => {
    const file = cal(...["Concert", "Game"].map((t) => ["BEGIN:VEVENT", "DTSTART:20270115T190000", `SUMMARY:${t}`, "END:VEVENT"].join("\r\n")));
    const [a, b] = [await rowsOf(file), await rowsOf(file)];
    expect(a).toHaveLength(2);
    expect(a.map((r) => r.key)).toEqual(b.map((r) => r.key));
  });
});
