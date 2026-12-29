import { test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { staffSessionCookie } from "./staff-session";
import { parentSessionCookie } from "./parent-session";
import { open, staffRoutes, visitsOf, withStore, type Visit } from "./staff-visits";
import { E2E_MESSAGE } from "./messages-seed";
import { E2E_VOLUNTEER } from "./volunteer-seed";
import { familyPages } from "./family-records";

// Pictures only, for the design review: nothing is checked, and a page that can't be opened is written down.
const DIR = "test-results/screenshots/review";
const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
const slug = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "home";
async function shoot(page: Page, name: string, full = true) {
  await settle(page);
  await page.screenshot({ path: `${DIR}/${name}.png`, fullPage: full });
  const contrast = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
  const m = await page.evaluate(() => ({ sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    small: [...document.querySelectorAll<HTMLElement>("a[href], button, input:not([type=hidden]), select, textarea")].filter((el) => el.getClientRects().length > 0 && !el.closest("[inert], dialog:not([open])"))
      .map((el) => { const r = el.getBoundingClientRect(); return { n: (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 60), w: Math.round(r.width), h: Math.round(r.height), t: el.tagName }; }).filter((x) => x.w < 48 || x.h < 40) }));
  writeFileSync(`${DIR}/${name}.json`, JSON.stringify({ url: page.url(), ...m, contrast: contrast.violations.flatMap((v) => v.nodes.map((n) => ({ target: n.target.join(" "), summary: n.failureSummary }))) }, null, 1));
}
for (const width of [390, 1440, 2560] as const) for (const scheme of ["light", "dark"] as const) {
  if (width === 2560 && scheme === "dark") continue;
  test(`pictures at ${width}, ${scheme}`, async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop", "it sizes its own windows");
    test.setTimeout(900_000);
    mkdirSync(DIR, { recursive: true });
    const failed: string[] = [];
    const make = async (cookie: ReturnType<typeof staffSessionCookie> | null) => {
      const c = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 1000 }, colorScheme: scheme, ...(width < 600 ? { isMobile: true, hasTouch: true } : {}) });
      if (cookie) await c.addCookies([cookie]);
      return c;
    };
    const tail = `${width}-${scheme}`;
    const staff = await make(staffSessionCookie());
    let page = await staff.newPage(); page.setDefaultTimeout(15_000);
    const extra: Visit[] = [{ path: "/staff/roster?show=inactive" }, { path: "/staff/roster?q=zzz" }, { path: "/staff/parents?show=all" }, { path: "/staff/store/orders?show=all" }, { path: "/staff/settings/quickbooks/setup" }];
    const visits = [...staffRoutes().flatMap((r) => visitsOf(r).slice(0, 2).map((v, i) => ({ v, n: `${slug(r)}${i ? `-${i}` : ""}` }))), ...extra.map((v) => ({ v, n: slug("path" in v ? v.path : "x") }))];
    for (const { v, n } of visits) {
      if (width === 2560 && !/roster|seasons|store|links|files|forms|recon|volunteer|parents/.test(n)) continue;
      try { await withStore("store" in v ? v.store : undefined, async () => { await open(page, v); await shoot(page, `${n}-${tail}`); }); } catch (e) { failed.push(`${n}: ${String(e).slice(0, 200)}`); }
    }
    const opened: [string, string, (p: Page) => Promise<unknown>][] = [
      ["open-files", "/staff/files", (p) => p.locator(".row-menu .menu-button").first().click()],
      ["open-orders", "/staff/store/orders", (p) => p.locator(".menu-show button").click()],
      ["open-order-row", "/staff/store/orders?show=all", (p) => p.locator(".row-menu .menu-button").first().click()],
      ["open-items", "/staff/store/items", (p) => p.locator(".row-menu .menu-button").last().click()],
      ["open-event", `/staff/volunteer/${E2E_VOLUNTEER.event}`, (p) => p.locator(".row-menu .menu-button").first().click()],
      ["open-guardian", await familyPages.roster("E2E-FAMILY"), (p) => p.locator(".row-menu .menu-button").last().click()],
    ];
    for (const [n, at, act] of opened) { try { await page.goto(at); await act(page); await shoot(page, `${n}-${tail}`, false); } catch (e) { failed.push(`${n}: ${String(e).slice(0, 200)}`); await page.close(); page = await staff.newPage(); page.setDefaultTimeout(15_000); } }
    try {
      await open(page, visitsOf("/staff/seasons/[id]")[0]!);
      const season = page.url().split("?")[0]!;
      for (const q of ["change=season", "add-step=1"]) { await page.goto(`${season}?${q}`); await shoot(page, `season-${slug(q)}-${tail}`, false); }
    } catch (e) { failed.push(String(e).slice(0, 200)); }
    await staff.close();
    if (width !== 2560) {
      const parent = await make(parentSessionCookie()); const p = await parent.newPage(); p.setDefaultTimeout(15_000);
      for (const at of ["/", "/more", "/season", "/forms", "/family", "/family/details", "/family/sign-in", "/messages", `/messages/${E2E_MESSAGE.id}`, "/calendar", "/display", "/payments", "/files", "/volunteer", "/store", "/store/bag"]) {
        try { await p.goto(at); await shoot(p, `parent-${slug(at)}-${tail}`); } catch (e) { failed.push(`${at}: ${String(e).slice(0, 200)}`); }
      }
      await parent.close();
      const none = await make(null); const q = await none.newPage();
      for (const at of ["/sign-in", "/sign-in/password", "/staff/sign-in"]) { try { await q.goto(at); await shoot(q, `out-${slug(at)}-${tail}`); } catch (e) { failed.push(`${at}: ${String(e).slice(0, 200)}`); } }
      await none.close();
    }
    writeFileSync(`${DIR}/failed-${tail}.txt`, failed.join("\n"));
  });
}
