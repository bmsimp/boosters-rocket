import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import AxeBuilder from "@axe-core/playwright";
import { clearRegistrations, mintAskLink, registrationOn, welcomes } from "./registration-seed";
import { staffSessionCookie } from "./staff-session";

/**
 * A new family registers itself, and staff answer (issue #284), in the browser: what only it can show, the link turned on
 * and off with its answer still on the page, where the focus goes, and what is typed kept through a refusal. Who may, what
 * is stored, the mail, the limits and an add are proved in tests/integration/family-registration.test.ts. The registration
 * is declined here, never added, so the seed's families stay as they are.
 */
const sql = postgres(process.env.DATABASE_URL!);
// No mail sink listens here, so an email fails and the portal notes it: the seed's mail status is put back.
let mailStatus: postgres.JSONValue;
test.beforeAll(async () => { mailStatus = (await sql`SELECT value FROM setting WHERE key = 'mail.status'`)[0]!.value; });
test.afterEach(async () => {
  await clearRegistrations(sql);
  await sql`UPDATE setting SET value = ${sql.json(mailStatus)} WHERE key = 'mail.status'`;
});
test.afterAll(async () => { await sql.end(); });

const sound = async (page: Page) => {
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(["color-contrast"]).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), "scrolls sideways").toBe(false);
};

test("an Admin turns registration on, prints its code and turns it off", async ({ page, context }) => {
  await context.addCookies([staffSessionCookie()]);
  await page.goto("/staff/settings/new-families");
  await expect(page.getByText("Welcome emails are off")).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn on registration" })).toHaveCount(0);

  await welcomes(sql, true);
  await page.reload();
  await page.getByRole("button", { name: "Turn on registration" }).click();
  await expect(page.getByText("Registration is on.")).toBeVisible();
  const link = page.getByRole("textbox", { name: "The link" });
  await expect(link).toHaveValue(/\/sign-in\/register\/[\w-]{43}$/);
  const first = await link.inputValue();
  await sound(page);

  await page.getByRole("link", { name: "Print a QR code" }).click();
  await expect(page.getByRole("img", { name: "Registration code for new families" })).toBeVisible();
  await expect(page.getByText(first)).toBeVisible();
  await sound(page);
  await page.goBack();

  await page.getByRole("button", { name: "Make a new link" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Make a new link" }).click();
  await expect(page.getByText("This is the new link. The old one has stopped.")).toBeVisible();
  await expect(link).not.toHaveValue(first);

  await page.getByRole("button", { name: "Turn off registration" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Turn off registration" }).click();
  await expect(page.getByText("Registration is off.")).toBeVisible();
  await expect(link).toHaveCount(0);
});

test("a family registers from the club's link, and staff decline it", async ({ page, context, browser }) => {
  const club = await registrationOn(sql);
  await page.goto(`/sign-in/register/${club}`);
  await page.getByLabel("Your email").fill("newcomer@e2e-registered.example");
  await page.getByRole("button", { name: "Email me a link" }).click();
  const answered = page.getByRole("heading", { level: 1, name: "Check your email" });
  await expect(answered).toBeFocused();
  await page.getByRole("button", { name: "Use a different email" }).click();
  await expect(page.getByLabel("Your email")).toBeVisible();
  // The email goes out after the answer: wait for its failure to be noted, so it is put back with the rest.
  await expect.poll(async () => JSON.stringify((await sql`SELECT value FROM setting WHERE key = 'mail.status'`)[0]!.value)).not.toBe(JSON.stringify(mailStatus));

  await page.goto(`/sign-in/register/continue/${await mintAskLink(sql)}`);
  await expect(page.getByText("newcomer@e2e-registered.example")).toBeVisible();
  await sound(page);
  await page.getByLabel("Your name").fill("Newcomer Quimby");
  await page.getByLabel("Family name").fill("Quimby Family");
  await page.getByLabel("Student 1").fill("Marigold Quimby");
  await page.getByRole("button", { name: "Add another student" }).click();
  await expect(page.getByLabel("Student 2")).toBeFocused();
  await page.getByLabel("Student 2").fill("Basil Quimby");
  await page.getByLabel("Their email").fill("newcomer@e2e-registered.example");
  await page.getByLabel("Their name").fill("Other Quimby");
  await page.getByRole("button", { name: "Send to the club" }).click();
  await expect(page.getByText("The other guardian needs an email address of their own.")).toBeVisible();
  await expect(page.getByLabel("Student 2")).toHaveValue("Basil Quimby"); // a refusal keeps what was typed
  await page.getByLabel("Their email").fill("other@e2e-registered.example");
  await page.getByRole("button", { name: "Send to the club" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sent" })).toBeFocused();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "This link can't be used" })).toBeVisible();

  await context.addCookies([staffSessionCookie()]);
  await page.goto("/staff/roster/requests");
  await sound(page);
  await page.getByRole("link", { name: /^Look at this request\s*: New family, Quimby Family/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Add Quimby Family?");
  await expect(page.getByLabel("Family name")).toHaveValue("Quimby Family");
  await expect(page.getByText("Email not confirmed")).toBeVisible();
  await page.getByRole("button", { name: "Decline this request" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Decline this request" }).click();
  await expect(page.getByText(/Declined\. .+email/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Answered" })).toBeVisible();

  // Someone with no session who opens a link that has stopped.
  await clearRegistrations(sql);
  const visitor = await browser.newContext();
  const theirs = await visitor.newPage();
  await theirs.goto(`/sign-in/register/${club}`);
  await expect(theirs.getByRole("heading", { level: 1, name: "This link isn't working now" })).toBeVisible();
  await visitor.close();
});
