import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import { generateCertificate } from "../../src/lib/auth/certificate-crypto";
import { createSecretBox } from "../../src/lib/crypto/secret-box";
import { staffSessionCookie } from "./staff-session";

/**
 * The club's Google and Microsoft apps for parents (issue #311), in the browser: the rows on Integrations, each app's
 * page and steps before and after it is saved, and what a refused value says. Pictures of each are saved under
 * test-results/screenshots/, at each project's width, light and dark. The saved rows are put in and taken away after,
 * and no check is ever sent: the one press is refused by the portal itself, for its client ID.
 */
const sql = postgres(process.env.DATABASE_URL!);
const CLIENT = "482913570264-abc123.apps.googleusercontent.com";
const TENANT = "7c9e6679-7425-40de-944b-e07fc1f90ae7", APP = "0f8fad5b-d9cb-469f-a165-70867728950e";
const clear = async () => {
  await sql`DELETE FROM auth_provider WHERE key IN ('parent-google', 'parent-microsoft')`;
  await sql`DELETE FROM provider_certificate WHERE provider_key = 'parent-microsoft'`;
  await sql`DELETE FROM setting WHERE key = 'parents.outside_accounts'`;
};
test.beforeEach(async ({ context }) => { await context.addCookies([staffSessionCookie()]); await clear(); });
test.afterAll(async () => { await clear(); await sql.end(); });

const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations()
  .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
  .map((a) => a.finished.catch(() => undefined))));

async function look(page: Page, name: string, project: string) {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/parents-${name}-${scheme}-${project}.png`, fullPage: true });
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} scrolls sideways`).toBe(true);
}

test("not set up: from Integrations to each app's page and its steps", async ({ page }, info) => {
  await page.goto("/staff/settings/integrations");
  const kind = page.getByRole("region", { name: "Parent sign-in", exact: true });
  await expect(kind.getByRole("link", { name: /^Microsoft for parents/ })).toContainText("Not set up");
  await look(page, "integrations", info.project.name);
  await kind.getByRole("link", { name: /^Google for parents/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Google for parents");
  await expect(page.getByText("a home page and a privacy policy.")).toBeVisible();
  await look(page, "google-not-set-up", info.project.name);
  await page.getByRole("link", { name: "Configure" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Set up Google for parents");
  await expect(page.getByLabel("Redirect URI")).toHaveValue(/\/api\/auth\/parent\/portal-account\/google$/);
  await look(page, "google-steps", info.project.name);
  await page.getByLabel("Client ID").fill("not-a-client-id");
  await page.getByLabel("Client secret").fill("made-up");
  await page.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByText("Google client ID ends in .apps.googleusercontent.com.")).toBeVisible();
  await expect(page.getByLabel("Client ID")).toHaveValue("not-a-client-id");
  await look(page, "google-refused", info.project.name);
  await page.goto("/staff/settings/parent-microsoft");
  await expect(page.getByText("Before you start")).toBeVisible();
  await look(page, "microsoft-not-set-up", info.project.name);
  await page.goto("/staff/settings/parent-microsoft/setup");
  await expect(page.getByRole("link", { name: "Download certificate (.cer)" })).toBeVisible();
  await look(page, "microsoft-steps", info.project.name);
});

test("saved: Off, with a certificate running out, and removed", async ({ page }, info) => {
  const box = createSecretBox({ current: process.env.SETTINGS_ENCRYPTION_KEY! });
  const secret = box.seal("e2e-secret-do-not-show", "parent-google");
  await sql`INSERT INTO auth_provider (key, config, secret_ciphertext, secret_key_id) VALUES ('parent-google', ${sql.json({ clientId: CLIENT })}, ${secret.ciphertext}, ${secret.keyId})`;
  const g = await generateCertificate("e2e parents"), id = crypto.randomUUID();
  const key = box.seal(g.privateKeyPem, `certificate:${id}`);
  await sql`INSERT INTO provider_certificate (id, provider_key, status, certificate_pem, thumbprint_s256, thumbprint_sha1, not_after, private_key_ciphertext, private_key_key_id, activated_at)
    VALUES (${id}, 'parent-microsoft', 'active', ${g.certificatePem}, ${g.thumbprintS256}, ${g.thumbprintSha1}, now() + interval '20 days', ${key.ciphertext}, ${key.keyId}, now())`;
  await sql`INSERT INTO auth_provider (key, config) VALUES ('parent-microsoft', ${sql.json({ tenantId: TENANT, clientId: APP })})`;

  await page.goto("/staff/settings/parent-google");
  await expect(page.getByText("Parents don't see a Google button on the sign-in page.")).toBeVisible();
  await look(page, "google-saved", info.project.name);
  if (info.project.name === "desktop") {
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 2560, height: 1440 });
    await look(page, "google-saved-2560", info.project.name);
    await page.setViewportSize(size);
  }
  // Turned on, it can't be removed; turned off again, its confirm says what that means (issue #423).
  await page.getByRole("button", { name: "Turn on Google for parents" }).click();
  await expect(page.getByText("Google for parents is on.")).toBeVisible();
  await expect(page.getByText("Parents see a Google button on the sign-in page.")).toBeVisible();
  await look(page, "google-on", info.project.name);
  await page.goto("/staff/settings/parent-google/setup");
  await expect(page.getByText("To remove it, turn off Google for parents first.")).toBeVisible();
  await look(page, "google-steps-on", info.project.name);
  await page.goto("/staff/settings/integrations");
  await expect(page.getByRole("region", { name: "Parent sign-in", exact: true }).getByRole("link", { name: /^Google for parents/ })).toContainText("On");
  await look(page, "integrations-on", info.project.name);
  await page.goto("/staff/settings/parent-google");
  await page.getByRole("button", { name: "Turn off Google for parents" }).click();
  const off = page.getByRole("dialog");
  await expect(off).toContainText("Parents who use it will sign in another way.");
  await look(page, "google-turn-off", info.project.name);
  await off.getByRole("button", { name: "Turn off Google for parents" }).click();
  await expect(page.getByText("Google for parents is off.")).toBeVisible();
  await page.goto("/staff/settings/parent-microsoft");
  await expect(page.getByText(/Configure to replace it/)).toBeVisible();
  await look(page, "microsoft-expiring", info.project.name);
  await page.goto("/staff");
  await expect(page.getByRole("link", { name: "Replace the Microsoft certificate" })).toBeVisible();
  await look(page, "staff-home-warning", info.project.name);
  await page.getByRole("link", { name: "Replace the Microsoft certificate" }).click();
  await expect(page.getByRole("button", { name: "Replace certificate" })).toBeVisible();
  await look(page, "microsoft-steps-saved", info.project.name);
  await page.getByRole("button", { name: "Replace certificate" }).click();
  await expect(page.getByText(/Replacement ready to add to the app/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Check and switch" })).toBeVisible();
  await look(page, "microsoft-replacing", info.project.name);

  const res = await page.goto("/staff/settings/parent-google/setup");
  expect(await res!.text()).not.toContain("e2e-secret-do-not-show");
  await page.getByRole("button", { name: "Remove the Google app" }).click();
  const ask = page.getByRole("dialog");
  await expect(ask).toContainText("Someone will have to set it up again before parents can use Google.");
  await look(page, "google-remove", info.project.name);
  await ask.getByRole("button", { name: "Remove the Google app" }).click();
  await expect(page.getByText("The Google app is removed.")).toBeVisible();
  expect(await sql`SELECT key FROM auth_provider WHERE key = 'parent-google'`).toHaveLength(0);
});
