import { test, expect, type Page, type Locator } from "@playwright/test";
import postgres from "postgres";
import { parentSessionCookie } from "./parent-session";
import { staffSessionCookie } from "./staff-session";
import { familyPages } from "./family-records";
import { pick } from "./row-menu";

const sql = postgres(process.env.DATABASE_URL!);
test.afterAll(async () => { await sql.end(); });

// The season scripts/seed-e2e.ts gives the club: "Fall 2026", current, four steps with no dates (Join, Uniforms, Season,
// Wrap-up). The Quetzalcoatl family has done Join; in Uniforms, Xochitl is ticked off for the fitting and Yaretzi is
// not, so the family is on step 2. The staff test ticks Yaretzi and unticks her again, so both passes of the run (and a
// run that stopped halfway) start from the same place.
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 840;
const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), `${page.url()} scrolls sideways`).toBe(false);
const FITTING = "Uniform fitting attended";
/** Tick keeps its own button beside the row's menu; its name goes on with the student's. */
const tick = (row: Locator) => row.getByRole("button", { name: /^Tick\s*:/ });

/** Staff: the fitting's progress page, with Yaretzi as the seed left her (not ticked). */
async function fittingWithYaretziUnticked(page: Page) {
  await page.goto("/staff/seasons/progress");
  await page.getByRole("link", { name: FITTING }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(FITTING);
  const row = page.locator(".progress-rows tbody tr").filter({ hasText: "Yaretzi Quetzalcoatl" });
  await expect(row).toBeVisible();
  if (!(await tick(row).isVisible())) {
    await pick(row, "Untick");
    await expect(tick(row)).toBeVisible();
  }
  return row;
}

test.beforeEach(async ({ context }) => { await context.addCookies([parentSessionCookie(), staffSessionCookie()]); });

test("Home shows the season ruler for the current season, and each student's progress in words", async ({ page }) => {
  await fittingWithYaretziUnticked(page);
  const res = await page.goto("/");
  expect(res?.status()).toBe(200);

  // The ruler: a band under the club bar, above the greeting. Not a control: one link, to the Season page.
  const ruler = page.getByRole("region", { name: /^Fall 2026/ });
  await expect(ruler).toBeVisible();
  await expect(ruler.locator(".season-title")).toHaveText("Fall 2026 · Step 2 of 4: Uniforms");
  // On a phone the current step's name is in the heading, so a label that doesn't fit its cell loses nothing; on a wide
  // screen every cell shows its own label and the heading drops the name.
  if (isPhone(page)) await expect(ruler.locator(".current-name")).toBeVisible();
  else await expect(ruler.locator(".current-name")).toBeHidden();
  const cells = ruler.locator("ol.sets > li");
  await expect(cells).toHaveCount(4);
  await expect(cells.locator(".n")).toHaveText(["1", "2", "3", "4"]);
  await expect(cells.nth(0)).toHaveClass("done");
  await expect(cells.nth(0)).toContainText("Join, done");
  await expect(cells.nth(1)).toHaveAttribute("aria-current", "step");
  await expect(cells.nth(1)).toContainText("Uniforms, current step");
  await expect(ruler.locator("[aria-current]")).toHaveCount(1);
  // Season asks nothing of the family, but it is still ahead: only a step behind the current one is ticked.
  await expect(ruler.locator("ol.sets > li.done")).toHaveCount(1);
  // The current step's segment of the track is the club's primary (its scheme's, from the seeded #5b2a86); the others are not.
  const fill = (i: number) => cells.nth(i).locator(".track").evaluate((el) => getComputedStyle(el).backgroundColor);
  const primary = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--primary").trim());
  const asRgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
  expect(await fill(1)).toBe(asRgb(primary));
  expect(await fill(2)).not.toBe(asRgb(primary));
  // A dot for each student on the current step: Xochitl finished, Yaretzi still on it. Decoration, hidden from a screen reader.
  const dots = cells.nth(1).locator(".on-set i");
  await expect(dots).toHaveText(["X", "Y"]);
  await expect(dots.nth(0)).toHaveClass("done");
  await expect(dots.nth(1)).not.toHaveClass(/done/);
  await expect(cells.nth(1).locator(".on-set")).toHaveAttribute("aria-hidden", "true");
  const rulerBox = (await ruler.boundingBox())!, heading = (await page.getByRole("heading", { level: 1 }).boundingBox())!;
  expect(rulerBox.y + rulerBox.height).toBeLessThanOrEqual(heading.y);

  // The same facts in words, under each student: the state, then each requirement of the current step.
  // The page's one quiet line under the family's name names the season and its step.
  await expect(page.locator(".home-head .lede")).toContainText("Fall 2026 · Uniforms");
  const students = page.getByRole("region", { name: "Your students" });
  const xochitl = students.locator("ul.list > li").filter({ hasText: "Xochitl Quetzalcoatl" });
  await expect(xochitl.locator("> .list-trail .list-amount")).toHaveText("1 of 1 done");
  await expect(xochitl.locator("> .list-main .list-status")).toHaveText("Done with Uniforms");
  // Each requirement is a row indented under the student, on the list's own surface: no panel inside the list.
  await expect(xochitl.locator(".list-sub > li")).toHaveText([`${FITTING}Done`, "Marching shoes sized (optional)Not done yet"]);
  const yaretzi = students.locator("ul.list > li").filter({ hasText: "Yaretzi Quetzalcoatl" });
  await expect(yaretzi.locator("> .list-trail .list-amount")).toHaveText("0 of 1 done");
  await expect(yaretzi.locator("> .list-main .list-status")).toHaveText("1 thing left to do in Uniforms");
  await expect(yaretzi.locator(".list-sub > li").first()).toHaveText(`${FITTING}Not done yet`);
  // Every state is words with an icon, never a color alone.
  await expect(yaretzi.locator("> .status-lead .status-icon")).toBeVisible();
  await expect(yaretzi.locator(".list-sub .state svg").first()).toBeVisible();
  // What is still to do is in To do too.
  await expect(page.getByRole("region", { name: "To do" })).toContainText(`${FITTING}Not done yet`);
  // Nothing of a step that is behind them or ahead, and nothing asked of another family alone.
  await expect(page.locator("body")).not.toContainText(/Handbook read|Banquet RSVP|Tuba locker|Percussion truck|Cast on his arm/);
  await noSidewaysScroll(page);

  // The link is big enough to tap, and leads to the Season page: every step, with the family's progress.
  const link = ruler.getByRole("link", { name: "See the whole season" });
  expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await link.click();
  await expect(page).toHaveURL(/\/season$/);
  await expect(page).toHaveTitle(/^Season · /);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Fall 2026");
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(["1. Join", "2. Uniforms", "3. Season", "4. Wrap-up"]);
  await expect(page.getByRole("region", { name: "1. Join" })).toContainText("DoneYour familyHandbook readDone");
  await expect(page.getByRole("region", { name: "2. Uniforms" })).toContainText("The current step");
  await expect(page.getByRole("region", { name: "3. Season" })).toContainText("Nothing is asked of your family in this step.");
  const wrap = page.getByRole("region", { name: "4. Wrap-up" });
  await expect(wrap).toContainText("Banquet RSVP");
  await expect(wrap.locator(".when")).toContainText("Due ");
  await expect(page.locator("body")).not.toContainText(/Tuba locker|Percussion truck|Cast on his arm|Wolfgang/);
  // The Season page has no tab: it is reached from the ruler and from More.
  await expect(page.locator(isPhone(page) ? "nav.tabs" : "nav.top-nav").getByRole("link", { name: /season/i })).toHaveCount(0);
  await noSidewaysScroll(page);
});

test("staff tick a student off, and the parent then sees it; unticked, the family is back where it was", async ({ page }) => {
  const row = await fittingWithYaretziUnticked(page);
  const who = page.getByRole("region", { name: "Who has done it" });
  await expect(who).toContainText("2 of 4 done, 2 still to do.");
  await expect(row.locator(".state")).toHaveText("Not done yet");
  await tick(row).click();
  await expect(row.locator(".state")).toHaveText("Done");
  await expect(row).toContainText("by E2E Admin");
  await expect(who).toContainText("3 of 4 done, 1 still to do.");

  // The parent: both students have finished Uniforms, Season asks nothing, so the family is on Wrap-up.
  await page.goto("/");
  const ruler = page.getByRole("region", { name: /^Fall 2026/ });
  await expect(ruler.locator(".season-title")).toContainText("Step 4 of 4");
  await expect(ruler.locator("ol.sets > li.done")).toHaveCount(3);
  await expect(ruler.locator("ol.sets > li").nth(3)).toHaveAttribute("aria-current", "step");
  await expect(page.getByRole("region", { name: "Your students" })).toContainText(/Your family1 thing left to do in Wrap-up(\d of \d done)?Banquet RSVPNot done yet/);
  await page.goto("/season");
  const uniforms = page.getByRole("region", { name: "2. Uniforms" });
  await expect(uniforms.locator("> .state")).toHaveText("Done");
  await expect(uniforms).toContainText(`Yaretzi Quetzalcoatl${FITTING}Done`);

  // Staff untick her: the seed is as it was, and the parent is back on Uniforms.
  await page.goto("/staff/seasons/progress");
  await page.getByRole("link", { name: FITTING }).click();
  const again = page.locator(".progress-rows tbody tr").filter({ hasText: "Yaretzi Quetzalcoatl" });
  await pick(again, "Untick");
  await expect(tick(again)).toBeVisible();
  await expect(again.locator(".state")).toHaveText("Not done yet");
  await page.goto("/");
  await expect(page.getByRole("region", { name: /^Fall 2026/ }).locator(".season-title")).toContainText("Step 2 of 4");
});

test("staff open one family's season from a requirement's list, and the visit is in the audit log", async ({ page }) => {
  const row = await fittingWithYaretziUnticked(page);
  // Only rows written from here on count. The list links to every family on it: none of those links is a visit.
  const [mark] = await sql`SELECT coalesce(max(id), 0) AS id FROM audit_log`;
  await row.getByRole("link", { name: "Everything asked of Quetzalcoatl Family" }).click();
  // Addressed by the family's app record, which the seed makes anew each time (./family-records.ts).
  await expect(page).toHaveURL(/\/staff\/seasons\/progress\/family\/[0-9a-f-]{36}\?season=/);
  expect(new URL(page.url()).pathname).toBe(await familyPages.progress("E2E-FAMILY"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quetzalcoatl Family");
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(["1. Join", "2. Uniforms", "3. Season", "4. Wrap-up"]);
  const uniforms = page.getByRole("region", { name: "2. Uniforms" });
  await expect(uniforms).toContainText("The step this family is on.");
  // A table with a heading row for each student: the fitting's state on each one's row.
  const fitting = (student: string) => uniforms.getByRole("rowgroup").filter({ has: page.getByRole("rowheader", { name: student }) })
    .getByRole("row").filter({ hasText: FITTING }).locator(".state");
  await expect(fitting("Xochitl Quetzalcoatl")).toHaveText("Done");
  await expect(fitting("Yaretzi Quetzalcoatl")).toHaveText("Not done yet");
  // One family's page: nothing asked of another family alone, and nobody else's name.
  await expect(page.getByRole("main")).not.toContainText(/Tuba locker|Percussion truck|Cast on his arm|Rivera|Wolfgang/);
  await noSidewaysScroll(page);
  // The read names the app's own family (stage 2 of the app-owned families spec), the one E2E-FAMILY's link names.
  const [family] = await sql`SELECT family_id::text AS id FROM accounting_link WHERE customer_id = 'E2E-FAMILY' AND family_id IS NOT NULL`;
  const reads = await sql`SELECT target_type, target_id, actor_label, permission FROM audit_log WHERE id > ${mark!.id} AND action = 'season.progress.family.read'`;
  expect(reads.map((r) => ({ ...r }))).toEqual([{ target_type: "family", target_id: family!.id, actor_label: "e2e-admin@example.org", permission: "Season.Progress.Read" }]); // one visit, one row
});

test("staff see the season's set-up: its steps, what each asks, and every kind offered", async ({ page }) => {
  await page.goto("/staff/seasons");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Seasons");
  const listed = page.getByRole("region", { name: "Seasons", exact: true }).locator("tbody tr");
  await expect(listed).toHaveCount(1);
  await expect(listed.getByRole("rowheader")).toHaveText("Fall 2026");
  // 13 requirements, one of them a form signed in the portal and one lent items to bring back, the three volunteer ones with a buy-out (tests/e2e/buyout-seed.ts) and two asked of groups (calendar-seed.ts).
  await expect(listed.locator(".t-value")).toHaveText(["Yes, the current season", "4", "18"]);
  await page.getByRole("link", { name: "Fall 2026" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Fall 2026");
  await expect(page.getByRole("heading", { level: 2, name: /^\d\. / })).toHaveText(["1. Join", "2. Uniforms", "3. Season", "4. Wrap-up"]);
  const uniforms = page.getByRole("region", { name: "2. Uniforms" });
  await expect(uniforms.getByRole("columnheader")).toHaveText(["Requirement", "Asked of", "Due", "Who has done it"]);
  const truck = uniforms.getByRole("row").filter({ hasText: "Percussion truck crew sign-off" });
  await expect(truck.getByRole("rowheader")).toHaveText("Percussion truck crew sign-offChecklist item · Required");
  await expect(truck.locator(".t-value")).toHaveText(["Each student A chosen list of 1", "No due date", "See who has done it: Percussion truck crew sign-off"]);
  // Only a kind that can be met today can be added (checklist items and forms); the others are listed and can't be picked.
  await uniforms.getByRole("link", { name: "Add a requirement to Uniforms" }).click();
  const kinds = page.getByRole("dialog", { name: "Add a requirement to Uniforms" }).getByLabel("Kind").locator("option");
  await expect(kinds).toHaveText(["Checklist item", "Form", "Payment", "Volunteering", "Question", "Bring back lent items"]);
  expect(await kinds.evaluateAll((all) => all.map((o) => (o as HTMLOptionElement).disabled))).toEqual([false, false, false, false, false, false]);
  await noSidewaysScroll(page);

  // The Club page's change form offers the time zone that decides which day it is for a step's dates.
  await page.goto("/staff/settings/club/edit");
  await expect(page.getByLabel(/^Time zone/)).toHaveValue("UTC");
});

test("staff delete a season nothing is recorded in, and land on Seasons, which says so", async ({ page }, info) => {
  const name = `Made by mistake ${info.project.name}`;
  await sql`DELETE FROM season WHERE name = ${name}`;
  const [made] = await sql`INSERT INTO season (name) VALUES (${name}) RETURNING id`;
  await sql`INSERT INTO season_step (season_id, name, position) VALUES (${made!.id}, 'Join', 0)`;
  try {
    await page.goto(`/staff/seasons/${made!.id}`);
    await page.getByRole("link", { name: "Change this season" }).click();
    await page.getByRole("dialog", { name: "Change this season" }).getByRole("button", { name: "Delete this season" }).click();
    const dialog = page.getByRole("dialog", { name: `Delete ${name}?` });
    await expect(dialog.getByRole("button", { name: "Keep it" })).toBeFocused();
    await dialog.getByRole("button", { name: "Delete this season" }).click();
    await expect(page).toHaveURL(/\/staff\/seasons\?deleted=1$/);
    const answer = page.getByRole("status").filter({ hasText: "The season is deleted." });
    await expect(answer).toBeFocused();
    await expect(page.getByRole("link", { name })).toHaveCount(0);
    expect(await sql`SELECT 1 FROM season WHERE id = ${made!.id}`).toHaveLength(0);
    // The current season has history: its side sheet says why it stays, and offers no button.
    await page.getByRole("link", { name: "Fall 2026" }).click();
    await page.getByRole("link", { name: "Change this season" }).click();
    await expect(page.getByRole("dialog", { name: "Change this season" })).toContainText("Fall 2026 can't be deleted because it has");
    await expect(page.getByRole("button", { name: "Delete this season" })).toHaveCount(0);
    await noSidewaysScroll(page);
  } finally {
    await sql`DELETE FROM season WHERE name = ${name}`;
  }
});
