import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import { EMAIL_LINK_COPY } from "@/lib/parents/email-link-copy";
import { makeMover, mintMoverLink, removeMover } from "./email-link-seed";
import { PASSWORD_COPY } from "../../src/lib/parents/password-copy";
import { withoutPassword } from "../../src/lib/parents/signin-settings-copy";
import { connectZelda, googleOnForParents, microsoftOnToo } from "./accounts-seed";
import { ONLY_THIS_PORTAL } from "./only-this-portal";
import { parentSessionCookie } from "./parent-session";
import { ZELDA_EMAIL, mintZeldaLink, removeZeldaLinks, takeZeldaPassword } from "./signin-links";
import { staffSessionCookie } from "./staff-session";

/**
 * Setting up a sign-in with Google or Microsoft from a set-up link's page, in the browser (issue #443): the buttons above
 * the password, the press that leaves for Google with nothing of the link in what it is sent, a Cancel and a refusal back on
 * the same page with the link still good, and the words a parent with an account and no password reads, with staff's. Google
 * is played by the page itself. The return with a code needs Google's answer to the server, so it is
 * tests/integration/account-first-time.test.ts's. Pictures go under test-results/screenshots/. Everything is put back.
 */
const sql = postgres(process.env.DATABASE_URL!);
let restore: () => Promise<void> = async () => undefined;
test.use(ONLY_THIS_PORTAL);
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  const google = await googleOnForParents(sql), microsoft = await microsoftOnToo(sql);
  await takeZeldaPassword(sql);
  restore = async () => { await removeZeldaLinks(sql); await microsoft.restore(); await google.restore(); };
});
test.afterAll(async () => { await restore(); await sql.end(); });

async function look(page: Page, name: string, project: string) {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate(() => document.fonts.ready.then(() => Promise.all(document.getAnimations()
      .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined)))));
    await page.screenshot({ path: `test-results/screenshots/account-set-up-${name}-${scheme}-${project}.png`, fullPage: true });
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} scrolls sideways`).toBe(true);
}
const said = (page: Page, words: string) => page.locator(".notice").filter({ hasText: words });

test("the buttons, then the password; a Cancel and a refusal come back to the page, said once, with the link still good", async ({ page, context }, info) => {
  const token = await mintZeldaLink(sql, "setup");
  const sent: { url: string; referer: string | null }[] = [];
  await page.route("https://accounts.google.com/**", async (route) => {
    const u = new URL(route.request().url());
    sent.push({ url: u.href, referer: await route.request().headerValue("referer") });
    const back = (error: string) => {
      const to = new URL(u.searchParams.get("redirect_uri")!);
      to.searchParams.set("state", u.searchParams.get("state")!); to.searchParams.set("error", error);
      return to.href.replaceAll("&", "&amp;");
    };
    await route.fulfill({ contentType: "text/html", body: `<!doctype html><title>Google</title><a href="${back("access_denied")}">Cancel</a> <a href="${back("server_error")}">Fail</a>` });
  });
  await page.goto(`/sign-in/set-up/${token}`);
  await expect(page.getByRole("heading", { level: 1, name: PASSWORD_COPY.setupWaysTitle })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: PASSWORD_COPY.orPassword })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with Microsoft" })).toBeVisible();
  await expect(page).toHaveTitle(new RegExp(PASSWORD_COPY.setupWaysTitle));
  // The password's heading starts the second way: it stands clear of the button above it.
  const above = (await page.getByRole("button", { name: "Continue with Microsoft" }).boundingBox())!, heading = (await page.getByRole("heading", { level: 2 }).boundingBox())!;
  expect(heading.y - (above.y + above.height)).toBeGreaterThanOrEqual(20);
  await look(page, "page", info.project.name);
  if (info.project.name === "desktop") {
    const was = page.viewportSize()!;
    await page.setViewportSize({ width: 2560, height: 1440 });
    await look(page, "page", "wide");
    await page.setViewportSize(was);
  }

  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page).toHaveURL(/^https:\/\/accounts\.google\.com\//);
  // Google is told nothing of the link: not in the address, nor as the page it came from.
  expect(sent[0]!.url).not.toContain(token); expect(sent[0]!.referer).toBeNull();
  await page.getByRole("link", { name: "Cancel" }).click();
  await expect(said(page, PASSWORD_COPY.accountCancelled)).toBeVisible();
  await expect(said(page, PASSWORD_COPY.accountCancelled)).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`/sign-in/set-up/${token}$`));
  expect((await context.cookies()).some((c) => /account_trip|session_token|signin_step/.test(c.name))).toBe(false);
  await look(page, "cancelled", info.project.name);
  await page.reload();
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await expect(said(page, PASSWORD_COPY.accountCancelled)).toHaveCount(0);

  await page.getByRole("button", { name: "Continue with Google" }).click();
  await page.getByRole("link", { name: "Fail" }).click();
  await expect(said(page, PASSWORD_COPY.accountRefused)).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await look(page, "refused", info.project.name);

  // The link ends while the page is open: the press says what opening it would.
  await sql`DELETE FROM parent_signin_token WHERE parent_id = (SELECT id FROM parent WHERE email = ${ZELDA_EMAIL})`;
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByRole("heading", { name: PASSWORD_COPY.linkNoGoodTitle })).toBeVisible();
  await expect(page.getByRole("button", { name: /Continue with/ })).toHaveCount(0);
});

test("a parent with an account and no password reads what they sign in with, and so do staff", async ({ page, context, browser }, info) => {
  await connectZelda(sql);
  await context.addCookies([parentSessionCookie()]);
  const { how } = withoutPassword({ app: false, passkey: false, strict: false, accounts: ["Google"] })!;
  await page.goto("/family/sign-in");
  await expect(page.getByText(how)).toBeVisible();
  await look(page, "settings", info.project.name);
  // Family's page says it only to someone with no way to sign in again (issue #512).
  await page.goto("/family");
  await expect(page.getByRole("region", { name: "Your account" })).toBeVisible();
  await expect(page.getByText(how)).toHaveCount(0);
  await look(page, "family", info.project.name);
  const staff = await browser.newContext({ viewport: page.viewportSize() });
  await staff.addCookies([staffSessionCookie()]);
  const out = await staff.newPage();
  const [zelda] = await sql`SELECT id FROM parent WHERE email = ${ZELDA_EMAIL}`;
  await out.goto(`/staff/parents/${zelda!.id as string}`);
  await expect(out.getByText("Not chosen. Signs in with Google.")).toBeVisible();
  await look(out, "staff", info.project.name);
  await staff.close();
});

test("a staff change of email that disconnects someone's only account says to choose a password first, with the way to it", async ({ page }, info) => {
  try {
    const id = await makeMover(sql, { setUp: true });
    await page.goto(`/sign-in/email/${await mintMoverLink(sql, id)}`);
    await expect(page.getByText(EMAIL_LINK_COPY.consequenceWithAccounts)).toBeVisible();
    await look(page, "email-question", info.project.name);
    await page.getByRole("button", { name: EMAIL_LINK_COPY.button }).click();
    await expect(page.getByText(EMAIL_LINK_COPY.onlyAccount)).toBeVisible();
    await look(page, "email-done", info.project.name);
    await page.getByRole("link", { name: EMAIL_LINK_COPY.choosePassword }).click();
    await expect(page).toHaveURL(/\/sign-in\/password$/);
  } finally { await removeMover(sql); }
});
