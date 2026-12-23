import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { checkEvent, mailCountWords, shownChanged, timeWords, whenOrWhereChanged, whenWords, type EventFacts, type EventInput } from "@/lib/calendar/rules";

// Club events' pure rules (src/lib/calendar/rules.ts), and how FullCalendar is taken in (the calendar spec, section 7):
// its MIT packages only, pinned exactly, its parent views only, with nothing that drags, selects or loads by itself.

const TODAY = "2026-11-28";
const input = (over: Partial<EventInput> = {}): EventInput => ({
  title: "  Drumline   practice ", kind: "practice", startsOn: "2026-12-01", endsOn: "", allDay: false, startsAt: "18:00", endsAt: "20:00",
  place: " Band room ", details: "Bring sticks.\r\n\r\nPickup at the front.  ", staffNote: "", repeatsUntil: "", audience: "everyone", groupIds: [], ...over,
});

describe("checkEvent", () => {
  it("cleans what was typed and keeps the details' lines", () => {
    expect(checkEvent(input(), TODAY, { repeats: true })).toEqual({ ok: true, repeats: [], value: {
      title: "Drumline practice", kind: "practice", startsOn: "2026-12-01", endsOn: "2026-12-01", allDay: false, startsAt: "18:00", endsAt: "20:00",
      place: "Band room", details: "Bring sticks.\n\nPickup at the front.", staffNote: "" }, audience: { audience: "everyone", groupIds: [] }, asks: { asksAbsence: false, absenceToldTo: null } });
  });
  it("asks who can't make it only when ticked, and names nobody to email otherwise", () => {
    const told = "5d0c2b7e-0000-4000-8000-0000000000c1";
    expect(checkEvent(input({ asksAbsence: true, absenceToldTo: told }), TODAY, { repeats: true })).toMatchObject({ ok: true, asks: { asksAbsence: true, absenceToldTo: told } });
    expect(checkEvent(input({ asksAbsence: true, absenceToldTo: "" }), TODAY, { repeats: true })).toMatchObject({ ok: true, asks: { asksAbsence: true, absenceToldTo: null } });
    expect(checkEvent(input({ asksAbsence: false, absenceToldTo: told }), TODAY, { repeats: true })).toMatchObject({ ok: true, asks: { asksAbsence: false, absenceToldTo: null } });
  });
  it("takes who it's for: Everyone (any groups sent dropped), or the groups ticked, each once", () => {
    const g1 = "5d0c2b7e-0000-4000-8000-0000000000a1", g2 = "5d0c2b7e-0000-4000-8000-0000000000a2";
    expect(checkEvent(input({ groupIds: [g1] }), TODAY, { repeats: true })).toMatchObject({ ok: true, audience: { audience: "everyone", groupIds: [] } });
    expect(checkEvent(input({ audience: "groups", groupIds: [g1, g2, g1] }), TODAY, { repeats: true })).toMatchObject({ ok: true, audience: { audience: "groups", groupIds: [g1, g2] } });
    expect(checkEvent(input({ audience: "groups", groupIds: [] }), TODAY, { repeats: true })).toEqual({ ok: false, errors: ["Tick at least one group, or choose Everyone."] });
    expect(checkEvent(input({ audience: "some" }), TODAY, { repeats: true })).toEqual({ ok: false, errors: ["Choose who it's for."] });
  });
  it("drops the times of an all-day event, and takes a first and last day", () => {
    const r = checkEvent(input({ allDay: true, endsOn: "2026-12-05", startsAt: "", endsAt: "" }), TODAY, { repeats: true });
    expect(r).toMatchObject({ ok: true, value: { allDay: true, startsAt: null, endsAt: null, endsOn: "2026-12-05" } });
  });
  it("makes one more event each week until the last one's day, and no more than a year of them", () => {
    expect(checkEvent(input({ repeatsUntil: "2026-12-22" }), TODAY, { repeats: true })).toMatchObject({ ok: true, repeats: ["2026-12-08", "2026-12-15", "2026-12-22"] });
    expect(checkEvent(input({ repeatsUntil: "2026-12-05" }), TODAY, { repeats: true })).toEqual({ ok: false, errors: ["Make the last one at least a week after the first."] });
    expect(checkEvent(input({ repeatsUntil: "2027-12-31" }), TODAY, { repeats: true })).toEqual({ ok: false, errors: ["Make the last one within a year of the first."] });
    expect(checkEvent(input({ repeatsUntil: "2026-12-22" }), TODAY, { repeats: false })).toEqual({ ok: false, errors: ["Only a new event can repeat."] });
  });
  it.each([
    [{ title: "   " }, "Give the event a title."],
    [{ kind: "party" }, "Choose what kind of event it is."],
    [{ startsOn: "2026-11-27" }, "Choose a day that hasn't passed."],
    [{ startsOn: "2026-02-30" }, "Choose the day it is on."],
    [{ endsOn: "2026-11-30" }, "Make the last day the first day or later."],
    [{ endsOn: "2027-01-15" }, "Make it last 31 days at most."],
    [{ startsAt: "8pm" }, "Enter when it starts and ends, or tick All day."],
    [{ startsAt: "20:00", endsAt: "20:00" }, "Make it end after it starts, or give it a last day."],
    [{ title: "x".repeat(121) }, "Make the title 120 characters or fewer."],
  ] as [Partial<EventInput>, string][])("refuses %j: %s", (over, words) => {
    expect(checkEvent(input(over), TODAY, { repeats: true })).toEqual({ ok: false, errors: [words] });
  });
  it("lets an event over two days end earlier in the day than it started", () => {
    expect(checkEvent(input({ endsOn: "2026-12-02", startsAt: "20:00", endsAt: "08:00" }), TODAY, { repeats: true })).toMatchObject({ ok: true });
  });
});

describe("an event's time in words", () => {
  const one = { startsOn: "2026-11-28", endsOn: "2026-11-28", allDay: false, startsAt: "19:00", endsAt: "21:30" };
  it("says the day and the times, or all day, or the first and last days", () => {
    expect(whenWords(one)).toBe("Saturday, November 28, 2026, 7:00 pm to 9:30 pm");
    expect(timeWords(one)).toBe("7:00 pm to 9:30 pm");
    expect(whenWords({ ...one, allDay: true, startsAt: null, endsAt: null })).toBe("Saturday, November 28, 2026, all day");
    expect(timeWords({ ...one, allDay: true, startsAt: null, endsAt: null })).toBe("All day");
    expect(whenWords({ ...one, endsOn: "2026-11-30", allDay: true, startsAt: null, endsAt: null })).toBe("Saturday, November 28, 2026 to Monday, November 30, 2026");
  });
  it("says the start alone when there is no end, as an outside calendar's event may have none", () => {
    expect(whenWords({ ...one, endsAt: null })).toBe("Saturday, November 28, 2026, 7:00 pm");
    expect(timeWords({ ...one, endsAt: null })).toBe("7:00 pm");
    expect(whenWords({ ...one, startsAt: "12:00", endsAt: null })).toBe("Saturday, November 28, 2026, noon");
    expect(timeWords({ ...one, startsAt: "00:00", endsAt: null })).toBe("midnight");
  });
  it("counts a new day, time or place as a change a calendar must take again, and nothing else", () => {
    const e = { ...one, place: "Gym" };
    expect(whenOrWhereChanged(e, { ...e })).toBe(false);
    expect(whenOrWhereChanged(e, { ...e, startsAt: "19:00:00" })).toBe(false);
    expect(whenOrWhereChanged(e, { ...e, endsAt: "22:00" })).toBe(true);
    expect(whenOrWhereChanged(e, { ...e, place: "Field" })).toBe(true);
  });
});

describe("what raises an event's revision, the feed's SEQUENCE", () => {
  const e: EventFacts & { audience: string; groupIds: string[] } = { title: "Home game", kind: "game", startsOn: "2026-12-04", endsOn: "2026-12-04", allDay: false,
    startsAt: "18:30:00", endsAt: "21:00:00", place: "Stadium", details: "Wear red.", staffNote: "Bus 14", audience: "groups", groupIds: ["g1", "g2"] };
  it("is anything a calendar shows of it: its title, kind, details, who it's for, day, time or place", () => {
    for (const over of [{ title: "Home game vs. Central" }, { kind: "concert" as const }, { details: "Wear blue." }, { audience: "everyone", groupIds: [] }, { groupIds: ["g1"] },
      { startsOn: "2026-12-05", endsOn: "2026-12-05" }, { startsAt: "19:00" }, { place: "Gym" }]) expect(shownChanged(e, { ...e, ...over }), JSON.stringify(over)).toBe(true);
  });
  it("is never the note for staff alone, nor its groups in another order, nor a time written with seconds", () => {
    expect(shownChanged(e, { ...e, staffNote: "Bus 15" })).toBe(false);
    expect(shownChanged(e, { ...e, groupIds: ["g2", "g1"] })).toBe(false);
    expect(shownChanged(e, { ...e, startsAt: "18:30", endsAt: "21:00" })).toBe(false);
  });
  it("is emailed about only for a day, time or place", () => {
    const renamed = { ...e, title: "Renamed", details: "Wear blue." };
    expect(whenOrWhereChanged(e, renamed)).toBe(false);
    expect(whenOrWhereChanged(e, { ...e, place: "Gym" })).toBe(true);
  });
});

describe("the staff event page's line on the last email", () => {
  it("says the counts in words, never an address", () => {
    expect(mailCountWords({ kind: "cancelled", sent: 58, waiting: 2, failed: 1 })).toBe("The cancel email to families: 58 sent, 2 waiting, 1 failed. Tell anyone it didn't reach another way.");
    expect(mailCountWords({ kind: "changed", sent: 0, waiting: 61, failed: 0 })).toBe("The change email to families: 0 sent, 61 waiting, 0 failed.");
    expect(mailCountWords({ kind: "changed", sent: 0, waiting: 61, failed: 0 }, { emailOff: true }))
      .toBe("The change email to families: 0 sent, 61 waiting, 0 failed. Email to families is off, so these wait until it's on again.");
    expect(mailCountWords({ kind: "changed", sent: 12, waiting: 0, failed: 0 }, { eventCancelled: true })).toBe("The change email from before it was cancelled: 12 sent, 0 waiting, 0 failed.");
  });
});

describe("FullCalendar, as the spec takes it in", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { dependencies: Record<string, string>; devDependencies?: Record<string, string> };
  const all = { ...pkg.dependencies, ...pkg.devDependencies };
  it("is its MIT packages only, pinned with no range", () => {
    expect(pkg.dependencies["@fullcalendar/react"]).toBe("7.1.5");
    expect(pkg.dependencies["@fullcalendar/core"]).toBe("7.1.5");
    expect(pkg.dependencies["temporal-polyfill"]).toBe("1.0.9");
    // The premium packages (its scheduler, scrollgrid, resource and timeline views) are under another licence.
    const premium = Object.keys(all).filter((name) => /^@fullcalendar\/(?!react$|core$)/.test(name) || /fullcalendar.*(scheduler|scrollgrid|resource|timeline|premium)/.test(name));
    expect(premium).toEqual([]);
    for (const name of Object.keys(all).filter((n) => n.startsWith("@fullcalendar/"))) expect(all[name]).toMatch(/^\d+\.\d+\.\d+$/);
  });
  it("is drawn in the parent's views alone, with no interaction plugin and nothing loaded by itself", () => {
    const files: string[] = [];
    const walk = (dir: string) => { for (const n of readdirSync(dir)) { const p = path.join(dir, n); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(n)) files.push(p.replaceAll("\\", "/")); } };
    walk("src");
    const users = files.filter((f) => readFileSync(f, "utf8").includes("@fullcalendar/"));
    expect(users).toEqual(["src/app/(parent)/calendar/views.tsx"]);
    const views = readFileSync(users[0]!, "utf8");
    expect(views).not.toMatch(/@fullcalendar\/react\/interaction|editable|selectable|droppable|eventSources|dangerouslySetInnerHTML|\bhtml:/);
    // The Agenda (list) and the Month (dayGrid), each handed the family's items, and no other view.
    expect(views.match(/events=\{items\.map/g)).toHaveLength(2);
    const imported = [...views.matchAll(/from "(@fullcalendar\/[^"]+)"/g)].map((m) => m[1]).sort();
    expect(imported).toEqual(["@fullcalendar/react", "@fullcalendar/react/daygrid", "@fullcalendar/react/list", "@fullcalendar/react/themes/monarch"]);
  });
});
