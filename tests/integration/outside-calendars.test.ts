import { beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq, sql } from "drizzle-orm";
import type { FetchAnswer } from "@/plugins/outside-calendars/fetch";

const outside = vi.hoisted(() => ({ asked: [] as string[], answer: (async () => ({ ok: false, code: "unreachable" })) as (address: string) => Promise<unknown> }));
vi.mock("@/plugins/outside-calendars/fetch", () => ({ fetchCalendar: (a: string) => { outside.asked.push(a); return outside.answer(a); } }));

import { resetDb, seedStaff } from "../helpers/db";
import { db } from "@/lib/db/client";
import { auditLog, outsideCalendar, outsideCalendarEvent, setting } from "@/lib/db/schema";
import { secretBox } from "@/lib/crypto/secret-box";
import { healthReport } from "@/lib/health/report";
import { PLUGINS_ON_KEY } from "@/plugins";
import { addressLabel, runOutsideCalendarsJob } from "@/plugins/outside-calendars/job";
import { outsideCalendarsHealthLines } from "@/plugins/outside-calendars/health";

// The worker's read of outside calendars into the portal's copy, and its Health line
// (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, sections 5 to 9). The fetch is replaced from outside; the
// parse is the real thread.

const NOW = new Date("2026-12-22T18:00:00Z"), HOUR = 3_600_000, MINUTE = 60_000;
const after = (ms: number) => new Date(NOW.getTime() + ms);
const SECRET = "https://calendar.example.org/school.ics?token=hidden-token";
const file = (...titles: string[]) => ["BEGIN:VCALENDAR", ...titles.flatMap((t, i) => ["BEGIN:VEVENT", `UID:${i}`, `SUMMARY:${t}`, "DTSTART:20270115T190000", "END:VEVENT"]), "END:VCALENDAR", ""].join("\r\n");
const gives = (text: string) => { outside.answer = async () => ({ ok: true, text }) satisfies FetchAnswer; };
const fails = (code = "unreachable") => { outside.answer = async () => ({ ok: false, code }); };

let staffId: string;
async function calendar(o: Partial<typeof outsideCalendar.$inferInsert> & { address?: string } = {}) {
  const { address = SECRET, ...rest } = o, id = crypto.randomUUID(), sealed = secretBox().seal(address, addressLabel(id));
  const [row] = await db.insert(outsideCalendar).values({ id, name: "School", host: "calendar.example.org", addressCiphertext: sealed.ciphertext, addressKeyId: sealed.keyId, addedBy: staffId, ...rest }).returning();
  return row!;
}
const rowOf = async (id: string) => (await db.select().from(outsideCalendar).where(eq(outsideCalendar.id, id)))[0]!;
const titles = async (id: string) => (await db.select().from(outsideCalendarEvent).where(eq(outsideCalendarEvent.calendarId, id)).orderBy(asc(outsideCalendarEvent.title))).map((e) => e.title);

beforeEach(async () => {
  await resetDb();
  staffId = (await seedStaff({ email: "admin@club.org", admin: true })).id;
  await db.insert(setting).values({ key: "club", value: { timeZone: "America/Chicago" } });
  outside.asked = [];
  gives(file("Concert", "Game"));
});

describe("the read", () => {
  it("puts the file's events in the calendar's copy, from its opened address, and writes no audit row", async () => {
    const c = await calendar();
    const before = await db.$count(auditLog);
    expect(await runOutsideCalendarsJob(NOW)).toEqual([{ job: "outside_calendars.read", ok: true }]);
    expect(outside.asked).toEqual([SECRET]);
    expect(await rowOf(c.id)).toMatchObject({ triedAt: NOW, readAt: NOW, failures: 0, lastCode: null, eventsFound: 2, eventsLeftOff: 0 });
    expect(await db.select().from(outsideCalendarEvent).where(eq(outsideCalendarEvent.title, "Concert"))).toMatchObject([{ calendarId: c.id, startsOn: "2027-01-15", endsOn: "2027-01-15", startsAt: "19:00:00", endsAt: null, allDay: false, cancelled: false }]);
    expect(await db.$count(auditLog)).toBe(before);
  });

  it("replaces the whole copy, and another calendar's never", async () => {
    const a = await calendar(), b = await calendar({ name: "District" });
    await runOutsideCalendarsJob(NOW);
    await runOutsideCalendarsJob(NOW);
    gives(file("Renamed"));
    await runOutsideCalendarsJob(after(6 * HOUR));
    expect((await Promise.all([titles(a.id), titles(b.id)])).sort()).toEqual([["Concert", "Game"], ["Renamed"]]);
  });

  it.each([["a file cut short", () => gives(file("New").replace("END:VCALENDAR", "")), "cut_short"], ["a web page", () => gives("<html></html>"), "not_calendar"], ["a site that can't be reached", () => fails(), "unreachable"],
    ["a fault of the portal's own", () => { outside.answer = async () => { throw new Error("secret words"); }; }, "unexpected"]])("leaves the last good copy at %s", async (_what, breaks, code) => {
    const c = await calendar();
    await runOutsideCalendarsJob(NOW);
    breaks();
    expect(await runOutsideCalendarsJob(after(6 * HOUR))).toEqual([{ job: "outside_calendars.read", ok: false }]);
    expect(await titles(c.id)).toEqual(["Concert", "Game"]);
    expect(await rowOf(c.id)).toMatchObject({ readAt: NOW, failures: 1, lastCode: code, eventsFound: 2 });
  });

  it("asks nothing for an address sealed for another calendar", async () => {
    const a = await calendar({ triedAt: NOW }), b = await calendar({ addressCiphertext: a.addressCiphertext });
    await runOutsideCalendarsJob(NOW);
    expect(outside.asked).toEqual([]);
    expect(await rowOf(b.id)).toMatchObject({ failures: 1, lastCode: "address_sealed" });
  });

  it("keeps nothing of a read whose address staff changed, or whose calendar they removed, meanwhile", async () => {
    const c = await calendar();
    const sealed = secretBox().seal("https://other.example.org/", addressLabel(c.id));
    outside.answer = async () => { await db.update(outsideCalendar).set({ addressCiphertext: sealed.ciphertext }).where(eq(outsideCalendar.id, c.id)); return { ok: true, text: file("Old address") }; };
    await runOutsideCalendarsJob(NOW);
    expect(await titles(c.id)).toEqual([]);
    expect((await rowOf(c.id)).readAt).toBeNull();
    outside.answer = async () => { await db.delete(outsideCalendar); return { ok: true, text: file("Removed") }; };
    await runOutsideCalendarsJob(after(24 * HOUR));
    expect(await db.$count(outsideCalendarEvent)).toBe(0);
  });
});

describe("how often", () => {
  it("is every 6 hours while it works", async () => {
    await calendar();
    await runOutsideCalendarsJob(NOW);
    expect(await runOutsideCalendarsJob(after(6 * HOUR - 1))).toEqual([]);
    expect(await runOutsideCalendarsJob(after(6 * HOUR))).toHaveLength(1);
  });

  it("is an hour after a failure, then 6, then once a day until it works", async () => {
    const c = await calendar();
    fails();
    let at = 0;
    await runOutsideCalendarsJob(NOW);
    for (const wait of [1, 6, 24, 24]) {
      expect(await runOutsideCalendarsJob(after(at + wait * HOUR - 1)), `${wait} hours`).toEqual([]);
      at += wait * HOUR;
      expect(await runOutsideCalendarsJob(after(at)), `${wait} hours`).toHaveLength(1);
    }
    gives(file("Back"));
    await runOutsideCalendarsJob(after(at + 24 * HOUR));
    expect(await rowOf(c.id)).toMatchObject({ failures: 0, lastCode: null });
    expect(await runOutsideCalendarsJob(after(at + 30 * HOUR))).toHaveLength(1);
  });

  it("is one calendar a wake, the longest waiting first", async () => {
    const first = await calendar({ address: "https://a.example.org/", triedAt: after(-7 * HOUR), readAt: after(-7 * HOUR) });
    await calendar({ address: "https://b.example.org/", triedAt: after(-9 * HOUR), readAt: after(-9 * HOUR) });
    await calendar({ address: "https://c.example.org/" });
    for (let i = 0; i < 4; i += 1) await runOutsideCalendarsJob(after(i * MINUTE));
    expect(outside.asked).toEqual(["https://c.example.org/", "https://b.example.org/", "https://a.example.org/"]);
    expect((await rowOf(first.id)).triedAt).toEqual(after(2 * MINUTE));
  });

  it("counts a read that never finished as a failure, and two wakes at once as one read", async () => {
    const c = await calendar();
    let during: Awaited<ReturnType<typeof rowOf>> | undefined;
    outside.answer = async () => { during = await rowOf(c.id); return { ok: true, text: file("Concert") }; };
    await Promise.all([runOutsideCalendarsJob(NOW), runOutsideCalendarsJob(NOW)]);
    expect(outside.asked).toHaveLength(1);
    expect(during).toMatchObject({ failures: 1, lastCode: "interrupted" });
    expect(await rowOf(c.id)).toMatchObject({ failures: 0, readAt: NOW });
  });

  it("isn't held up by a try dated finer than this process holds a time", async () => {
    const c = await calendar();
    await db.update(outsideCalendar).set({ triedAt: sql`'2026-12-20T10:00:00.123456Z'::timestamptz` }).where(eq(outsideCalendar.id, c.id));
    expect(await runOutsideCalendarsJob(NOW)).toHaveLength(1);
  });

  it("isn't held up by a try dated by a clock since put right", async () => {
    await calendar({ triedAt: after(400 * 24 * HOUR), readAt: after(400 * 24 * HOUR) });
    expect(await runOutsideCalendarsJob(NOW)).toHaveLength(1);
  });
});

describe("the Health line", () => {
  const line = async (now = NOW) => (await outsideCalendarsHealthLines(now))[0]!;
  const old = (h: number) => ({ triedAt: after(-h * HOUR), readAt: after(-h * HOUR) });

  it("says how many were read in the last 6 hours, one waiting its turn among them", async () => {
    expect(await line()).toMatchObject({ key: "outside_calendars", state: "off", says: "On, with no calendar added yet." });
    await calendar({ ...old(1), shownAt: NOW });
    await calendar(old(6.1));
    await calendar(old(20));
    expect(await line()).toMatchObject({ state: "ok", word: "Working", says: "2 read in the last 6 hours.", times: [{ label: "Last read", at: after(-HOUR).toISOString() }], notes: [] });
  });

  it("needs attention only when a calendar families see hasn't been read for 48 hours, and never names its address", async () => {
    const c = await calendar({ ...old(48), shownAt: after(-90 * HOUR), failures: 3, lastCode: "bad_status" });
    await calendar({ ...old(400), failures: 9, lastCode: "too_slow", name: "Not shown" });
    expect((await line()).state).toBe("ok");
    const late = await line(after(MINUTE));
    expect(late).toMatchObject({ state: "attention", word: "Needs attention", says: "School hasn't been read for over two days. Families still see its last copy.", times: [{ label: "School last read", at: after(-48 * HOUR).toISOString() }] });
    expect(late.notes).toEqual(["School (calendar.example.org): Its site has no calendar to give at its address. If that lasts a day, ask whoever runs it for its new address.", "Not shown (calendar.example.org): Its site took too long to answer. The portal will try again."]);
    expect(JSON.stringify(late)).not.toMatch(/hidden-token|school\.ics/);
    await db.update(outsideCalendar).set({ shownAt: null }).where(eq(outsideCalendar.id, c.id));
    expect((await line(after(MINUTE))).state).toBe("ok");
  });

  it("says nothing of a read under way, and doesn't speak of a copy there never was", async () => {
    await calendar({ ...old(1), triedAt: NOW, failures: 1, lastCode: "interrupted" });
    expect((await line(after(MINUTE))).notes).toEqual([]);
    expect((await line(after(10 * MINUTE))).notes).toHaveLength(1);
    await calendar({ shownAt: NOW, createdAt: after(-49 * HOUR) });
    expect((await line()).says).toBe("School hasn't been read for over two days.");
    await calendar({ ...old(60), shownAt: NOW, name: "District" });
    expect((await line()).says).toBe("School and District haven't been read for over two days.");
  });

  it("takes a read dated ahead by a clock since put right as old, not new", async () => {
    await calendar({ ...old(-400), shownAt: NOW });
    expect(await line()).toMatchObject({ state: "attention", says: expect.stringMatching(/^School hasn't/) });
  });

  it("is on the Health page while the plugin is on, and not while it is off", async () => {
    const keys = async () => (await healthReport()).map((l) => l.key);
    expect(await keys()).not.toContain("outside_calendars");
    await db.update(setting).set({ value: ["outside-calendars"] }).where(eq(setting.key, PLUGINS_ON_KEY));
    expect(await keys()).toContain("outside_calendars");
  });
});
