import { test, expect, type Page } from "@playwright/test";
import { familyPages } from "./family-records";
import { E2E_LENT } from "./lent-seed";
import { parentSessionCookie } from "./parent-session";
import { menuButton, menuEntry } from "./row-menu";
import { staffSessionCookie } from "./staff-session";
import { open, staffRoutes, visitsOf, withStore } from "./staff-visits";
import { E2E_VOLUNTEER } from "./volunteer-seed";

// What the owner's UX review of 2026-12-28 asked of every page, measured in a browser (issues #514 to #517;
// docs/agents/ui.md): a page's gaps, its cards' edges, its choices' widths, where a table's status labels and its rows'
// buttons start, and how high a season's first step stands. Nothing here changes data.

/** The parts of a page as they are drawn, top to bottom: the main's own children, and those of a wrapper that holds cards. */
function parts(main: Element) {
  const out: { what: string; card: boolean; top: number; bottom: number; left: number; right: number }[] = [];
  const walk = (box: Element) => {
    for (const e of box.children) {
      const s = getComputedStyle(e), r = e.getBoundingClientRect();
      if (e.tagName === "DIALOG" || s.display === "none" || s.position === "absolute" || s.position === "fixed" || r.height === 0) continue;
      if (s.display === "contents") { walk(e); continue; }
      // Cards in columns (the Overview, a settings page, an email's editor) are one part of the page, their own gaps read below.
      const card = e.matches(".box, .notice, .overview-cards, .settings-columns, .email-edit");
      if (!card && (e.matches("div, form")) && e.querySelector(":scope > .box, :scope > * > .box")) { walk(e); continue; }
      out.push({ what: `${e.tagName.toLowerCase()}.${e.className} "${(e.textContent ?? "").trim().slice(0, 30)}"`, card, top: r.top, bottom: r.bottom, left: r.left, right: r.right });
    }
  };
  walk(main);
  return out;
}
/** Two cards one over the other inside those columns, with the space between them. */
function columnGaps() {
  return [...document.querySelectorAll("main :is(.overview-cards, .settings-columns, .email-edit, .email-edit > .stack)")].flatMap((g) => {
    const cards = [...g.children].map((c) => ({ words: (c.textContent ?? "").trim().slice(0, 30), r: c.getBoundingClientRect() })).filter((c) => c.r.height > 0);
    return cards.flatMap((a) => cards.filter((b) => b.r.top >= a.r.bottom - 1 && Math.abs(b.r.left - a.r.left) <= 1).sort((x, y) => x.r.top - y.r.top).slice(0, 1)
      .map((b) => ({ gap: b.r.top - a.r.bottom, a: a.words, b: b.words, row: Math.max(...cards.filter((c) => Math.abs(c.r.top - a.r.top) <= 1).map((c) => c.r.bottom)) - a.r.bottom })));
  });
}
/** Between one card and the next, 24px, and nowhere else. */
async function gapProblems(page: Page, where: string): Promise<string[]> {
  const all = await page.locator("main").first().evaluate(parts), wrong: string[] = [];
  // A card shorter than its row's tallest leaves more under it.
  for (const g of await page.evaluate(columnGaps)) if (Math.abs(g.gap - g.row - 24) > 1) wrong.push(`${where}: ${Math.round(g.gap * 10) / 10}px between "${g.a}" and "${g.b}" in its columns`);
  for (let i = 1; i < all.length; i++) {
    const [a, b] = [all[i - 1]!, all[i]!];
    if (!a.card || !b.card || b.top < a.bottom) continue;
    if (Math.abs(b.top - a.bottom - 24) > 1) wrong.push(`${where}: ${Math.round((b.top - a.bottom) * 10) / 10}px between ${a.what} and ${b.what}`);
  }
  return wrong;
}

test("the cards of every staff page stand 24px apart and share both edges, at 1440, 1920 and 2560", async ({ browser }, info) => {
  test.skip(info.project.name !== "desktop", "the three widths are set here");
  test.setTimeout(600_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies([staffSessionCookie()]);
  const page = await context.newPage(), problems: string[] = [];
  for (const visit of staffRoutes().flatMap(visitsOf)) await withStore("store" in visit ? visit.store : undefined, async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const where = await open(page, visit);
    await expect(page.getByRole("heading", { level: 1 }), where).toBeVisible();
    problems.push(...await gapProblems(page, where));
    for (const width of [1440, 1920, 2560]) {
      await page.setViewportSize({ width, height: 1000 });
      const cards = (await page.locator("main").first().evaluate(parts)).filter((p) => p.card);
      for (const c of cards.slice(1)) {
        if (Math.abs(c.left - cards[0]!.left) > 1 || Math.abs(c.right - cards[0]!.right) > 1) problems.push(`${where} at ${width}: ${c.what} runs ${Math.round(c.left)} to ${Math.round(c.right)}, the first card ${Math.round(cards[0]!.left)} to ${Math.round(cards[0]!.right)}`);
      }
    }
  });
  expect(problems, problems.join("\n")).toEqual([]);
  await context.close();
});

test("the cards of parent and sign-in pages stand 24px apart", async ({ page, context }) => {
  test.setTimeout(120_000);
  const problems: string[] = [];
  for (const at of ["/sign-in", "/sign-in/password"]) { await page.goto(at); problems.push(...await gapProblems(page, at)); }
  await context.addCookies([parentSessionCookie()]);
  for (const at of ["/season", "/forms", "/family", "/messages", "/display", "/payments", "/files", "/volunteer", "/family/details"]) {
    await page.goto(at);
    await expect(page.getByRole("heading", { level: 1 }), at).toBeVisible();
    problems.push(...await gapProblems(page, at));
  }
  expect(problems, problems.join("\n")).toEqual([]);
});

test("a choice of two or three has equal parts, which stay as they are when another is chosen, and fills a phone's width", async ({ page, context }, info) => {
  await context.addCookies([staffSessionCookie(), parentSessionCookie()]);
  const sizes = () => page.locator(".connected-options").first().evaluate((g) => ({ width: g.getBoundingClientRect().width, room: (() => { const at = g.closest(".box, main")!, s = getComputedStyle(at); return at.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight); })(), parts: [...g.children].map((c) => { const r = c.getBoundingClientRect(); return { left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) }; }) }));
  for (const [at, other] of [["/staff/roster", "/staff/roster?show=inactive"], ["/staff/parents", "/staff/parents?show=all"], ["/staff/calendar", "/staff/calendar?show=past"], ["/calendar", "/calendar?view=month"]] as const) {
    await page.goto(at);
    const one = await sizes();
    expect(one.parts.length, at).toBeGreaterThanOrEqual(2);
    for (const p of one.parts) {
      expect(Math.abs(p.width - one.parts[0]!.width), `${at}: ${JSON.stringify(one.parts)}`).toBeLessThanOrEqual(1);
      expect(p.height, at).toBeGreaterThanOrEqual(48);
    }
    if (info.project.name === "phone") expect(Math.abs(one.width - one.room), `${at} fills its card or the page`).toBeLessThanOrEqual(1);
    await page.goto(other);
    expect((await sizes()).parts, `${other} next to ${at}`).toEqual(one.parts);
  }
});

test("a choice of four or more is one button whose menu works by keyboard", async ({ page, context }, info) => {
  await context.addCookies([staffSessionCookie()]);
  await page.goto("/staff/store/orders");
  const button = page.locator(".menu-show button");
  await expect(button).toHaveText(/^Show:/);
  await button.focus();
  await page.keyboard.press("ArrowDown");
  const entries = page.getByRole("menuitem");
  await expect(entries.first()).toBeFocused();
  await expect(page.locator('[role="menuitem"][aria-current="page"]:visible')).toHaveCount(1);
  for (const h of await entries.evaluateAll((all) => all.map((e) => e.getBoundingClientRect().height))) expect(h).toBeGreaterThanOrEqual(48);
  await page.keyboard.press("End");
  await expect(entries.last()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(entries).toHaveCount(0);
  await expect(button).toBeFocused();
  if (info.project.name === "phone") {
    const [b, m] = [(await button.boundingBox())!, (await page.locator("main").boundingBox())!];
    expect(b.width).toBeGreaterThan(m.width - 48);
  }
  await page.keyboard.press("Enter");
  await expect(entries.first()).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\?show=/);
});

test("every status label in a table starts its column, at one edge", async ({ page, context }, info) => {
  test.skip(info.project.name !== "desktop", "on a phone each record is a tile");
  test.setTimeout(120_000);
  await context.addCookies([staffSessionCookie()]);
  let labels = 0;
  for (const at of ["/staff/parents?show=all", "/staff/links", "/staff/messages", `/staff/lent/${E2E_LENT.jacket}`, "/staff/store/items", "/staff/roster?show=all", "/staff/forms", "/staff/fundraising", await familyPages.roster("E2E-FAMILY")]) {
    await page.goto(at);
    const found = await page.locator("main").evaluate((main) => {
      const wrong: string[] = []; let n = 0;
      for (const table of main.querySelectorAll("table")) {
        const edges = new Map<number, number>();
        for (const badge of table.querySelectorAll<HTMLElement>("tbody .badge")) {
          const cell = badge.closest<HTMLTableCellElement>("td, th"), r = badge.getBoundingClientRect();
          if (!cell || badge.closest("dialog") || r.width === 0) continue;
          n++;
          const column = cell.cellIndex, at = edges.get(column);
          if (at === undefined) edges.set(column, r.left);
          else if (Math.abs(at - r.left) > 1) wrong.push(`${badge.textContent} at ${Math.round(r.left)}, the first in its column at ${Math.round(at)}`);
          if (Math.abs(r.left - cell.getBoundingClientRect().left - parseFloat(getComputedStyle(cell).paddingLeft)) > 1) wrong.push(`${badge.textContent} doesn't start its cell`);
        }
      }
      return { wrong, n };
    });
    labels += found.n;
    expect(found.wrong, at).toEqual([]);
  }
  expect(labels).toBeGreaterThan(5);
});

test("every row's menu is one button, as wide as the next row's and at the same edge, and a gray entry does nothing", async ({ page, context }) => {
  test.setTimeout(120_000);
  await context.addCookies([staffSessionCookie()]);
  for (const at of ["/staff/files", "/staff/store/items", "/staff/store/orders?show=all", "/staff/forms", "/staff/reconciliation", `/staff/volunteer/${E2E_VOLUNTEER.event}`, await familyPages.roster("E2E-FAMILY")]) {
    await page.goto(at);
    const wrong = await page.locator("main").evaluate((main) => {
      const out: string[] = [];
      for (const table of main.querySelectorAll("table")) {
        const all = [...table.querySelectorAll<HTMLElement>(".row-menu > .menu > button")].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0);
        for (const r of all) if (Math.abs(r.left - all[0]!.left) > 1 || Math.abs(r.width - all[0]!.width) > 1) out.push(`${Math.round(r.left)}, ${Math.round(r.width)}px wide, the first ${Math.round(all[0]!.left)}, ${Math.round(all[0]!.width)}px`);
      }
      return out;
    });
    expect(wrong, at).toEqual([]);
  }
  await page.goto("/staff/files");
  const row = page.getByRole("row").filter({ has: page.locator(".row-menu") }).first(), before = await page.locator("tbody").innerText();
  await menuButton(row).click();
  await expect(menuEntry(row, "Move up")).toHaveAttribute("aria-disabled", "true");
  await menuEntry(row, "Move up").click({ force: true });
  await expect(menuEntry(row, "Move up")).toBeVisible(); // the menu stays open: nothing was chosen
  await page.keyboard.press("Escape");
  await expect(menuButton(row)).toBeFocused();
  expect(await page.locator("tbody").innerText()).toBe(before);
});

test("a season's first step is on the first screen, and its own changes are behind one button", async ({ page, context }, info) => {
  await context.addCookies([staffSessionCookie()]);
  if (info.project.name === "desktop") await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/staff/seasons");
  await page.locator('main a[href^="/staff/seasons/"]:not([href^="/staff/seasons/progress"])').first().click();
  const first = page.getByRole("heading", { level: 2, name: /^1\. / });
  await expect(first).toBeVisible();
  if (info.project.name === "desktop") expect((await first.boundingBox())!.y).toBeLessThan(900);
  await expect(page.getByRole("button", { name: "Rename" })).toHaveCount(0);
  await page.getByRole("link", { name: "Change this season" }).click();
  const panel = page.getByRole("dialog", { name: "Change this season" });
  await expect(panel.getByLabel("Season name")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Rename" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});
