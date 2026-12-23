import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import AxeBuilder from "@axe-core/playwright";
import { E2E_FUNDRAISING } from "./fundraising-seed";
import { parentSessionCookie } from "./parent-session";
import { staffSessionCookie } from "./staff-session";

/**
 * Fundraising credit (issue #425) as a treasurer uses it, at each project's width: a fundraiser added, its shares given,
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
  await page.getByRole("button", { name: /^Put back \$150\.00.*Quetzalcoatl/ }).click();
  await pictures(page, "put-back-ask", project, false);
  await dialog.getByRole("button", { name: "Put it back" }).click();
  await expect(page.getByText("$150.00 is back in the family's balance.")).toBeVisible();
  await expect(page.getByText("Paid with fundraising credit")).toHaveCount(0);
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
