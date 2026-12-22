import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import postgres from "postgres";
import { layoutProblems, MIN_TARGET } from "./a11y-checks";
import { NEWCOMER, newcomerWithLink, portalSigninOn, removeStaffSignin } from "./staff-signin-seed";
import { STAFF_SIGNIN_COPY as COPY } from "../../src/lib/staff/signin/copy";

/**
 * Staff portal sign-in in the browser (slice 1, issue #312): someone added to the staff opens their set-up link, adds a
 * passkey, signs in with it and reaches the staff pages; the link then doesn't work again. The passkey library's own
 * ceremonies run in the page, and their one verify request each reaches the portal's action or check, never the
 * library's paths. The authenticator is Playwright's (`context.credentials`), as in passkeys.spec.ts, which says what it
 * can't prove: a real phone, Windows Hello, a password manager, Safari and Firefox are the owner's to try.
 */
const sql = postgres(process.env.DATABASE_URL!);
test.beforeEach(async () => { await removeStaffSignin(sql); await portalSigninOn(sql); });
test.afterEach(async () => { await removeStaffSignin(sql); });
test.afterAll(async () => { await sql.end(); });

async function looksRight(page: Page) {
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(layoutProblems, MIN_TARGET)).toEqual([]);
}

test("a set-up link adds a passkey, and the passkey signs in to the staff pages", async ({ page, context }) => {
  const token = await newcomerWithLink(sql);
  await context.credentials.install();
  const paths: string[] = [];
  page.on("request", (r) => paths.push(new URL(r.url()).pathname));

  const opened = await page.goto(`/staff/sign-in/set-up/${token}`);
  expect(opened!.headers()["referrer-policy"]).toBe("no-referrer");
  expect(opened!.headers()["cache-control"]).toContain("no-store");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(COPY.setUpTitle);
  expect(await page.content()).not.toMatch(/Noor|e2e-newcomer/);
  await looksRight(page);
  await page.getByRole("button", { name: COPY.addPasskey }).click();
  const done = page.locator("main").getByText(COPY.done);
  await expect(done).toBeVisible();
  await expect(page.locator("main [tabindex='-1']")).toBeFocused();
  await looksRight(page);

  await page.getByRole("link", { name: COPY.toSignIn }).click();
  await expect(page).toHaveURL(/\/staff\/sign-in$/);
  await expect(page.getByRole("button", { name: COPY.passkeyButton })).toBeVisible();
  await looksRight(page);
  await page.getByRole("button", { name: COPY.passkeyButton }).click();
  await expect(page).toHaveURL(/\/staff$/);
  expect(paths).toContain("/api/auth/staff/portal-passkey/check");
  expect(paths.filter((p) => p.includes("/passkey/verify-"))).toEqual([]);
  const [row] = await sql`SELECT s.status, count(x.id)::int AS sessions FROM staff_user s LEFT JOIN staff_auth_session x ON x.user_id = s.auth_user_id WHERE s.email = ${NEWCOMER} GROUP BY s.status`;
  expect(row).toMatchObject({ status: "active", sessions: 1 });

  await page.goto(`/staff/sign-in/set-up/${token}`);
  await expect(page.locator("main")).toContainText(COPY.linkNoGood);
  await expect(page.getByRole("button", { name: COPY.addPasskey })).toHaveCount(0);
  await looksRight(page);
});

test("a passkey the portal doesn't know is refused in place, and the page can be tried again", async ({ page, context, baseURL }) => {
  await context.credentials.install();
  await context.credentials.create(new URL(baseURL!).hostname);
  await page.goto("/staff/sign-in");
  await page.getByRole("button", { name: COPY.passkeyButton }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(COPY.passkeyRejected);
  await expect(page.getByRole("button", { name: COPY.passkeyButton })).toBeEnabled();
  await expect(page).toHaveURL(/\/staff\/sign-in$/);
  await looksRight(page);
});

test("with portal sign-in off, as every club starts, the sign-in page has no passkey button and a link doesn't work", async ({ page }) => {
  const token = await newcomerWithLink(sql);
  await sql`DELETE FROM setting WHERE key = 'staff.portal_signin'`;
  await page.goto("/staff/sign-in");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Staff sign in");
  await expect(page.getByRole("button", { name: COPY.passkeyButton })).toHaveCount(0);
  await page.goto(`/staff/sign-in/set-up/${token}`);
  await expect(page.locator("main")).toContainText(COPY.linkNoGood);
});
