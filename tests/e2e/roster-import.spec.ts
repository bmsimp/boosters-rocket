import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import postgres from "postgres";
import { layoutProblems, MIN_TARGET } from "./a11y-checks";
import { staffSessionCookie } from "./staff-session";

/**
 * Add families from a spreadsheet (docs/superpowers/specs/2026-12-21-spreadsheet-import-design.md), walked in a browser in
 * a club with no books: the template, a file refused, the review with each of its parts, the save in two groups and its
 * answer, then the same file again. Each step is measured (axe, sideways scroll, 48px targets) and pictured, light and
 * dark, under test-results/screenshots/. QuickBooks is turned off for it and on again after, as the seed has it.
 *
 * Every family and address it makes is named for the pass, and removed before and after.
 */
const sql = postgres(process.env.DATABASE_URL!);
const MARK = "Sheetful";

async function tidy(): Promise<void> {
  const families = (await sql`SELECT id FROM family WHERE name LIKE ${`%${MARK}%`}`).map((r) => r.id as string);
  if (families.length) {
    await sql`DELETE FROM guardian WHERE family_id IN ${sql(families)}`;
    await sql`DELETE FROM student WHERE family_id IN ${sql(families)}`;
    await sql`DELETE FROM family WHERE id IN ${sql(families)}`;
  }
  await sql`DELETE FROM parent WHERE email LIKE ${`%@sheetful.example.com`}`; // their sign-in account goes with them
}

test.beforeEach(async ({ context }) => {
  await tidy();
  // A family and a person the portal has already.
  const [park] = await sql`INSERT INTO family (name, active) VALUES (${`Park ${MARK} Family`}, true) RETURNING id`;
  await sql`INSERT INTO family (name, active) VALUES (${`Nguyen ${MARK} Family`}, true)`;
  const [dana] = await sql`INSERT INTO parent (name, email) VALUES ('Dana Ortiz', 'dana@sheetful.example.com') RETURNING id`;
  await sql`INSERT INTO guardian (family_id, parent_id, status) VALUES (${park!.id as string}, ${dana!.id as string}, 'invited')`;
  await sql`UPDATE setting SET value = ${sql.json(["documenso"])} WHERE key = 'plugins.on'`;
  await context.addCookies([staffSessionCookie()]);
});
test.afterEach(async () => {
  await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
  await tidy();
});
test.afterAll(async () => { await sql.end(); });

const READY = 27; // more than one group of the save
const csv = [
  "Family,Student,Guardian 1,Guardian 1 email,Guardian 2,Guardian 2 email,Phone",
  `Rivera ${MARK} Family,Maya Rivera,Alex Rivera,alex@sheetful.example.com,Sam Rivera,sam@sheetful.example.com,`,
  `Rivera ${MARK} Family,Leo Rivera,,,,,`,
  `Chen ${MARK} Family,Mei Chen,Li Chen,,,,`,
  `Smith ${MARK} Family,Ann Smith,Jo Smith,jo@sheetful.example.com,,,`,
  `Smith ${MARK} Family,Bo Smith,Pat Smith,pat@sheetful.example.com,,,`,
  `Ortiz ${MARK} Family,Nico Ortiz,Dana Ortiz,dana@sheetful.example.com,,,`,
  `Park ${MARK} Family,Joon Park,,,,,`,
  `Nguyen ${MARK} Family,Linh Nguyen,,,,,`,
  ...Array.from({ length: READY - 1 }, (_, i) => `Brooks ${MARK} Family ${i + 1},Theo Brooks ${i + 1},Kim Brooks ${i + 1},kim${i + 1}@sheetful.example.com,,,`),
].join("\r\n");
const pick = (page: Page, name: string, body: string | Buffer) => page.getByLabel("Your spreadsheet").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(body) });

/** The step as it stands: measured, then pictured in light and dark. */
async function look(page: Page, name: string, project: string): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    // The selection's bar is sticky, over the rows as they scroll by its design: measured in its own place, at the list's end.
    const placed = await page.addStyleTag({ content: ".bulk-bar { position: static !important; }" });
    expect(await page.evaluate(layoutProblems, MIN_TARGET), `${name}, ${colorScheme}`).toEqual([]);
    await placed.evaluate((el) => (el as Element).remove());
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), `${name}, ${colorScheme}`).toEqual([]);
    await page.screenshot({ path: `test-results/screenshots/import-${name}-${project}-${colorScheme}.png`, fullPage: true });
  }
}

test("staff add a club's families from a spreadsheet", async ({ page }, info) => {
  test.setTimeout(120_000);
  const project = info.project.name;
  await page.goto("/staff/roster");
  await look(page, "roster", project);
  await page.getByRole("link", { name: "Add families from a spreadsheet" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Add families from a spreadsheet" })).toBeVisible();
  await look(page, "choose", project);

  const [template] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download the template" }).click()]);
  expect(template.suggestedFilename()).toBe("families-template.csv");

  await page.getByRole("button", { name: "Check the file" }).click();
  await expect(page.getByText("Choose your file first.")).toBeVisible();
  await pick(page, "families.xlsx", Buffer.from([0x50, 0x4b, 3, 4, 0, 0]));
  await page.getByRole("button", { name: "Check the file" }).click();
  await expect(page.getByText("That's an Excel workbook.")).toBeVisible();

  await pick(page, "families.csv", csv);
  await page.getByRole("button", { name: "Check the file" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Look over your file" })).toBeFocused();
  await expect(page.getByText("families.csv: 32 families, 34 students and 31 guardians.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Rows to fix" })).toContainText("Rows 5 and 6: Smith");
  const ortiz = page.getByRole("checkbox", { name: `Add Ortiz ${MARK} Family` });
  await expect(ortiz).not.toBeChecked();
  await expect(page.getByRole("region", { name: "Look at this one first" })).toContainText(`In the portal as Dana Ortiz, a guardian of Park ${MARK} Family`);
  await expect(page.getByRole("checkbox", { name: `Add Rivera ${MARK} Family` })).toBeChecked();
  await expect(page.getByRole("region", { name: "Already in the portal" })).toContainText("It has no guardians yet.");
  await expect(page.locator(".bulk-count")).toHaveText(`${READY} families selected`);
  await look(page, "review", project);
  if (project === "desktop") {
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 2560, height: 1440 });
    await look(page, "review-2560", project);
    await page.setViewportSize(size);
  }

  // The bar floats in view from the top of the page, above a phone's tab bar, with who will be emailed beside the button.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  const bar = (await page.locator(".bulk-bar").boundingBox())!;
  const tabs = await page.locator("nav.staff-tabs").boundingBox();
  expect(bar.y + bar.height).toBeLessThanOrEqual(tabs?.y ?? page.viewportSize()!.height);
  await page.screenshot({ path: `test-results/screenshots/import-review-top-${project}.png` });

  // The bar's button, which a phone keeps behind its one "Actions" button.
  const actions = page.getByRole("button", { name: `${READY} selected · Actions` });
  if (await actions.isVisible()) { await actions.click(); await page.screenshot({ path: `test-results/screenshots/import-actions-${project}.png` }); }
  await expect(page.getByText("Welcome emails are off, so nobody is emailed.").filter({ visible: true })).toHaveCount(1);
  const slow = async (route: import("@playwright/test").Route) => { if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 700)); await route.continue(); };
  await page.route("**/staff/roster/import", slow);
  await page.getByRole("button", { name: `Add ${READY} families` }).filter({ visible: true }).click();
  await expect(page.getByText(`Adding 25 of ${READY} families. Keep this page open until it's done.`)).toBeVisible();
  await page.screenshot({ path: `test-results/screenshots/import-saving-${project}.png` });
  await expect(page.getByText(`Added ${READY} families, with 28 students and 28 guardians.`)).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("[data-step-focus]")).toBeFocused();
  await page.unroute("**/staff/roster/import", slow);
  await look(page, "answer", project);
  const [n] = await sql`SELECT count(*)::int AS n FROM family WHERE name LIKE ${`%${MARK}%`} AND active`;
  expect(n!.n).toBe(READY + 2);

  // The same file again: nobody twice, and only the family left unticked is offered.
  await page.getByRole("button", { name: "Choose another file" }).click();
  await pick(page, "families.csv", csv);
  await page.getByRole("button", { name: "Check the file" }).click();
  await expect(page.getByRole("region", { name: "Already in the portal" }).getByRole("listitem")).toHaveCount(READY + 2);
  await expect(page.getByRole("region", { name: "Ready to add" })).toHaveCount(0);
});

test("leaving the page part way ends the save after the group being saved", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/staff/roster");
  await page.getByRole("link", { name: "Add families from a spreadsheet" }).click();
  await pick(page, "families.csv", csv);
  await page.getByRole("button", { name: "Check the file" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Look over your file" })).toBeVisible();
  const actions = page.getByRole("button", { name: `${READY} selected · Actions` });
  if (await actions.isVisible()) await actions.click();
  let saves = 0;
  await page.route("**/staff/roster/import", async (route) => {
    if (route.request().method() === "POST") { saves++; await new Promise((r) => setTimeout(r, 1_500)); }
    await route.continue();
  });
  await page.getByRole("button", { name: `Add ${READY} families` }).filter({ visible: true }).click();
  await expect(page.getByText(`Adding 25 of ${READY} families.`)).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Roster" })).toBeVisible();
  const added = async () => (await sql`SELECT count(*)::int AS n FROM family WHERE name LIKE ${`%${MARK}%`} AND active`)[0]!.n as number;
  await expect.poll(added, { timeout: 30_000 }).toBe(25 + 2);
  await page.waitForTimeout(4_000); // longer than the next group would take to be sent
  expect(saves).toBe(1);
  expect(await added()).toBe(25 + 2);
});
