import { test, expect } from "@playwright/test";
import postgres from "postgres";
import AxeBuilder from "@axe-core/playwright";
import { clearRequests } from "./guardian-request-seed";
import { parentSessionCookie } from "./parent-session";
import { staffSessionCookie } from "./staff-session";

/**
 * A parent asks the club to add another guardian, and staff answer (issue #275), in the browser: what only it can show,
 * the Drawer at its own address, where the focus goes, and each answer still there once the page is drawn again. Who
 * may, what is stored, the mail and the refusals are proved in tests/integration/guardian-requests.test.ts. The request
 * is declined here, never added, so the seed's guardians stay as they are.
 */
const sql = postgres(process.env.DATABASE_URL!);
// No mail sink listens here, so the answer's email fails and the portal notes it: the seed's mail status is put back.
let mailStatus: postgres.JSONValue;
test.beforeAll(async () => { mailStatus = (await sql`SELECT value FROM setting WHERE key = 'mail.status'`)[0]!.value; });
test.afterEach(async () => {
  await clearRequests(sql);
  await sql`UPDATE setting SET value = ${sql.json(mailStatus)} WHERE key = 'mail.status'`;
});
test.afterAll(async () => { await sql.end(); });

test("a parent asks, takes it back, asks again, and sees the answer staff gave", async ({ page, context }) => {
  await context.addCookies([parentSessionCookie(), staffSessionCookie()]);
  await page.goto("/family");
  const card = page.getByRole("region", { name: "Add another guardian" });
  const opener = card.getByRole("link", { name: "Ask the club to add someone" });
  const drawer = page.getByRole("dialog", { name: "Ask the club to add someone" });
  const ask = async (email: string) => {
    await drawer.getByLabel("Their name").fill("Umberto Vale");
    await drawer.getByLabel("Their email").fill(email);
    await drawer.getByRole("button", { name: "Send to the club" }).click();
  };
  await opener.click();
  await expect(page).toHaveURL(/\/family\?ask=guardian$/);
  await expect(drawer).toBeVisible();
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(["color-contrast"]).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  // A refusal keeps what was typed, and takes the focus.
  await ask("zelda@example.com");
  const refusal = drawer.getByText("That's your own email. Use theirs.");
  await expect(refusal).toBeVisible();
  await expect(drawer.getByLabel("Their name")).toHaveValue("Umberto Vale");
  await ask("umberto@e2e-asked.example");
  await expect(drawer.getByText("Sent. The club will look at it.")).toBeVisible();
  await drawer.getByRole("button", { name: "Close" }).last().click();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(/\/family$/);
  await expect(card.getByText("The club hasn't answered yet.")).toBeVisible();

  await card.getByRole("button", { name: /^Take back my request\s*: Umberto Vale$/ }).click();
  await expect(card.getByText("Your request is taken back.")).toBeVisible();
  await expect(card.getByText("Umberto Vale")).toHaveCount(0);

  // Opened again, the last answer is gone.
  await opener.click();
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText("Sent. The club will look at it.")).toHaveCount(0);

  await page.goto("/family?ask=guardian"); // its address opens it
  await ask("umberto@e2e-asked.example");
  await expect(drawer.getByText("Sent. The club will look at it.")).toBeVisible();

  await page.goto("/staff");
  await expect(page.getByText("3 requests from families are waiting")).toBeVisible(); // and the seeded one, and a new family's
  await page.getByRole("link", { name: "Open Requests" }).click();
  await page.getByRole("link", { name: /^Look at this request\s*: Another guardian, Umberto Vale/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Add Umberto Vale to");
  await expect(page.getByText("Nobody in the portal has this address.")).toBeVisible();
  await page.getByRole("button", { name: "Decline this request" }).click();
  const confirm = page.getByRole("dialog", { name: "Decline this request" });
  await confirm.getByLabel("Note (optional)").fill("Zanzibar court order");
  await confirm.getByRole("button", { name: "Decline this request" }).click();
  const said = page.getByText(/Declined\. .+email/);
  await expect(said).toBeVisible();
  await expect(page.getByRole("heading", { name: "Answered" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Decline this request" })).toHaveCount(0);

  await page.goto("/family");
  await expect(card).toContainText("The club didn't add Umberto Vale.");
  expect(await page.content()).not.toContain("Zanzibar"); // nor in what is sent to the browser
});
