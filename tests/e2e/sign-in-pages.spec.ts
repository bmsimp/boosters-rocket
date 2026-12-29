import { test, expect } from "@playwright/test";
import { staffSessionCookie } from "./staff-session";

// Both doors carry the club bar, so they look like the rest of the portal: the club's name and monogram, and no menu
// (the club's name is set by scripts/seed-e2e.ts).
for (const [path, heading] of [["/sign-in", "Sign in"], ["/staff/sign-in", "Staff sign in"]] as const) {
  test(`${path} carries the club bar, with no menu`, async ({ page }) => {
    await page.goto(path);
    const bar = page.locator("header.bar");
    await expect(bar).toHaveCount(1);
    await expect(bar.locator(".club")).toHaveText("E2E Boosters");
    await expect(bar.locator(".monogram")).toHaveText("E2E");
    await expect(bar.getByRole("link")).toHaveCount(0);
    await expect(bar.getByRole("button")).toHaveCount(0);
    await expect(page.getByRole("navigation")).toHaveCount(0); // no empty landmark for a screen reader to announce
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
    // The bar spans the page and nothing spills sideways, on a phone as on a desktop.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);
    const box = await bar.boundingBox();
    expect(box!.x).toBe(0);
    expect(box!.width).toBe(page.viewportSize()!.width);
  });
}

test("the parent door asks for the email and password alone", async ({ page }) => {
  await page.goto("/sign-in");
  // Since the sign-in release's slice SI-3b: the email and password, and one more thing only on a device the portal
  // doesn't know (since SI-7a it never says which: a code, the app or a passkey).
  await expect(page.getByRole("textbox", { name: "Email" })).toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: /code/i })).toHaveCount(0);
});

// Issue #200: a staff sign-in whose return address is loaded twice, or comes back too late, ends on the staff side. A
// state no sign-in made is what the second load meets (its row was spent by the first).
test("a staff sign-in that didn't finish lands on the staff sign-in page with one message, or the staff home when signed in", async ({ browser, baseURL }) => {
  const callback = "/api/auth/staff/callback/google?state=e2e-no-such-state&code=x";
  const signedOut = await browser.newContext({ baseURL });
  const page = await signedOut.newPage();
  await page.goto(callback);
  await expect(page).toHaveURL(/\/staff\/sign-in\?error=/);
  await expect(page.locator("main").getByRole("alert")).toHaveText("Problem That sign-in didn't finish. Please try again.");
  expect((await signedOut.cookies()).filter((c) => c.name.includes("session_token"))).toEqual([]);
  // Nothing from the address is shown, whatever it says (the HTML carries the page's own address for Next.js, so the text is read).
  await page.goto("/staff/sign-in?error=%3Cb%3Ecall-us%3C/b%3E");
  await expect(page.locator("main").getByRole("alert")).toHaveText("Problem That sign-in didn't finish. Please try again.");
  expect(await page.locator("body").innerText()).not.toContain("call-us");
  await expect(page.locator("b")).toHaveCount(0);
  await signedOut.close();

  const signedIn = await browser.newContext({ baseURL });
  await signedIn.addCookies([staffSessionCookie()]);
  const staff = await signedIn.newPage();
  await staff.goto(callback);
  await expect(staff).toHaveURL(/\/staff$/);
  await signedIn.close();
});
