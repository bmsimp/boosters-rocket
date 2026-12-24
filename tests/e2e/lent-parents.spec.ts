import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import AxeBuilder from "@axe-core/playwright";
import { parentSessionCookie } from "./parent-session";

/**
 * What a family sees of the pieces its students were lent (issue #444), at each project's width: Family's two boxes, and
 * the line on the Agenda, the Month and Home's Coming up, which opens Family. Its rules are
 * tests/integration/lent-parents.test.ts's. It takes its pictures for the design review, light and dark, and on the
 * desktop at 2560 too. Zelda's students' pieces that aren't late go back tomorrow while it runs; their dates are put back after.
 */
const sql = postgres(process.env.DATABASE_URL!);
let mine: { id: string; back_by: string }[] = [];
test.beforeAll(async () => {
  mine = await sql<{ id: string; back_by: string }[]>`SELECT l.id, l.back_by::text FROM lent_loan l JOIN student s ON s.id = l.student_id
    WHERE s.name IN ('Xochitl Quetzalcoatl', 'Yaretzi Quetzalcoatl') AND l.ended_on IS NULL AND l.back_by >= current_date`;
  await sql`UPDATE lent_loan SET back_by = current_date + 1 WHERE id IN ${sql(mine.map((l) => l.id))}`;
});
test.afterAll(async () => {
  for (const l of mine) await sql`UPDATE lent_loan SET back_by = ${l.back_by} WHERE id = ${l.id}`;
  await sql.end();
});

const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
async function pictures(page: Page, name: string, project: string) {
  const at = page.viewportSize()!;
  for (const wide of project === "phone" ? [false] : [false, true]) {
    if (wide) await page.setViewportSize({ width: 2560, height: 1300 });
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot({ path: `test-results/screenshots/lent-parents-${name}-${scheme}-${wide ? "2560" : project}.png`, fullPage: true });
    }
  }
  await page.setViewportSize(at);
  await page.emulateMedia({ colorScheme: "light" });
}

test("a family sees what its students have, and the day it goes back on every calendar view", async ({ page, context }, info) => {
  test.setTimeout(120_000);
  expect(mine).toHaveLength(2);
  await context.addCookies([parentSessionCookie()]);
  await page.goto("/family");
  const club = page.getByRole("region", { name: "Lent by the club" }), school = page.getByRole("region", { name: "Lent by the school" });
  await expect(club.getByRole("listitem")).toHaveCount(2);
  await expect(club.getByRole("listitem").first()).toContainText(/Marching jacket 101.*Xochitl.*Size S.*Back by/);
  await expect(school.getByRole("listitem")).toHaveCount(1);
  await expect(school).toContainText(/Tuba 3.*Yaretzi.*Back by/);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(["color-contrast"]).analyze()).violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  await pictures(page, "family", info.project.name);
  const [day] = await sql`SELECT extract(month FROM current_date) <> extract(month FROM current_date + 1) AS next`;
  const nextMonth = day!.next as boolean;

  for (const [path, name] of [["/calendar", "agenda"], ["/calendar?view=month", "month"], ["/", "home"]] as const) {
    await page.goto(path);
    const line = page.getByRole("main").getByRole("link", { name: /Xochitl: 1 thing to bring back/ }).first();
    // On a month's last day tomorrow is in the next one. Read from the date: the Month draws its items after it is measured.
    if (name === "month" && nextMonth) await page.getByRole("button", { name: "Next month" }).click();
    await expect(line, name).toBeVisible();
    await expect(line, name).toHaveAttribute("href", "/family");
    await expect(page.getByRole("main")).not.toContainText("Marching jacket");
    await pictures(page, name, info.project.name);
  }
});
