import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import { parentSessionCookie } from "./parent-session";
import { PARENT_NAV, phoneTabs } from "../../src/app/components/parent-nav";

// Stage 5's slice P4: with no accounting system on (`plugins.on` empty), a parent sees no money anywhere they look: no
// Payments tab, no money box, no open invoice and no "as of" line on Home, and /payments answers not found with the
// frame kept. The seeded club keeps QuickBooks on, so each test turns it off and puts it back.
const sql = postgres(process.env.DATABASE_URL!);
test.afterAll(async () => { await sql.end(); });
test.beforeEach(async ({ context }) => {
  await context.addCookies([parentSessionCookie()]);
  await sql`UPDATE setting SET value = ${sql.json([])} WHERE key = 'plugins.on'`;
});
test.afterEach(async () => { await sql`UPDATE setting SET value = ${sql.json(["quickbooks"])} WHERE key = 'plugins.on'`; });

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 840;
const mainNav = (page: Page) => page.locator(isPhone(page) ? "nav.tabs" : "nav.top-nav");
/** The phone's bar has every tab but Family, which is on the initials' page there. */
const navWords = (page: Page) => (isPhone(page) ? phoneTabs(PARENT_NAV) : PARENT_NAV).map((n) => n.label);

test("Home shows the family, its students and its details, and no money", async ({ page }) => {
  const res = await page.goto("/");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quetzalcoatl Family");
  await expect(mainNav(page).getByRole("link")).toHaveText(navWords(page));
  await expect(page.getByRole("link", { name: "Payments" })).toHaveCount(0);
  const main = page.getByRole("main");
  await expect(main).not.toContainText("Payments as of");
  await expect(main).not.toContainText("QZ-1041");
  await expect(page.getByRole("region", { name: "Total owed" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "What you owe" })).toHaveCount(0);
  await expect(main).not.toContainText("connected your payments");
  await expect(page.getByRole("region", { name: "Your students" })).toContainText("Xochitl Quetzalcoatl");
});

test("Payments answers not found and keeps the club bar and the tabs", async ({ page }) => {
  const res = await page.goto("/payments");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("We can't find that page");
  await expect(mainNav(page).getByRole("link")).toHaveText(navWords(page));
  await expect(page.getByRole("main")).not.toContainText("QZ-1041");
});
