import { test, expect, type Page } from "@playwright/test";
import { focusStop, forcedColorProblems } from "./a11y-checks";
import { parentSessionCookie } from "./parent-session";
import { staffSessionCookie } from "./staff-session";

/**
 * Staff pages in a contrast theme (forced colors), where the system replaces the portal's colors and a state told by a
 * fill alone is lost: which tick box or radio mark is chosen, a notice's border, icon and word, the focus ring, and
 * Skip to the page. A few named pages, each drawing a primitive every other staff page shares, in a light and a dark
 * theme. tests/e2e/parent-a11y.spec.ts does the parent pages; Skip to the page is pressed on one here too. A staff
 * form's busy button in high contrast is looked at beside them. A screen reader and a real contrast theme are still a
 * person's to check (docs/runbooks/before-the-first-family.md, part 3, check 21).
 */
test.skip(({ viewport }) => (viewport?.width ?? 0) < 1200, "looked at once, at a desktop's width: the styles are the same at every width");
test.use({ contextOptions: { reducedMotion: "reduce" } });

const THEMES = ["light", "dark"] as const;
/** Tick boxes. */
const ROLES = "/staff/settings/roles";
/** Radio marks on tiles (ChoiceGroup), and a notice of every tone. */
const GALLERY = "/staff/settings/design-system";

test.beforeEach(async ({ context }) => { await context.addCookies([staffSessionCookie(), parentSessionCookie()]); });

async function drawIn(page: Page, theme: (typeof THEMES)[number]) {
  await page.emulateMedia({ forcedColors: "active", colorScheme: theme, reducedMotion: "reduce" });
}

/** The roles page with one tick box ticked, and a pair of plain radios beside it. Nothing is saved. */
async function openRoles(page: Page) {
  await page.goto(ROLES);
  const fresh = page.getByRole("region", { name: "New role" });
  await fresh.getByLabel("Change club settings", { exact: true }).check();
  await expect(fresh.getByLabel(/^See the club settings/)).toBeDisabled(); // Change brings See with it: the page is awake
  // Only Outgoing mail draws plain radio marks (.checks), and only where staff sign in with Microsoft, which the seed
  // has not. A pair is put on this page, in the markup of mail-card.tsx, so the portal's own stylesheet draws them.
  await page.evaluate(() => {
    const set = document.createElement("fieldset");
    set.className = "checks";
    set.innerHTML = '<legend>Send with</legend><label><input type="radio" name="try" checked> One</label><label><input type="radio" name="try"> Two</label>';
    document.querySelector("main")!.append(set);
  });
}

/** What is wrong with the focus ring of each control, once the keyboard has been used. */
async function ringProblems(page: Page, selectors: string[]): Promise<string[]> {
  const found: string[] = [];
  await page.keyboard.press("Tab"); // the keyboard is in use, so a focused control shows its ring
  for (const selector of selectors) {
    await page.locator(selector).first().focus();
    const stop = await page.evaluate(focusStop);
    found.push(...(stop ? stop.problems : ["it can't take the focus"]).map((p) => `${selector}: ${p}`));
    found.push(...await page.evaluate(forcedColorProblems, "ring" as const));
  }
  return found;
}

const TICK = "main .checks input[type=checkbox]:checked:not(:disabled)", RADIO = "main .checks input[type=radio]:checked";
const TILE = "main .choice input:checked", BUTTON = "main .btn:not(:disabled)", FIELD = "main .field input:not(:disabled)";

test("tick boxes and radio marks show which is chosen, and the focused one its ring", async ({ page }) => {
  await openRoles(page);
  for (const theme of THEMES) {
    await drawIn(page, theme);
    expect(await page.evaluate(forcedColorProblems, "ticks" as const), theme).toEqual([]);
    expect(await page.evaluate(forcedColorProblems, "radios" as const), theme).toEqual([]);
    expect(await ringProblems(page, [TICK, RADIO, FIELD, BUTTON]), theme).toEqual([]);
  }
});

test("radio tiles show which is chosen, and a notice keeps its border, its icon and its word", async ({ page }) => {
  await page.goto(GALLERY);
  for (const theme of THEMES) {
    await drawIn(page, theme);
    expect(await page.evaluate(forcedColorProblems, "tiles" as const), theme).toEqual([]);
    expect(await page.evaluate(forcedColorProblems, "notices" as const), theme).toEqual([]);
    expect(await ringProblems(page, [TILE]), theme).toEqual([]);
  }
});

for (const [whose, address] of [["a staff", ROLES], ["a parent", "/"]] as const) test(`on ${whose} page the first Tab shows Skip to the page with its ring, and Enter moves past the bar`, async ({ page }) => {
  await drawIn(page, "dark");
  await page.goto(address);
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to the page" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport({ ratio: 1 });
  expect((await skip.boundingBox())!.height, "drawn, not the 1px it is while unfocused").toBeGreaterThanOrEqual(48);
  expect((await page.evaluate(focusStop))!.problems).toEqual([]);
  expect(await page.evaluate(forcedColorProblems, "ring" as const)).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(page.locator("#page-start")).toBeFocused();
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => {
    const at = document.activeElement;
    return Boolean(at && at !== document.body && !at.closest(".bar, .staff-rail, .compact-rail"));
  }), "the next Tab lands past the bar and the rail").toBe(true);
});

test("in high contrast, the device's or the Display page's, a staff form's busy button has a dashed border", async ({ page }) => {
  await page.goto(ROLES);
  const border = () => page.getByRole("button", { name: "Make role" }).evaluate((button: HTMLButtonElement) => {
    button.disabled = true; // as the form draws it while it saves
    return getComputedStyle(button).borderTopStyle;
  });
  expect(await border(), "in standard contrast").not.toBe("dashed");
  await page.emulateMedia({ contrast: "more", reducedMotion: "reduce" });
  expect(await border(), "the device's").toBe("dashed");
  await page.emulateMedia({ contrast: "no-preference", reducedMotion: "reduce" });
  await page.evaluate(() => document.documentElement.setAttribute("data-contrast", "more"));
  expect(await border(), "Display's").toBe("dashed");
});

test("the checks fail once the styles they guard are taken out", async ({ page }) => {
  // A check that never fails proves nothing: the same pages, with the stylesheet's forced-colors rules deleted.
  const takeOut = () => page.evaluate(() => {
    const strip = (rules: CSSRuleList, remove: (i: number) => void) => {
      let n = 0;
      for (let i = rules.length - 1; i >= 0; i--) {
        const rule = rules[i]!;
        if (rule instanceof CSSMediaRule && rule.conditionText.includes("forced-colors")) { remove(i); n++; }
        else if (rule instanceof CSSGroupingRule) n += strip(rule.cssRules, (j) => rule.deleteRule(j));
      }
      return n;
    };
    return [...document.styleSheets].reduce((n, s) => n + strip(s.cssRules, (i) => s.deleteRule(i)), 0);
  });

  await openRoles(page);
  await drawIn(page, "dark");
  expect(await takeOut(), "the stylesheet has forced-colors rules to take out").toBeGreaterThan(0);
  expect((await page.evaluate(forcedColorProblems, "ticks" as const)).join("\n")).toContain("chosen and drawn as if not");
  expect((await page.evaluate(forcedColorProblems, "radios" as const)).join("\n")).toContain("chosen and drawn as if not");

  await page.goto(GALLERY);
  expect(await takeOut()).toBeGreaterThan(0);
  expect((await page.evaluate(forcedColorProblems, "tiles" as const)).join("\n")).toContain("chosen and drawn as if not");
  expect((await page.evaluate(forcedColorProblems, "notices" as const)).join("\n")).toContain("icon");

  // The system draws a border and a ring in its own color wherever the page has one, so what those two guard is that
  // the page has one at all: a notice edged on one side only, and a ring taken away.
  await page.addStyleTag({ content: ".notice { border-width: 0 0 0 4px !important; } :focus-visible, :focus-visible + span { outline: none !important; }" });
  expect((await page.evaluate(forcedColorProblems, "notices" as const)).join("\n")).toContain("border");
  expect(await ringProblems(page, [TILE])).not.toEqual([]);
});
