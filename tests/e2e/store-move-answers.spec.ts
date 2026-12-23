import { test, expect, type Page } from "@playwright/test";
import { ONLY_THIS_PORTAL } from "./only-this-portal";
import { answerOf, aSecondLater, changedList, CONFIRM, confirm, done, ended, hold, limited, movable, MOVE, on, openMove, pictures, refresh, sql, start, toBottom, TOO_SOON, underWay } from "./store-move-page";

/**
 * What the page that moves the portal's store says around a press (issue #185): an old answer goes when the next press
 * starts, a page loaded while a press runs says so, and the answer of a move that worked stays, whatever is turned off
 * or clicked just after it. ./store-move-page.ts says what keeps every press from QuickBooks, and the browser on this
 * portal. Whose read counts as a press is on the stub (tests/integration/store-books-move.test.ts).
 */
test.use(ONLY_THIS_PORTAL);
start(test);

const READING = "QuickBooks is being read already, so we can't tell yet whether the store will move.";
const MOVED = "The store is in QuickBooks now. Check which items families see.";
const list = (page: Page) => page.getByText("1 item will move", { exact: true });
/** Where everything on the page is: each part of it, and the footer. */
const places = (page: Page) => page.evaluate(() => ({ scrolled: window.scrollY, tall: document.documentElement.scrollHeight,
  parts: [...document.querySelectorAll("main > *, footer")].map((el) => { const r = el.getBoundingClientRect(); return [el.tagName, Math.round(r.top), Math.round(r.height)]; }) }));
/** Draws the page again, and waits until its new data has come. */
async function drawnAgain(page: Page) {
  const data = page.waitForResponse((r) => new URL(r.url()).pathname === MOVE && r.request().headers()["rsc"] === "1");
  await refresh(page);
  await (await data).finished();
}

test("a second try: the first answer goes at once, nothing on the page moves, and its own answer takes the focus", async ({ page }) => {
  await movable(async () => {
    const m = on(page);
    await changedList(page); // an answer, with a notice below it
    await m.box.check();
    await m.go.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect(answerOf(page)).toBeVisible();
    const before = await places(page), answers = await hold(page, "answers");
    await limited("reading");
    await m.go.click();
    await expect(m.moving).toBeVisible();
    await expect(answerOf(page)).toBeHidden();
    await answers.asked;
    await expect(answerOf(page)).toBeHidden();
    expect(await places(page)).toEqual(before);
    answers.letGo();
    await expect(m.answer).toContainText(READING); // the one with the focus
    await expect(page.getByText(TOO_SOON)).toHaveCount(0);
    await page.unrouteAll({ behavior: "wait" });
  });
});

test("a second answer with the same words as the first takes the focus as well", async ({ page }) => {
  await movable(async () => {
    const m = on(page), unknown = "We couldn't confirm whether the store moved. Reload the page to see where it is now.";
    await openMove(page);
    await page.route((u) => u.pathname === CONFIRM, (route) => route.fulfill({ status: 502, contentType: "text/html", body: "<h1>Bad gateway</h1>" }));
    for (let n = 0; n < 2; n++) {
      await confirm(page);
      await expect(m.moving).toHaveCount(0);
      await expect(m.answer).toContainText(unknown); // the one with the focus
    }
  });
});

test("a page loaded while a confirmed press runs says so, with no box or press, and once it ends says how things stand", async ({ page }, info) => {
  await movable(async () => {
    const m = on(page), noPress = async () => {
      await expect(page.getByRole("checkbox")).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Mov(e this store|ing…)/, includeHidden: true })).toHaveCount(0);
      await expect(list(page)).toHaveCount(0);
    };
    await openMove(page);
    await underWay("press");
    await page.reload();
    await expect(m.mayBeMoving).toBeVisible();
    await noPress();
    await pictures(page, "may-be-moving", info.project.name);
    await ended();
    await page.reload();
    await expect(list(page)).toBeVisible();
    await expect(m.mayBeMoving).toHaveCount(0);
    await expect(m.box).toBeEnabled();
    // It moved the store meanwhile.
    await underWay("press");
    await page.reload();
    await expect(m.mayBeMoving).toBeVisible();
    await done();
    await ended();
    await page.reload();
    await expect(page.getByText("This store is in QuickBooks already, so there is nothing to move.")).toBeVisible();
    await noPress();
  });
});

test("a read that is no press, and a press's claim past its end, say nothing", async ({ page }) => {
  await movable(async () => {
    const m = on(page);
    for (const [whose, minutes] of [["read", 4], ["press", -1]] as const) {
      await underWay(whose, minutes);
      await page.goto(MOVE);
      await expect(list(page)).toBeVisible();
      await expect(m.box).toBeEnabled();
      await expect(m.mayBeMoving).toHaveCount(0);
    }
  });
});

test("the page that made the press says Moving…, not the notice, and its list coming back is no change, but needs a new tick", async ({ page }) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    await limited("too_soon");
    const answers = await hold(page, "answers");
    await confirm(page);
    await answers.asked;
    await underWay("press");
    await drawnAgain(page);
    await expect(list(page)).toHaveCount(0); // drawn as it is while a press runs
    await expect(m.moving).toBeVisible();
    await expect(m.mayBeMoving).toHaveCount(0);
    answers.letGo();
    await expect(m.answer).toContainText(TOO_SOON);
    await expect(m.mayBeMoving).toBeVisible(); // another press runs, which that answer doesn't say
    await expect(m.box).toHaveCount(0);
    await ended();
    await drawnAgain(page);
    await expect(list(page)).toBeVisible();
    await expect(m.changed).toHaveCount(0);
    await expect(m.mayBeMoving).toHaveCount(0);
    await expect(m.box).not.toBeChecked();
    await expect(m.go).toHaveCount(0);
    await page.unrouteAll({ behavior: "wait" });
  });
});

test("an answer that says QuickBooks is being read isn't said again by the notice", async ({ page }) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    await underWay("press"); // a colleague's, since this page was drawn
    await confirm(page);
    await expect(m.answer).toContainText(READING);
    await expect(list(page)).toHaveCount(0); // the page is drawn again, with that press under way
    await expect(m.box).toHaveCount(0);
    await expect(m.answer).toContainText(READING);
    await expect(m.mayBeMoving).toHaveCount(0);
  });
});

test("with QuickBooks turned off just after a move that worked, its answer stays", async ({ page }) => {
  await movable(async () => {
    const m = on(page), [was] = await sql`SELECT value FROM setting WHERE key = 'plugins.on'`;
    const drawn = { n: 0 };
    page.on("request", (r) => { if (r.headers()["rsc"] === "1" && new URL(r.url()).pathname === MOVE) drawn.n += 1; });
    await openMove(page);
    await done();
    const answers = await hold(page, "answers");
    try {
      await confirm(page);
      await answers.asked; // the store has moved
      await sql`UPDATE setting SET value = '["documenso"]'::jsonb WHERE key = 'plugins.on'`;
      const before = drawn.n;
      answers.letGo();
      await expect(m.answer).toContainText(MOVED);
      await page.evaluate(() => fetch("/offline.html").then((r) => r.text())); // whatever the answer made the page ask for was asked before this
      expect(drawn.n).toBe(before);
      await expect(m.answer).toContainText(MOVED);
      await expect(page.getByRole("link", { name: "Open Store items" })).toBeVisible();
      await expect(page.getByRole("heading", { level: 1, name: "Move this store to QuickBooks" })).toBeVisible();
      await expect(page.getByText("This happens at once and can't be undone.")).toHaveCount(0); // it has happened
    } finally {
      await sql`UPDATE setting SET value = ${sql.json(was!.value as never)} WHERE key = 'plugins.on'`;
    }
    await page.unrouteAll({ behavior: "wait" });
  });
});

for (const place of ["bottom", "middle"] as const) {
  test(`a second click just after a move that worked opens nothing, and a later press does (${place})`, async ({ page }) => {
    await movable(async () => {
      const m = on(page);
      await openMove(page);
      await done();
      await m.box.check();
      if (place === "bottom") await toBottom(page); else await m.go.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
      const answers = await hold(page, "answers"), was = (await m.go.boundingBox())!;
      const at = [was.x + was.width / 2, was.y + was.height / 2] as const;
      await page.mouse.click(...at);
      await answers.asked;
      // The click again, the moment the answer is drawn: where Move was, and on each link it could have landed on.
      await page.evaluate(([x, y]) => {
        const w = window as unknown as { second: Promise<string[]> };
        w.second = new Promise((resolve) => {
          new MutationObserver((_, watch) => {
            const open = [...document.querySelectorAll<HTMLElement>("main a")].find((a) => a.textContent === "Open Store items");
            if (!open || document.querySelector("main input[type=checkbox]")) return;
            watch.disconnect();
            const hit = [document.elementFromPoint(x!, y!) as HTMLElement | null, open, document.querySelector<HTMLElement>("footer a")];
            const opened: string[] = [];
            for (const el of hit) { // whether the browser would have gone on to open it
              // A press of the mouse would take the focus from the answer, and the click would open the link.
              for (const type of ["mousedown", "click"]) if (el?.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }))) opened.push(`${type} ${el.tagName} ${el.textContent}`);
            }
            resolve(opened);
          }).observe(document, { subtree: true, childList: true });
        });
      }, at);
      answers.letGo();
      expect(await page.evaluate(() => (window as unknown as { second: Promise<string[]> }).second)).toEqual([]);
      await expect(page).toHaveURL(new RegExp(`${MOVE}$`));
      await expect(m.answer).toContainText(MOVED); // and it has the focus
      await page.unrouteAll({ behavior: "wait" });
      await aSecondLater(page);
      await page.getByRole("link", { name: "Open Store items" }).click();
      await expect(page.getByRole("heading", { name: "Items from QuickBooks" })).toBeVisible();
    });
  });
}
