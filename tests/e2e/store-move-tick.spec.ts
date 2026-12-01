import { test, expect, type Locator, type Page } from "@playwright/test";
import { ONLY_THIS_PORTAL } from "./only-this-portal";
import { answerOf, changedList, CONFIRM, confirm, done, hold, limited, middle, movable, MOVE, on, openMove, pictures, pressable, presses, refresh, rename, sql, start, TEXTS, textSize, toBottom, TOO_SOON, widths } from "./store-move-page";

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
async function tryNow(page: Page, sent: { n: number; to: string[] }, n: number) {
  const m = on(page);
  await m.box.setChecked(true);
  await m.go.click();
  await expect(m.moving).toHaveCount(0);
  await expect(m.go).toHaveCount(0); // its answer took its tick
  expect(sent.to).toEqual(Array(n).fill(`POST ${CONFIRM}`)); // none anywhere else, and no server action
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
      const lose = (u: URL) => u.pathname === CONFIRM;
      if (kind === "lost") {
        await page.route(lose, async (route) => { // the server has answered, and its answer never comes
          if (route.request().method() !== "POST") return route.fallback();
          await route.fetch();
          await route.abort();
        });
      }
      await confirm(page);
      await expect(m.answer).toContainText({ "too soon": TOO_SOON, reading: "QuickBooks is being read already, so we can't tell yet whether the store will move.", changed: TOO_SOON, failed: "so nothing moved", lost: "We couldn't confirm whether the store moved." }[kind]);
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

/** The page's data for other pages held, as on a slow connection, so a link pressed stays on its way until `letGo`. */
async function holdPages(page: Page) {
  let letGo!: () => void;
  const gone = new Promise<void>((r) => { letGo = r; }), held = { n: 0 };
  await page.route((u) => u.pathname.startsWith("/staff"), async (route) => {
    if (route.request().headers()["rsc"] !== "1") return route.fallback();
    held.n += 1;
    await gone;
    await route.fallback().catch(() => undefined); // its page may be gone
  });
  return { letGo, held };
}
for (const behind of ["a link's page on its way", "a refresh on its way"] as const) {
  test(`at once: the press asks for its request with ${behind}, and it alone`, async ({ page }, info) => {
    await movable(async () => {
      const m = on(page), pages = await holdPages(page);
      await page.goto(MOVE);
      await limited("too_soon");
      await m.box.check();
      const sent = presses(page);
      if (behind === "a refresh on its way") await refresh(page);
      else await page.locator("nav a:visible", { hasText: info.project.name === "phone" ? "Season" : "Volunteering" }).first().click();
      await expect.poll(() => pages.held.n).toBeGreaterThan(0);
      await m.go.click();
      await expect(m.answer).toContainText(TOO_SOON); // the server has answered, and nothing held has been let go
      expect(sent.to).toEqual([`POST ${CONFIRM}`]);
      pages.letGo();
      if (behind !== "a refresh on its way") await expect(page).not.toHaveURL(new RegExp(`${MOVE}$`));
      else await expect(m.answer).toContainText(TOO_SOON);
      expect(sent.n).toBe(1);
    });
  });
}

/** Each thing someone might do to take the tick back, checked after each: a second one would put it back. */
async function tryToUntick(page: Page) {
  const m = on(page);
  const tries: Record<string, () => Promise<unknown>> = {
    "a click on the box": async () => page.mouse.click(...(await middle(m.box))),
    "a click on its words": async () => page.mouse.click(...(await middle(m.words))),
    Space: async () => { await m.box.focus(); await page.keyboard.press("Space"); },
    Enter: async () => { await m.box.focus(); await page.keyboard.press("Enter"); },
    "a held Space": async () => { await m.box.focus(); for (let i = 0; i < 4; i++) await page.keyboard.down("Space"); await page.keyboard.up("Space"); },
    "the page's own click on the box": () => m.box.evaluate((el: HTMLInputElement) => { el.click(); }),
    "the page's own click on its words": () => m.words.evaluate((el: HTMLElement) => { el.click(); }),
  };
  for (const [what, attempt] of Object.entries(tries)) {
    await attempt();
    expect(await m.box.isChecked(), what).toBe(true);
  }
  await m.box.focus();
}
test("locked: while a press runs, the box stays ticked and keeps the focus, by mouse and keyboard", async ({ page }, info) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    await limited("too_soon");
    const answers = await hold(page, "answers"), sent = presses(page);
    await confirm(page);
    await answers.asked;
    await expect(m.moving).toBeFocused();
    await expect(m.box).toHaveAttribute("aria-disabled", "true");
    expect(await m.box.evaluate((el: HTMLInputElement) => el.disabled)).toBe(false); // or it would lose the focus
    await m.box.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await tryToUntick(page);
    await expect(m.box).toBeChecked();
    await expect(m.box).toBeFocused();
    await expect(m.moving).toBeVisible();
    expect(await m.box.evaluate((el) => getComputedStyle(el).cursor)).toBe("not-allowed");
    await pictures(page, "locked", info.project.name);
    answers.letGo();
    await expect(m.answer).toContainText(TOO_SOON);
    await expect(m.box).not.toHaveAttribute("aria-disabled", "true");
    expect(await m.box.evaluate((el) => getComputedStyle(el).cursor)).toBe("pointer"); // as every other box's
    await unticked(page);
    expect(sent.to).toEqual([`POST ${CONFIRM}`]);
    await page.unrouteAll({ behavior: "wait" });
  });
});
test.describe("by touch", () => {
  test.use({ hasTouch: true });
  test("locked: while a press runs, the box stays ticked, by touch", async ({ page }) => {
    await movable(async () => {
      const m = on(page);
      await openMove(page);
      await limited("too_soon");
      await expect(m.box).toBeEnabled();
      await m.box.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
      await page.touchscreen.tap(...(await middle(m.words)));
      await expect(m.box).toBeChecked();
      const answers = await hold(page, "answers"), sent = presses(page);
      await page.touchscreen.tap(...(await middle(m.go)));
      await answers.asked;
      for (const of of [m.box, m.words]) { await page.touchscreen.tap(...(await middle(of))); expect(await m.box.isChecked()).toBe(true); }
      answers.letGo();
      await expect(m.answer).toContainText(TOO_SOON);
      await unticked(page);
      expect(sent.n).toBe(1);
      await page.unrouteAll({ behavior: "wait" });
    });
  });
});

test("once: presses in the same moment, and while one runs, make one request", async ({ page }) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    await limited("too_soon");
    const answers = await hold(page, "answers"), sent = presses(page);
    await m.box.check();
    await page.evaluate(() => { const go = [...document.querySelectorAll("button")].find((b) => /^Move this store/.test(b.textContent ?? ""))!; go.click(); go.click(); go.click(); });
    await answers.asked;
    await m.moving.evaluate((el: HTMLElement) => { el.click(); });
    expect(sent.to).toEqual([`POST ${CONFIRM}`]);
    answers.letGo();
    await expect(m.answer).toContainText(TOO_SOON);
    expect(sent.n).toBe(1);
    await page.unrouteAll({ behavior: "wait" });
  });
});

test("kept page: one shown again after a press says we can't tell, with no tick or press, whatever comes late", async ({ page }) => {
  await movable(async () => {
    const m = on(page), unknown = "We couldn't confirm whether the store moved. Reload the page to see where it is now.";
    for (const events of [["pagehide", "pageshow"], ["pageshow"]]) {
      await openMove(page);
      await limited("too_soon");
      const answers = await hold(page, "answers"), sent = presses(page);
      await confirm(page);
      await answers.asked;
      await page.evaluate((types) => { for (const t of types) window.dispatchEvent(new PageTransitionEvent(t, { persisted: true })); }, events);
      await expect(m.answer).toContainText(unknown);
      await unticked(page);
      await pressUnseen(page);
      answers.letGo();
      await page.unrouteAll({ behavior: "wait" }); // what was held has been handed to the page, if it still waits for it
      const drawn = page.waitForResponse((r) => new URL(r.url()).pathname === MOVE && r.request().headers()["rsc"] === "1");
      await refresh(page);
      await (await drawn).finished();
      await expect(page.getByText("1 item will move", { exact: true })).toBeVisible();
      await expect(page.getByText(unknown)).toBeVisible();
      await expect(page.getByText("Nothing moved")).toHaveCount(0);
      await unticked(page);
      expect(sent.to).toEqual([`POST ${CONFIRM}`]);
      sent.stop();
    }
  });
});

test("still here: a refresh while a press runs doesn't drop it, and its own comes only after the answer", async ({ page }) => {
  await movable(async () => {
    const m = on(page);
    await openMove(page);
    await limited("too_soon");
    const answers = await hold(page, "answers"), sent = presses(page);
    const drawn = { n: 0 };
    let failed = 0;
    page.on("request", (r) => { if (r.headers()["rsc"] === "1" && !r.headers()["next-router-prefetch"] && new URL(r.url()).pathname === MOVE) drawn.n += 1; });
    page.on("requestfailed", (r) => { if (new URL(r.url()).pathname === CONFIRM) failed += 1; });
    await confirm(page);
    await answers.asked;
    expect(drawn.n).toBe(0);
    await rename("Hoodie, meanwhile");
    await refresh(page);
    await expect(page.getByText("Hoodie, meanwhile", { exact: true })).toBeVisible();
    await expect(m.moving).toBeVisible();
    const before = drawn.n;
    expect(failed).toBe(0);
    answers.letGo();
    await expect(m.answer).toContainText(TOO_SOON);
    await expect.poll(() => drawn.n).toBeGreaterThan(before);
    await unticked(page);
    expect(sent.n).toBe(1);
    expect(failed).toBe(0);
    await page.unrouteAll({ behavior: "wait" });
  });
});

for (const kind of ["a redirect", "a page of words", "another page's JSON"] as const) {
  test(`not ours: ${kind} for an answer is never taken for one, or asked for again`, async ({ page }, info) => {
    await movable(async () => {
      await openMove(page);
      const sent = presses(page);
      let asked = 0;
      await page.route((u) => u.pathname === "/staff/elsewhere", async (route) => { asked += 1; await route.fulfill({ status: 200, json: { ok: true, message: "Moved." } }); });
      await page.route((u) => u.pathname === CONFIRM, (route) => route.fulfill(
        kind === "a redirect" ? { status: 307, headers: { location: "/staff/elsewhere" } }
          : kind === "a page of words" ? { status: 502, contentType: "text/html", body: "<h1>Bad gateway</h1>" }
            : { status: 200, json: { ok: true, done: "yes" } }));
      await confirm(page);
      await expect(on(page).answer).toContainText("We couldn't confirm whether the store moved.");
      await unticked(page);
      if (kind === "a page of words") await pictures(page, "unknown", info.project.name);
      expect(asked).toBe(0);
      expect(sent.to.filter((x) => x !== `POST ${CONFIRM}`)).toEqual([]);
      expect(sent.n).toBe(1);
    });
  });
}

const LEAVING: Record<string, (page: Page, phone: boolean) => Promise<unknown>> = {
  "a menu link": async (page, phone) => { await page.locator("nav a:visible", { hasText: phone ? "Season" : "Volunteering" }).first().click(); await expect(page).not.toHaveURL(new RegExp(`${MOVE}$`)); },
  "the way back": async (page) => { await on(page).back.click(); await expect(page).toHaveURL(/\/store\/items$/); },
  Back: (page) => page.goBack(),
  "a reload": (page) => page.reload(),
  "closing the tab": (page) => page.close(),
};
for (const [name, leave] of Object.entries(LEAVING)) {
  test(`already there: a press the server has goes on there once, after ${name}`, async ({ page }, info) => {
    await movable(async () => {
      const tries = async () => (await sql<[{ n: number }]>`SELECT count(*)::int AS n FROM audit_log WHERE action = 'money.items.read.failed'`)[0].n;
      const was = await tries(), sent = presses(page), server = await sql.reserve();
      try {
        // Held in the running server, before its read begins: at the lock every read of the books' items takes first.
        await server`SELECT pg_advisory_lock(hashtext('booster.store.catalog.pace.quickbooks'))`;
        await openMove(page);
        await confirm(page);
        await expect.poll(async () => (await sql<[{ n: number }]>`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`)[0].n).toBe(1);
        await leave(page, info.project.name === "phone");
        expect(await tries()).toBe(was);
      } finally {
        await server`SELECT pg_advisory_unlock(hashtext('booster.store.catalog.pace.quickbooks'))`;
        server.release();
      }
      // It went on to its read, which is refused for want of a token, once.
      await expect.poll(tries).toBe(was + 1);
      await expect.poll(async () => (await sql<[{ value: { reading: unknown } }]>`SELECT value FROM setting WHERE key = 'store.catalog.pace.quickbooks'`)[0]?.value.reading ?? null).toBeNull();
      expect(await tries()).toBe(was + 1);
      expect(sent.to).toEqual([`POST ${CONFIRM}`]);
    }, { triesReads: true });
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
