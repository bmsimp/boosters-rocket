import { test, expect } from "@playwright/test";
import postgres from "postgres";
import { MORE_PAGES } from "../../src/app/components/parent-nav";
import { E2E_MESSAGE } from "./messages-seed";
import { goByMore, isPhone, mainNav, moreControl, moreEntry, openMore } from "./parent-bar";
import { parentSessionCookie } from "./parent-session";

/**
 * More (issue #511), as the seeded parent: every area that isn't in the bar in two presses at both widths, the menu under
 * the bar from 840px by keyboard and by pointer, the count, and the bar's fit. The seeded club has a season, files and a store.
 */
const sql = postgres(process.env.DATABASE_URL!);
/** The seeded message is new again to the seeded parent, so More has a count whatever ran before. */
const messageUnread = () => sql`DELETE FROM message_read WHERE message_id = ${E2E_MESSAGE.id} AND parent_id = (SELECT id FROM parent WHERE email = 'zelda@example.com')`;
test.afterAll(async () => { await sql.end(); });
test.beforeEach(async ({ context }) => { await context.addCookies([parentSessionCookie()]); });

test("every area in More is two presses away, marks More as current, and leaves the menu closed", async ({ page }) => {
  await page.goto("/");
  const listed = await openMore(page);
  await expect(isPhone(page) ? listed.locator(".list-title") : listed.getByRole("menuitem")).toHaveText(MORE_PAGES.map((p) => new RegExp(`^${p.label}`)));
  for (const { href, label } of MORE_PAGES) {
    await page.goto("/");
    await expect(moreControl(page)).not.toHaveAttribute("aria-current", /.*/);
    await goByMore(page, label);
    await expect(page).toHaveURL((url) => url.pathname === href);
    await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("We can't find that page");
    await expect(moreControl(page)).toHaveAttribute("aria-current", "page");
    await expect(mainNav(page).locator('[aria-current="page"]')).toHaveCount(1);
    await expect(page.getByRole("menu")).toHaveCount(0);
  }
});

test("the menu by keyboard: arrows move, Escape closes it and gives the focus back, Tab goes on along the bar", async ({ page }) => {
  test.skip(isPhone(page), "a phone's More is a page");
  await page.goto("/");
  const more = moreControl(page), menu = page.getByRole("menu"), entry = (label: string) => moreEntry(page, menu, label);
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(entry("Messages")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(entry("Forms")).toBeFocused();
  await page.keyboard.press("End");
  await expect(entry("Family")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(entry("Messages")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(entry("Family")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(entry("Messages")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(more).toHaveAttribute("aria-expanded", "false");

  await page.keyboard.press("ArrowUp"); // opens on the last
  await expect(entry("Family")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Your account and display settings/ })).toBeFocused();

  await page.keyboard.press("Shift+Tab");
  await expect(more).toBeFocused();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/forms$/);
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();

  await page.keyboard.press("Enter");
  await page.keyboard.press("End");
  await page.keyboard.press("Space"); // an entry takes Space as it takes Enter
  await expect(page).toHaveURL(/\/family$/);
  await expect(menu).toHaveCount(0);
});

test("the menu by pointer: a second press, a press outside and any change of page close it, and each entry is 48px tall", async ({ page }) => {
  test.skip(isPhone(page), "a phone's More is a page");
  await page.goto("/calendar");
  const more = moreControl(page), menu = page.getByRole("menu");
  await more.click();
  for (const box of await menu.getByRole("menuitem").evaluateAll((all) => all.map((a) => a.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(48);
  const at = (await menu.boundingBox())!;
  expect(at.x).toBeGreaterThanOrEqual(0);
  expect(at.x + at.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await more.click();
  await expect(menu).toHaveCount(0);
  await more.click();
  await menu.click({ position: { x: at.width / 2, y: 3 } }); // its own edge, on no entry: it stays open, and Escape still closes it
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await more.click();
  await page.getByRole("heading", { level: 1 }).click();
  await expect(menu).toHaveCount(0);
  await more.click();
  await mainNav(page).getByRole("link", { name: "Volunteer", exact: true }).click();
  await expect(page).toHaveURL(/\/volunteer$/);
  await expect(menu).toHaveCount(0);
  await more.click();
  await expect(menu).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(menu).toHaveCount(0);
});

test("a new message is counted on More until it is opened, with no reload", async ({ page }) => {
  await messageUnread();
  await page.goto("/");
  await expect(moreControl(page)).toHaveAccessibleName(/^More ?: \d+ new messages?/);
  const fresh = async () => Number(/(\d+) new message/.exec(await moreControl(page).innerText())?.[1] ?? 0);
  const before = await fresh();
  await goByMore(page, "Messages");
  await page.getByRole("main").getByRole("link", { name: new RegExp(E2E_MESSAGE.title) }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(E2E_MESSAGE.title);
  await expect.poll(fresh).toBe(before - 1);
});

for (const width of [320, 390, 840]) {
  test(`the bar fits a ${width}px screen with the largest text and the widest count: nothing wraps, is cut off or scrolls sideways`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "it sizes its own window");
    await messageUnread();
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await page.evaluate(() => {
      document.documentElement.setAttribute("data-text", "larger");
      for (const c of document.querySelectorAll(".nav-count")) c.textContent = "99+";
      return document.fonts.ready.then(() => undefined);
    });
    await expect(mainNav(page)).toBeVisible();
    await expect(moreControl(page).locator(".nav-count")).toHaveText("99+");
    const places = await mainNav(page).locator(":scope > a, :scope > .more > button").evaluateAll((all) => all.map((el) => {
      const box = el.getBoundingClientRect(), label = [...el.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!;
      const range = document.createRange(); range.selectNodeContents(label);
      const text = range.getBoundingClientRect(), count = el.querySelector(".nav-count")?.getBoundingClientRect();
      return { name: label.textContent!, lines: range.getClientRects().length, box: { left: box.left, right: box.right, height: box.height }, text: { left: text.left, right: text.right }, count: count && { left: count.left, right: count.right } };
    }));
    expect(places.map((p) => p.name)).toEqual(["Home", "Calendar", "Payments", "Volunteer", "More"]);
    places.forEach((p, i) => {
      expect(p.lines, `${p.name} is on one line`).toBe(1);
      expect(p.box.height, p.name).toBeGreaterThanOrEqual(48);
      for (const inside of [p.text, ...(p.count ? [p.count] : [])]) {
        expect(inside.left, `${p.name} starts inside its place`).toBeGreaterThanOrEqual(p.box.left - 0.5);
        expect(inside.right, `${p.name} ends inside its place`).toBeLessThanOrEqual(p.box.right + 0.5);
      }
      if (i > 0) expect(p.box.left, `${p.name} is clear of the one before`).toBeGreaterThanOrEqual(places[i - 1]!.box.right - 0.5);
      expect(p.box.right, `${p.name} is on the screen`).toBeLessThanOrEqual(width + 0.5);
    });
    if (width >= 840) {
      // The club's name keeps its line beside the links, and the account control stays on the screen.
      const account = (await page.locator("header.bar a.account").boundingBox())!;
      expect(account.x + account.width).toBeLessThanOrEqual(width);
      expect(account.x).toBeGreaterThanOrEqual(places.at(-1)!.box.right);
      expect((await page.locator("header.bar").boundingBox())!.height).toBeLessThan(110);
      expect(await page.locator("header.bar .club").evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1), "the club's name is whole").toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
  });
}
