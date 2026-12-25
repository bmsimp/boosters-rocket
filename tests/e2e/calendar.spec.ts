import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import postgres from "postgres";
import { parentSessionCookie } from "./parent-session";
import { staffSessionCookie } from "./staff-session";
import { E2E_CALENDAR } from "./calendar-seed";
import { MIN_TARGET, layoutProblems } from "./a11y-checks";
import { addOutsideCalendar, breakOutsideCalendars, E2E_OUTSIDE, openOutsideCalendars } from "./outside-calendars-seed";

/**
 * The calendar's slice C1 end to end (docs/superpowers/specs/2026-11-29-calendar-design.md), on a phone and on a
 * laptop: the seeded Admin adds a weekly event in the Add an event Drawer, changes the first one in its Drawer and
 * cancels it with words for families; Zelda sees the second one on her Agenda, the cancelled one marked Cancelled with
 * the club's words on its page, and the seeded events she may see, never the second family's group event or a note
 * for staff. Slice C5: with the club's email switch on (turned on for the pass and put back), the change of place and
 * the cancel each leave "Email the families" ticked, and the email about each is queued for Zelda's address.
 * Each page is checked with axe (contrast is parent-a11y.spec.ts's) and for sideways scrolling.
 *
 * Both passes read one seed, so each adds events of its own, by a title naming its pass, and removes them after,
 * with their audit rows left as the log keeps them.
 */
const sql = postgres(process.env.DATABASE_URL!);
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];
let title = "";
test.afterEach(async () => {
  if (title) {
    await sql`DELETE FROM absence_mail WHERE event_id IN (SELECT id FROM club_event WHERE title LIKE ${`${title}%`})`;
    await sql`DELETE FROM event_absence WHERE event_id IN (SELECT id FROM club_event WHERE title LIKE ${`${title}%`})`;
    await sql`DELETE FROM event_attendance WHERE event_id IN (SELECT id FROM club_event WHERE title LIKE ${`${title}%`})`;
    await sql`DELETE FROM calendar_mail WHERE event_id IN (SELECT id FROM club_event WHERE title LIKE ${`${title}%`})`;
    await sql`DELETE FROM club_event WHERE title LIKE ${`${title}%`}`;
  }
  title = "";
});
test.afterAll(async () => { await sql.end(); });

async function checked(page: Page, where: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), `${where} scrolls sideways`).toBe(false);
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).disableRules(["color-contrast"]).analyze();
  expect(results.violations.flatMap((v) => v.nodes.map((n) => `${where} · ${n.target.join(" ")}: ${v.id} (${v.help})`))).toEqual([]);
}

const inDays = (n: number) => { const d = new Date(Date.now() + n * 86_400_000); return d.toISOString().slice(0, 10); };

test("staff add a weekly event, change and cancel one, and the parent sees it on the Agenda and its page", async ({ browser, baseURL }, info) => {
  title = `Sectional for the ${info.project.name} pass`;
  const [was] = await sql<{ value: unknown }[]>`SELECT value FROM setting WHERE key = 'messages.email_allowed'`;
  await sql`INSERT INTO setting (key, value) VALUES ('messages.email_allowed', ${sql.json({ emailAllowed: true })})
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  try {
    const staff = await (await browser.newContext({ baseURL, viewport: info.project.use.viewport ?? undefined })).newPage();
    await staff.context().addCookies([staffSessionCookie()]);
    await staff.goto("/staff/calendar");
    await checked(staff, "/staff/calendar");
    await staff.getByRole("link", { name: "Add an event" }).click();
    const add = staff.getByRole("dialog", { name: "Add an event" });
    await expect(add).toBeVisible();
    await add.getByLabel("Title", { exact: true }).fill(title);
    await add.getByLabel("Day", { exact: true }).fill(inDays(3));
    await add.getByLabel("Starts", { exact: true }).fill("16:00");
    await add.getByLabel("Ends", { exact: true }).fill("17:30");
    await add.getByLabel("Repeats", { exact: true }).selectOption("weekly");
    await add.getByLabel("Last one on", { exact: true }).fill(inDays(10));
    await add.getByLabel("Place", { exact: true }).fill("Room 12");
    await add.getByLabel("Note for staff (optional)", { exact: true }).fill("Staff only: room key at the office");
    await checked(staff, "the Add an event Drawer");
    await add.getByRole("button", { name: "Add 2 events" }).click();
    await expect(staff).toHaveURL(/\/staff\/calendar\/[0-9a-f-]{36}$/);
    await expect(staff.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(staff.getByText("Staff only: room key at the office")).toBeVisible();
    await checked(staff, "an event's staff page");

    await staff.getByRole("link", { name: "Change this event" }).click();
    const change = staff.getByRole("dialog", { name: "Change this event" });
    await change.getByLabel("Place", { exact: true }).fill("Band room");
    await expect(change.getByRole("checkbox", { name: "Email the families" })).toBeChecked();
    await change.getByRole("button", { name: "Save the event" }).click();
    await expect(change.getByText(/Saved\. Families see the change on their calendar now, and \d+ address(es are| is) being emailed\./)).toBeVisible();
    await staff.keyboard.press("Escape");
    await expect(staff.getByRole("main")).toContainText("Band room");

    await staff.getByRole("button", { name: "Cancel this event" }).click();
    const confirm = staff.getByRole("dialog", { name: "Cancel this event?" });
    await expect(confirm.getByRole("button", { name: "Keep it on" })).toBeFocused();
    await confirm.getByLabel("Words for families (optional)", { exact: true }).fill("Rained out. See you next week.");
    await expect(confirm.getByRole("checkbox", { name: "Email the families" })).toBeChecked();
    await checked(staff, "the Cancel this event dialog");
    await confirm.getByRole("button", { name: "Cancel this event" }).click();
    // The page is drawn again for a cancelled event: its notice says so with the words, and Change and Cancel are gone.
    await expect(staff.getByRole("main")).toContainText("Families read: “Rained out. See you next week.”");
    await expect(staff.getByRole("link", { name: "Change this event" })).toHaveCount(0);
    const [first] = await sql<{ id: string }[]>`SELECT id FROM club_event WHERE title = ${title} AND cancelled_at IS NOT NULL`;
    const [second] = await sql<{ id: string }[]>`SELECT id FROM club_event WHERE title = ${title} AND cancelled_at IS NULL`;
    // The change's email, waiting, was dropped by the cancel; the cancel's is queued for Zelda's address once.
    const mailed = await sql<{ kind: string; address: string }[]>`SELECT kind, address FROM calendar_mail WHERE event_id = ${first!.id}`;
    expect(mailed.filter((m) => m.address === "zelda@example.com")).toEqual([{ kind: "cancelled", address: "zelda@example.com" }]);

    const parent = await (await browser.newContext({ baseURL, viewport: info.project.use.viewport ?? undefined })).newPage();
    await parent.context().addCookies([parentSessionCookie()]);
    await parent.goto("/calendar");
    const main = parent.getByRole("main");
    await expect(main.getByRole("link", { name: new RegExp(E2E_CALENDAR.gameTitle) })).toBeVisible();
    await expect(main.getByRole("link", { name: new RegExp(E2E_CALENDAR.practiceTitle) }).first()).toBeVisible();
    await expect(main.locator(`a[href="/calendar/${second!.id}"]`)).toBeVisible();
    await expect(main.locator(`a[href="/calendar/${first!.id}"]`)).toContainText("Cancelled");
    await expect(main).not.toContainText(E2E_CALENDAR.otherTitle);
    await expect(main).not.toContainText(E2E_CALENDAR.staffNote);
    await expect(main).not.toContainText("room key");
    await checked(parent, "/calendar");

    await main.locator(`a[href="/calendar/${first!.id}"]`).click();
    await expect(parent.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(parent.getByRole("main")).toContainText("Rained out. See you next week.");
    await checked(parent, "a cancelled event's page");
    const neighbor = await parent.goto(`/calendar/${E2E_CALENDAR.neighbor}`);
    expect(neighbor?.status()).toBe(404);
  } finally {
    if (was) await sql`UPDATE setting SET value = ${sql.json(was.value as never)} WHERE key = 'messages.email_allowed'`;
    else await sql`DELETE FROM setting WHERE key = 'messages.email_allowed'`;
  }
});

// Issue #344: Zelda says Xochitl can't make an event that asks, with a reason staff read on its page; staff move its day, are
// asked first, and she says it again; once the event is over (its day moved back in the database), staff mark who came, and
// she reads her own students' marks. Each page is checked with axe and for sideways scrolling.
test("a parent says a student can't make it, staff move the day and mark who came, and the parent reads it", async ({ browser, baseURL }, info) => {
  test.setTimeout(90_000);
  title = `Rehearsal for the ${info.project.name} pass`;
  const [made] = await sql<{ id: string }[]>`INSERT INTO club_event (series_id, title, kind, starts_on, ends_on, all_day, starts_at, ends_at, audience, asks_absence, created_by)
    SELECT gen_random_uuid(), ${title}, 'practice', current_date + 5, current_date + 5, false, '18:00', '20:00', 'everyone', true, created_by FROM club_event WHERE id = ${E2E_CALENDAR.game} RETURNING id`;
  const id = made!.id, kid = "Xochitl Quetzalcoatl";
  const open = async (cookie: ReturnType<typeof parentSessionCookie>) => {
    const p = await (await browser.newContext({ baseURL, viewport: info.project.use.viewport ?? undefined })).newPage();
    await p.context().addCookies([cookie]);
    return p;
  };
  const parent = await open(parentSessionCookie()), staff = await open(staffSessionCookie());

  await parent.goto(`/calendar/${id}`);
  const main = parent.getByRole("main");
  // Her second family's Wolfgang is there to read, with one press to switch to it (the test below), and nothing to say for him here.
  await expect(main.getByRole("button", { name: "Switch to Second Family" })).toBeVisible();
  await expect(main.getByRole("button", { name: /^Wolfgang/ })).toHaveCount(0);
  await main.getByRole("button", { name: `${kid} can't make it` }).click();
  await expect(main).toContainText(`The club knows ${kid} can't make it.`);
  await main.getByRole("link", { name: `Add a reason for ${kid}` }).click();
  const why = parent.getByRole("dialog", { name: `Why ${kid} can't make it` });
  await why.getByLabel("Reason (optional)", { exact: true }).fill("Away that week");
  await checked(parent, "the reason Drawer");
  await why.getByRole("button", { name: "Save this reason" }).click();
  await expect(main).toContainText("Reason: Away that week");
  await parent.keyboard.press("Escape");
  await checked(parent, "an event that asks");

  await staff.goto(`/staff/calendar/${id}`);
  await expect(staff.getByRole("main")).toContainText("Away that week");
  await checked(staff, "the staff page of an event that asks");
  await staff.getByRole("link", { name: "Change this event" }).click();
  const change = staff.getByRole("dialog", { name: "Change this event" });
  await change.getByLabel("Day", { exact: true }).fill(inDays(7));
  await change.getByRole("button", { name: "Save the event" }).click();
  const move = staff.getByRole("dialog", { name: new RegExp(`^Move ${title} to `) });
  await expect(move).toContainText("Moving the day clears what 1 family told you, and we'll email them to ask again.");
  await expect(move.getByRole("button", { name: "Keep the old day" })).toBeFocused();
  await checked(staff, "the Move dialog");
  await move.getByRole("button", { name: "Move this event" }).click();
  await expect(change.getByText("We're emailing the family who told you, to ask again.")).toBeVisible();

  await parent.goto(`/calendar/${id}`);
  await expect(main).toContainText(`Expected. The day changed. If ${kid} can't make the new one, please tell us again.`);
  await expect(main).not.toContainText("Away that week");
  await main.getByRole("button", { name: `${kid} can't make it` }).click();
  await expect(main).toContainText(`The club knows ${kid} can't make it.`);

  await sql`UPDATE club_event SET starts_on = current_date - 1, ends_on = current_date - 1 WHERE id = ${id}`;
  await staff.goto(`/staff/calendar/${id}`);
  await staff.getByRole("link", { name: "Mark who came" }).click();
  await expect(staff.getByRole("heading", { level: 1 })).toHaveText("Mark who came");
  await expect(staff.getByRole("checkbox", { name: `${kid} (said they can't make it)` })).not.toBeChecked();
  await expect(staff.getByRole("checkbox", { name: "Yaretzi Quetzalcoatl" })).toBeChecked();
  await checked(staff, "Mark who came");
  await staff.getByRole("button", { name: "Save who came" }).click();
  await expect(staff.getByRole("status").filter({ hasText: /Saved\. \d+ of \d+ came\./ })).toBeVisible();

  await parent.goto(`/calendar/${id}`);
  await expect(main).toContainText(`${kid} was marked as not there. You told us ${kid} couldn't make it.`);
  await expect(main).toContainText("Yaretzi Quetzalcoatl was marked as there.");

  // Issue #479: with her mark gone, as for a student who joined later, Yaretzi is apart, a save leaves her so, and staff may choose.
  await sql`DELETE FROM event_attendance WHERE event_id = ${id} AND student_id IN (SELECT id FROM student WHERE name = 'Yaretzi Quetzalcoatl')`;
  await staff.goto(`/staff/calendar/${id}/who-came`);
  const choice = staff.getByRole("region", { name: "Not marked" }).getByRole("group", { name: "Yaretzi Quetzalcoatl" });
  await expect(choice.getByRole("radio", { name: "Not marked" })).toBeChecked();
  await checked(staff, "Mark who came with a student not marked");
  await staff.getByRole("button", { name: "Save who came" }).click();
  await expect(staff.getByRole("status").filter({ hasText: /Saved\. \d+ of \d+ came\./ })).toBeVisible();
  await expect(choice.getByRole("radio", { name: "Not marked" })).toBeChecked();
  await choice.getByRole("radio", { name: "Not there" }).check();
  await staff.getByRole("button", { name: "Save who came" }).click();
  await expect(staff.getByRole("checkbox", { name: "Yaretzi Quetzalcoatl" })).not.toBeChecked();
  await expect(choice).toHaveCount(0);
  await checked(parent, "who came, on the parent's page");
});

// Issue #471: Zelda guards two families. The link in an email about Wolfgang, of her second, opens while the first is
// showing: his group's event, and one for everyone whose day moved, where one press switches family and comes back to the
// same page to answer. In a session of its own, so the seeded one keeps its family.
test("an event's emailed link opens while the parent's other family is showing, and switches to it to answer", async ({ page, context }, info) => {
  title = `Rehearsal for both families (${info.project.name})`;
  const token = `e2e-two-families-${info.project.name}`;
  const [made] = await sql<{ id: string }[]>`INSERT INTO club_event (series_id, title, kind, starts_on, ends_on, all_day, starts_at, ends_at, audience, asks_absence, created_by)
    SELECT gen_random_uuid(), ${title}, 'practice', current_date + 5, current_date + 5, false, '18:00', '20:00', 'everyone', true, created_by FROM club_event WHERE id = ${E2E_CALENDAR.game} RETURNING id`;
  await sql`INSERT INTO event_absence (event_id, student_id, said_by, day_moved_at)
    SELECT ${made!.id}, s.id, p.id, now() FROM student s, parent p WHERE s.name = 'Wolfgang Secondborn' AND p.email = 'zelda@example.com'`;
  await sql`INSERT INTO parent_auth_session (id, token, user_id, family_id, device_id, expires_at, created_at, strong_at)
    SELECT ${token}, ${token}, user_id, family_id, device_id, expires_at, created_at, strong_at FROM parent_auth_session WHERE id = 'e2e-parent-session'`;
  try {
    await context.addCookies([parentSessionCookie(token)]);
    const main = page.getByRole("main"), viewing = page.locator(".switch-family");
    await page.goto(`/calendar/${E2E_CALENDAR.other}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(E2E_CALENDAR.otherTitle);
    await page.goto(`/calendar/${made!.id}`);
    await expect(viewing).toContainText("Viewing Quetzalcoatl Family.");
    await expect(main).toContainText("Expected. The day changed. If Wolfgang Secondborn can't make the new one, please tell us again.");
    await checked(page, "an event with the other family's student");
    await main.getByRole("button", { name: "Switch to Second Family" }).click();
    await expect(viewing).toContainText("Viewing Second Family.");
    await expect(page).toHaveURL(new RegExp(`/calendar/${made!.id}$`));
    await expect(main.getByRole("button", { name: "Switch to Quetzalcoatl Family" })).toBeVisible();
    await main.getByRole("button", { name: "Wolfgang Secondborn can't make it" }).click();
    await expect(main).toContainText("The club knows Wolfgang Secondborn can't make it.");
  } finally {
    await sql`DELETE FROM parent_auth_session WHERE id = ${token}`;
  }
});

// Slice C2: the Month and Home's Coming up. Zelda switches to Month by its link (Back brings the Agenda again), finds
// the seeded practice in this month or the next with FullCalendar's own Next month, opens it, and never sees the second
// family's group event or a note for staff; Home's Coming up lists her next dates, each opening its page, and leads to
// Calendar. Each page is checked with axe and for sideways scrolling.
test("the parent's Month and Home's Coming up", async ({ page, context }) => {
  await context.addCookies([parentSessionCookie()]);
  await page.goto("/calendar");
  const main = page.getByRole("main");
  await main.getByRole("navigation", { name: "Calendar view" }).getByRole("link", { name: "Month" }).click();
  await expect(page).toHaveURL(/\/calendar\?view=month$/);
  await expect(main.getByRole("link", { name: "Month" })).toHaveAttribute("aria-current", "page");
  await expect(main.getByRole("button", { name: "Previous month" })).toBeVisible();
  await checked(page, "the Month");
  const practice = main.locator(`a[href="/calendar/${E2E_CALENDAR.practice}"]`);
  if (await practice.count() === 0) await main.getByRole("button", { name: "Next month" }).click();
  await expect(practice).toContainText(E2E_CALENDAR.practiceTitle);
  await expect(practice).toHaveAccessibleName(`6:00 pm ${E2E_CALENDAR.practiceTitle}`);
  await expect(main).not.toContainText(E2E_CALENDAR.otherTitle);
  await expect(main).not.toContainText(E2E_CALENDAR.staffNote);
  await practice.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(E2E_CALENDAR.practiceTitle);
  await page.goBack({ waitUntil: "commit" });
  await expect(page).toHaveURL(/\/calendar\?view=month$/);
  await expect(page.getByRole("button", { name: "Previous month" })).toBeVisible();
  await page.goBack({ waitUntil: "commit" });
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(page.getByRole("main").getByRole("link", { name: "Agenda" })).toHaveAttribute("aria-current", "page");

  await page.goto("/");
  const coming = page.getByRole("region", { name: "Coming up" });
  await expect(coming.getByRole("listitem").first()).toBeVisible();
  await expect(coming).not.toContainText(E2E_CALENDAR.otherTitle);
  await expect(coming).not.toContainText(E2E_CALENDAR.staffNote);
  await checked(page, "Home");
  await coming.getByRole("link", { name: "See the whole calendar" }).click();
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Calendar");
});

// An item that ends on a later day has the longest time words the Agenda draws ("8:30 pm to Thursday, December 3,
// 2026, 1:30 am"). On a phone at the Larger text setting the time's box (10rem) was once wider than its row, so long
// words ran under the card's hidden edge and axe could not read their contrast (tests/e2e/parent-a11y.spec.ts caught it
// only when the seeded open shift crossed midnight). Here such an event is added for every family, so it is drawn at
// any hour: its time keeps inside its row, nothing clips or covers it, and axe can measure it.
test("a time that ends on a later day wraps inside the Agenda at 360px with larger text", async ({ browser, baseURL }, info) => {
  title = `Overnight lock-in for the ${info.project.name} pass`;
  const [admin] = await sql<{ id: string }[]>`SELECT id FROM staff_user ORDER BY created_at LIMIT 1`;
  const [event] = await sql<{ id: string }[]>`INSERT INTO club_event (series_id, title, kind, starts_on, ends_on, all_day, starts_at, ends_at, place, audience, created_by)
    VALUES (gen_random_uuid(), ${title}, 'other', current_date + 3, current_date + 4, false, '20:30', '01:30', 'Band room', 'everyone', ${admin!.id}) RETURNING id`;
  await sql`UPDATE club_event SET series_id = id WHERE id = ${event!.id}`;

  const page = await (await browser.newContext({ baseURL, viewport: { width: 360, height: 900 } })).newPage();
  await page.context().addCookies([parentSessionCookie()]);
  await page.goto("/calendar");
  await page.evaluate(() => { document.documentElement.setAttribute("data-text", "larger"); return document.fonts.ready.then(() => undefined); });
  const rows = page.getByRole("main").locator(`a[href="/calendar/${event!.id}"]`);
  await expect(rows.first().locator(".calendar-time")).toContainText(/8:30 pm to \w+day, \w+ \d+, \d{4}, 1:30 am/);

  // Each of its rows' time keeps inside its row, whatever its words, and nothing on the page clips or covers text.
  const outside = await page.evaluate((href) => [...document.querySelectorAll(`a[href="${href}"] .calendar-time`)].flatMap((time) => {
    const box = time.getBoundingClientRect(), row = time.closest(".calendar-row")!.getBoundingClientRect();
    return box.left < row.left - 1 || box.right > row.right + 1 ? [`${time.textContent}: ${Math.round(box.left)} to ${Math.round(box.right)}, its row ${Math.round(row.left)} to ${Math.round(row.right)}`] : [];
  }), `/calendar/${event!.id}`);
  expect(outside).toEqual([]);
  expect((await page.evaluate(layoutProblems, MIN_TARGET)).filter((p) => p.element.includes("calendar"))).toEqual([]);
  // axe measures only what is on the screen, so each row is brought into view before its contrast is measured.
  for (const row of await rows.all()) {
    await row.scrollIntoViewIfNeeded();
    const contrast = await new AxeBuilder({ page }).include(`a[href="/calendar/${event!.id}"]`).withRules(["color-contrast"]).analyze();
    expect([...contrast.violations, ...contrast.incomplete].flatMap((v) => v.nodes.map((n) => `${n.target.join(" ")}: ${v.id}. ${n.failureSummary ?? ""}`))).toEqual([]);
  }
});

// Outside calendars, slice 3 (docs/superpowers/specs/2026-12-21-outside-calendars-design.md): the school's events beside the
// family's own in both views, each opening its own page; one with the longest name a calendar can have wraps and is never
// cut off, at each width and in dark; and when they can't be read, the family's own dates are still there, with a line.
test("a school's calendar beside the family's own dates", async ({ page, context }) => {
  test.setTimeout(90_000);
  await context.addCookies([parentSessionCookie()]);
  const close = await openOutsideCalendars(sql), long = "Westfield Consolidated Independent School District arts, athletics and family engagement calendar for all of its campuse", o = E2E_OUTSIDE;
  expect(long).toHaveLength(120); // the longest a name may be
  try {
    await addOutsideCalendar(sql, o.extra, long, true, [{ key: "e2e0000000000000000000000000000000000010", title: "Districtwide interdisciplinary showcase", day: 1, from: "23:30" },
      { key: "e2e0000000000000000000000000000000000011", title: "Midnight ticket release", day: 4, from: "00:00" }]);
    const main = page.getByRole("main"), row = (key: string) => main.locator(`a[href="/calendar/outside/${key}"]`);
    /** Nothing drawn for an outside event is clipped or covered, and its words can be read, in light and in dark. */
    const drawnRight = async (where: string) => {
      const problems = (await page.evaluate(layoutProblems, MIN_TARGET)).filter((p) => /calendar/.test(p.element) && !/tap target/.test(p.problem));
      expect(problems, where).toEqual([]);
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        for (const key of [o.play, o.picnic, "e2e0000000000000000000000000000000000010"]) {
          if (await row(key).count() === 0) continue;
          await row(key).first().scrollIntoViewIfNeeded();
          const contrast = await new AxeBuilder({ page }).include(`main a[href="/calendar/outside/${key}"]`).withRules(["color-contrast"]).analyze();
          expect([...contrast.violations, ...contrast.incomplete].flatMap((v) => v.nodes.map((n) => `${where}, ${scheme} · ${n.target.join(" ")}: ${n.failureSummary ?? ""}`))).toEqual([]);
        }
      }
      await page.emulateMedia({ colorScheme: "light" });
    };

    await page.goto("/calendar");
    await expect(row(o.play)).toContainText(`From ${o.calendar} · Westfield High School auditorium`);
    await expect(row(o.picnic)).toContainText("Cancelled");
    await expect(row("e2e0000000000000000000000000000000000010")).toHaveCount(1); // 11:30 pm with no end stays on its day
    await expect(row("e2e0000000000000000000000000000000000010")).toContainText(`From ${long}`);
    await expect(row("e2e0000000000000000000000000000000000011")).toContainText("midnight");
    await expect(main.getByRole("link", { name: new RegExp(E2E_CALENDAR.gameTitle) })).toBeVisible();
    await expect(main).not.toContainText(o.leftOutTitle);
    await expect(main).not.toContainText(o.hiddenTitle);
    await checked(page, "the Agenda with other calendars");
    await drawnRight("the Agenda with other calendars");

    await main.getByRole("link", { name: "Month", exact: true }).click();
    await expect(page.locator(".calendar-key")).toContainText("Other calendars");
    if (await row(o.play).count() === 0) await main.getByRole("button", { name: "Next month" }).click();
    await expect(row(o.play)).toHaveAccessibleName(`7:00 pm ${o.playTitle} · ${o.calendar}`);
    await expect(row("e2e0000000000000000000000000000000000010")).toContainText(long);
    await checked(page, "the Month with other calendars");
    await drawnRight("the Month with other calendars");

    await row(o.play).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(o.playTitle);
    await expect(main).toContainText(`From ${o.calendar}`);
    await expect(main).toContainText("https://www.westfield.example/tickets");
    await expect(main.getByRole("link")).toHaveText(["Back to Calendar"]); // an address in its words is nothing to press
    await checked(page, "an outside event's page");
    expect((await page.goto(`/calendar/outside/${o.hidden}`))?.status()).toBe(404);
    expect((await page.goto(`/calendar/outside/${o.leftOut}`))?.status()).toBe(404);

    const mend = await breakOutsideCalendars(sql);
    try {
      for (const address of ["/calendar", "/calendar?view=month"]) {
        await page.goto(address);
        await expect(main.getByText("Other calendars can't be shown right now.")).toBeVisible();
        await checked(page, `${address} when other calendars can't be read`);
      }
      await page.goto("/calendar");
      await expect(main.getByRole("link", { name: new RegExp(E2E_CALENDAR.gameTitle) })).toBeVisible();
      await page.goto(`/calendar/outside/${o.play}`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Calendar event");
      await expect(main.getByText("Other calendars can't be shown right now.")).toBeVisible();
      await checked(page, "an outside event's page when it can't be read");
    } finally { await mend(); }
  } finally { await close(); }
});

// A very large calendar (the slice's open point): 2,000 dates over a year, and a day with more than the Month draws. The
// club's own event keeps its place on that day, the school's fold behind "+N more". The size and the time are printed.
test("a calendar of 2,000 dates leaves the family's own in sight", async ({ page, context }, info) => {
  test.setTimeout(90_000);
  await context.addCookies([parentSessionCookie()]);
  const measure = async (what: string) => {
    const said: string[] = [];
    for (const address of ["/calendar", "/calendar?view=month"]) {
      await context.request.get(address); // the first asks the server to load the page
      const times: number[] = [];
      let bytes = 0;
      for (let i = 0; i < 5; i++) { const at = performance.now(), body = await (await context.request.get(address)).body(); times.push(performance.now() - at); bytes = body.length; }
      await page.goto(address);
      const at = performance.now();
      await expect(page.locator(".calendar-frame a").first()).toBeVisible();
      said.push(`${address}: ${Math.round(bytes / 1024)} KB of HTML before compression, answered in ${Math.round(times.sort((x, y) => x - y)[2]!)} ms (median of 5), its first item drawn ${Math.round(performance.now() - at)} ms after load`);
    }
    console.log(`[calendar size] ${info.project.name}, ${what}\n  ${said.join("\n  ")}`);
  };
  await measure("no other calendar");
  const close = await openOutsideCalendars(sql);
  try {
    // Six all-day dates on the day of the seeded game (which has a time, so by FullCalendar's own order they'd come first).
    await addOutsideCalendar(sql, E2E_OUTSIDE.extra, "Westfield Athletics", true, Array.from({ length: 2000 }, (_, i) => (
      { key: `e2e1${String(i).padStart(36, "0")}`, title: `Junior varsity away game ${i}`, day: i < 6 ? 2 : i % 365, place: "Westfield High School stadium", details: "Bus and gate times. ".repeat(100), ...(i < 6 ? {} : { from: "17:00", to: "19:00" }) })));
    await measure("one of 2,000 dates");
    const main = page.getByRole("main"), game = main.locator(`a[href="/calendar/${E2E_CALENDAR.game}"]`);
    await page.goto("/calendar?view=month");
    await expect(page.locator(".calendar-key")).toContainText("Other calendars");
    if (await game.count() === 0) await main.getByRole("button", { name: "Next month" }).click();
    await expect(game).toBeVisible();
    await expect(main.getByText(/^\+\d+ more$/).first()).toBeVisible();
    await checked(page, "the Month with 2,000 dates");
  } finally { await close(); }
});
