import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import { ACCOUNT_CANCELLED, ACCOUNT_REFUSED, ACCOUNT_STEP_ENDED, APP_ASKED, PASSKEY_ASKED, SIGNIN_LEDE, SIGNIN_LEDE_ACCOUNTS } from "../../src/lib/parents/signin-copy";
import { connectZelda, googleOnForParents, microsoftOnToo } from "./accounts-seed";
import { ONLY_THIS_PORTAL } from "./only-this-portal";
import { parentSessionCookie } from "./parent-session";

/**
 * Signing in with a connected account on /sign-in, in the browser (issue #423): the buttons, the press that leaves for
 * Google with the round trip's cookie, a Cancel and a refusal back from another site, and the second step an account
 * leads to, with a reload. Google is played by the page itself: no request reaches it. The return with a code needs
 * Google's answer to the server, so it is tests/integration/account-signin.test.ts's, against a stand-in. Pictures go
 * under test-results/screenshots/, at each project's width, light and dark. Everything is put back.
 */
const sql = postgres(process.env.DATABASE_URL!);
let restore: () => Promise<void> = async () => undefined;
test.use(ONLY_THIS_PORTAL);
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  const google = await googleOnForParents(sql), microsoft = await microsoftOnToo(sql);
  restore = async () => { await microsoft.restore(); await google.restore(); };
});
test.afterAll(async () => { await restore(); await sql.end(); });

async function look(page: Page, name: string, project: string) {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate(() => document.fonts.ready.then(() => Promise.all(document.getAnimations()
      .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined)))));
    await page.screenshot({ path: `test-results/screenshots/account-sign-in-${name}-${scheme}-${project}.png`, fullPage: true });
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} scrolls sideways`).toBe(true);
}
const above = (page: Page, words: string) => page.locator(".notice").filter({ hasText: words });

/** Google's page, with the two ways back that need no answer from Google's servers. */
async function playGoogle(page: Page): Promise<URL[]> {
  const asked: URL[] = [];
  await page.route("https://accounts.google.com/**", async (route) => {
    const u = new URL(route.request().url());
    asked.push(u);
    const back = (error: string) => {
      const to = new URL(u.searchParams.get("redirect_uri")!);
      to.searchParams.set("state", u.searchParams.get("state")!);
      to.searchParams.set("error", error);
      return to.href.replaceAll("&", "&amp;");
    };
    await route.fulfill({ contentType: "text/html", body: `<!doctype html><title>Google</title><a href="${back("access_denied")}">Cancel</a> <a href="${back("server_error")}">Fail</a>` });
  });
  return asked;
}

test("a button for each, a Cancel at Google and a refusal, each said once and gone on a reload", async ({ page, context }, info) => {
  const asked = await playGoogle(page);
  await page.goto("/sign-in?next=%2Fforms");
  await expect(page.getByText(SIGNIN_LEDE_ACCOUNTS)).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with Microsoft" })).toBeVisible();
  await look(page, "buttons", info.project.name);
  await page.getByRole("button", { name: "Sign in with Google" }).click();
  await expect(page).toHaveURL(/^https:\/\/accounts\.google\.com\//);
  expect(asked[0]!.searchParams.get("prompt")).toBe("select_account");
  await page.getByRole("link", { name: "Cancel" }).click();
  await expect(above(page, ACCOUNT_CANCELLED)).toBeVisible();
  // The word is off the address and the page asked for stays.
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fforms$/);
  expect((await context.cookies()).some((c) => /account_trip|session_token|signin_step/.test(c.name))).toBe(false);
  await look(page, "cancelled", info.project.name);
  await page.reload();
  await expect(page.getByText(SIGNIN_LEDE_ACCOUNTS)).toBeVisible();
  await expect(above(page, ACCOUNT_CANCELLED)).toHaveCount(0);

  await page.getByRole("button", { name: "Sign in with Google" }).click();
  await page.getByRole("link", { name: "Fail" }).click();
  const refused = above(page, ACCOUNT_REFUSED);
  await expect(refused).toBeVisible();
  await expect(refused.getByRole("link", { name: "Set up or reset my password" })).toBeVisible();
  await expect(page.getByText(SIGNIN_LEDE_ACCOUNTS)).toHaveCount(0);
  await look(page, "refused", info.project.name);
});

test("the second step an account leads to: drawn over an older one, kept by a reload, and over without asking for a password", async ({ page }, info) => {
  await page.goto("/sign-in");
  await page.evaluate(() => window.localStorage.setItem("booster.signin.code-step", JSON.stringify({ sentAt: Date.now(), next: "/payments", kind: "code" })));
  await page.goto("/sign-in?next=%2Fforms&account=app");
  await expect(page.getByText(APP_ASKED)).toBeVisible();
  await expect(page.getByRole("button", { name: "Resend code" })).toHaveCount(0);
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fforms$/);
  await look(page, "app-step", info.project.name);
  await page.reload();
  await expect(page.getByText(APP_ASKED)).toBeVisible();
  // The address alone opened nothing: with no step of the server's, no code works.
  await page.getByRole("textbox").fill("123456");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "That code didn't work." })).not.toContainText("password");
  // Its ten minutes over, it says to sign in again, never to enter a password again.
  await page.evaluate(() => { const k = "booster.signin.code-step", v = JSON.parse(window.localStorage.getItem(k)!); window.localStorage.setItem(k, JSON.stringify({ ...v, sentAt: Date.now() - 598_000 })); });
  await page.reload();
  await expect(page.getByText(ACCOUNT_STEP_ENDED)).toBeVisible({ timeout: 15_000 });
  await look(page, "step-ended", info.project.name);
  await page.goto("/sign-in?account=passkey-app");
  await expect(page.getByText(PASSKEY_ASKED)).toBeVisible();
  await look(page, "passkey-step", info.project.name);
  await page.getByRole("button", { name: "Start again" }).click();
  await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
});

test("off: no button and the page as it was; a parent's own page says the club turned it off", async ({ page, context }, info) => {
  await connectZelda(sql);
  await context.addCookies([parentSessionCookie()]);
  await page.goto("/family/sign-in");
  await expect(page.getByText("You sign in with this address and your password, or with your Google account.")).toBeVisible();
  await look(page, "settings-on", info.project.name);
  const [was] = await sql`SELECT value FROM setting WHERE key = 'parents.outside_accounts'`;
  await sql`UPDATE setting SET value = ${sql.json({ google: false, microsoft: false })} WHERE key = 'parents.outside_accounts'`;
  try {
    await page.goto("/family/sign-in");
    await expect(page.getByText("The club has turned Google sign-in off for now.")).toBeVisible();
    await look(page, "settings-off", info.project.name);
    await context.clearCookies();
    await page.goto("/sign-in");
    await expect(page.getByText(SIGNIN_LEDE)).toBeVisible();
    await expect(page.getByRole("button", { name: /Google|Microsoft/ })).toHaveCount(0);
  } finally { await sql`UPDATE setting SET value = ${sql.json(was!.value)} WHERE key = 'parents.outside_accounts'`; }
});
