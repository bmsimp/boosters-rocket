import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import { parentSessionCookie } from "./parent-session";
import { MORE, PARENT_NAV } from "../../src/app/components/parent-nav";

// Stage 5's slice P4: with no accounting system on (`plugins.on` empty), a parent sees no money anywhere they look: no
// Payments tab, no money box, no open invoice and no "as of" line on Home, and /payments answers not found with the
// frame kept. The seeded club keeps QuickBooks on, so each test turns it off and puts it back.
const sql = postgres(process.env.DATABASE_URL!);
test.afterAll(async () => { await sql.end(); });
test.beforeEach(async ({ context }) => {
  await context.addCookies([parentSessionCookie()]);
  await sql`UPDATE setting SET value = ${sql.json(["documenso"])} WHERE key = 'plugins.on'`;
});
test.afterEach(async () => { await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`; });

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 840;
const mainNav = (page: Page) => page.locator(isPhone(page) ? "nav.tabs" : "nav.top-nav");
/** The bar's links: the core's areas, and on a phone More, which is a menu's button in the top nav. */
const navWords = (page: Page) => [...PARENT_NAV, ...(isPhone(page) ? [MORE] : [])].map((n) => n.label);
/** More's own words are its count's too (": 1 new message"), so each link is matched by how it starts. */
const starts = (words: string[]) => words.map((w) => new RegExp(`^${w}`));

test("Home shows the family, its students and its details, and no money", async ({ page }) => {
  const res = await page.goto("/");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quetzalcoatl Family");
  await expect(mainNav(page).getByRole("link")).toHaveText(starts(navWords(page)));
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
  await expect(mainNav(page).getByRole("link")).toHaveText(starts(navWords(page)));
  await expect(page.getByRole("main")).not.toContainText("QZ-1041");
});

// A club that never had books has no membership shape stored; the seeded club keeps one, so it is taken away here. So are
// students' health details: while they are on, Family gives each student a card in place of the plain list.
test("with no membership shape ever stored, Home and Family list the family's students", async ({ page }) => {
  const [shape] = await sql`DELETE FROM setting WHERE key = 'membership.shape' RETURNING value`;
  const [health] = await sql`DELETE FROM setting WHERE key = 'student_health' RETURNING value`;
  try {
    for (const path of ["/", "/family"]) {
      const res = await page.goto(path);
      expect(res?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quetzalcoatl Family");
      await expect(page.getByRole("region", { name: "Your students" })).toContainText("Xochitl Quetzalcoatl");
    }
  } finally {
    if (shape) await sql`INSERT INTO setting (key, value) VALUES ('membership.shape', ${sql.json(shape.value as Record<string, string>)}) ON CONFLICT (key) DO NOTHING`;
    if (health) await sql`INSERT INTO setting (key, value) VALUES ('student_health', ${sql.json(health.value as Record<string, string>)}) ON CONFLICT (key) DO NOTHING`;
  }
});
