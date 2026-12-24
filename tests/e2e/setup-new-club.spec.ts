import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import postgres from "postgres";
import { startMailSink, type MailSink } from "../helpers/mail-sink";
import { mailAndBooks, nameTheClub, newClub, press, step, unlockSetup } from "./new-club-seed";
import { e2eMailPort } from "./run-config";
import { HOLDER, looksRight, NEWCOMER, NEWCOMER_PASSWORD, staffAppCode } from "./staff-signin-seed";
import { STAFF_SIGNIN_COPY as COPY } from "../../src/lib/staff/signin/copy";

/**
 * A new club's whole setup in the browser with no Microsoft or Google app (the staff sign-in spec, slice 5, issue #452):
 * from no Admin and nothing saved, through all five steps, to the first Admin signed in at Staff sign in; once with a
 * passkey and once with a password and an app. The seed's settings and roles are put back after each.
 */
const sql = postgres(process.env.DATABASE_URL!);
let sink: MailSink;
let putBack: (() => Promise<void>) | null = null;
test.beforeAll(async () => {
  sink = await startMailSink({ secure: true, port: e2eMailPort(), key: readFileSync(".e2e/sink-key.pem", "utf8"), cert: readFileSync(".e2e/sink-cert.pem", "utf8") });
});
test.beforeEach(async () => { putBack = await newClub(sql); });
test.afterEach(async () => { await putBack?.(); putBack = null; });
test.afterAll(async () => { await sink.close(); await sql.end(); });

for (const way of ["passkey", "password"] as const) {
  test(`a new club is set up from nothing, and its first Admin signs in with a ${way}`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await context.credentials.install();
    const main = page.locator("main"), h2 = page.getByRole("heading", { level: 2 });
    await unlockSetup(page);
    await nameTheClub(page);
    await expect(page.getByRole("button", { name: "Next: outgoing mail" })).toBeEnabled();
    await looksRight(page);
    await page.getByRole("link", { name: "Set up Google" }).click();
    await expect(page.getByLabel("Client secret")).toBeVisible();
    await page.getByRole("link", { name: "Back to staff sign-in" }).click();
    await press(page, "Next: outgoing mail");
    await mailAndBooks(page, e2eMailPort());
    await expect(page.getByRole("link", { name: COPY.backInOffer })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Sign in with/ })).toHaveCount(0);
    await looksRight(page);

    // A mistyped email is corrected before anything is made.
    await page.getByLabel("Name", { exact: true }).fill("Noor Newcomer");
    await page.getByLabel("Email", { exact: true }).fill("mistyped@example.org");
    await press(page, COPY.firstNext);
    await expect(main).toContainText("mistyped@example.org");
    await expect(h2.filter({ hasText: COPY.setUpTitle })).toBeFocused();
    await looksRight(page);
    await press(page, COPY.firstChange);
    await expect(page.getByLabel("Name", { exact: true })).toBeFocused();
    await page.getByLabel("Email", { exact: true }).fill(NEWCOMER);
    await press(page, COPY.firstNext);
    await expect(main).toContainText(NEWCOMER);
    expect(await sql`SELECT 1 FROM role_assignment`).toHaveLength(0);

    let key = "";
    if (way === "passkey") {
      await press(page, COPY.addPasskey);
      await expect(main).toContainText(COPY.firstDone);
    } else {
      await press(page, COPY.usePassword);
      await page.getByLabel(COPY.password, { exact: true }).fill(NEWCOMER_PASSWORD);
      await page.getByLabel(COPY.passwordAgain).fill(NEWCOMER_PASSWORD);
      await looksRight(page);
      await press(page, COPY.toApp);
      key = (await page.locator(".app-key").textContent())!;
      await looksRight(page);
      expect(await sql`SELECT 1 FROM staff_user WHERE email = ${NEWCOMER}`).toHaveLength(0);
      await page.getByLabel(COPY.appCode).fill(staffAppCode(key));
      await press(page, COPY.appConfirm);
      // Setup is finished by now, and the codes stay up until they are said to be saved.
      await expect(page.locator(".backup-codes li")).toHaveCount(10);
      await looksRight(page);
      await press(page, COPY.codesDone);
      await expect(main.getByRole("alert")).toContainText(COPY.codesSavedFirst);
      await page.getByLabel(COPY.codesSaved).check();
      await press(page, COPY.codesDone);
      await expect(main).toContainText(COPY.firstDonePassword);
    }
    await expect(h2.filter({ hasText: COPY.firstDoneTitle })).toBeVisible();
    await looksRight(page);
    expect((await page.request.get("/staff", { maxRedirects: 0 })).status()).toBeGreaterThanOrEqual(300); // it signs nobody in

    await page.getByRole("link", { name: COPY.toSignIn }).click();
    await expect(page).toHaveURL(/\/staff\/sign-in$/);
    if (way === "passkey") {
      const button = page.getByRole("button", { name: COPY.passkeyButton });
      await expect(button).toBeVisible();
      await looksRight(page);
      await button.click();
    } else {
      await page.getByLabel(COPY.email).fill(NEWCOMER);
      await page.getByLabel(COPY.password, { exact: true }).fill(NEWCOMER_PASSWORD);
      await press(page, COPY.signIn);
      await page.getByLabel(COPY.code, { exact: true }).fill(staffAppCode(key, 1)); // the set-up took this step's code
      await press(page, COPY.confirm);
    }
    await expect(page).toHaveURL(/\/staff$/);
    expect((await page.request.get("/setup")).status()).toBe(404);
    // The next person is added by a set-up link, and portal sign-in, the only way in, can't be turned off.
    await page.goto("/staff/settings/staff");
    await expect(main).toContainText("Add a second Admin");
    const add = page.locator("form", { has: page.getByRole("button", { name: "Add and email a set-up link" }) });
    await add.locator('[name="name"]').fill("Hollis Holder");
    await add.locator('[name="email"]').fill(HOLDER);
    await add.getByRole("button", { name: "Add and email a set-up link" }).click();
    await expect(main).toContainText("Hasn't set up yet. Link emailed");
    expect(sink.messages.some((m) => m.to.includes(HOLDER))).toBe(true);
    await page.goto("/staff/settings/sign-in");
    await expect(main).toContainText("Set up Microsoft or Google before turning this off.");
    await expect(page.getByRole("button", { name: /Turn off portal sign-in/ })).toHaveCount(0);
  });
}

test("two browsers with the same code make one Admin, and the second is told it has ended", async ({ page, browser, baseURL, context }) => {
  test.setTimeout(120_000);
  await context.credentials.install();
  await unlockSetup(page);
  await nameTheClub(page);
  await press(page, "Next: outgoing mail");
  await mailAndBooks(page, e2eMailPort());
  const second = await browser.newContext({ baseURL, storageState: await context.storageState() });
  try {
    await second.credentials.install();
    const other = await second.newPage();
    await other.goto("/setup?step=admin");
    await step(other, "Step 5: First Admin");
    for (const p of [page, other]) {
      await p.getByLabel("Name", { exact: true }).fill("Noor Newcomer");
      await p.getByLabel("Email", { exact: true }).fill(NEWCOMER);
      await press(p, COPY.firstNext);
      await expect(p.getByRole("button", { name: COPY.addPasskey })).toBeVisible();
    }
    await press(page, COPY.addPasskey);
    await expect(page.locator("main")).toContainText(COPY.firstDone);
    await press(other, COPY.addPasskey);
    await expect(other.locator("main")).toContainText(COPY.firstGone);
    await looksRight(other);
    expect(await sql`SELECT 1 FROM role_assignment`).toHaveLength(1);
  } finally { await second.close(); }
});
