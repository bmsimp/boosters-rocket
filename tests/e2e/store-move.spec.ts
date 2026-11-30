import { test, expect, type Locator, type Page } from "@playwright/test";
import postgres from "postgres";
import { staffSessionCookie } from "./staff-session";
import { E2E_STORE } from "./store-seed";
import { withoutQuickBooksTokens } from "./no-quickbooks-tokens";
import { ONLY_THIS_PORTAL, watchOutside } from "./only-this-portal";

/**
 * The page that moves the portal's store into QuickBooks (the store spec, section 9.5), at both widths: a press confirms
 * the list staff have looked at, and no other, once; its answer takes the focus once it is drawn; and the way back to
 * Store items, Back and a reload work at any moment, also while a refresh of the page is held, with both pages then
 * saying how things stand. The order of an answer, the page's data and what staff do is forced by holding what the
 * server answered, never by waiting.
 *
 * Every press runs with no QuickBooks token it could use, so nothing can reach Intuit or Boosters Rocket Connect
 * (./no-quickbooks-tokens.ts, which also checks that nothing was sent), and the browser asks only this portal
 * (./only-this-portal.ts): it is stopped by the read's limits, refused for want of the token, or finds that the store
 * is in QuickBooks already. What each test changes is put back after, also when it fails, but for `token_mode` (there). A move that works, a refusal and a list changed since are on the stub
 * (tests/integration/store-books-move.test.ts).
 */
const sql = postgres(process.env.DATABASE_URL!);
const REALM = "9130000000000001";
const PACE = "store.catalog.pace.quickbooks";
const LIST = "quickbooks.items.read";
const TOO_SOON = "Nothing moved, as QuickBooks was read less than a minute ago.";
const MOVE = "/staff/store/items/move";
test.afterAll(async () => { await sql.end(); });
test.use(ONLY_THIS_PORTAL);
let outside: string[];
test.beforeEach(async ({ context, baseURL }) => {
  outside = await watchOutside(context, baseURL!);
  await context.addCookies([staffSessionCookie()]);
});
test.afterEach(() => { expect(outside, "asked of anything but the portal").toEqual([]); });

/** The state of QuickBooks' reads, by the database's clock: staff's last began just now, or one is under way. */
const limited = (why: "too_soon" | "reading") => sql`INSERT INTO setting (key, value) SELECT ${PACE}, jsonb_build_object('scope', ${REALM}::text, 'triedAt', t, 'failures', 0, 'failed', false, 'okAt', t,
    'staffAt', CASE WHEN ${why === "too_soon"} THEN t END,
    'reading', CASE WHEN ${why === "reading"} THEN jsonb_build_object('id', 'e2e', 'until', to_char((clock_timestamp() + interval '4 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END)
  FROM (SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS t) AS now
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;

/** The shirt tied to a priced product and a whole list read, so there is a move to confirm: one item moves and two are hidden. */
async function movable(work: () => Promise<void>, o: { triesReads?: boolean } = {}) {
  const [hoodie] = await sql`SELECT name FROM store_item WHERE id = ${E2E_STORE.hoodie}`;
  const [where] = await sql`SELECT value FROM setting WHERE key = 'store.where'`;
  try {
    await sql`INSERT INTO qbo_item (qbo_id, name, type, active, unit_price_cents, realm_id) VALUES ('9301', 'Shirt sales', 'NonInventory', true, 1800, ${REALM})`;
    await sql`INSERT INTO setting (key, value) VALUES (${LIST}, ${sql.json({ realmId: REALM, at: new Date().toISOString() })}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await sql`INSERT INTO qbo_store_item (item_id, item_qbo_id, realm_id) VALUES (${E2E_STORE.shirt}, '9301', ${REALM})`;
    await withoutQuickBooksTokens(sql, work, o);
  } finally {
    await sql`UPDATE setting SET value = ${sql.json(where!.value as never)} WHERE key = 'store.where'`;
    await sql`UPDATE store_item SET name = ${hoodie!.name as string} WHERE id = ${E2E_STORE.hoodie}`;
    await sql`DELETE FROM qbo_store_item WHERE item_id = ${E2E_STORE.shirt}`;
    await sql`DELETE FROM qbo_item WHERE qbo_id = '9301' AND realm_id = ${REALM}`;
    await sql`DELETE FROM setting WHERE key IN (${PACE}, ${LIST})`;
  }
}

const on = (page: Page) => ({
  go: page.getByRole("button", { name: "Move this store and hide 2 items" }),
  moving: page.getByRole("button", { name: "Moving…" }),
  changed: page.getByText("This list has changed"),
  box: page.getByRole("checkbox", { name: "I've checked the new list" }),
  words: page.locator("label", { hasText: "I've checked the new list" }),
  back: page.getByRole("link", { name: "Back to Store items" }),
  /** The answer, where the focus is. */
  answer: page.locator("main .notice:focus"),
});
const rename = (name: string) => sql`UPDATE store_item SET name = ${name} WHERE id = ${E2E_STORE.hoodie}`;

/** Store items, then its own way to the page, as staff come to it. */
async function openMove(page: Page) {
  await page.goto("/staff/store/items");
  await page.getByRole("link", { name: "Review moving this store" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Move this store to QuickBooks" })).toBeVisible();
}

/**
 * Holds what the server answered on this page, so a press has run there and only its answer waits: each press's, or
 * each refresh of the page's data. `asked` settles once one is held; `letGo` lets all of them go, now and later.
 */
async function hold(page: Page, what: "answers" | "page data") {
  let asked!: () => void, letGo!: () => void;
  const isAsked = new Promise<void>((r) => { asked = r; }), gone = new Promise<void>((r) => { letGo = r; });
  await page.route((u) => u.pathname === MOVE, async (route) => {
    const r = route.request();
    const mine = what === "answers" ? r.method() === "POST" : r.method() === "GET" && r.headers()["rsc"] === "1";
    if (!mine) return route.fallback();
    const response = await route.fetch();
    asked();
    await gone;
    await route.fulfill({ response }).catch(() => undefined); // its page may be gone
  });
  return { asked: isAsked, letGo };
}
/** A refresh of the page's data, asked of Next's own router, as nothing on this page starts one by itself. */
const refresh = (page: Page) => page.evaluate(() => { (window as unknown as { next: { router: { refresh(): void } } }).next.router.refresh(); });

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
    await m.go.click();
    await expect(m.answer).toContainText(TOO_SOON);
    await expect(m.answer).toContainText(/Wait \d+ seconds? before you try again\./);
    await expect(m.changed).toHaveCount(0);
    await expect(m.go).toBeVisible();
    await pictures(page, "refused", info.project.name);

    for (const [why, name, words] of [["too_soon", "Hoodie, renamed", TOO_SOON], ["reading", "Hoodie, renamed again", "This try moved nothing, as QuickBooks is being read already. Reload the page in a minute to see where the store is."]] as const) {
      await rename(name); // a colleague's change, while this page is open
      await limited(why);
      await m.go.click();
      await expect(m.answer).toContainText(words);
      await expect(page.getByText(name, { exact: true })).toBeVisible(); // the new list, with the answer
      await expect(m.changed).toBeVisible();
      await expect(m.go).toHaveCount(0);
      await expect(m.box).not.toBeChecked();
      await pictures(page, why === "too_soon" ? "changed" : "changed-again", info.project.name);
      await page.getByRole("button", { name: "Go to the top of the list" }).click();
      await expect(page.locator("#move-top")).toBeFocused();
      await m.box.check();
      await expect(m.go).toBeVisible();
      await expect(m.box).toBeFocused();
      if (why === "too_soon") await pictures(page, "ticked", info.project.name);
    }
  });
});

test("a list that changes just after an answer takes the press away until it is checked", async ({ page }) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    const answers = await hold(page, "answers");
    await limited("too_soon");
    await m.go.click();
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

/** Counts this page's presses that reach the network. */
function presses(page: Page) {
  const sent = { n: 0 };
  page.on("request", (r) => { if (r.method() === "POST" && new URL(r.url()).pathname === MOVE) sent.n += 1; });
  return sent;
}
const TEXTS = ["standard", "large", "larger"];
const widths = (project: string) => (project === "desktop" ? [840, 1440, 1920] : [320, 390]);
const textSize = (page: Page, text: string) => page.evaluate((t) => { document.documentElement.dataset.text = t; }, text);
const toBottom = (page: Page) => page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
/** The page at its bottom, as an answer left it: with a list that changed, not yet checked. */
async function changedList(page: Page, name = "Hoodie, renamed") {
  await openMove(page);
  await limited("too_soon");
  await rename(name);
  await on(page).go.click();
  await expect(on(page).answer).toContainText(TOO_SOON);
  await expect(on(page).changed).toBeVisible();
  await toBottom(page);
}
/** The middle of something, on the screen. */
async function middle(of: Locator) {
  const r = (await of.boundingBox())!;
  return [r.x + r.width / 2, r.y + r.height / 2] as const;
}
type Slip = (page: Page, of: Locator) => Promise<void>;
const MOUSE: Record<string, Slip> = {
  "a double click": async (_page, of) => { await of.dblclick(); },
  "two quick clicks at one point": async (page, of) => { const [x, y] = await middle(of); await page.mouse.click(x, y); await page.mouse.click(x, y); },
  "two quick double clicks at one point": async (page, of) => { const [x, y] = await middle(of); await page.mouse.dblclick(x, y); await page.mouse.dblclick(x, y); },
};
/** A key held down repeats its keydown, then is let go once. */
const held = (key: string): Slip => async (page, of) => { await of.focus(); for (let i = 0; i < 6; i++) await page.keyboard.down(key); await page.keyboard.up(key); };
const KEYS: Record<string, Slip> = {
  "Enter twice": async (page, of) => { await of.focus(); await page.keyboard.press("Enter"); await page.keyboard.press("Enter"); },
  "a held Enter": held("Enter"),
  "a held Space": held("Space"),
};
const SLIPS: { name: string; of: "box" | "words"; slip: Slip }[] = [
  ...Object.entries(MOUSE).flatMap(([name, slip]) => (["box", "words"] as const).map((of) => ({ name: `${name} on the ${of}`, of, slip }))),
  ...Object.entries(KEYS).map(([name, slip]) => ({ name: `${name} on the box`, of: "box" as const, slip })),
];
for (const { name, of, slip } of SLIPS) {
  test(`${name} never reaches the press, which then runs once on its own`, async ({ page }) => {
    await movable(async () => {
      const m = on(page), ticks = name.startsWith("a held Space"); // one press of the key, however long
      await changedList(page);
      const sent = presses(page);
      await slip(page, m[of]);
      await expect(m.box).toBeChecked({ checked: ticks });
      if (of === "box") await expect(m.box).toBeFocused(); // a double click on a box's words selects them, and focuses nothing
      await expect(m.go).toHaveCount(ticks ? 1 : 0);
      await expect(m.moving).toHaveCount(0);
      expect(sent.n).toBe(0);
      // Had the slip started a press, however late its request, this one's would be the second.
      await m.box.setChecked(true);
      await m.go.click();
      await expect(m.moving).toHaveCount(0);
      await expect(m.answer).toContainText(TOO_SOON);
      expect(sent.n).toBe(1);
    });
  });
}

for (const tick of ["one click on the box", "one click on the words", "one Space on the box"] as const) {
  test(`${tick} ticks it, moves and sends nothing, and a double click on the press then runs it once`, async ({ page }) => {
    await movable(async () => {
      const m = on(page);
      await changedList(page);
      const sent = presses(page);
      const scrolled = await page.evaluate(() => window.scrollY), place = await m.box.boundingBox();
      if (tick === "one Space on the box") { await m.box.focus(); await page.keyboard.press("Space"); }
      else { const [x, y] = await middle(tick === "one click on the box" ? m.box : m.words); await page.mouse.click(x, y); }
      await expect(m.box).toBeChecked();
      await expect(m.box).toBeFocused();
      await expect(m.go).toBeVisible();
      await expect(page.getByText(TOO_SOON)).toBeVisible(); // the answer stays, so nothing moves
      expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
      expect(await m.box.boundingBox()).toEqual(place);
      expect(sent.n).toBe(0);
      const answers = await hold(page, "answers"), { x, y, height } = (await m.go.boundingBox())!;
      await m.go.dblclick();
      await answers.asked;
      await expect(m.moving).toBeVisible();
      expect(await m.moving.boundingBox()).toMatchObject({ x, y, height });
      await expect(m.box).toBeChecked();
      await expect(page).toHaveURL(new RegExp(`${MOVE}$`));
      answers.letGo();
      await expect(m.answer).toContainText(TOO_SOON);
      expect(sent.n).toBe(1);
      await page.unrouteAll({ behavior: "wait" });
    });
  });
}

/** What can be pressed within `r`, as it was on the screen, but the running press: what a second click there could hit. */
const pressable = (page: Page, r: { x: number; y: number; width: number; height: number }) => page.evaluate((r) => {
  const found = new Set<string>();
  for (let x = r.x + 1; x < r.x + r.width; x += 4) for (let y = r.y + 1; y < r.y + r.height; y += 4) {
    const el = document.elementFromPoint(x, y)?.closest("a, button, input, label, [tabindex='0'], [role=button]");
    if (el && el.textContent?.trim() !== "Moving…") found.add(`${el.tagName} ${el.textContent?.trim()}`);
  }
  return [...found];
}, r);
for (const list of ["first", "changed"] as const) {
  test(`nothing else that can be pressed is where the press was, once it runs, with a ${list} list, at every width and text size`, async ({ page }, info) => {
    test.setTimeout(180_000);
    await movable(async () => {
      const m = on(page), size = page.viewportSize()!;
      for (const width of widths(info.project.name)) for (const text of TEXTS) for (const place of ["bottom", "middle"] as const) {
        await page.setViewportSize({ width, height: size.height });
        if (list === "changed") { await changedList(page, `Hoodie, ${width} ${text} ${place}`); await m.box.check(); } else await openMove(page);
        await textSize(page, text);
        if (place === "bottom") await toBottom(page); else await m.go.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
        await limited("too_soon");
        const answers = await hold(page, "answers"), was = (await m.go.boundingBox())!;
        await page.mouse.click(was.x + was.width / 2, was.y + was.height / 2);
        await answers.asked;
        await expect(m.moving).toBeVisible();
        const now = (await m.moving.boundingBox())!, where = `${list} list, ${width}px, ${text} text, ${place}: ${JSON.stringify({ was, now })}`;
        info.annotations.push({ type: "press", description: where });
        expect.soft(await pressable(page, was), where).toEqual([]);
        answers.letGo();
        await expect(m.answer).toContainText(TOO_SOON);
        await page.unrouteAll({ behavior: "wait" });
      }
      await page.setViewportSize(size);
    });
  });
}

test("by the keyboard alone, Space ticks the box and Enter on the press runs it once", async ({ page }) => {
  await movable(async () => {
    const m = on(page);
    await changedList(page);
    const sent = presses(page);
    await m.box.focus();
    await page.keyboard.press("Space");
    await expect(m.box).toBeChecked();
    await page.keyboard.press("Tab"); // Go to the top of the list
    await page.keyboard.press("Tab");
    await expect(m.go).toBeFocused();
    expect(sent.n).toBe(0);
    await page.keyboard.press("Enter");
    await expect(m.moving).toHaveCount(0);
    await expect(m.answer).toContainText(TOO_SOON);
    expect(sent.n).toBe(1);
  });
});

test("every change unticks the box, one back to an earlier list too", async ({ page }) => {
  await movable(async () => {
    const m = on(page), [{ name: first }] = await sql<[{ name: string }]>`SELECT name FROM store_item WHERE id = ${E2E_STORE.hoodie}`;
    await openMove(page);
    await expect(m.changed).toHaveCount(0);
    for (const name of ["Hoodie, renamed", first, "Hoodie, renamed", first]) {
      await rename(name);
      await refresh(page);
      await expect(page.getByText(name, { exact: true })).toBeVisible();
      await expect(m.changed).toBeVisible();
      await expect(m.box).not.toBeChecked();
      await expect(m.go).toHaveCount(0);
      await m.box.check();
      await expect(m.go).toBeVisible();
    }
  });
});

for (const how of ["a page of its own", "a page whose size changes while it is open"] as const) {
  test(`ticking moves nothing, and the press is below the box, its words and their notice, on ${how}`, async ({ page }, info) => {
    test.setTimeout(120_000);
    await movable(async () => {
      const m = on(page), size = page.viewportSize()!, notice = page.locator("main .notice", { has: m.box });
      const sizes = widths(info.project.name).flatMap((width) => TEXTS.map((text) => ({ width, text })));
      if (how !== "a page of its own") { await changedList(page); sizes.push(...[...sizes].reverse()); }
      for (const { width, text } of sizes) {
        await page.setViewportSize({ width, height: size.height });
        if (how === "a page of its own") await changedList(page, `Hoodie, ${width} ${text}`);
        await textSize(page, text);
        await toBottom(page);
        const state = () => page.evaluate(() => ({ scrolled: window.scrollY, tall: document.documentElement.scrollHeight }));
        const [box, words, around, before] = [(await m.box.boundingBox())!, (await m.words.boundingBox())!, (await notice.boundingBox())!, await state()];
        const [x, y] = await middle(m.box);
        await page.mouse.click(x, y);
        await expect(m.box).toBeChecked();
        const press = (await m.go.boundingBox())!;
        const where = `${how}, ${width}px, ${text} text: box ${box.y} to ${box.y + box.height}, words to ${words.y + words.height}, notice to ${around.y + around.height}, press from ${press.y}`;
        info.annotations.push({ type: "place", description: where });
        expect.soft(Math.min(box.height, words.height), where).toBeGreaterThanOrEqual(48);
        for (const r of [box, words, around]) expect.soft(press.y, where).toBeGreaterThanOrEqual(r.y + r.height);
        expect.soft(await m.box.boundingBox(), where).toEqual(box);
        expect.soft(await state(), where).toEqual(before);
        expect.soft((await pressable(page, words)).filter((w) => w !== "INPUT " && w !== "LABEL I've checked the new list"), where).toEqual([]);
        await m.box.uncheck();
      }
      await page.setViewportSize(size);
    });
  });
}

test("a press runs once, however it is pressed, and says it is running", async ({ page }, info) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    const answers = await hold(page, "answers");
    let sent = 0;
    page.on("request", (r) => { if (r.method() === "POST" && new URL(r.url()).pathname === MOVE) sent += 1; });
    await limited("too_soon");
    await m.go.evaluate((el: HTMLElement) => { el.click(); el.click(); });
    await answers.asked;
    await expect(m.moving).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByText("The move can't be undone, and leaving this page doesn't cancel it once it starts.")).toBeVisible();
    await m.moving.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(m.moving).toBeFocused();
    await pictures(page, "running", info.project.name);
    answers.letGo();
    await expect(m.answer).toContainText(TOO_SOON);
    expect(sent).toBe(1);
    await page.unrouteAll({ behavior: "wait" });
  });
});

test("a read that fails is said, with the focus on it, and beside the list", async ({ page }, info) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    await m.go.click();
    await expect(m.answer).toContainText("The items couldn't be read from QuickBooks or saved, so nothing moved. Try again in a little while.");
    await expect(page.getByText("The last read of QuickBooks didn't work")).toBeVisible();
    await expect(m.go).toBeVisible();
    await pictures(page, "failed", info.project.name);
  }, { triesReads: true });
});

test("once the store is in QuickBooks, its answer stays with the way to Store items and no press", async ({ page }, info) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    await sql`UPDATE setting SET value = ${sql.json({ where: "quickbooks" })} WHERE key = 'store.where'`; // a colleague's move, just before
    await m.go.click();
    await expect(m.answer).toContainText("The store is in QuickBooks now. Check which items families see.");
    const open = page.getByRole("link", { name: "Open Store items" });
    await expect(open).toBeVisible();
    for (const gone of [m.go, m.changed, page.getByText("1 item will move", { exact: true }), page.getByText("there is nothing to move")]) await expect(gone).toHaveCount(0);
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
      await pictures(page, `ready-${width}`, info.project.name);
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
      await m.go.click();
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
      await expect(m.go).toBeVisible();
      await expect(m.changed).toHaveCount(0);
      await expect(page.getByText(TOO_SOON)).toHaveCount(0);
    });
  });
}
