import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";

const outside = vi.hoisted(() => ({ asked: [] as string[], answer: (async () => ({ ok: false, code: "unreachable" })) as (address: string) => Promise<unknown> }));
vi.mock("@/plugins/outside-calendars/fetch", () => ({ fetchCalendar: (a: string) => { outside.asked.push(a); return outside.answer(a); } }));

import { asStaff, pageOutcome, renderPage, type Page } from "../helpers/signed-in";
import { accountingOff, resetDb, seedStaff } from "../helpers/db";
import { env } from "@/env";
import { db } from "@/lib/db/client";
import { auditLog, outsideCalendar, outsideCalendarEvent, outsideCalendarLeftOut, rateLimitEvent, role, roleAssignment, roleRule, setting } from "@/lib/db/schema";
import { secretBox } from "@/lib/crypto/secret-box";
import { clubToday } from "@/lib/settings/club";
import { daysAfter } from "@/lib/volunteer/clock";
import { AccessDenied } from "@/lib/guards";
import { PLUGINS_ON_KEY } from "@/plugins";
import { addressLabel, runOutsideCalendarsJob } from "@/plugins/outside-calendars/job";
import { outsideCalendarsHealthLines } from "@/plugins/outside-calendars/health";
import { outsideCalendarsStatus } from "@/plugins/outside-calendars/staff";
import { turnOffIntegration, turnOnIntegration } from "@/lib/settings/turn-integration";
import { turnOffIntegrationAction, turnOnIntegrationAction } from "@/app/staff/(app)/settings/integrations/actions";
import { addCalendarAction, changeCalendarAction, leaveOutAction, putBackAction, readAgainAction, removeCalendarAction, showCalendarAction, stopCalendarAction } from "@/app/staff/(app)/settings/outside-calendars/actions";
import IntegrationsPage from "@/app/staff/(app)/settings/integrations/page";
import ListPage from "@/app/staff/(app)/settings/outside-calendars/page";
import CalendarPage from "@/app/staff/(app)/settings/outside-calendars/[id]/page";

// Staff turn outside calendars on and off, and add, look over, show, stop and remove one
// (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, sections 2, 4, 5 and 9; slice 2). The fetch is replaced
// from outside; the parse is the real thread.

const HOUR = 3_600_000, ADDRESS = "https://www.westfield.example/ical.ics?token=hidden-token";
const COULD_NOT = "We couldn't read a calendar at that address. Check that it's public, then try again.";
let admin: Awaited<ReturnType<typeof seedStaff>>, today: string;
const compact = (day: string) => day.replaceAll("-", "");
/** A file of all-day events, a title and how many days from today each. */
const file = (...events: [title: string, inDays: number][]) => ["BEGIN:VCALENDAR", ...events.flatMap(([t, n], i) => ["BEGIN:VEVENT", `UID:${i}`, `SUMMARY:${t}`, `DTSTART;VALUE=DATE:${compact(daysAfter(today, n))}`, "END:VEVENT"]), "END:VCALENDAR", ""].join("\r\n");
const gives = (text: string) => { outside.answer = async () => ({ ok: true, text }); };
const fails = (code: string) => { outside.answer = async () => ({ ok: false, code }); };
const rowOf = async (id: string) => (await db.select().from(outsideCalendar).where(eq(outsideCalendar.id, id)))[0]!;
const titles = async () => (await db.select().from(outsideCalendarEvent).orderBy(asc(outsideCalendarEvent.title))).map((e) => e.title);
const audits = async (...actions: string[]) => db.select().from(auditLog).where(inArray(auditLog.action, actions)).orderBy(auditLog.id);
/** The presses' counts gone, as a minute or an hour later. */
const later = () => db.delete(rateLimitEvent);
const said = (words: string) => ({ ok: false, errors: [words] });
const list = () => renderPage(ListPage as Page);
const text = (html: string) => html.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");
const page = async (id: string, searchParams = {}) => renderPage(CalendarPage as Page, { params: { id }, searchParams });
const add = async (name = "Westfield Schools", address = ADDRESS) => {
  const r = await addCalendarAction({ name, address });
  if (!r.ok) throw new Error(r.errors.join(" "));
  return r.calendarId!;
};

beforeEach(async () => {
  await resetDb();
  await accountingOff();
  admin = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
  asStaff(admin);
  await db.insert(setting).values({ key: "club", value: { timeZone: "America/Chicago" } });
  await db.insert(setting).values({ key: PLUGINS_ON_KEY, value: ["outside-calendars"] }).onConflictDoUpdate({ target: setting.key, set: { value: ["outside-calendars"] } });
  today = await clubToday();
  outside.asked = [];
  gives(file(["Early release day", 3], ["School board meeting", 5], ["School board meeting", 33], ["Last week", -7]));
});

describe("turning it on and off", () => {
  const stored = async () => (await db.select().from(setting).where(eq(setting.key, PLUGINS_ON_KEY)))[0]?.value;
  const op = () => ({ actor: { door: "staff" as const, id: admin.id, label: admin.email }, ip: null });

  it("adds and removes its key alone, audited, and keeps every calendar", async () => {
    const id = await add();
    await db.update(setting).set({ value: ["square", "outside-calendars"] }).where(eq(setting.key, PLUGINS_ON_KEY));
    expect(await turnOffIntegrationAction("outside-calendars")).toMatchObject({ ok: true, next: "/staff/settings/integrations?was=outside-calendars" });
    expect(await stored()).toEqual(["square"]);
    expect(await titles()).toHaveLength(4);
    const off = text(await renderPage(IntegrationsPage as Page, { searchParams: { was: "outside-calendars" } }));
    expect(off).toContain("Outside calendars are off. The calendars you added are kept.");
    expect(off).toContain("Calendars Public calendars families see beside the club's events. Outside calendars Shows a public Google or school calendar. You add one next. Turn on outside calendars");
    expect(await turnOnIntegrationAction("outside-calendars")).toMatchObject({ ok: true, next: "/staff/settings/outside-calendars" });
    expect(await stored()).toEqual(["square", "outside-calendars"]);
    expect(await rowOf(id)).toMatchObject({ name: "Westfield Schools" });
    expect(await audits("plugins.integration.on", "plugins.integration.off")).toMatchObject([
      { action: "plugins.integration.off", permission: "Settings.Integrations.ReadWrite", before: { on: ["square", "outside-calendars"] }, after: { on: ["square"] } },
      { action: "plugins.integration.on", permission: "Settings.Integrations.ReadWrite", before: { on: ["square"] }, after: { on: ["square", "outside-calendars"] } }]);
  });

  it("refuses a key of another kind, a second press, and anyone but an Admin", async () => {
    for (const key of ["quickbooks", "documenso", "nothing", null]) expect(await turnOnIntegrationAction(key)).toMatchObject({ ok: false });
    expect(await turnOnIntegration("outside-calendars", op())).toMatchObject({ ok: false });
    const both = await Promise.all([turnOffIntegration("outside-calendars", op()), turnOffIntegration("outside-calendars", op())]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await audits("plugins.integration.off")).toHaveLength(1);
    // The widest role a club can make: neither permission can be given to it.
    const wide = await seedStaff({ email: "wide@club.org" });
    const [r] = await db.insert(role).values({ key: "wide", name: "Wide" }).returning();
    await db.insert(roleRule).values({ roleId: r!.id, kind: "include", pattern: "*" });
    await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: wide.id });
    asStaff(wide);
    await expect(turnOnIntegrationAction("outside-calendars")).rejects.toBeInstanceOf(AccessDenied);
    await db.update(setting).set({ value: ["outside-calendars"] }).where(eq(setting.key, PLUGINS_ON_KEY));
    await expect(addCalendarAction({ name: "x", address: ADDRESS })).rejects.toBeInstanceOf(AccessDenied);
    expect(await pageOutcome(ListPage as Page)).toEqual({ redirect: "/refused" });
  });
});

describe("Find its events", () => {
  it("reads the address at once and keeps the calendar with its copy, shown to no family, naming its host and never its address", async () => {
    const id = await add("  Westfield \n Schools ");
    expect(outside.asked).toEqual([ADDRESS]);
    const c = await rowOf(id);
    expect(c).toMatchObject({ name: "Westfield Schools", host: "www.westfield.example", shownAt: null, failures: 0, lastCode: null, eventsFound: 4, eventsLeftOff: 0, addedBy: admin.id });
    expect(c.readAt).not.toBeNull();
    expect(secretBox().open({ ciphertext: c.addressCiphertext, keyId: c.addressKeyId }, addressLabel(id))).toBe(ADDRESS);
    const [row] = await audits("outside_calendar.add");
    expect(row).toMatchObject({ targetType: "outside_calendar", targetId: id, permission: "Settings.OutsideCalendars.ReadWrite", after: { name: "Westfield Schools", host: "www.westfield.example", events: 4 } });
    for (const what of [JSON.stringify(row), await list(), await page(id)]) expect(what).not.toMatch(/hidden-token|ical\.ics/);
  });

  it("asks a Google calendar's public file for the web page someone pasted", async () => {
    const file = "https://calendar.google.com/calendar/ical/band%40group.calendar.google.com/public/basic.ics";
    await add("Plain", "https://calendar.google.com/calendar/embed?src=band%40group.calendar.google.com&ctz=America%2FChicago");
    await add("From a website's code", `https://calendar.google.com/calendar/embed?height=600&src=${Buffer.from("band@group.calendar.google.com").toString("base64").replace(/=+$/, "")}`);
    expect(outside.asked).toEqual([file, file]);
  });

  it.each([["https://calendar.google.com/calendar/ical/a%40b.com/private-0123/basic.ics", "This is the calendar's secret address. In Google Calendar, make the calendar public, then copy its public address in iCal format."],
    ["http://www.westfield.example/ical.ics", "Paste the calendar's address. It starts with https:// or webcal://."], ["https://127.0.0.1/", "Paste the calendar's address. It starts with https:// or webcal://."], ["", "Paste the calendar's address. It starts with https:// or webcal://."]])("refuses %s before asking anything", async (address, words) => {
    expect(await addCalendarAction({ name: "School", address })).toEqual(said(words));
    expect(outside.asked).toEqual([]);
    expect(await db.$count(rateLimitEvent)).toBe(0);
  });

  it("refuses the portal's own address in words of its own", async () => {
    const was = env.APP_URL;
    env.APP_URL = "https://portal.example.org";
    try { expect(await addCalendarAction({ name: "Ours", address: "https://portal.example.org/x.ics" })).toEqual(said("That's this portal's own address. Paste the address of the calendar you want to show.")); } finally { env.APP_URL = was; }
    expect(outside.asked).toEqual([]);
  });

  it("says the same words whichever check of the fetch refused, saves nothing, and keeps one reason for them all in the audit log", async () => {
    const same = ["bad_address", "secret_address", "own_address", "no_such_name", "not_public", "too_many_redirects", "bad_status", "bad_encoding", "too_slow", "unreachable"];
    for (const code of same) { fails(code); expect(await addCalendarAction({ name: "School", address: ADDRESS }), code).toEqual(said(COULD_NOT)); }
    fails("too_big");
    expect(await addCalendarAction({ name: "School", address: ADDRESS })).toEqual(said("That calendar is too big to show here."));
    gives("<html></html>");
    expect(await addCalendarAction({ name: "School", address: ADDRESS })).toEqual(said("That address opens a web page, not a calendar. Look for a link named iCal, Subscribe or .ics."));
    outside.answer = async () => { throw new Error("secret words"); };
    expect(await addCalendarAction({ name: "School", address: ADDRESS })).toEqual(said(COULD_NOT));
    expect(await db.$count(outsideCalendar)).toBe(0);
    const rows = await audits("outside_calendar.refused");
    expect(rows.map((r) => r.after)).toEqual([...same.map(() => "not_read"), "too_big", "not_calendar", "not_read"].map((code) => ({ host: "www.westfield.example", code })));
    expect(JSON.stringify(rows)).not.toMatch(/hidden-token|secret words/);
  });

  it("wants a name of 1 to 120 characters, and refuses what no page sends", async () => {
    expect(await addCalendarAction({ name: " \n", address: ADDRESS })).toEqual(said("Give the calendar a name families will know."));
    expect(await addCalendarAction({ name: "x".repeat(121), address: ADDRESS })).toEqual(said("Make the name 120 characters or fewer."));
    for (const bad of [null, "x", { name: "x" }, { name: 1, address: ADDRESS }, { name: "x", address: "a".repeat(5000) }]) expect(await addCalendarAction(bad)).toMatchObject({ ok: false });
    for (const press of [readAgainAction, showCalendarAction, stopCalendarAction, removeCalendarAction]) { expect(await press("1")).toMatchObject({ ok: false }); expect(await press(crypto.randomUUID())).toMatchObject({ ok: false }); }
    expect(await leaveOutAction(crypto.randomUUID(), ["x"])).toMatchObject({ ok: false });
    expect(outside.asked).toEqual([]);
  });

  it("keeps 10 calendars at most, one added while another is read counted, and says so in place of the button", async () => {
    for (let i = 0; i < 9; i += 1) await add(`Calendar ${i}`);
    // Another process adds the tenth while this one reads.
    const answer = outside.answer, [one] = await db.select().from(outsideCalendar).limit(1);
    outside.answer = async (a) => { await db.insert(outsideCalendar).values({ ...one!, id: crypto.randomUUID() }); return answer(a); };
    expect(await addCalendarAction({ name: "Eleventh", address: ADDRESS })).toEqual(said("The portal keeps 10 outside calendars at most. Stop showing and remove one to add another."));
    expect(await db.$count(outsideCalendar)).toBe(10);
    outside.asked = [];
    expect(await addCalendarAction({ name: "Another", address: ADDRESS })).toEqual(said("The portal keeps 10 outside calendars at most. Stop showing and remove one to add another."));
    expect(outside.asked).toEqual([]);
    const html = await list();
    expect(html).toContain("The portal keeps");
    expect(html).not.toContain("?add=calendar");
  }, 60_000);
});

describe("how often staff may ask", () => {
  it("is once a minute for a calendar and 20 times an hour for the club, and a press refused by the club's count doesn't use the calendar's", async () => {
    const id = await add();
    expect(await readAgainAction(id)).toMatchObject({ ok: true });
    expect(await readAgainAction(id)).toEqual(said("This calendar was read less than a minute ago. Wait a minute, then try again."));
    expect(await changeCalendarAction(id, { name: "School", address: ADDRESS })).toMatchObject({ ok: false });
    expect(outside.asked).toHaveLength(2);
    fails("unreachable");
    for (let i = 2; i < 20; i += 1) await addCalendarAction({ name: "x", address: ADDRESS });
    expect(outside.asked).toHaveLength(20);
    await db.delete(rateLimitEvent).where(eq(rateLimitEvent.kind, "outside_calendar_read"));
    const hour = said("The portal has read 20 calendars for staff in the last hour. Try again in an hour.");
    expect(await readAgainAction(id)).toEqual(hour);
    expect(await addCalendarAction({ name: "x", address: ADDRESS })).toEqual(hour);
    expect(outside.asked).toHaveLength(20);
    expect(await db.$count(rateLimitEvent, eq(rateLimitEvent.kind, "outside_calendar_read"))).toBe(0);
    expect((await audits("outside_calendar.refused")).filter((r) => (r.after as { code: string }).code === "rate_limited")).toHaveLength(1);
  }, 60_000);
});

describe("one read at a time", () => {
  it("refuses a second press while one is read, asking and counting nothing, and reads again after", async () => {
    const id = await add(), answer = outside.answer;
    let go = () => {};
    const held = new Promise<void>((r) => { go = r; });
    outside.asked = [];
    outside.answer = async (a) => { await held; return answer(a); };
    const first = addCalendarAction({ name: "First", address: ADDRESS });
    await vi.waitFor(() => expect(outside.asked).toHaveLength(1));
    const counted = await db.$count(rateLimitEvent);
    const busy = said("The portal is reading another calendar now. Try again in a minute.");
    for (const press of [() => addCalendarAction({ name: "Second", address: ADDRESS }), () => readAgainAction(id), () => changeCalendarAction(id, { name: "x", address: ADDRESS })]) expect(await press()).toEqual(busy);
    expect(outside.asked).toHaveLength(1);
    expect(await db.$count(rateLimitEvent)).toBe(counted);
    go();
    expect(await first).toMatchObject({ ok: true });
    expect(await readAgainAction(id)).toMatchObject({ ok: true });
  });

  it("leaves a calendar the worker is reading to the worker", async () => {
    const id = await add();
    let pressed: unknown;
    outside.answer = async () => { pressed = await readAgainAction(id); return { ok: true, text: file(["From the worker", 1]) }; };
    await db.update(outsideCalendar).set({ triedAt: null });
    await runOutsideCalendarsJob(new Date());
    expect(pressed).toEqual(said("The portal is reading this calendar now. Reload the page in a minute."));
    expect(await titles()).toEqual(["From the worker"]);
    expect(await rowOf(id)).toMatchObject({ failures: 0, lastCode: null });
    expect(await db.$count(rateLimitEvent, eq(rateLimitEvent.kind, "outside_calendar_read"))).toBe(0);
  });

  it("saves nothing when the plugin is turned off while the address is read", async () => {
    const id = await add(), was = await rowOf(id), text_ = file(["Late", 1]);
    outside.answer = async () => { await turnOffIntegration("outside-calendars", { actor: { door: "staff", id: admin.id, label: admin.email }, ip: null }); return { ok: true, text: text_ }; };
    const off = said("Outside calendars were turned off meanwhile, so nothing was saved.");
    expect(await addCalendarAction({ name: "Late", address: ADDRESS })).toEqual(off);
    await db.update(setting).set({ value: ["outside-calendars"] }).where(eq(setting.key, PLUGINS_ON_KEY));
    expect(await changeCalendarAction(id, { name: "Late", address: ADDRESS })).toEqual(off);
    expect(await db.select().from(outsideCalendar)).toEqual([was]);
    expect(await titles()).not.toContain("Late");
  });
});

describe("a calendar's page", () => {
  it("lists what is still to come, with Show, Change and Remove until families see it, then Read it again, Change and Stop", async () => {
    const id = await add();
    const before = text(await page(id));
    expect(before).toContain("4 events from www.westfield.example, read");
    expect(before).toContain("Not shown to families yet Every family will see these events. Show to families");
    expect(before).toContain("Remove Westfield Schools? You'd need its address to add it again. Keep this calendar Remove this calendar");
    expect(before).toContain("Early release day");
    expect(before).toContain("Leave out hides every event with the same title.");
    expect(before).toContain("Not given");
    expect(before).not.toContain("Last week");
    expect(before).not.toContain("Read it again");
    expect(await showCalendarAction(id)).toEqual({ ok: true, message: "Westfield Schools is shown to families." });
    const after = text(await page(id));
    for (const words of ["Shown to families", "Read it again", "Change this calendar", "Stop showing Westfield Schools? Its events leave every family's calendar now. You can show it again later. Keep showing it Stop showing this calendar"]) expect(after).toContain(words);
    expect(after).not.toContain("Remove this calendar");
    expect(await removeCalendarAction(id)).toEqual(said("Families see this calendar. Stop showing it, then remove it."));
    expect(await stopCalendarAction(id)).toMatchObject({ ok: true });
    expect(await removeCalendarAction(id)).toMatchObject({ ok: true });
    expect(await db.$count(outsideCalendarEvent)).toBe(0);
    const rows = await audits("outside_calendar.show", "outside_calendar.stop", "outside_calendar.remove");
    expect(rows.map((r) => [r.action, r.targetId, r.before ?? r.after])).toEqual(["show", "stop", "remove"].map((a) => [`outside_calendar.${a}`, id, { name: "Westfield Schools", host: "www.westfield.example" }]));
    for (const bad of [id, "not-an-id"]) expect(await pageOutcome(CalendarPage as Page, { params: { id: bad } })).toEqual({ notFound: true });
  });

  it("leaves out and puts back every event of one title, in this calendar alone, and a later read keeps to it", async () => {
    const id = await add(), other = await add("District");
    expect(await leaveOutAction(id, "School board meeting")).toEqual({ ok: true, message: 'Left out: every "School board meeting".' });
    await leaveOutAction(id, "School board meeting");
    expect(await db.select({ calendarId: outsideCalendarLeftOut.calendarId, title: outsideCalendarLeftOut.title }).from(outsideCalendarLeftOut)).toEqual([{ calendarId: id, title: "School board meeting" }]);
    expect(text(await page(id)).match(/Left out with 1 more of the same title/g)).toHaveLength(2);
    expect(await page(other)).not.toContain("Left out");
    await runOutsideCalendarsJob(new Date(Date.now() + 7 * HOUR));
    await runOutsideCalendarsJob(new Date(Date.now() + 7 * HOUR));
    expect(text(await page(id))).toContain("Put back");
    expect(await leaveOutAction(id, "Never there")).toMatchObject({ ok: false });
    expect(await putBackAction(id, "School board meeting")).toMatchObject({ ok: true });
    await putBackAction(id, "School board meeting");
    expect(await page(id)).not.toContain("Left out");
    expect((await audits("outside_calendar.leave_out", "outside_calendar.put_back")).map((r) => [r.action, r.after])).toEqual(["leave_out", "put_back"].map((a) => [`outside_calendar.${a}`, { name: "Westfield Schools", host: "www.westfield.example", title: "School board meeting" }]));
  });

  it("draws the calendar's own words as text, shows 50 events at a time, and says when some aren't here", async () => {
    gives(file(...Array.from({ length: 60 }, (_, i) => [`Day ${String(i).padStart(2, "0")}`, i + 1] as [string, number]), ["&lt\\;img src=x&gt\\; A", 0]));
    const id = await add();
    await db.update(outsideCalendar).set({ eventsLeftOff: 12 }).where(eq(outsideCalendar.id, id));
    const first = await page(id);
    expect(first).not.toContain("<img src=x");
    expect(first).toContain("Day 48");
    expect(first).not.toContain("Day 49");
    expect(first).toContain(`/staff/settings/outside-calendars/${id}?page=2`);
    expect(text(first)).toContain("12 events or dates aren't here. The portal couldn't read them, or there were too many to keep.");
    for (const p of ["2", "99"]) expect(await page(id, { page: p })).toContain("Day 59");
    for (const p of ["0", "-1", "x"]) expect(await page(id, { page: p })).toContain("Day 00");
  });
});

describe("Change this calendar", () => {
  it("changes the name alone when no address is typed, asking nothing", async () => {
    const id = await add(), was = await rowOf(id);
    outside.asked = [];
    expect(await changeCalendarAction(id, { name: "Westfield", address: " " })).toEqual({ ok: true, message: "Saved." });
    expect(await rowOf(id)).toMatchObject({ name: "Westfield", addressCiphertext: was.addressCiphertext, readAt: was.readAt });
    expect(outside.asked).toEqual([]);
    expect(await audits("outside_calendar.change")).toMatchObject([{ before: { name: "Westfield Schools", host: "www.westfield.example" }, after: { name: "Westfield", host: "www.westfield.example", addressChanged: false } }]);
  });

  it("keeps a rename made meanwhile when the name was left alone, and says what a press on another page did", async () => {
    const id = await add();
    await changeCalendarAction(id, { name: "Westfield", address: "" });
    expect(await changeCalendarAction(id, { name: "Westfield Schools", was: "Westfield Schools", address: "" })).toEqual({ ok: true, message: "Nothing changed." });
    expect(await changeCalendarAction(id, { name: "Westfield Schools", was: "Westfield Schools", address: "https://new.example.org/a.ics" })).toMatchObject({ ok: true });
    expect(await rowOf(id)).toMatchObject({ name: "Westfield", host: "new.example.org" });
    expect(await changeCalendarAction(id, { name: "x", was: 1, address: "" })).toMatchObject({ ok: false });
    expect(text(await page(id, { was: "added" }))).toContain("Added. Look over its events, then show it to families.");
    expect(text(await renderPage(ListPage as Page, { searchParams: { was: "removed" } }))).toContain("The calendar is removed.");
    await showCalendarAction(id);
    expect(await page(id, { was: "added" })).not.toContain("Look over its events");
  });

  it("reads a new address before it takes the old one's place, and keeps the old copy, name and address when it can't be read", async () => {
    const id = await add();
    await showCalendarAction(id);
    await db.update(outsideCalendar).set({ failures: 3, lastCode: "bad_status" }).where(eq(outsideCalendar.id, id));
    const was = await rowOf(id);
    fails("not_public");
    expect(await changeCalendarAction(id, { name: "New", address: "https://new.example.org/a.ics" })).toEqual(said(COULD_NOT));
    expect(await rowOf(id)).toEqual(was);
    expect(await titles()).toHaveLength(4);
    await later();
    gives(file(["At the new address", 2]));
    expect(await changeCalendarAction(id, { name: "New", address: "https://new.example.org/a.ics" })).toMatchObject({ ok: true });
    expect(await rowOf(id)).toMatchObject({ name: "New", host: "new.example.org", triedAt: null, failures: 0, lastCode: null, eventsFound: 1, shownAt: was.shownAt });
    expect(await titles()).toEqual(["At the new address"]);
    outside.asked = [];
    await runOutsideCalendarsJob(new Date());
    expect(outside.asked).toEqual(["https://new.example.org/a.ics"]);
  });

  it("keeps nothing of a read whose calendar was changed or removed meanwhile", async () => {
    const id = await add(), sealed = secretBox().seal("https://other.example.org/", addressLabel(id));
    outside.answer = async () => { await db.update(outsideCalendar).set({ addressCiphertext: sealed.ciphertext, addressKeyId: sealed.keyId }).where(eq(outsideCalendar.id, id)); return { ok: true, text: file(["Late", 1]) }; };
    expect(await changeCalendarAction(id, { name: "New", address: "https://new.example.org/a.ics" })).toMatchObject({ ok: false });
    expect(await titles()).not.toContain("Late");
    await later();
    outside.answer = async () => { await db.delete(outsideCalendar); return { ok: true, text: file(["Late", 1]) }; };
    expect(await readAgainAction(id)).toMatchObject({ ok: false });
    expect(await db.$count(outsideCalendarEvent)).toBe(0);
  });
});

describe("a calendar that can't be read", () => {
  it("says so by the Health line's own rule, on the list, its page and Integrations, and Health leads to its page", async () => {
    const id = await add(), day = new Date(Date.now() - 49 * HOUR);
    await db.update(outsideCalendar).set({ readAt: day, triedAt: day, failures: 4, lastCode: "not_public" }).where(eq(outsideCalendar.id, id));
    expect(text(await list())).toContain("Not shown yet");
    expect(text(await page(id))).toContain("The last read didn't work Change its address if it has moved.");
    expect(await outsideCalendarsStatus()).toMatchObject({ status: { tone: "neutral", words: "None shown yet" } });
    await db.update(outsideCalendar).set({ lastCode: "too_many_events" }).where(eq(outsideCalendar.id, id));
    expect(text(await page(id))).toContain("The last read didn't work It has grown too big to read, so ask whoever runs it for a smaller one.");
    await db.update(outsideCalendar).set({ lastCode: "not_public" }).where(eq(outsideCalendar.id, id));
    await showCalendarAction(id);
    expect(text(await list())).toMatch(/Can't be read Families still see its events as of/);
    expect(text(await page(id))).toMatch(/Can't be read Read it again, or change its address if it has moved\. Families still see its events as of/);
    expect(await page(id)).not.toContain("open to everyone"); // Health's reason, never said here
    expect(await outsideCalendarsStatus()).toMatchObject({ status: { tone: "due", words: "1 can't be read" } });
    expect((await outsideCalendarsHealthLines(new Date()))[0]).toMatchObject({ state: "attention", fix: { href: `/staff/settings/outside-calendars/${id}`, label: "Open this calendar" } });
    expect(await readAgainAction(id)).toEqual({ ok: true, message: "Read. These are its events now." });
    expect(text(await list())).toContain("Shown to families");
    expect(await outsideCalendarsStatus()).toMatchObject({ status: { tone: "done", words: "1 shown to families" } });
    await db.update(outsideCalendar).set({ readAt: day }).where(eq(outsideCalendar.id, id));
    const second = await add("District");
    await db.update(outsideCalendar).set({ readAt: day, shownAt: day }).where(and(eq(outsideCalendar.id, second)));
    expect((await outsideCalendarsHealthLines(new Date()))[0]!.fix).toEqual({ href: "/staff/settings/outside-calendars", label: "Open outside calendars" });
  });

  it("keeps the old copy when Read it again fails, and counts it as the worker's failure is", async () => {
    const id = await add();
    fails("bad_status");
    expect(await readAgainAction(id)).toEqual(said(COULD_NOT));
    expect(await rowOf(id)).toMatchObject({ failures: 1, lastCode: "bad_status", eventsFound: 4 });
    expect(await titles()).toHaveLength(4);
  });
});
