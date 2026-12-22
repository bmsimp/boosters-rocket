import { afterEach, describe, expect, it, vi } from "vitest";

/** The memory a thread is given, and a smaller one for a test: no file the fetch lets through fills the real one. */
const memory = vi.hoisted(() => ({ given: [] as unknown[], small: false }));
vi.mock("node:worker_threads", async (original) => {
  const real = await original<typeof import("node:worker_threads")>();
  return { ...real, Worker: class extends real.Worker {
    constructor(from: string | URL, o: import("node:worker_threads").WorkerOptions) {
      memory.given.push(o.resourceLimits);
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

describe("a file built to do harm", () => {
  it.each(["FREQ=SECONDLY", "FREQ=MINUTELY;INTERVAL=5", "freq=hourly", "INTERVAL=2;FREQ=HOURLY", "FREQ=DAILY;BYHOUR=1,2,3", "FREQ=DAILY;BYSECOND=0,1", "FREQ=YEARLY;BYMINUTE=0,30"])("leaves off an event that repeats by %s, and its moved dates, and counts it", async (rule) => {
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

  it("refuses a web page, nothing at all, and a file cut short", async () => {
    for (const text of ["<!doctype html><html><body>BEGIN:VCALENDAR</body></html>", "", "hello"]) expect(await parse(text), text).toEqual({ ok: false, code: "not_calendar" });
    const whole = cal(event("DTSTART:20270115T190000", "SUMMARY:Concert"));
    for (const cut of [whole.replace(/END:VCALENDAR\r\n$/, ""), whole.slice(0, whole.indexOf("END:VEVENT")), whole.replace("END:VEVENT\r\n", "")]) expect(await parse(cut)).toEqual({ ok: false, code: "cut_short" });
  });

  it("ends a thread that takes too long, with this one still answering", async () => {
    // Many times the 10 seconds' work, with the limit itself shortened from outside. The real one is timed in the built
    // image (scripts/smoke-image.sh).
    expect(PARSE_MS).toBe(10_000);
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((f: () => void, ms?: number) => real(f, ms === PARSE_MS ? 1500 : ms)) as typeof setTimeout);
    const never = Array.from({ length: 5000 }, (_, i) => event(`UID:${i}`, "DTSTART;TZID=America/Chicago:20200101T180000", "RRULE:FREQ=DAILY"));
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

  it("gives the thread a memory of its own, and ends one that fills it", async () => {
    memory.given = [];
    memory.small = true;
    expect(await parse(cal(event("DTSTART:20270115T190000")))).toEqual({ ok: false, code: "parse_too_big" });
    expect(memory.given).toEqual([{ maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 }]);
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
