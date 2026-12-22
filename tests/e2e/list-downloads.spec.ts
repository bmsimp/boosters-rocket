import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { staffSessionCookie } from "./staff-session";
import { E2E_CALENDAR } from "./calendar-seed";

/**
 * Download this list (issue #341) pressed on the roster, a group's page and a requirement's progress, at each project's
 * width (390 and 1440): the file comes, named by fixed words and a date, with the list on the page, and the page stays.
 * What each file may hold, and for whom, is tests/integration/list-downloads.test.ts. It also takes each page's picture
 * for the design review (test-results/screenshots/), light and dark, and on the desktop at 2560 too. It changes nothing
 * but the audit log.
 */
test.beforeEach(async ({ context }) => { await context.addCookies([staffSessionCookie()]); });

async function pictures(page: Page, name: string, project: string) {
  const at = page.viewportSize()!;
  for (const wide of project === "phone" ? [false] : [false, true]) {
    if (wide) await page.setViewportSize({ width: 2560, height: 1300 });
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      // The colors change over a moment: the picture waits for them.
      await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
      await page.screenshot({ path: `test-results/screenshots/download-${name}-${scheme}-${wide ? "2560" : project}.png`, fullPage: true });
    }
  }
  await page.setViewportSize(at);
  await page.emulateMedia({ colorScheme: "light" });
}

/** Presses Download this list and reads the file. */
async function pressed(page: Page, file: RegExp): Promise<string> {
  const button = page.getByRole("link", { name: "Download this list" });
  await expect(button).toBeInViewport({ ratio: 1 });
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(40);
  const before = page.url();
  const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
  expect(download.suggestedFilename()).toMatch(file);
  expect(page.url()).toBe(before);
  return readFileSync(await download.path(), "utf8");
}

test("the roster downloads as the list on the page, narrowed by its search", async ({ page }, info) => {
  await page.goto("/staff/roster");
  await expect(page.getByRole("heading", { level: 1, name: "Roster" })).toBeVisible();
  await pictures(page, "roster", info.project.name);
  const whole = await pressed(page, /^roster-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(whole).toContain('"Student","Family"');
  expect(whole).toContain("zelda@example.com");
  await page.goto("/staff/roster?q=rivera");
  const found = await pressed(page, /^roster-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(found).toContain("Rivera");
  expect(found).not.toContain("zelda@example.com");
});

test("a group downloads from its page", async ({ page }, info) => {
  await page.goto(`/staff/calendar/groups/${E2E_CALENDAR.ownGroup}`);
  await expect(page.getByRole("heading", { level: 1, name: "Drumline" })).toBeVisible();
  await pictures(page, "group", info.project.name);
  expect(await pressed(page, /^group-\d{4}-\d{2}-\d{2}\.csv$/)).toContain('"Student","Family"');
});

test("a requirement's progress downloads from its page, with no waiver's reason", async ({ page }, info) => {
  await page.goto("/staff/seasons/progress");
  await page.getByRole("link", { name: /Percussion truck crew sign-off/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Percussion truck crew sign-off" })).toBeVisible();
  const file = await pressed(page, /^requirement-progress-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(file).toContain('"Waived","Waived"');
  expect(file).not.toContain("Cast on his arm");
  await page.goto("/staff/seasons/progress");
  await page.getByRole("link", { name: /Uniform fitting attended/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Uniform fitting attended" })).toBeVisible();
  await pictures(page, "progress", info.project.name);
});
