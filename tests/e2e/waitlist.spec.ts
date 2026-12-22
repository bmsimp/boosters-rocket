import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import { parentSessionCookie } from "./parent-session";
import { staffSessionCookie } from "./staff-session";
import { fullShift } from "./waitlist-seed";

// The waitlist's journey (issue #258), at both widths: a full shift, joining its waitlist, where the wait shows, what
// staff see, and leaving. The shift is this spec's own (tests/e2e/waitlist-seed.ts), taken away after each test.
const sql = postgres(process.env.DATABASE_URL!);
test.afterAll(async () => { await sql.end(); });

const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), `${page.url()} scrolls sideways`).toBe(false);

test("a parent joins a full shift's waitlist, sees their place in line, and leaves; staff see who waits", async ({ context, page, browser }) => {
  const shift = await fullShift(sql);
  try {
    await shift.waitFromOther();
    await context.addCookies([parentSessionCookie()]);
    await page.goto("/volunteer");
    const row = page.locator(".list-row").filter({ hasText: "noon to 2:00 pm, Raffle" });
    await expect(row).toContainText("Full");
    await noSidewaysScroll(page);
    await row.getByRole("link", { name: "Join the waitlist for noon to 2:00 pm, Raffle" }).click();
    await expect(page).toHaveURL(new RegExp(`/volunteer/shifts/${shift.id}$`));
    await expect(page.getByText(/This shift is full\. If a place opens by .+, the next person in line gets it, and we'll email you if that's you\./)).toBeVisible();
    await expect(page.locator("main")).not.toContainText("Rivera");
    await noSidewaysScroll(page);
    await page.getByRole("button", { name: "Put me on the waitlist" }).click();
    await expect(page.getByText("You're on the waitlist, 2nd in line. You don't have a place yet: we'll email you if you get one.")).toBeVisible();

    await page.goto("/volunteer");
    const mine = page.locator("section", { has: page.getByRole("heading", { name: "Your sign-ups" }) });
    await expect(mine).toContainText("Pancake breakfast, Raffle");
    await expect(mine).toContainText("You're 2nd in line. You don't have a place yet. We'll email you if you get one.");
    await noSidewaysScroll(page);

    const staff = await browser.newContext();
    try {
      await staff.addCookies([staffSessionCookie()]);
      const desk = await staff.newPage();
      await desk.goto(`/staff/volunteer/${shift.eventId}`);
      const box = desk.locator("section", { has: desk.getByRole("heading", { name: "noon to 2:00 pm, Raffle" }) });
      await expect(box).toContainText("1 of 1 place filled · 2 waiting · 2 hours");
      await expect(box).toContainText("Ana Rivera");
      await expect(box).toContainText("Zelda Quetzalcoatl");
      await noSidewaysScroll(desk);
    } finally {
      await staff.close();
    }

    await mine.getByRole("button", { name: "Leave the waitlist" }).click();
    await expect(page.getByText("You're off the waitlist.")).toBeVisible();
    await expect(mine).not.toContainText("Raffle");
    expect(await sql`SELECT ended_why FROM volunteer_waitlist WHERE shift_id = ${shift.id} AND ended_at IS NOT NULL`).toEqual([{ ended_why: "left" }]);
  } finally {
    await shift.remove();
  }
});
