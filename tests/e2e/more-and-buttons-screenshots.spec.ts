import { test, expect, type Page } from "@playwright/test";
import { isPhone, openMore } from "./parent-bar";
import { E2E_MESSAGE } from "./messages-seed";
import { E2E_VOLUNTEER } from "./volunteer-seed";
import { familyPages } from "./family-records";
import { parentSessionCookie } from "./parent-session";
import { staffSessionCookie } from "./staff-session";

/**
 * Pictures of the parent's bar with More (issue #511) and of the pages whose links became buttons (issue #507), for the
 * owner to look at, not a check of pixels: each at its project's width (390 and 1440), light and dark. Saved under
 * test-results/screenshots/, which the focused run uploads as "screenshots". Nothing is pressed but More.
 */
const SCHEMES = ["light", "dark"] as const;
const file = (name: string, project: string) => `test-results/screenshots/${name}-${project}.png`;
const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations()
  .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
  .map((a) => a.finished.catch(() => undefined))));

async function picture(page: Page, name: string, address: string, project: string) {
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(address);
    await expect(page.locator("h1").first()).toBeVisible();
    await settle(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), `${name} scrolls sideways`).toBe(false);
    await page.screenshot({ path: file(`${name}-${scheme}`, project), fullPage: true });
  }
}

test("the parent's Home, and More open, for the owner to look at", async ({ page, context }, info) => {
  await context.addCookies([parentSessionCookie()]);
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await settle(page);
    await page.screenshot({ path: file(`more-home-${scheme}`, info.project.name), fullPage: true });
    await openMore(page);
    if (isPhone(page)) await expect(page.getByRole("heading", { level: 1 })).toHaveText("More");
    await settle(page);
    await page.screenshot({ path: file(`more-open-${scheme}`, info.project.name) });
  }
});

test("the parents' pages whose links are buttons, for the owner to look at", async ({ page, context }, info) => {
  test.setTimeout(180_000);
  await context.addCookies([parentSessionCookie()]);
  for (const [name, address] of [
    ["home", "/"], ["season", "/season"], ["message", `/messages/${E2E_MESSAGE.id}`], ["details", "/family/details"],
    ["form", "/forms/e2e00000-0000-4000-8000-000000000001"], ["not-found", "/messages/7c1d2f0e-5e2e-4000-8000-00000000e2ff"],
  ] as const) await picture(page, `buttons-${name}`, address, info.project.name);
  await context.clearCookies();
  await picture(page, "buttons-sign-in", "/sign-in", info.project.name);
  await picture(page, "buttons-password", "/sign-in/password", info.project.name);
});

test("the staff pages whose links are buttons, for the owner to look at", async ({ page, context }, info) => {
  test.setTimeout(240_000);
  await context.addCookies([staffSessionCookie()]);
  await page.goto("/staff/seasons");
  const season = (await page.locator('main a[href^="/staff/seasons/"]:not([href^="/staff/seasons/progress"])').first().getAttribute("href"))!;
  await page.goto(season);
  const requirement = (await page.locator('main a[href*="/requirements/"]').first().getAttribute("href"))!;
  for (const [name, address] of [
    ["seasons", "/staff/seasons"], ["staff-season", season], ["requirement", requirement], ["progress", requirement.replace(/^.*\/requirements\//, "/staff/seasons/progress/")],
    ["family", await familyPages.roster("E2E-FAMILY")], ["credit", await familyPages.credit("E2E-FAMILY")], ["event", `/staff/volunteer/${E2E_VOLUNTEER.event}`],
    ["reconciliation", "/staff/reconciliation"], ["settings", "/staff/settings"], ["parents-setup", "/staff/settings/parents/setup"],
    ["email", "/staff/settings/emails/form_reminder"], ["audit", "/staff/settings/audit?who=zelda"], ["message", `/staff/messages/${E2E_MESSAGE.id}`],
  ] as const) await picture(page, `buttons-staff-${name}`, address, info.project.name);
});
