import { test, expect, type Locator, type Page } from "@playwright/test";
import { ONLY_THIS_PORTAL } from "./only-this-portal";
import { answerOf, changedList, confirm, done, hold, limited, middle, movable, MOVE, on, openMove, pressable, presses, refresh, rename, start, TEXTS, textSize, toBottom, TOO_SOON, widths } from "./store-move-page";

/**
 * The tick of the page that moves the portal's store into QuickBooks: no list is confirmed without its own, the first
 * one too. Nothing here depends on "This list has changed", or waits for the page to be ready. ./store-move-page.ts says
 * what keeps every press from QuickBooks, and the browser on this portal.
 */
test.use(ONLY_THIS_PORTAL);
start(test);

/** No list has a press, or a ticked box, until it is ticked. */
async function unticked(page: Page) {
  const m = on(page);
  await expect(m.box).toHaveCount(1);
  await expect(m.box).not.toBeChecked();
  await expect(m.go).toHaveCount(0);
}
/** The press as it is in the page, seen or not, pressed by the page's own code. */
const pressUnseen = (page: Page) => page.evaluate(() => { [...document.querySelectorAll("button")].find((b) => /^Move this store/.test(b.textContent ?? ""))!.click(); });
/** One deliberate try: it makes `n` presses in all, so a press anything started before it, however late, would show. */
async function tryNow(page: Page, sent: { n: number }, n: number) {
  const m = on(page);
  await m.box.setChecked(true);
  await m.go.click();
  await expect(m.moving).toHaveCount(0);
  await expect(m.go).toHaveCount(0); // its answer took its tick
  expect(sent.n).toBe(n);
}

/**
 * Watches every change of the page from its first byte on, for a press or a ticked box beside a list that wasn't ticked.
 * The hoodie's name ("Hoodie-A") tells the lists apart. `tick()` says the one on the page now is about to be ticked,
 * which lasts until another is drawn, and so not for the same one drawn again after that.
 */
async function watched(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { watch: { may: string | null; faults: string[]; lists: string[] } };
    w.watch = { may: null, faults: [], lists: [] };
    const look = () => {
      const list = document.querySelector("main")?.textContent?.match(/Hoodie-\w/)?.[0] ?? null;
      if (list === null) return;
      if (w.watch.lists.at(-1) !== list) { w.watch.lists.push(list); if (w.watch.may !== list) w.watch.may = null; }
      const go = [...document.querySelectorAll("main button")].find((b) => /^Move this store/.test(b.textContent ?? ""));
      const box = document.querySelector<HTMLInputElement>("main input[type=checkbox]");
      const shown = [go && getComputedStyle(go).visibility === "visible" ? "the press" : "", box?.checked ? "a ticked box" : ""].filter(Boolean);
      if (shown.length > 0 && w.watch.may !== list) w.watch.faults.push(`${shown.join(" and ")} with ${list}`);
    };
    new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  return {
    tick: async () => {
      await page.evaluate(() => { const w = window as unknown as { watch: { may: string | null; lists: string[] } }; w.watch.may = w.watch.lists.at(-1)!; });
      await on(page).box.check();
      await expect(on(page).go).toBeVisible();
    },
    expectNone: async () => expect(await page.evaluate(() => (window as unknown as { watch: { faults: string[] } }).watch.faults)).toEqual([]),
  };
}
/** Holds the page's scripts until `letGo`, so what the server drew is on the screen and nothing on it works yet. */
async function holdScripts(page: Page) {
  let letGo!: () => void;
  const gone = new Promise<void>((r) => { letGo = r; });
  await page.route((u) => u.pathname.startsWith("/_next/static/") && u.pathname.endsWith(".js"), async (route) => { await gone; await route.fallback(); });
  return letGo;
}

test("null start: the first list has no press until it is ticked", async ({ page }) => {
  await movable(async () => {
    await openMove(page);
    const sent = presses(page);
    await unticked(page);
    await limited("too_soon");
    await pressUnseen(page);
    await tryNow(page, sent, 1);
  });
});

test("every change: no list is ever beside a press or a ticked box without its own tick, refreshed before and after the page works", async ({ page }) => {
  await movable(async () => {
    const watch = await watched(page), letGo = await holdScripts(page);
    await rename("Hoodie-A");
    await page.goto(MOVE, { waitUntil: "commit" });
    await expect(page.getByText("Hoodie-A", { exact: true })).toBeVisible(); // as the server drew it
    await rename("Hoodie-B");
    letGo();
    // Asked in every frame until Next's router takes it, whatever else of the page works yet: before then it isn't there,
    // or says so in an error event (React hands on what a transition throws).
    await page.waitForFunction(() => {
      const router = (window as unknown as { next?: { router?: { refresh(): void } } }).next?.router;
      if (!router) return false;
      let taken = true;
      const refused = (e: ErrorEvent) => { taken = false; e.preventDefault(); };
      window.addEventListener("error", refused);
      try { router.refresh(); } catch { taken = false; }
      window.removeEventListener("error", refused);
      return taken;
    }, null, { polling: "raf" });
    await expect(page.getByText("Hoodie-B", { exact: true })).toBeVisible();
    await unticked(page);
    for (const list of ["Hoodie-A", "Hoodie-B", "Hoodie-C", "Hoodie-B"]) {
      await watch.tick();
      await rename(list);
      await refresh(page);
      await expect(page.getByText(list, { exact: true })).toBeVisible();
      await unticked(page);
      await watch.expectNone();
    }
  });
});

test("change and back: a list that is drawn again after another needs a new tick", async ({ page }) => {
  await movable(async () => {
    const watch = await watched(page);
    await rename("Hoodie-A");
    await openMove(page);
    const sent = presses(page);
    await limited("too_soon");
    await watch.tick();
    for (const list of ["Hoodie-B", "Hoodie-A"]) {
      await rename(list);
      await refresh(page);
      await expect(page.getByText(list, { exact: true })).toBeVisible();
    }
    await unticked(page);
    await pressUnseen(page);
    await watch.expectNone();
    await tryNow(page, sent, 1);
  });
});

test("handler: the press does nothing without a tick, before one, after it is taken back and after a change", async ({ page }) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    const sent = presses(page);
    await limited("too_soon");
    await m.box.check();
    await m.box.uncheck();
    await pressUnseen(page);
    await m.box.check();
    await rename("Hoodie, renamed");
    await refresh(page);
    await expect(page.getByText("Hoodie, renamed", { exact: true })).toBeVisible();
    await unticked(page);
    await pressUnseen(page);
    await tryNow(page, sent, 1);
  });
});

for (const kind of ["too soon", "reading", "changed", "failed", "lost"] as const) {
  test(`answer: each one but a move's takes the tick (${kind})`, async ({ page }) => {
    await movable(async () => {
      const m = on(page);
      await openMove(page);
      const sent = presses(page);
      if (kind !== "failed") await limited(kind === "reading" ? "reading" : "too_soon");
      if (kind === "changed") await rename("Hoodie, renamed");
      const lose = (u: URL) => u.pathname === MOVE;
      if (kind === "lost") {
        await page.route(lose, async (route) => { // the server has answered, and its answer never comes
          if (route.request().method() !== "POST") return route.fallback();
          await route.fetch();
          await route.abort();
        });
      }
      await confirm(page);
      await expect(m.answer).toContainText({ "too soon": TOO_SOON, reading: "This try moved nothing", changed: TOO_SOON, failed: "so nothing moved", lost: "We couldn't confirm whether the store moved." }[kind]);
      await unticked(page);
      await pressUnseen(page);
      if (kind === "changed") await expect(page.getByText("Hoodie, renamed", { exact: true })).toBeVisible();
      await unticked(page);
      await expect(m.moving).toHaveCount(0);
      expect(sent.n).toBe(1);
      if (kind === "lost") await page.unroute(lose);
      await limited("too_soon");
      await tryNow(page, sent, 2);
    }, { triesReads: kind === "failed" });
  });
}

test("answer: a move's leaves neither the box nor the press", async ({ page }) => {
  await movable(async () => {
    await openMove(page);
    const sent = presses(page);
    await done();
    await confirm(page);
    await expect(on(page).answer).toContainText("The store is in QuickBooks now.");
    for (const gone of [on(page).box, page.getByRole("checkbox"), page.getByRole("button", { name: /^Move this store/, includeHidden: true })]) await expect(gone).toHaveCount(0);
    expect(sent.n).toBe(1);
  });
});

for (const kind of ["refused", "refused again", "changed", "changed again"] as const) {
  test(`second click: one after the answer has come presses nothing (${kind})`, async ({ page }, info) => {
    test.setTimeout(120_000);
    await movable(async () => {
      const m = on(page), again = kind.endsWith("again"), text = answerOf(page);
      for (const size of TEXTS) for (const place of ["bottom", "middle"] as const) {
        if (again) await changedList(page, `Hoodie, before ${size} ${place}`); else await openMove(page);
        await textSize(page, size);
        await m.box.check();
        if (place === "bottom") await toBottom(page); else await m.go.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
        await limited("too_soon");
        if (kind.startsWith("changed")) await rename(`Hoodie-${size}-${place}`);
        const sent = presses(page), was = (await m.go.boundingBox())!;
        await page.mouse.move(was.x + was.width / 2, was.y + was.height / 2);
        await page.mouse.down();
        await page.mouse.up();
        await expect(m.moving).toHaveCount(0); // its answer has come
        await expect(text).toBeVisible();
        await page.mouse.down();
        await page.mouse.up();
        if (kind.startsWith("changed")) await expect(page.getByText(`Hoodie-${size}-${place}`, { exact: true })).toBeVisible();
        const where = `${info.project.name}, ${kind}, ${size} text, ${place}`;
        await expect(m.box, where).not.toBeChecked(); // nor did it tick the box
        await expect(m.go, where).toHaveCount(0);
        expect((await pressable(page, was)).filter((x) => /^INPUT|^LABEL|^BUTTON Move/.test(x)), where).toEqual([]);
        await tryNow(page, sent, 2);
        sent.stop();
      }
    });
  });
}

test("second click: none at any moment from the press to its answer and the new list presses again", async ({ page }) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    const sent = presses(page);
    await limited("too_soon");
    await rename("Hoodie, renamed");
    await m.box.check();
    // The press again in each of the page's own tasks, until the answer and the new list are drawn and for 200 more.
    await page.evaluate(() => new Promise<void>((resolve) => {
      const go = [...document.querySelectorAll("button")].find((b) => /^Move this store/.test(b.textContent ?? ""))!, channel = new MessageChannel();
      let left = 200;
      channel.port1.onmessage = () => {
        go.click();
        if (document.querySelector("main .notice:focus") && document.querySelector("main")!.textContent!.includes("Hoodie, renamed")) left -= 1;
        if (left > 0) channel.port2.postMessage(0); else resolve();
      };
      channel.port2.postMessage(0);
    }));
    await unticked(page);
    await tryNow(page, sent, 2);
  });
});

const AGAIN: Record<string, (page: Page) => Promise<unknown>> = {
  "a reload": (page) => page.reload(),
  "a fresh page": (page) => page.goto(MOVE),
  "leaving and Back": async (page) => { await on(page).back.click(); await expect(page).toHaveURL(/\/store\/items$/); await page.goBack(); },
  "Back and Forward": async (page) => { await page.goBack(); await expect(page).toHaveURL(/\/store\/items$/); await page.goForward(); },
  // Next's own navigation, which puts the page away and makes it again from its router's cache.
  "a remount, by Next's router and Back": async (page) => {
    await page.evaluate(() => { (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push("/staff/store/orders"); });
    await expect(page.getByRole("heading", { level: 1, name: "Store orders" })).toBeVisible();
    await page.goBack();
  },
};
for (const [name, go] of Object.entries(AGAIN)) {
  test(`again: ${name} starts with no tick`, async ({ page }) => {
    await movable(async () => {
      const m = on(page);
      await openMove(page);
      await limited("too_soon");
      await m.box.check();
      await expect(m.go).toBeVisible();
      await go(page);
      await expect(page).toHaveURL(new RegExp(`${MOVE}$`));
      await expect(page.getByRole("heading", { level: 1, name: "Move this store to QuickBooks" })).toBeVisible();
      await unticked(page);
      const sent = presses(page);
      await pressUnseen(page);
      await unticked(page);
      await tryNow(page, sent, 1);
    });
  });
}

for (const event of ["pagehide", "pageshow"] as const) {
  test(`kept page: the browser keeping it for Back, or showing it again, takes the tick at once (${event})`, async ({ page }) => {
    await movable(async () => {
      const m = on(page);
      await openMove(page);
      await m.box.check();
      await expect(m.go).toBeVisible();
      // What the browser's back/forward cache tells the page, and how it stands before anything else can happen.
      const left = await page.evaluate((type) => {
        window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }));
        const go = [...document.querySelectorAll("button")].find((b) => /^Move this store/.test(b.textContent ?? ""))!;
        return { checked: document.querySelector<HTMLInputElement>("main input[type=checkbox]")!.checked, press: getComputedStyle(go).visibility };
      }, event);
      expect(left).toEqual({ checked: false, press: "hidden" });
      await unticked(page);
    });
  });
}

test("server's box: it can't be ticked before the page works", async ({ page }) => {
  await movable(async () => {
    const m = on(page), letGo = await holdScripts(page);
    await page.goto(MOVE, { waitUntil: "commit" });
    await expect(m.words).toBeVisible();
    await expect(m.box).toBeDisabled();
    await m.box.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    for (const of of [m.box, m.words]) await page.mouse.click(...(await middle(of)));
    await unticked(page);
    letGo();
    await expect(m.box).toBeEnabled();
    await unticked(page);
  });
});

test("brought back: a tick the browser gives the server's box is gone once the page works", async ({ page }) => {
  await movable(async () => {
    const m = on(page), letGo = await holdScripts(page);
    await page.goto(MOVE, { waitUntil: "commit" });
    await expect(m.words).toBeVisible();
    await m.box.evaluate((el: HTMLInputElement) => { el.checked = true; }); // what a browser that brings forms back does
    letGo();
    await unticked(page);
    const sent = presses(page);
    await pressUnseen(page);
    await limited("too_soon");
    await tryNow(page, sent, 1);
  });
});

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
for (const list of ["first", "changed"] as const) for (const { name, of, slip } of SLIPS) {
  test(`slip: ${name} of a ${list} list never reaches the press, which then runs once on its own`, async ({ page }) => {
    await movable(async () => {
      const m = on(page), ticks = name.startsWith("a held Space"); // one press of the key, however long
      if (list === "changed") await changedList(page); else await openMove(page);
      await limited("too_soon");
      await expect(m.box).toBeEnabled(); // the mouse's points are taken from the page, not from a control it waits for
      await toBottom(page);
      const sent = presses(page);
      await slip(page, m[of]);
      await expect(m.box).toBeChecked({ checked: ticks });
      if (of === "box") await expect(m.box).toBeFocused(); // a double click on a box's words selects them, and focuses nothing
      await expect(m.go).toHaveCount(ticks ? 1 : 0);
      await expect(m.moving).toHaveCount(0);
      expect(sent.n).toBe(0);
      await tryNow(page, sent, 1);
    });
  });
}

for (const tick of ["one click on the box", "one click on the words", "one Space on the box"] as const) {
  test(`on purpose: ${tick} ticks it, moves and sends nothing, and a double click on the press then runs it once`, async ({ page }) => {
    await movable(async () => {
      const m = on(page);
      await changedList(page);
      await expect(m.box).toBeEnabled();
      await toBottom(page);
      const sent = presses(page);
      const scrolled = await page.evaluate(() => window.scrollY), place = await m.box.boundingBox();
      if (tick === "one Space on the box") { await m.box.focus(); await page.keyboard.press("Space"); }
      else await page.mouse.click(...(await middle(tick === "one click on the box" ? m.box : m.words)));
      await expect(m.box).toBeChecked();
      await expect(m.box).toBeFocused();
      await expect(m.go).toBeVisible();
      expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
      expect(await m.box.boundingBox()).toEqual(place);
      expect(sent.n).toBe(0);
      const answers = await hold(page, "answers"), { x, y, height } = (await m.go.boundingBox())!;
      await m.go.dblclick();
      await answers.asked;
      await expect(m.moving).toBeVisible();
      expect(await m.moving.boundingBox()).toMatchObject({ x, y, height });
      await expect(page).toHaveURL(new RegExp(`${MOVE}$`));
      answers.letGo();
      await expect(m.answer).toContainText(TOO_SOON);
      expect(sent.n).toBe(1);
      await page.unrouteAll({ behavior: "wait" });
    });
  });
}

test("on purpose: by the keyboard alone, Space ticks the box and Enter on the press runs it once", async ({ page }) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    await limited("too_soon");
    const sent = presses(page);
    await expect(m.box).toBeEnabled();
    await m.box.focus();
    await page.keyboard.press("Space");
    await expect(m.box).toBeChecked();
    await page.keyboard.press("Tab");
    await expect(m.go).toBeFocused();
    expect(sent.n).toBe(0);
    await page.keyboard.press("Enter");
    await expect(m.moving).toHaveCount(0);
    await expect(m.answer).toContainText(TOO_SOON);
    expect(sent.n).toBe(1);
    await unticked(page);
  });
});

for (const list of ["first", "changed"] as const) {
  test(`layout: once the press runs, nothing else that can be pressed is where it was, with a ${list} list, at every width and text size`, async ({ page }) => {
    test.setTimeout(180_000);
    await movable(async () => {
      const m = on(page), size = page.viewportSize()!;
      for (const width of widths(test.info().project.name)) for (const text of TEXTS) for (const place of ["bottom", "middle"] as const) {
        await page.setViewportSize({ width, height: size.height });
        if (list === "changed") await changedList(page, `Hoodie, ${width} ${text} ${place}`); else await openMove(page);
        await textSize(page, text);
        await m.box.check();
        if (place === "bottom") await toBottom(page); else await m.go.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
        await limited("too_soon");
        const answers = await hold(page, "answers"), was = (await m.go.boundingBox())!;
        await page.mouse.click(was.x + was.width / 2, was.y + was.height / 2);
        await answers.asked;
        await expect(m.moving).toBeVisible();
        expect.soft(await pressable(page, was), `${list} list, ${width}px, ${text} text, ${place}`).toEqual([]);
        answers.letGo();
        await expect(m.answer).toContainText(TOO_SOON);
        await page.unrouteAll({ behavior: "wait" });
      }
      await page.setViewportSize(size);
    });
  });
}

for (const list of ["first", "changed"] as const) for (const how of ["a page of its own", "a page whose size changes while it is open"] as const) {
  test(`layout: ticking moves nothing, and the press is below the box and its words, with a ${list} list, on ${how}`, async ({ page }, info) => {
    test.setTimeout(120_000);
    await movable(async () => {
      const m = on(page), size = page.viewportSize()!, fresh = how === "a page of its own";
      const open = (name: string) => (list === "changed" ? changedList(page, name) : openMove(page));
      const sizes = widths(info.project.name).flatMap((width) => TEXTS.map((text) => ({ width, text })));
      if (!fresh) { await open("Hoodie, renamed"); sizes.push(...[...sizes].reverse()); }
      for (const { width, text } of sizes) {
        await page.setViewportSize({ width, height: size.height });
        if (fresh) await open(`Hoodie, ${width} ${text}`);
        await textSize(page, text);
        await expect(m.box).toBeEnabled();
        await toBottom(page);
        // Under a long answer and notice, the box may be above the screen there.
        if ((await m.box.boundingBox())!.y < 64) await m.box.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
        const state = () => page.evaluate(() => ({ scrolled: window.scrollY, tall: document.documentElement.scrollHeight }));
        const [box, words, before] = [(await m.box.boundingBox())!, (await m.words.boundingBox())!, await state()];
        await page.mouse.click(...(await middle(m.box)));
        await expect(m.box).toBeChecked();
        const press = (await m.go.boundingBox())!;
        const where = `${width}px, ${text} text: box ${box.y} to ${box.y + box.height}, words to ${words.y + words.height}, press from ${press.y}`;
        info.annotations.push({ type: "place", description: where });
        expect.soft(Math.min(box.height, words.height), where).toBeGreaterThanOrEqual(48);
        for (const r of [box, words]) expect.soft(press.y, where).toBeGreaterThanOrEqual(r.y + r.height);
        expect.soft(await m.box.boundingBox(), where).toEqual(box);
        expect.soft(await state(), where).toEqual(before);
        expect.soft((await pressable(page, words)).filter((w) => !/^(INPUT |LABEL I've checked)/.test(w)), where).toEqual([]);
        await m.box.uncheck();
      }
      await page.setViewportSize(size);
    });
  });
}
