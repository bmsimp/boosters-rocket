import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import { staffSessionCookie } from "./staff-session";
import { refresh } from "./store-move-page";

/**
 * What a person sees while the server's answer is still on its way (issues #197, #198, #199 and #190), at each
 * project's width. Each test holds the answer itself, so the timing is always the bad one: a page keeps its title, a
 * Drawer closes at once, a press is sent at once, and Esc doesn't close a dialog whose press is running.
 */
const sql = postgres(process.env.DATABASE_URL!);
test.afterAll(async () => { await sql.end(); });
test.beforeEach(async ({ context }) => { await context.addCookies([staffSessionCookie()]); });

const GALLERY = "/staff/settings/design-system";
const SETUP = "/staff/settings/quickbooks/setup?step=app";
/** Long enough for what was let through to be drawn, were it going to be. */
const SETTLE_MS = 1_000;

/** Holds every request that `mine` picks until `letGo`, which lets them through, or drops them unsent with `drop`. */
async function hold(page: Page, mine: (r: { method: string; rsc: boolean; action: boolean }) => boolean) {
  let end!: (how: "go" | "drop") => void;
  const ended = new Promise<"go" | "drop">((r) => { end = r; }), held = { n: 0 };
  await page.route((u) => u.pathname.startsWith("/staff"), async (route) => {
    const r = route.request(), h = r.headers();
    if (!mine({ method: r.method(), rsc: h["rsc"] === "1", action: h["next-action"] !== undefined })) return route.fallback();
    held.n += 1;
    await (await ended === "go" ? route.fallback() : route.abort()).catch(() => undefined); // its page may be gone
  });
  return { held, letGo: () => end("go"), drop: () => end("drop") };
}
const pageData = (r: { method: string; rsc: boolean }) => r.method === "GET" && r.rsc;

/** Puts back the seed's choice of how to connect. */
const ownApp = () => sql`UPDATE qbo_connection SET connect_mode = 'own_app'`;
async function chooseRelay(page: Page) {
  await page.getByRole("radio", { name: /^Connect through Boosters Rocket/ }).check();
  return page.getByRole("button", { name: "Save this choice" });
}

test("a page drawn again after a press keeps its title while the new one is still coming", async ({ page }) => {
  // The answer to a press is let through up to its title, and the rest held: a slow connection, cut at the worst place.
  await page.addInitScript(() => {
    const w = window as unknown as { titles: string[]; titleHeld: boolean; letTitleGo: () => void };
    w.titles = []; w.titleHeld = false;
    const gone = new Promise<void>((r) => { w.letTitleGo = r; });
    const real = window.fetch;
    window.fetch = async (input, init) => {
      const res = await real(input, init);
      if (init?.method !== "POST" || !res.headers.get("content-type")?.startsWith("text/x-component")) return res;
      const text = await res.text(), at = text.indexOf(JSON.stringify(document.title));
      if (at < 0) throw new Error("the answer holds no title");
      const cut = text.lastIndexOf("\n", at) + 1, bytes = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        async start(c) {
          c.enqueue(bytes.encode(text.slice(0, cut)));
          w.titles.push(document.title);
          new MutationObserver(() => { w.titles.push(document.title); }).observe(document, { childList: true, subtree: true, characterData: true });
          w.titleHeld = true;
          await gone;
          c.enqueue(bytes.encode(text.slice(cut)));
          c.close();
        },
      });
      return new Response(body, { status: res.status, headers: res.headers });
    };
  });
  try {
    await page.goto(SETUP);
    const title = await page.title();
    expect(title).not.toBe("");
    const save = await chooseRelay(page);
    await save.click();
    await page.waitForFunction(() => (window as unknown as { titleHeld: boolean }).titleHeld);
    await page.waitForTimeout(SETTLE_MS);
    const titles = () => page.evaluate(() => [...new Set((window as unknown as { titles: string[] }).titles)]);
    expect(await titles(), "while its title is held").toEqual([title]);
    await page.evaluate(() => { (window as unknown as { letTitleGo: () => void }).letTitleGo(); });
    await expect(save).toHaveCount(0);
    expect(await titles(), "once it has arrived").toEqual([title]);
  } finally {
    await ownApp();
  }
});

test("a page's first load brings its title in its head", async ({ page }) => {
  const html = await (await page.request.get(GALLERY)).text();
  expect(html.indexOf("<title>")).toBeGreaterThan(0);
  expect(html.indexOf("<title>")).toBeLessThan(html.indexOf("</head>"));
});

// Every Drawer is the one in src/app/components/ui/sheet.tsx: a plain one, one that docks, and one with a real form.
for (const { at, param, label } of [
  { at: GALLERY, param: "ds-drawer", label: "Change the event" },
  { at: GALLERY, param: "ds-dock", label: "Change the shift" },
  { at: "/staff/volunteer", param: "cutoff", label: "Change the cut-off" },
]) {
  test(`a Drawer closes at once while the page is being read again: ${label}`, async ({ page }) => {
    const opener = page.getByRole("link", { name: label }), drawer = page.getByRole("dialog", { name: label });
    const shut = async (how: string) => {
      await expect(drawer, how).toBeHidden();
      await expect(page, how).not.toHaveURL(new RegExp(`[?&]${param}=`));
      await expect(page.locator("html"), how).not.toHaveClass(/sheet-open/);
    };
    await page.goto(`${at}?${param}=1`); // opened by its address: Close replaces it
    await expect(drawer).toBeVisible();
    const read = await hold(page, pageData);
    await refresh(page);
    await expect.poll(() => read.held.n).toBeGreaterThan(0);
    await drawer.getByRole("link", { name: "Close" }).click();
    await shut("Close");
    await opener.click(); // opened by its button: Esc and Back go back a step
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await shut("Esc");
    await expect(opener).toBeFocused();
    await opener.click();
    await expect(drawer).toBeVisible();
    await page.goBack();
    await shut("Back");
    read.letGo();
    await page.unrouteAll({ behavior: "wait" });
    await page.waitForTimeout(SETTLE_MS);
    await shut("once the page is read");
    await opener.click();
    await expect(drawer).toBeVisible();
  });
}

test("a press goes at once while a link's page is loading, and the person stays to see its answer", async ({ page }, info) => {
  try {
    const pages = await hold(page, pageData);
    await page.goto(SETUP);
    const save = await chooseRelay(page);
    const link = page.locator("nav a:visible", { hasText: info.project.name === "phone" ? "Season" : "Volunteering" }).first();
    await link.click();
    await expect.poll(() => pages.held.n).toBeGreaterThan(0);
    let sent = 0;
    page.on("request", (r) => { if (r.headers()["next-action"] !== undefined) sent += 1; });
    await save.click();
    await expect(save).toHaveCount(0); // answered, and nothing held has been let go
    expect(sent).toBe(1);
    expect((await sql`SELECT connect_mode FROM qbo_connection`).map((r) => r.connect_mode)).toEqual(["relay"]);
    pages.letGo();
    await page.unrouteAll({ behavior: "wait" });
    await page.waitForTimeout(SETTLE_MS);
    await expect(page).toHaveURL(new RegExp(`${SETUP.replace("?", "\\?")}$`));
    await expect(page.getByRole("radio", { name: /^Connect through Boosters Rocket/ })).toBeChecked();
    expect(sent).toBe(1);
    await link.click(); // the link still works, pressed again
    await expect(page).not.toHaveURL(/quickbooks\/setup/);
  } finally {
    await ownApp();
  }
});

test("a ConfirmDialog stays while its press runs, whatever Esc does, and closes on Esc after", async ({ page }) => {
  await page.goto("/staff/settings/quickbooks");
  const press = await hold(page, (r) => r.action); // held, then dropped: it never reaches the server
  await page.getByRole("button", { name: "Disconnect QuickBooks" }).click();
  const dialog = page.getByRole("dialog", { name: "Disconnect QuickBooks?" });
  await dialog.getByRole("button", { name: "Disconnect QuickBooks" }).click();
  await expect.poll(() => press.held.n).toBe(1);
  const stays = async (where: string) => {
    for (let i = 1; i <= 3; i++) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(100);
      expect(await dialog.evaluate((d) => d.matches("dialog:modal")), `Esc ${i}, ${where}`).toBe(true);
    }
    await expect(dialog.getByRole("button", { name: "Disconnecting…" })).toBeVisible();
  };
  await stays("the focus on its button");
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
  await stays("the focus outside it");
  press.drop();
  await expect(dialog.getByText("That didn't go through.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator("html")).not.toHaveClass(/sheet-open/);
});
