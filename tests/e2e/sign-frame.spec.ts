import { test, expect, type Page } from "@playwright/test";
import { parentSessionCookie } from "./parent-session";

// Issue #195: where the tab bar shows, Documenso's signing frame fits above it, its focus ring too, so the Sign button at
// its foot is never under the bar. The seed has no Documenso (forms.spec.ts), so the frame is drawn here as the signing
// page draws it (`.sign-frame` with its iframe, src/app/(parent)/forms/[id]/signing.tsx), on a parent page inside the
// parent frame, and taken the focus and scrolled to as the page does once the guardian agrees: this checks the stylesheet
// (the frame's height, its scroll margin and the page's scroll padding); that the page scrolls it so is
// tests/unit/club-logo.test.ts's. A real phone still checks it (docs/runbooks/before-the-first-family.md).

async function drawFrame(page: Page) {
  await page.goto("/forms");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.evaluate(() => {
    const box = document.createElement("div");
    box.className = "sign-frame";
    const frame = document.createElement("iframe");
    frame.title = "Sign: a test form";
    frame.tabIndex = 0;
    frame.srcdoc = "<p>Documenso</p>";
    box.append(frame);
    document.querySelector("main")!.append(box);
  });
}

/** How far the frame's foot, focus ring and its offset included (3px and 2px), sits above the top of the tab bar. */
const clearance = (page: Page) => page.evaluate(() => {
  const frame = document.querySelector(".sign-frame iframe")!.getBoundingClientRect();
  const bar = document.querySelector("nav.tabs:not(.staff-tabs)")!.getBoundingClientRect();
  return { gap: bar.top - (frame.bottom + 5), top: frame.top - 5, height: frame.height };
});

for (const height of [844, 664]) {
  test(`the signing frame sits clear of the tab bar, before and after it takes the focus, at 390 by ${height}`, async ({ page, context }, info) => {
    test.skip(info.project.name !== "phone", "the tab bar shows only on a phone");
    await page.setViewportSize({ width: 390, height });
    await context.addCookies([parentSessionCookie()]);
    await drawFrame(page);
    await expect(page.locator("nav.tabs").first()).toBeVisible();
    const before = await clearance(page);
    // Never taller than the room above the bar, and not pushed under it by its least height.
    expect(before.height).toBeLessThanOrEqual(height - 100);
    await page.evaluate(() => {
      const frame = document.querySelector<HTMLIFrameElement>(".sign-frame iframe")!;
      frame.focus();
      frame.scrollIntoView({ block: "nearest" });
    });
    await expect.poll(async () => (await clearance(page)).gap).toBeGreaterThanOrEqual(0);
    expect((await clearance(page)).top).toBeGreaterThanOrEqual(0);
  });
}

test("the signing frame keeps its desktop height where there is no tab bar", async ({ page, context }, info) => {
  test.skip(info.project.name !== "desktop", "the desktop's frame");
  await context.addCookies([parentSessionCookie()]);
  await drawFrame(page);
  const height = await page.evaluate(() => document.querySelector(".sign-frame iframe")!.getBoundingClientRect().height);
  // min(80vh, 900px) at 1000 high: 800.
  expect(Math.round(height)).toBe(800);
});
