import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import postgres from "postgres";
import { parentSessionCookie } from "./parent-session";
import { staffSessionCookie } from "./staff-session";
import { E2E_CALENDAR } from "./calendar-seed";
import { MIN_TARGET, layoutProblems } from "./a11y-checks";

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
    const other = await parent.goto(`/calendar/${E2E_CALENDAR.other}`);
    expect(other?.status()).toBe(404);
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
  await expect(main).not.toContainText("Wolfgang");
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
  await checked(parent, "who came, on the parent's page");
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
