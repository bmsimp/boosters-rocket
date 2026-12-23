import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

/** Outside calendars' one way out of the portal (tests/unit/outside-calendars-only-fetch.test.ts holds that it is). */
const held = vi.hoisted(() => ({ asked: 0, sources: null as null | { plugin: string; source: import("@/plugins/types").Slots["calendar.sources"] }[] }));
vi.mock("@/plugins/outside-calendars/fetch", () => ({ fetchCalendar: async () => { held.asked += 1; return { ok: false, code: "unreachable" }; } }));
// Stand-in plugins that fill the slot, for what one installed plugin can't show: several of them, and one that fails.
vi.mock("@/plugins/index", async (original) => {
  const real = await original<typeof import("@/plugins/index")>();
  return { ...real, calendarSources: async () => held.sources ?? real.calendarSources() };
});

import { asParent, pageOutcome, renderPage, type Page } from "../helpers/signed-in";
import { eq } from "drizzle-orm";
import { env } from "@/env";
import { db } from "@/lib/db/client";
import { clubEvent, family, outsideCalendar } from "@/lib/db/schema";
import ParentHome from "@/app/(parent)/page";
import CalendarPage from "@/app/(parent)/calendar/page";
import OutsideEventPage from "@/app/(parent)/calendar/outside/[key]/page";
import { GET } from "@/app/api/calendar/[file]/route";
import { outsideEvent, outsideEvents } from "@/lib/calendar/outside";
import { clubToday } from "@/lib/settings/club";
import { whenWords } from "@/lib/calendar/rules";
import { daysAfter } from "@/lib/volunteer/clock";
import type { OutsideEvent } from "@/plugins/types";
import { resetDb } from "../helpers/db";
import { seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { HIDDEN_WORDS, LEFT_OUT, NOT_SHOWN, outsideKey, pluginsAre, seedOutsideCalendar, seedOutsideCalendars, SHOWN } from "../helpers/outside-calendars";

/**
 * How a family sees the outside calendars (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, slice 3): in the
 * Agenda, the Month and an event's own page, never on Home or in the private link, and only what staff show.
 */
const CANT = "Other calendars can&#x27;t be shown right now.";
const agenda = () => renderPage(CalendarPage);
const month = () => renderPage(CalendarPage, { searchParams: { view: "month" } });
const event = (key: string) => pageOutcome(OutsideEventPage as Page, { params: { key } });
const shownEvent = async (key: string) => { const o = await event(key); if (!("html" in o)) expect.fail(`the page of ${key} must render`); return o.html; };
/** What a person reads of a page. */
const words = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ");

/** "Friday, December 4, 2026". */
const dateWords = (day: string) => whenWords({ startsOn: day, endsOn: day, allDay: true, startsAt: null, endsAt: null }).replace(", all day", "");

let a: SeededParent, b: SeededParent, today: string;
beforeAll(async () => { await resetDb(); });
beforeEach(async () => {
  await resetDb();
  ({ a, b } = await seedTwoFamilies());
  await seedOutsideCalendars();
  await pluginsAre("quickbooks", "outside-calendars");
  today = await clubToday();
  held.asked = 0; held.sources = null;
  asParent(a.identity);
});
afterEach(() => { vi.restoreAllMocks(); });

describe("the outside calendars a family sees", () => {
  it("are in both views beside its own dates, and on a page each, asking the outside nothing", async () => {
    const list = words(await agenda()), grid = await month();
    expect(list).toContain(`${SHOWN.title}`);
    expect(list).toContain(`From ${SHOWN.calendar} · Main gym`);
    expect(list).toContain(a.calendar!.page[0]!);
    expect(words(grid)).toContain("Other calendars");
    const page = await shownEvent(SHOWN.key), read = words(page);
    expect(read).toContain(`From ${SHOWN.calendar}`);
    expect(read).toContain(`${dateWords(today)}, 9:30 am to 10:15 am`);
    expect(read).toContain("Main gym");
    expect(read).toContain("Guests sign in at the front office.");
    expect(read).toMatch(new RegExp(`Last read from ${SHOWN.calendar} on `));
    expect(page).toContain('href="/calendar"');
    expect(page).toContain("Back to Calendar");
    for (const html of [await agenda(), grid, page]) for (const w of HIDDEN_WORDS) expect(html).not.toContain(w);
    expect(held.asked).toBe(0);
  });

  it("are Not found, always the same, by any key but a shown event's", async () => {
    for (const key of [LEFT_OUT.key, NOT_SHOWN.key, outsideKey("nobody's"), SHOWN.key.toUpperCase(), `${SHOWN.key} `, "", "x", "' or 1=1", "%00", "a".repeat(5000)]) {
      expect(await event(key), key.slice(0, 50)).toEqual({ notFound: true });
    }
    await db.update(outsideCalendar).set({ shownAt: null }).where(eq(outsideCalendar.name, SHOWN.calendar));
    expect(await event(SHOWN.key)).toEqual({ notFound: true });
    expect(await agenda()).not.toContain(SHOWN.title);
    await db.update(outsideCalendar).set({ shownAt: new Date() }).where(eq(outsideCalendar.name, SHOWN.calendar));
    await pluginsAre("quickbooks");
    expect(await event(SHOWN.key)).toEqual({ notFound: true });
  });

  it("are not shown to an inactive family on any page", async () => {
    await db.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId));
    for (const html of [await agenda(), await month(), await renderPage(ParentHome)]) expect(html).not.toContain(SHOWN.title);
    expect(await event(SHOWN.key)).toEqual({ notFound: true });
    // The pages stop such a family before they ask; the readers refuse it too.
    expect(await outsideEvents(a.identity.familyId, today, today)).toEqual({ events: [], failed: false });
    expect(await outsideEvent(a.identity.familyId, SHOWN.key)).toBeNull();
    expect((await outsideEvents(b.identity.familyId, today, today)).events.map((e) => e.title)).toEqual([SHOWN.title]);
  });

  it("are said to be left out of the family's private link, only while the page shows some", async () => {
    const said = "Events from other calendars, like a school's, aren't included.";
    for (const html of [await agenda(), await month()]) expect(words(html)).toContain(`every few hours. ${said}`);
    await pluginsAre("quickbooks");
    for (const html of [await agenda(), await month()]) { expect(words(html)).toContain("every few hours."); expect(words(html)).not.toContain(said); }
  });

  it("are never on Home nor in either family's private link, whose file is the same with them on and off", async () => {
    const feed = async (p: SeededParent) => {
      const file = `${p.calendar!.feed!.token}.ics`;
      const r = await GET(new Request(`http://localhost/api/calendar/${file}`, { headers: { [env.CLIENT_IP_HEADER]: "198.51.100.23" } }), { params: Promise.resolve({ file }) });
      expect(r.status).toBe(200);
      return (await r.text()).replace(/^DTSTAMP:.*$/gm, "DTSTAMP");
    };
    const on = [await feed(a), await feed(b)];
    for (const p of [a, b]) { asParent(p.identity); expect(await renderPage(ParentHome)).not.toContain(SHOWN.title); }
    for (const file of on) expect(file).not.toContain(SHOWN.title);
    await pluginsAre("quickbooks");
    expect([await feed(a), await feed(b)]).toEqual(on);
  });
});

describe("the words of an outside event", () => {
  it("are text alone: a tag or a web address in any of them is nothing to press", async () => {
    const nasty = (what: string) => `<a href="https://evil.example/${what}">${what}</a><img src=x onerror=alert(1)> https://evil.example/${what} javascript:alert(1)`;
    const key = outsideKey("nasty"), day = today;
    await seedOutsideCalendar({ name: `<b>${nasty("name")}</b>`.slice(0, 120), events: [{ key, title: nasty("title"), place: nasty("place"), details: `${nasty("details")}\nSecond line`, startsOn: day, startsAt: "18:00" }] });
    for (const html of [await agenda(), await month(), await shownEvent(key)]) {
      expect(words(html)).toContain("https://evil.example/title");
      expect(html).not.toMatch(/(href|src|action)="[^"]*(evil\.example|javascript:)/i);
      expect(html).not.toMatch(/<img|<b><a|<a href="https:\/\/evil/i);
    }
    const page = words(await shownEvent(key));
    for (const what of ["title", "place", "details", "name"]) expect(page).toContain(`https://evil.example/${what}`);
  });

  it("say so when the calendar gives no title and no place", async () => {
    const key = outsideKey("bare");
    await seedOutsideCalendar({ name: "Bare", events: [{ key, title: "", startsOn: daysAfter(today, 2) }, { key: outsideKey("unseen"), title: "\u200d\u200c", startsOn: daysAfter(today, 3) }] });
    expect(words(await agenda()).split("No title")).toHaveLength(3);
    expect(await shownEvent(outsideKey("unseen"))).toContain("No title</h1>");
    const page = words(await shownEvent(key));
    expect(page).toContain("No title");
    expect(page).toContain("The calendar doesn't say.");
    expect(page).toContain(`${dateWords(daysAfter(today, 2))}, all day`);
  });

  it("mark a cancelled event until its last day has passed, then it is gone from both views and its page", async () => {
    const off = outsideKey("cancelled"), over = outsideKey("cancelled and over"), held2 = outsideKey("held and over"), yesterday = daysAfter(today, -1);
    await seedOutsideCalendar({ name: "School", events: [
      { key: off, title: "Rained out picnic", startsOn: yesterday, endsOn: today, cancelled: true },
      { key: over, title: "Long gone picnic", startsOn: yesterday, cancelled: true },
      { key: held2, title: "Finished picnic", startsOn: yesterday },
    ] });
    expect(words(await agenda())).toMatch(/Rained out picnic.*Cancelled/);
    expect(words(await shownEvent(off))).toContain("This calendar says the event is cancelled.");
    expect(await event(over)).toEqual({ notFound: true });
    expect(await shownEvent(held2)).not.toContain("This calendar says the event is cancelled.");
    for (const html of [await agenda(), await month()]) expect(html).not.toContain("Long gone picnic");
  });

  it("place events with no end, over several days, at midnight and at noon on their own days alone", { timeout: 30_000 }, async () => {
    const day = today, next = daysAfter(today, 1), last = daysAfter(today, 2);
    const singles = { late: ["Late bus", "23:30"], noon: ["Noon bell", "12:00"], midnight: ["Midnight launch", "00:00"] } as const;
    const events = [
      ...Object.entries(singles).map(([key, [title, startsAt]]) => ({ key: outsideKey(key), title, startsOn: day, startsAt })),
      { key: outsideKey("until"), title: "Until midnight", startsOn: day, endsOn: next, startsAt: "20:00", endsAt: "00:00" },
      { key: outsideKey("days"), title: "Three day fair", startsOn: day, endsOn: last },
    ];
    /** The days a view draws an event under: both views mark each day with data-date. */
    const daysOf = (html: string, key: string) => html.split('data-date="').slice(1).filter((d) => d.includes(`/calendar/outside/${outsideKey(key)}"`)).map((d) => d.slice(0, 10));
    // One at a time: the Month folds a day's fourth item away.
    for (const e of events) {
      await db.delete(outsideCalendar);
      await seedOutsideCalendar({ name: "School", events: [e] });
      const key = Object.keys({ ...singles, until: 0, days: 0 }).find((k) => outsideKey(k) === e.key)!;
      expect(daysOf(await agenda(), key), `${key}, Agenda`).toEqual(key === "days" ? [day, next, last] : [day]);
      // A bar over several days is drawn once, from its first, and again only where a week turns.
      const drawn = daysOf(await month(), key);
      if (key === "days") expect(drawn[0], "days, Month").toBe(day);
      else expect(drawn, `${key}, Month`).toEqual([day]);
    }
    await db.delete(outsideCalendar);
    await seedOutsideCalendar({ name: "School", events });
    expect(words(await shownEvent(outsideKey("late")))).toContain(`${dateWords(day)}, 11:30 pm Where`);
    expect(words(await shownEvent(outsideKey("noon")))).toContain(`${dateWords(day)}, noon Where`);
    expect(words(await shownEvent(outsideKey("midnight")))).toContain(`${dateWords(day)}, midnight Where`);
  });
});

describe("a calendar that can't be read", () => {
  const made = (o: Partial<OutsideEvent>): OutsideEvent => ({ key: "k1", calendar: "Second source", title: "Second source's fair", place: "", details: "", startsOn: daysAfter(today, 1), endsOn: daysAfter(today, 1),
    allDay: true, startsAt: null, endsAt: null, cancelled: false, readAt: new Date(), ...o });
  const good = () => ({ plugin: "good", source: { items: async () => [made({})], one: async (key: string) => (key === "k1" ? made({}) : null) } });
  const bad = { plugin: "bad", source: {
    items: async (): Promise<OutsideEvent[]> => { throw new Error("Secret words of an event", { cause: { code: "57014" } }); },
    one: async (): Promise<OutsideEvent | null> => { throw new Error("Secret words of an event"); },
  } };

  it("leaves the family's own dates drawn, with one line above them, and logs none of an event's words", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    held.sources = [bad];
    for (const html of [await agenda(), await month()]) {
      expect(html.split(CANT)).toHaveLength(2);
      expect(html.indexOf(CANT)).toBeLessThan(html.indexOf("calendar-frame"));
      expect(html).not.toContain("Secret words");
    }
    expect(words(await agenda())).toContain(a.calendar!.page[0]!);
    const page = await shownEvent("k1");
    expect(page).toContain("Calendar event</h1>");
    expect(page).toContain(CANT);
    expect(page).toContain("Back to Calendar");
    const said = log.mock.calls.flat().map(String).join("\n");
    expect(said).toContain("[calendar] Other calendars (bad) couldn't be read: Error, 57014");
    expect(said).not.toContain("Secret words");
  });

  it("hides no other's: their events are drawn, and a key one knows opens its page", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    held.sources = [bad, good()];
    const html = await agenda();
    expect(html).toContain(CANT);
    expect(words(html)).toContain("From Second source");
    expect(words(await shownEvent("k1"))).toContain("From Second source");
    expect(await shownEvent("k2")).toContain(CANT);
    held.sources = [good()];
    expect(await agenda()).not.toContain(CANT);
    expect(await event("k2")).toEqual({ notFound: true });
  });

  it("is told nothing of who is asking", async () => {
    const items = vi.fn(async (ask: unknown) => { expect(Object.keys(ask as object).sort()).toEqual(["from", "to"]); return []; }), one = vi.fn(async (key: unknown) => { expect(typeof key).toBe("string"); return null; });
    held.sources = [{ plugin: "watched", source: { items, one } }];
    await agenda(); await month(); await event("k1");
    expect(items.mock.calls.map((c) => c.length)).toEqual([1, 1]);
    expect(one.mock.calls).toEqual([["k1"]]);
  });
});

describe("a full day in the Month", () => {
  it("keeps the club's own events before every outside one, so those fold away first", async () => {
    const day = today;
    await db.update(clubEvent).set({ startsOn: day, endsOn: day }).where(eq(clubEvent.id, a.calendar!.groupEventId));
    await seedOutsideCalendar({ name: "School", events: Array.from({ length: 6 }, (_, i) => ({ key: outsideKey(`full ${i}`), title: `Early bell ${i}`, startsOn: day })) });
    const html = await month(), at = (href: string) => html.indexOf(`href="${href}"`);
    const own = at(`/calendar/${a.calendar!.groupEventId}`), others = Array.from({ length: 6 }, (_, i) => at(`/calendar/outside/${outsideKey(`full ${i}`)}`)).filter((n) => n >= 0);
    expect(own).toBeGreaterThan(0);
    expect(others.length).toBeGreaterThan(0);
    expect(Math.min(...others)).toBeGreaterThan(own);
  });
});
