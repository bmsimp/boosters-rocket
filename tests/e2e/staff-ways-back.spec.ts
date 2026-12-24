import { readFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import { startMailSink, type MailSink } from "../helpers/mail-sink";
import { e2eMailPort } from "./run-config";
import { finishSetup, HOLDER, holderIsAdmin, holderOfAPasskey, looksRight, NEWCOMER, NEWCOMER_PASSWORD, newcomerSignsIn, newcomerWithLink, portalSigninOn, removeStaffSignin, reopenSetup, seededAdminWithPasskey, staffAppCode, staffLinkHash } from "./staff-signin-seed";
import { staffSessionCookie } from "./staff-session";
import { STAFF_SIGNIN_COPY as COPY } from "../../src/lib/staff/signin/copy";

/**
 * The ways back in to staff portal sign-in, in the browser (slice 4, issue #442): a password reset from its mailed link,
 * a sign-in an Admin resets and its person sets up again from the mailed link, and an Admin let back in from a setup
 * reopened on the server. Setup is finished again after each test, and everyone made here is taken away.
 */
const sql = postgres(process.env.DATABASE_URL!);
const NEW_PASSWORD = "eight copper kettles uphill";
let sink: MailSink;
test.beforeAll(async () => {
  sink = await startMailSink({ secure: true, port: e2eMailPort(), key: readFileSync(".e2e/sink-key.pem", "utf8"), cert: readFileSync(".e2e/sink-cert.pem", "utf8") });
});
test.beforeEach(async () => { sink.messages.length = 0; await removeStaffSignin(sql); await portalSigninOn(sql); });
test.afterEach(async () => { await finishSetup(sql); await removeStaffSignin(sql); });
test.afterAll(async () => { await sink.close(); await sql.end(); });

const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();
const h1 = (page: Page) => page.getByRole("heading", { level: 1 });

/** The token of the link mailed to the newcomer, once the portal has put it in place, a moment after its mail was handed over. */
async function mailedToken(purpose: "setup" | "reset"): Promise<string> {
  const link = new RegExp(`/staff/sign-in/${purpose === "setup" ? "set-up" : "reset"}/([A-Za-z0-9_-]{43})`);
  let token = "";
  await expect.poll(async () => {
    for (const m of sink.messages.filter((x) => x.to.includes(NEWCOMER))) {
      const plain = m.raw.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
      const base64 = [...m.raw.matchAll(/\r?\n\r?\n([A-Za-z0-9+/=\r\n]{40,})/g)].map((b) => Buffer.from(b[1]!.replace(/\s+/g, ""), "base64").toString("utf8"));
      token = link.exec([plain, ...base64].join("\n"))?.[1] ?? token;
    }
    return token ? (await sql`SELECT 1 FROM staff_signin_token WHERE token_hash = ${staffLinkHash(token, purpose)} AND used_at IS NULL`).length : 0;
  }, { timeout: 15_000 }).toBe(1);
  return token;
}
async function signIn(page: Page, email: string, password: string) {
  await page.getByLabel(COPY.email).fill(email);
  await page.getByLabel(COPY.password, { exact: true }).fill(password);
  await press(page, COPY.signIn);
}

test("someone who forgot their password asks for a link, chooses a new one, and signs in with it and a code", async ({ page }) => {
  test.setTimeout(90_000);
  const { codes } = await newcomerSignsIn(page, await newcomerWithLink(sql));
  await page.context().clearCookies();
  await page.goto("/staff/sign-in");
  await expect(page.locator("main")).toContainText(COPY.lost);
  await looksRight(page);
  await page.getByRole("link", { name: COPY.resetMine }).click();
  await expect(page).toHaveURL(/\/staff\/sign-in\/password$/);
  await expect(h1(page)).toHaveText(COPY.askTitle);
  await looksRight(page);
  await page.getByLabel(COPY.email).fill(NEWCOMER);
  await press(page, COPY.askButton);
  await expect(page.locator("main .notice", { hasText: COPY.asked })).toBeFocused();
  await looksRight(page);

  const token = await mailedToken("reset");
  const opened = await page.goto(`/staff/sign-in/reset/${token}`);
  expect(opened!.headers()["referrer-policy"]).toBe("no-referrer");
  expect(opened!.headers()["cache-control"]).toContain("no-store");
  await expect(h1(page)).toHaveText(COPY.resetTitle);
  expect(await page.content()).not.toMatch(/Noor|e2e-newcomer/);
  await looksRight(page);
  await page.getByLabel(COPY.newPassword).fill(NEW_PASSWORD);
  await page.getByLabel(COPY.passwordAgain).fill("something else entirely");
  await press(page, COPY.savePassword);
  await expect(page.locator("main").getByRole("alert")).toContainText(COPY.mismatch);
  await looksRight(page);
  await page.getByLabel(COPY.passwordAgain).fill(NEW_PASSWORD);
  await press(page, COPY.savePassword);
  await expect(page.locator("main .notice", { hasText: COPY.resetDone })).toBeFocused();
  await looksRight(page);
  expect(await sql`SELECT 1 FROM staff_auth_session x JOIN staff_user s ON s.auth_user_id = x.user_id WHERE s.email = ${NEWCOMER}`).toHaveLength(0);
  expect((await page.request.get("/staff", { maxRedirects: 0 })).status()).toBeGreaterThanOrEqual(300); // it signs nobody in

  await page.goto(`/staff/sign-in/reset/${token}`);
  await expect(page.locator("main")).toContainText(COPY.resetNoGood);
  await looksRight(page);
  await page.goto("/staff/sign-in");
  await signIn(page, NEWCOMER, NEWCOMER_PASSWORD);
  await expect(page.locator("main").getByRole("alert")).toContainText(COPY.passwordRejected);
  await signIn(page, NEWCOMER, NEW_PASSWORD);
  await expect(h1(page)).toHaveText(COPY.stepTitle);
  await expect(page.locator("main")).toContainText(COPY.lost);
  await looksRight(page);
  await page.getByLabel(COPY.code, { exact: true }).fill(codes[1]!);
  await press(page, COPY.confirm);
  await expect(page).toHaveURL(/\/staff$/);
});

test("an Admin resets someone's sign-in, which signs them out, and they set up a new one from the mailed link", async ({ page, browser, baseURL }) => {
  test.setTimeout(90_000);
  const theirs = await browser.newContext({ baseURL });
  const own = await theirs.newPage();
  await newcomerSignsIn(own, await newcomerWithLink(sql));
  await seededAdminWithPasskey(sql, new URL(baseURL!).origin);
  await page.context().addCookies([staffSessionCookie()]);
  await page.goto("/staff/settings/staff");
  const row = page.locator(".staff-people > li", { hasText: "Noor Newcomer" });
  await row.getByRole("button", { name: /^Reset sign-in/ }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toContainText("Reset Noor Newcomer's sign-in?");
  await looksRight(page);
  await dialog.getByLabel("Why? (staff only)").fill("Lost the phone");
  await dialog.getByLabel("I called them back on a number the club already has").check();
  await dialog.getByRole("button", { name: "Reset sign-in" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toContainText("Hasn't set up yet. Link emailed");
  await expect(row.getByRole("button", { name: /^Reset sign-in/ })).toHaveCount(0);
  await expect(page.locator("main .notice", { hasText: "Noor Newcomer" })).toBeFocused();
  await looksRight(page);
  await own.goto("/staff");
  await expect(own).toHaveURL(/\/staff\/sign-in/);

  await theirs.credentials.install();
  await own.goto(`/staff/sign-in/set-up/${await mailedToken("setup")}`);
  await press(own, COPY.addPasskey);
  await expect(own.locator("main")).toContainText(COPY.done);
  await own.goto("/staff/sign-in");
  await press(own, COPY.passkeyButton);
  await expect(own).toHaveURL(/\/staff$/);
  await theirs.close();
});

for (const way of ["passkey", "password"] as const) {
  test(`an Admin is let back in from a reopened setup with a new ${way}, which finishes setup`, async ({ page, context, baseURL }) => {
    test.setTimeout(90_000);
    await holderOfAPasskey(sql, new URL(baseURL!).origin);
    await holderIsAdmin(sql);
    await context.credentials.install();
    await reopenSetup(page);
    await looksRight(page);
    await page.getByRole("link", { name: COPY.backInOffer }).click();
    await expect(h1(page)).toHaveText(COPY.backInTitle);
    await looksRight(page);
    await page.getByLabel(COPY.backInEmail).fill("nobody@example.org");
    await press(page, COPY.backInNext);
    await expect(page.locator("main").getByRole("alert")).toContainText(COPY.backInNotAdmin);
    await page.getByLabel(COPY.backInEmail).fill(HOLDER);
    await press(page, COPY.backInNext);
    await expect(h1(page)).toHaveText(COPY.backInSetUpTitle);
    await expect(h1(page)).toBeFocused();
    await looksRight(page);
    let key = "";
    if (way === "passkey") {
      await press(page, COPY.addPasskey);
      await expect(page.locator("main")).toContainText(COPY.done);
    } else {
      await press(page, COPY.usePassword);
      await page.getByLabel(COPY.password, { exact: true }).fill(NEW_PASSWORD);
      await page.getByLabel(COPY.passwordAgain).fill(NEW_PASSWORD);
      await press(page, COPY.toApp);
      key = (await page.locator(".app-key").textContent())!;
      await page.getByLabel(COPY.appCode).fill(staffAppCode(key));
      await press(page, COPY.appConfirm);
      // Setup is finished by now, and the codes stay until they are said to be saved.
      await expect(page.locator(".backup-codes li")).toHaveCount(10);
      await looksRight(page);
      await page.getByLabel(COPY.codesSaved).check();
      await press(page, COPY.codesDone);
      await expect(page.locator("main")).toContainText(COPY.donePassword);
    }
    await looksRight(page);
    expect(await sql`SELECT 1 FROM staff_auth_passkey WHERE id = 'e2e-holder-key'`).toHaveLength(0); // the old way in is gone
    expect((await page.request.get("/setup/back-in")).status()).toBe(404);
    await page.getByRole("link", { name: COPY.toSignIn }).click();
    if (way === "passkey") await press(page, COPY.passkeyButton);
    else {
      await signIn(page, HOLDER, NEW_PASSWORD);
      await page.getByLabel(COPY.code, { exact: true }).fill(staffAppCode(key, 1));
      await press(page, COPY.confirm);
    }
    await expect(page).toHaveURL(/\/staff$/);
    await page.goto("/staff/settings/staff");
    await expect(h1(page)).toHaveText("Staff"); // still an Admin
  });
}

test("a club that has it off turns it on with the Admin's own press, and then adds staff by a link", async ({ page }) => {
  await sql`DELETE FROM setting WHERE key = 'staff.portal_signin'`;
  await page.context().addCookies([staffSessionCookie()]);
  await page.goto("/staff/settings/sign-in");
  const card = page.locator("#staff-portal"), dialog = page.locator("dialog[open]");
  await expect(card).toContainText("Off");
  await looksRight(page);
  await card.getByRole("button", { name: "Turn on portal sign-in" }).click();
  await looksRight(page);
  await dialog.getByRole("button", { name: "Turn on portal sign-in" }).click();
  await expect(card).toContainText("On. Nobody signs in this way yet.");
  await looksRight(page);
  await page.goto("/staff/sign-in");
  await expect(page.getByRole("button", { name: COPY.passkeyButton })).toBeVisible();
});

test("with portal sign-in off, none of the ways back is there", async ({ page, baseURL }) => {
  await holderOfAPasskey(sql, new URL(baseURL!).origin);
  await holderIsAdmin(sql);
  await sql`DELETE FROM setting WHERE key = 'staff.portal_signin'`;
  await page.goto("/staff/sign-in");
  await expect(page.locator("main")).not.toContainText(COPY.lost);
  await expect(page.getByRole("link", { name: COPY.resetMine })).toHaveCount(0);
  await page.goto("/staff/sign-in/password");
  await expect(page).toHaveURL(/\/staff\/sign-in$/);
  await reopenSetup(page);
  await expect(page.locator("main")).not.toContainText(COPY.backInOffer);
  await page.goto("/setup/back-in");
  await expect(page).toHaveURL(/\/setup$/);
});
