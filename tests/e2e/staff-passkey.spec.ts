import { test, expect, type Locator, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import postgres from "postgres";
import { layoutProblems, MIN_TARGET } from "./a11y-checks";
import { NEWCOMER, NEWCOMER_PASSWORD, newcomerSignsIn, newcomerWithLink, portalSigninOn, removeStaffSignin, seededStaffWithGoogle, seededStaffWithoutGoogle, staffAppCode } from "./staff-signin-seed";
import { staffSessionCookie } from "./staff-session";
import { STAFF_SIGNIN_COPY as COPY } from "../../src/lib/staff/signin/copy";
import { STAFF_ACCOUNT_COPY as MINE } from "../../src/lib/staff/signin/account-copy";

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
  // A button fades from its busy look to its own: its colors are measured once it is there.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  // An open dialog lies over the page on purpose, so the page's end and the tab bar under it are no finding.
  const open = (await page.locator("dialog:modal").count()) > 0;
  expect((await page.evaluate(layoutProblems, MIN_TARGET)).filter((p) => !(open && /still under .*dialog|nav\.tabs/.test(p.problem)))).toEqual([]);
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

test("the same link sets up a password and an app instead, and both sign in, the code step every time", async ({ page }) => {
  const token = await newcomerWithLink(sql);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const h1 = page.getByRole("heading", { level: 1 });
  await page.goto(`/staff/sign-in/set-up/${token}`);
  await button(COPY.usePassword).click();
  await expect(h1).toHaveText(COPY.passwordTitle);
  await expect(h1).toBeFocused();
  await looksRight(page);
  // Back and forth between the two ways changes nothing.
  await button(COPY.usePasskey).click();
  await expect(button(COPY.addPasskey)).toBeVisible();
  await button(COPY.usePassword).click();
  await page.getByLabel(COPY.password, { exact: true }).fill(NEWCOMER_PASSWORD);
  await page.getByLabel(COPY.passwordAgain).fill("something else entirely");
  await button(COPY.toApp).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(COPY.mismatch);
  await page.getByLabel(COPY.passwordAgain).fill(NEWCOMER_PASSWORD);
  await button(COPY.toApp).click();
  await expect(h1).toHaveText(COPY.appTitle);
  await looksRight(page);
  expect(await sql`SELECT 1 FROM staff_user WHERE email = ${NEWCOMER} AND auth_user_id IS NOT NULL`).toHaveLength(0);
  const key = (await page.locator(".app-key").textContent())!;
  await page.getByLabel(COPY.appCode).fill(staffAppCode(key));
  await button(COPY.appConfirm).click();
  await expect(h1).toHaveText(COPY.codesTitle);
  await expect(page.locator(".backup-codes li")).toHaveCount(10);
  await looksRight(page);
  // The page is drawn again with its link spent, and the codes stay until they are said to be saved.
  await button(COPY.codesDone).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(COPY.codesSavedFirst);
  await page.getByLabel(COPY.codesSaved).check();
  await button(COPY.codesDone).click();
  await expect(page.locator("main")).toContainText(COPY.donePassword);
  await looksRight(page);

  await page.getByRole("link", { name: COPY.toSignIn }).click();
  const signIn = async (password: string) => {
    await page.getByLabel(COPY.email).fill(NEWCOMER);
    await page.getByLabel(COPY.password, { exact: true }).fill(password);
    await button(COPY.signIn).click();
  };
  await signIn("not the password at all");
  await expect(page.locator("main").getByRole("alert")).toContainText(COPY.passwordRejected);
  await looksRight(page);
  await signIn(NEWCOMER_PASSWORD);
  await expect(h1).toHaveText(COPY.stepTitle);
  await expect(page.getByLabel(COPY.code, { exact: true })).toBeFocused();
  await expect(page.getByLabel(COPY.code, { exact: true })).toHaveAccessibleDescription(COPY.stepLede);
  await looksRight(page);
  // The step is no session.
  expect((await page.request.get("/staff", { maxRedirects: 0 })).status()).toBeGreaterThanOrEqual(300);
  await page.getByLabel(COPY.code, { exact: true }).fill("ABCDE-FGHJK");
  await button(COPY.confirm).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(COPY.codeRejected);
  // The set-up took this step's code already, so the next one's.
  await page.getByLabel(COPY.code, { exact: true }).fill(staffAppCode(key, 1));
  await button(COPY.confirm).click();
  await expect(page).toHaveURL(/\/staff$/);
  await page.context().clearCookies();
  await page.goto("/staff/sign-in");
  await signIn(NEWCOMER_PASSWORD);
  await expect(h1).toHaveText(COPY.stepTitle);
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

test("with portal sign-in off, as every club starts, the sign-in page has no passkey button and no password, and a link doesn't work", async ({ page }) => {
  const token = await newcomerWithLink(sql);
  await sql`DELETE FROM setting WHERE key = 'staff.portal_signin'`;
  await page.goto("/staff/sign-in");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Staff sign in");
  await expect(page.getByRole("button", { name: COPY.passkeyButton })).toHaveCount(0);
  await expect(page.getByLabel(COPY.password)).toHaveCount(0);
  await page.goto(`/staff/sign-in/set-up/${token}`);
  await expect(page.locator("main")).toContainText(COPY.linkNoGood);
});

test("on Your account: a passkey added, renamed, used and removed, new codes, a new app, a new password, and signing out everywhere", async ({ page, context }) => {
  test.setTimeout(120_000);
  await context.credentials.install();
  const { codes } = await newcomerSignsIn(page, await newcomerWithLink(sql));
  const main = page.locator("main"), dialog = page.locator("dialog[open]");
  const press = (name: string, on: Locator | Page = page) => on.getByRole("button", { name, exact: true }).click();
  const answered = async (words: string) => {
    await expect(main.locator(".notice", { hasText: words })).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await looksRight(page);
  };
  const putAway = async () => {
    const list = await page.locator(".backup-codes code").allTextContents();
    expect(list).toHaveLength(10);
    await page.getByLabel(COPY.codesSaved).check();
    await press(MINE.codesDone);
    await expect(main).toContainText(MINE.codesLeft(10));
    return list;
  };
  await page.goto("/staff/account");
  await expect(main).toContainText(MINE.codesLeft(9));
  await looksRight(page);

  // A passkey, named; then a change asks again, since the sign-in was made without it.
  await page.getByRole("link", { name: MINE.addPasskey }).click();
  await looksRight(page);
  await dialog.getByLabel(MINE.name).fill("Kitchen laptop");
  await press(MINE.addThis, dialog);
  await answered(MINE.passkeyAdded);
  await expect(main).toContainText("Kitchen laptop");
  await expect(page.getByRole("link", { name: MINE.changePassword })).toHaveCount(0);
  await press(MINE.provePasskey);
  await answered(MINE.proved);
  await page.getByRole("link", { name: `${MINE.rename} : Kitchen laptop` }).click();
  await dialog.getByLabel(MINE.newName).fill("Blue laptop");
  await press(MINE.saveName, dialog);
  await answered(MINE.renamed);
  await expect(main).toContainText("Blue laptop");

  await press(MINE.newCodes);
  await looksRight(page);
  await press(MINE.newCodes, dialog);
  await answered(MINE.codesMade);
  expect(await putAway()).not.toEqual(expect.arrayContaining([codes[1]]));

  await page.getByRole("link", { name: MINE.newApp }).click();
  await press(MINE.newAppStart, dialog);
  const key = (await dialog.locator(".app-key").textContent())!;
  await looksRight(page);
  await dialog.getByLabel(COPY.appCode).fill(staffAppCode(key));
  await press(MINE.newAppFinish, dialog);
  await answered(MINE.newAppDone);
  const latest = await putAway();
  // The new app is newer than the proof: this time the password and a code.
  await main.getByLabel(MINE.password, { exact: true }).fill(NEWCOMER_PASSWORD);
  await main.getByLabel(MINE.proveCode).fill("ABCDE-FGHJK");
  await press(MINE.provePassword);
  await expect(main.getByRole("alert")).toContainText(MINE.passwordRejected);
  await main.getByLabel(MINE.proveCode).fill(latest[0]!);
  await press(MINE.provePassword);
  await answered(MINE.proved);

  await press(MINE.everywhere);
  await press(MINE.everywhere, dialog);
  await answered(MINE.signedOut);
  await expect(main.getByRole("heading", { level: 2 })).toHaveText([MINE.title]); // nothing here says they're still signed in
  await page.getByRole("link", { name: MINE.toSignIn }).click();
  await page.getByRole("button", { name: COPY.passkeyButton }).click();
  await expect(page).toHaveURL(/\/staff$/);

  await page.goto("/staff/account");
  await press(`${MINE.remove} : Blue laptop`);
  await looksRight(page);
  await press(MINE.remove, dialog);
  await answered(MINE.removed);
  await expect(main).not.toContainText("Blue laptop");
  await page.getByRole("link", { name: MINE.changePassword }).click();
  await looksRight(page);
  await dialog.getByLabel(MINE.newPassword, { exact: true }).fill("eight copper kettles uphill");
  await dialog.getByLabel(MINE.newPasswordAgain).fill("eight copper kettles uphill");
  await press(MINE.changePassword, dialog);
  await answered(MINE.passwordChanged);
  expect((await page.request.get("/staff", { maxRedirects: 0 })).status()).toBeGreaterThanOrEqual(300);
  await page.getByRole("link", { name: MINE.toSignIn }).click();
  await page.getByLabel(COPY.email).fill(NEWCOMER);
  await page.getByLabel(COPY.password, { exact: true }).fill("eight copper kettles uphill");
  await press(COPY.signIn);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(COPY.stepTitle);
});

test("on Your account, someone who signs in with Google sees one line and nothing to change", async ({ page, context }) => {
  await context.addCookies([staffSessionCookie()]);
  await seededStaffWithGoogle(sql);
  try {
    await page.goto("/staff/account");
    const card = page.getByRole("region", { name: MINE.title });
    await expect(card).toContainText(MINE.outside("Google"));
    await expect(card.getByRole("button")).toHaveCount(0);
    await expect(card.getByRole("link")).toHaveCount(0);
    await looksRight(page);
  } finally { await seededStaffWithoutGoogle(sql); }
});
