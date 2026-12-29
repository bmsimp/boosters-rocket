import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import AxeBuilder from "@axe-core/playwright";
import { E2E_FUNDRAISING } from "./fundraising-seed";
import { parentSessionCookie } from "./parent-session";
import { pick } from "./row-menu";
import { staffSessionCookie } from "./staff-session";

/**
 * Fundraising credit (issues #425 and #445, By family) as a treasurer uses it, at each project's width: a fundraiser added, its shares given,
 * the credit used on a payment and put back, and what a family then reads. QuickBooks is off while it runs, so payments
 * are tracked by hand, and the band fee asks $150.00. The rules are tests/integration/fundraising*.test.ts's; this is
 * what only a browser can show: the ticks that change what comes off, and each answer taking the focus. It takes the
 * design review's pictures, light and dark, and on the desktop at 2560 too, and puts back everything it changed.
 */
const sql = postgres(process.env.DATABASE_URL!);
const NAME = "Pancake breakfast";
let feeId: string;
test.beforeAll(async () => { feeId = (await sql`SELECT id FROM requirement WHERE title = 'Band fee'`)[0]!.id as string; });
test.afterAll(async () => { await sql.end(); });
test.beforeEach(async ({ context }) => {
  await context.addCookies([staffSessionCookie()]);
  await sql`UPDATE setting SET value = ${sql.json(["documenso"])} WHERE key = 'plugins.on'`;
  await sql`UPDATE requirement SET owed_cents = 15000 WHERE id = ${feeId}`;
});
test.afterEach(async () => {
  await sql`DELETE FROM fundraising_use WHERE id <> ${E2E_FUNDRAISING.otherUse}`;
  await sql`DELETE FROM fundraising_credit WHERE fundraiser_id IN (SELECT id FROM fundraiser WHERE name = ${NAME})`;
  await sql`DELETE FROM fundraiser WHERE name = ${NAME}`;
  await sql`UPDATE setting SET value = ${sql.json({ way: "equal" })} WHERE key = 'fundraising.credit'`;
  await sql`UPDATE requirement SET owed_cents = NULL WHERE id = ${feeId}`;
  await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
});

const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
async function pictures(page: Page, name: string, project: string, fullPage = true) {
  const at = page.viewportSize()!;
  for (const wide of project === "phone" ? [false] : [false, true]) {
    if (wide) await page.setViewportSize({ width: 2560, height: 1300 });
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot({ path: `test-results/screenshots/fundraising-${name}-${scheme}-${wide ? "2560" : project}.png`, fullPage });
    }
  }
  await page.setViewportSize(at);
  await page.emulateMedia({ colorScheme: "light" });
}
const plain = async (page: Page) => expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(["color-contrast"]).analyze()).violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

test("a fundraiser is added, its shares given, and the credit used on a payment and put back", async ({ page, context }, info) => {
  test.setTimeout(240_000);
  const project = info.project.name, dialog = page.getByRole("dialog"), title = page.getByRole("heading", { level: 1 });
  await page.goto("/staff/fundraising");
  await pictures(page, "list", project);
  await plain(page);
  await page.getByRole("link", { name: "Add a fundraiser" }).or(page.getByRole("button", { name: "Add a fundraiser" })).first().click();
  await expect(dialog.getByLabel("Name")).toBeVisible();
  await dialog.getByLabel("Name").fill(NAME);
  await dialog.getByLabel("Total raised").fill("1,000");
  await pictures(page, "add", project, false);
  await dialog.getByRole("button", { name: "Add this fundraiser" }).click();
  await expect(title).toHaveText(NAME);
  await pictures(page, "one-new", project);

  await page.getByRole("link", { name: "Give shares" }).click();
  await expect(title).toHaveText(`Give shares of ${NAME}`);
  await pictures(page, "give", project);
  await plain(page);
  await page.getByLabel("Who gets a share?").selectOption({ label: "Every family" });
  // More than an even split is said at the field; a lower share is taken.
  const share = page.getByLabel("Share for each family");
  await share.fill("1000");
  await page.getByRole("button", { name: /^Give \d+ shares$/ }).click();
  await expect(page.getByText(/^An even split is /)).toBeVisible();
  await pictures(page, "give-too-much", project);
  await share.fill("60");
  await page.getByRole("button", { name: /^Give \d+ shares$/ }).click();
  await expect(dialog.getByRole("heading", { name: `Give shares of ${NAME}?` })).toBeVisible();
  await pictures(page, "give-ask", project, false);
  await dialog.getByRole("button", { name: /^Give \d+ shares$/ }).click();
  await expect(title).toHaveText(NAME);
  await expect(page.getByText(/\d+ shares given, \$[\d,.]+ in all\.$/)).toBeVisible();
  await pictures(page, "one-given", project);
  await plain(page);
  await page.getByRole("button", { name: /^Take back this credit/ }).first().click();
  await expect(dialog.getByRole("heading", { name: /^Take back / })).toBeVisible();
  await pictures(page, "take-back-ask", project, false);
  await dialog.getByRole("button", { name: "Leave it" }).click();

  // The Quetzalcoatl family has $160.00 now, and the fee is $150.00: unticked, nothing comes off for it.
  await page.goto(`/staff/fundraising/use?payment=${feeId}`);
  const box = page.getByRole("checkbox", { name: /^Select .*Quetzalcoatl/ });
  await expect(box).toBeChecked();
  await pictures(page, "use", project);
  await plain(page);
  await box.uncheck();
  // On a phone the bar's one button opens its actions.
  const bar = async (count: number) => { if (project === "phone") await page.getByRole("button", { name: `${count} selected · Actions` }).click(); };
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(box).not.toBeChecked();
  await expect(page.getByText("Tick who to use credit for.")).toBeVisible();
  await box.check();
  await pictures(page, "use-one", project);
  await bar(1);
  await page.getByRole("button", { name: "Use $150.00 of credit" }).click();
  await expect(dialog.getByText("$150.00 of credit will come off Band fee for 1 family.")).toBeVisible();
  await pictures(page, "use-ask", project, false);
  await dialog.getByRole("button", { name: "Use this credit" }).click();
  await expect(page.getByText("$150.00 of credit used.")).toBeVisible();
  await expect(box).toHaveCount(0);
  await pictures(page, "used", project);
  // The next tick only ticks: a phone's sheet of actions stays shut until it is asked for.
  await page.getByRole("checkbox", { name: /^Select .*Rivera/ }).check();
  await expect(page.getByText("1 family selected").first()).toBeAttached();
  await expect(dialog).toHaveCount(0);

  // The payment's page has the use, with the way to put it back.
  await page.goto(`/staff/seasons/progress/${feeId}`);
  await expect(page.getByText("Paid with fundraising credit").first()).toBeVisible();
  await pictures(page, "progress", project);
  await plain(page);

  const parent = await context.newPage();
  await context.addCookies([parentSessionCookie()]);
  await parent.goto("/season");
  await expect(parent.getByText("Your family has $10.00 of fundraising credit. The club puts it toward your dues.")).toBeVisible();
  await expect(parent.getByText("Paid with fundraising credit").first()).toBeVisible();
  await pictures(parent, "parent-paid", project);
  // $40.00 off instead: what is left, and the credit beside it, on Season and on Home.
  await sql`UPDATE fundraising_use SET cents = 4000 WHERE id <> ${E2E_FUNDRAISING.otherUse}`;
  await parent.goto("/season");
  await expect(parent.getByText("$110.00 left of $150.00").first()).toBeVisible();
  await expect(parent.getByText("Fundraising credit: $40.00 off.").first()).toBeVisible();
  await pictures(parent, "parent-part", project);
  await parent.goto("/");
  await pictures(parent, "parent-home", project);
  await parent.close();
  await sql`UPDATE fundraising_use SET cents = 15000 WHERE id <> ${E2E_FUNDRAISING.otherUse}`;

  await page.goto(`/staff/seasons/progress/${feeId}`);
  await pick(page.getByRole("row").filter({ hasText: "Paid with fundraising credit" }).filter({ hasText: "Quetzalcoatl" }), "Put back $150.00 of credit");
  await pictures(page, "put-back-ask", project, false);
  await dialog.getByRole("button", { name: "Put it back" }).click();
  await expect(page.getByText("$150.00 is back in the family's balance.")).toBeVisible();
  await expect(page.getByText("Paid with fundraising credit")).toHaveCount(0);
});

test("By family is turned on past its tax warning, credits are typed and given, and one is used on a payment", async ({ page, context }, info) => {
  test.setTimeout(240_000);
  const project = info.project.name, dialog = page.getByRole("dialog"), title = page.getByRole("heading", { level: 1 });
  await page.goto("/staff/settings/fundraising");
  const tick = page.getByRole("checkbox", { name: "We've asked, or our club isn't a 501(c)(3)" }), save = page.getByRole("button", { name: "Save fundraising credit" });
  await expect(page.getByText("Tax risk")).toHaveCount(0);
  await page.getByRole("radio", { name: /^By family/ }).check();
  await expect(page.getByRole("heading", { name: /Tax risk$/ })).toBeVisible();
  await expect(tick).not.toBeChecked();
  await pictures(page, "family-setting", project);
  await plain(page);
  await save.click();
  await expect(page.getByText("Tick that you've asked, or that your club isn't a 501(c)(3), before you save.")).toBeVisible();
  await pictures(page, "family-setting-refused", project);
  // The answer goes once what it is about changes, and another choice empties the tick, so it is asked again.
  await tick.check();
  await expect(page.getByText("before you save.")).toHaveCount(0);
  await page.getByRole("radio", { name: /^Equal shares/ }).check();
  await expect(tick).toHaveCount(0);
  await page.getByRole("radio", { name: /^By family/ }).check();
  await expect(tick).not.toBeChecked();
  await tick.check();
  await save.click();
  await expect(page.getByText("Saved. Fundraising is in the menu, under Money.")).toBeVisible();
  await expect(tick).toHaveCount(0);
  await pictures(page, "family-setting-on", project);

  await page.goto("/staff/fundraising?add=fundraiser");
  await dialog.getByLabel("Name").fill(NAME);
  await dialog.getByLabel("Total raised").fill("1,000");
  await dialog.getByRole("button", { name: "Add this fundraiser" }).click();
  await expect(title).toHaveText(NAME);
  await page.getByRole("link", { name: "Give credits" }).click();
  await expect(title).toHaveText(`Give credits from ${NAME}`);
  await pictures(page, "family-give", project);
  await plain(page);
  const mine = page.getByRole("textbox", { name: /^Credit, .*Quetzalcoatl/ }), other = page.getByRole("textbox", { name: /^Credit, .*Rivera/ }), foot = page.locator(".credits-foot");
  await page.getByRole("button", { name: "Give credits" }).click();
  await expect(foot.getByText("Enter a credit for at least one family.")).toBeVisible();
  // A wrong amount is said at its own box, which takes the focus.
  await mine.fill("sixty");
  await other.fill("25.50");
  await page.getByRole("button", { name: "Give 1 credit" }).click();
  await expect(mine).toBeFocused();
  await expect(mine).toHaveAttribute("aria-invalid", "true");
  await expect(other).not.toHaveAttribute("aria-invalid", "true");
  await pictures(page, "family-give-wrong", project);
  await mine.fill("60");
  await expect(foot.getByText("These credits come to $85.50. $914.50 stays with the club.")).toBeVisible();
  await other.fill("940.01");
  await expect(foot.getByText("These credits come to $1,000.01. $0.01 more than is left.")).toBeVisible();
  await other.fill("25.50");
  await pictures(page, "family-give-typed", project, false);
  // On a phone the box is under its label, as wide as the row.
  if (project === "phone") expect((await mine.boundingBox())!.width).toBeGreaterThan(280);
  // The total changes under the page: the press is refused, and what was typed stays.
  await sql`UPDATE fundraiser SET raised_cents = 90000 WHERE name = ${NAME}`;
  await page.getByRole("button", { name: "Give 2 credits" }).click();
  await expect(dialog.getByText("2 families get $85.50 of credit in all.")).toBeVisible();
  await pictures(page, "family-give-ask", project, false);
  await dialog.getByRole("button", { name: "Give 2 credits" }).click();
  await expect(dialog.getByText("Something changed since you opened this page")).toBeVisible();
  await pictures(page, "family-give-refused", project, false);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(mine).toHaveValue("60");
  await expect(foot.getByText("$814.50 stays with the club.")).toBeVisible();
  // Another Admin chooses equal shares meanwhile: refused, and the form stays with what was typed.
  await sql`UPDATE setting SET value = ${sql.json({ way: "equal" })} WHERE key = 'fundraising.credit'`;
  await page.getByRole("button", { name: "Give 2 credits" }).click();
  await dialog.getByRole("button", { name: "Give 2 credits" }).click();
  await expect(dialog.getByText("How the club gives credit was changed, so nothing was given. Reload the page.")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(mine).toHaveValue("60");
  await sql`UPDATE setting SET value = ${sql.json({ way: "family" })} WHERE key = 'fundraising.credit'`;
  await page.getByRole("button", { name: "Give 2 credits" }).click();
  await dialog.getByRole("button", { name: "Give 2 credits" }).click();
  await expect(title).toHaveText(NAME);
  await expect(page.getByText("Credits given: $85.50 to 2 families so far.")).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/\bshare/i);
  await pictures(page, "family-given", project);
  await plain(page);

  // $100.00 from before and these $60.00: the $150.00 fee is covered, and $10.00 is left.
  await page.goto(`/staff/fundraising/use?payment=${feeId}`);
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await page.getByRole("checkbox", { name: /^Select .*Quetzalcoatl/ }).check();
  if (project === "phone") await page.getByRole("button", { name: "1 selected · Actions" }).click();
  await page.getByRole("button", { name: "Use $150.00 of credit" }).click();
  await dialog.getByRole("button", { name: "Use this credit" }).click();
  await expect(page.getByText("$150.00 of credit used.")).toBeVisible();
  const parent = await context.newPage();
  await context.addCookies([parentSessionCookie()]);
  await parent.goto("/season");
  await expect(parent.getByText("Your family has $10.00 of fundraising credit. The club puts it toward your dues.")).toBeVisible();
  await expect(parent.getByText("Paid with fundraising credit").first()).toBeVisible();
  await expect(parent.getByText(NAME)).toHaveCount(0);
  await parent.close();
});

test("the setting, the pages with nothing new to give, and the Money hub", async ({ page }, info) => {
  test.setTimeout(120_000);
  const project = info.project.name;
  await page.goto("/staff/settings/fundraising");
  await expect(page.getByRole("radio", { name: /^Equal shares/ })).toBeChecked();
  await pictures(page, "setting", project);
  await plain(page);
  await page.getByRole("radio", { name: /^Off/ }).check();
  await page.getByRole("button", { name: "Save fundraising credit" }).click();
  await expect(page.getByText("Saved. Nothing new can be given.")).toBeVisible();
  // Balances still show, and can be used; nothing new can be given.
  await page.goto("/staff/fundraising");
  await expect(page.getByRole("link", { name: "Use credit on a payment" })).toBeVisible();
  await expect(page.getByText("Add a fundraiser")).toHaveCount(0);
  await pictures(page, "list-off", project);
  await page.goto("/staff/settings/fundraising");
  await page.getByRole("radio", { name: /^Equal shares/ }).check();
  await page.getByRole("button", { name: "Save fundraising credit" }).click();
  await expect(page.getByText("Saved. Fundraising is in the menu, under Money.")).toBeVisible();
  await page.goto("/staff/money");
  await expect(page.locator("main").getByRole("link", { name: /^Fundraising/ })).toBeVisible();
  await pictures(page, "money-hub", project);
  // With the books on, credit can't be given or used, and the page says so.
  await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
  await page.goto("/staff/fundraising");
  await pictures(page, "list-books", project);
  await page.goto("/staff/settings/fundraising");
  await pictures(page, "setting-books", project);
});
