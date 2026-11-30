import { test, expect, type Page } from "@playwright/test";
import { ONLY_THIS_PORTAL } from "./only-this-portal";
import { confirm, done, hold, limited, LIST, movable, MOVE, on, openMove, presses, refresh, rename, sql, start, TOO_SOON } from "./store-move-page";

/**
 * The page that moves the portal's store into QuickBooks (the store spec, section 9.5), at both widths: a press confirms
 * the list staff have looked at, and no other, once; its answer takes the focus once it is drawn; and the way back to
 * Store items, Back and a reload work at any moment, also while a refresh of the page is held, with both pages then
 * saying how things stand. The order of an answer, the page's data and what staff do is forced by holding what the
 * server answered, never by waiting.
 *
 * ./store-move-page.ts says what keeps every press from QuickBooks, and the browser on this portal. The tick each list
 * needs is store-move-tick.spec.ts's. A move that works, a refusal and a list changed since are on the stub
 * (tests/integration/store-books-move.test.ts).
 */
test.use(ONLY_THIS_PORTAL);
start(test);

/** The whole page at each text size. */
async function pictures(page: Page, name: string, project: string) {
  for (const text of ["standard", "large", "larger"]) {
    await page.evaluate((t) => { document.documentElement.dataset.text = t; }, text);
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" })); // or a phone's tab bar is drawn over the answer
    await page.screenshot({ path: `test-results/screenshots/store-q1-movepage-${name}-${text}-${project}.png`, fullPage: true });
  }
  await page.evaluate(() => { document.documentElement.dataset.text = "standard"; });
}

test("the press confirms only a list staff have checked, and each answer has the focus once it is drawn", async ({ page }, info) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    await limited("too_soon");
    await m.box.check();
    await expect(m.go).toBeVisible();
    await expect(m.box).toBeFocused();
    await pictures(page, "ticked", info.project.name);
    await m.go.click();
    await expect(m.answer).toContainText(TOO_SOON);
    await expect(m.answer).toContainText(/Wait \d+ seconds? before you try again\./);
    await expect(m.changed).toHaveCount(0);
    await expect(m.box).not.toBeChecked();
    await expect(m.go).toHaveCount(0);
    await pictures(page, "refused", info.project.name);

    for (const [why, name, words] of [["too_soon", "Hoodie, renamed", TOO_SOON], ["reading", "Hoodie, renamed again", "This try moved nothing, as QuickBooks is being read already. Reload the page in a minute to see where the store is."]] as const) {
      await rename(name); // a colleague's change, while this page is open
      await limited(why);
      await confirm(page);
      await expect(m.answer).toContainText(words);
      await expect(page.getByText(name, { exact: true })).toBeVisible(); // the new list, with the answer
      await expect(m.changed).toBeVisible();
      await expect(m.go).toHaveCount(0);
      await expect(m.box).not.toBeChecked();
      await pictures(page, why === "too_soon" ? "changed" : "changed-again", info.project.name);
      await page.getByRole("button", { name: "Go to the top of the list" }).click();
      await expect(page.locator("#move-top")).toBeFocused();
    }
  });
});

test("a list that changes just after an answer takes the press away until it is checked", async ({ page }) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    const answers = await hold(page, "answers");
    await limited("too_soon");
    await confirm(page);
    await answers.asked; // the server has answered with the list as it was
    await rename("Hoodie, since the answer");
    await refresh(page); // it waits its turn behind the press
    await expect(m.moving).toBeVisible();
    answers.letGo();
    await expect(page.getByText("Hoodie, since the answer", { exact: true })).toBeVisible();
    await expect(m.changed).toBeVisible();
    await expect(m.go).toHaveCount(0);
    await expect(m.box).not.toBeChecked();
    await expect(m.answer).toContainText(TOO_SOON); // and the answer is still there, with the focus
    await page.unrouteAll({ behavior: "wait" });
  });
});

test("a press runs once, however it is pressed, and says it is running", async ({ page }, info) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    const answers = await hold(page, "answers");
    const sent = presses(page);
    await limited("too_soon");
    await m.box.check();
    await m.go.evaluate((el: HTMLElement) => { el.click(); el.click(); });
    await answers.asked;
    await expect(m.moving).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByText("The move can't be undone, and once you press the button, the store may move even if you leave this page. Come back here to check.")).toBeVisible();
    await m.moving.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(m.moving).toBeFocused();
    await pictures(page, "running", info.project.name);
    answers.letGo();
    await expect(m.answer).toContainText(TOO_SOON);
    expect(sent.n).toBe(1);
    await page.unrouteAll({ behavior: "wait" });
  });
});

test("a read that fails is said, with the focus on it, and beside the list", async ({ page }, info) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    await confirm(page);
    await expect(m.answer).toContainText("The items couldn't be read from QuickBooks or saved, so nothing moved. Try again in a little while.");
    await expect(page.getByText("The last read of QuickBooks didn't work")).toBeVisible();
    await expect(m.box).not.toBeChecked();
    await pictures(page, "failed", info.project.name);
  }, { triesReads: true });
});

test("once the store is in QuickBooks, its answer stays with the way to Store items and no press", async ({ page }, info) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    await done();
    await confirm(page);
    await expect(m.answer).toContainText("The store is in QuickBooks now. Check which items families see.");
    const open = page.getByRole("link", { name: "Open Store items" });
    await expect(open).toBeVisible();
    for (const gone of [m.box, m.go, m.changed, page.getByText("1 item will move", { exact: true }), page.getByText("there is nothing to move")]) await expect(gone).toHaveCount(0);
    await pictures(page, "done", info.project.name);
    await refresh(page); // drawn again, it stays
    await expect(m.answer).toContainText("The store is in QuickBooks now.");
    await open.click();
    await expect(page.getByRole("heading", { name: "Items from QuickBooks" })).toBeVisible();
    await page.goto(MOVE);
    await expect(page.getByText("This store is in QuickBooks already, so there is nothing to move.")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Move this store/ })).toHaveCount(0);
  });
});

test("with nothing to confirm it says so, with no press, and the list is full at every width", async ({ page }, info) => {
  await movable(async () => {
    const size = page.viewportSize()!;
    for (const width of info.project.name === "desktop" ? [1440, 1920] : [390]) {
      await page.setViewportSize({ width, height: size.height });
      await openMove(page);
      await expect(on(page).box).toBeEnabled();
      await expect(on(page).box).not.toBeChecked();
      await pictures(page, `ready-${width}`, info.project.name);
      await on(page).box.check();
      for (const text of ["standard", "large", "larger"]) {
        await page.evaluate((t) => { document.documentElement.dataset.text = t; }, text);
        const b = await on(page).go.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return { round: parseFloat(getComputedStyle(el).borderTopLeftRadius) >= r.height / 2, tall: r.height >= 48, clipped: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 };
        });
        expect.soft(b, `the press at ${width}px, ${text} text`).toEqual({ round: true, tall: true, clipped: false });
        expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `sideways scroll at ${width}px, ${text} text`).toBe(0);
      }
    }
    await page.setViewportSize(size);
    await sql`DELETE FROM setting WHERE key = ${LIST}`;
    await page.goto(MOVE);
    await expect(page.getByText("Press Read items from QuickBooks on Store items to see what would move.")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Move this store/ })).toHaveCount(0);
    await pictures(page, "nothing", info.project.name);
  });
});

/** Each way off the page (a reload stays), at each moment a press or a refresh can be at, and both pages after it. */
const WAYS = {
  "the way back": async (page: Page) => { await on(page).back.click(); await expect(page).toHaveURL(/\/staff\/store\/items$/); },
  Back: async (page: Page) => { await page.goBack(); await expect(page).toHaveURL(/\/staff\/store\/items$/); },
  "a reload": async (page: Page) => { await page.reload(); await expect(page).toHaveURL(/\/staff\/store\/items\/move$/); },
};
for (const way of Object.keys(WAYS) as (keyof typeof WAYS)[]) for (const when of ["while a press runs", "after its answer", "while a refresh is held"] as const) {
  test(`${way} works ${when}, and both pages then say how things stand`, async ({ page }) => {
    await movable(async () => {
      const m = on(page);
      await openMove(page);
      const answers = await hold(page, "answers"), data = when === "while a refresh is held" ? await hold(page, "page data") : null;
      await limited("too_soon");
      await confirm(page);
      await answers.asked; // the press has run on the server
      if (when !== "while a press runs") {
        answers.letGo();
        await expect(m.answer).toContainText(TOO_SOON);
      }
      if (data) { await refresh(page); await data.asked; } // under way, and held until after the page is left
      await rename("Hoodie, meanwhile");
      await WAYS[way](page);
      answers.letGo();
      data?.letGo();
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await page.goto("/staff/store/items");
      await expect(page.getByText("This store hasn't moved to QuickBooks yet")).toBeVisible();
      await expect(page.getByText("Hoodie, meanwhile", { exact: true }).first()).toBeVisible();
      await page.getByRole("link", { name: "Review moving this store" }).click();
      await expect(page.getByText("Hoodie, meanwhile", { exact: true })).toBeVisible(); // the list as it is now, to be confirmed
      await expect(m.box).not.toBeChecked();
      await expect(m.go).toHaveCount(0);
      await expect(m.changed).toHaveCount(0);
      await expect(page.getByText(TOO_SOON)).toHaveCount(0);
    });
  });
}
