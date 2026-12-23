import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import AxeBuilder from "@axe-core/playwright";
import { familyPage } from "../../src/app/staff/(app)/family-pages";
import { asAppFamilyId } from "../../src/lib/families/ids";
import { TRIAL, TRIAL_LIST, storeLentTrial } from "./lent-trial-seed";
import { staffSessionCookie } from "./staff-session";

/**
 * Hand out (issue #408) as a volunteer at the door uses it, at each project's width: what only a browser can show, the
 * student's list, the focus that moves along and comes back, the swap's dialog, and what was typed staying after a
 * refusal and a lost connection. Its rules are tests/integration/lent-hand-out.test.ts's. It takes its pictures for the
 * design review, light and dark, and on the desktop at 2560 too. Its students and pieces are its own, taken away after.
 */
const sql = postgres(process.env.DATABASE_URL!);
let trial: Awaited<ReturnType<typeof storeLentTrial>>;
test.beforeAll(async () => { trial = await sql.begin((tx) => storeLentTrial(tx)); });
test.afterAll(async () => { await trial.drop(sql); await sql.end(); });
test.beforeEach(async ({ context }) => { await context.addCookies([staffSessionCookie()]); });

const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
async function pictures(page: Page, name: string, project: string, fullPage = true) {
  const at = page.viewportSize()!;
  for (const wide of project === "phone" ? [false] : [false, true]) {
    if (wide) await page.setViewportSize({ width: 2560, height: 1300 });
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot({ path: `test-results/screenshots/hand-out-${name}-${scheme}-${wide ? "2560" : project}.png`, fullPage });
    }
  }
  await page.setViewportSize(at);
  await page.emulateMedia({ colorScheme: "light" });
}
const plain = async (page: Page) => expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(["color-contrast"]).analyze()).violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

test("a set is handed to one student after another, exchanged and undone", async ({ page }, info) => {
  test.setTimeout(180_000);
  const project = info.project.name, { jacket, pants, shako } = TRIAL.items;
  await page.goto("/staff/lent");
  await pictures(page, "list", project);
  await page.getByRole("link", { name: "Hand out" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "What are you handing out?" })).toBeVisible();
  // Nothing chosen: said by the items, the page still step 1.
  await page.getByRole("button", { name: "Start handing out" }).click();
  await expect(page.getByText("Choose at least one item.")).toBeVisible();
  for (const item of [jacket, pants, shako]) await page.getByLabel(new RegExp(`^${item} \\(25 ready`)).check();
  await page.getByLabel("Who is it for?").selectOption({ label: `${TRIAL.group} (20 students)` });
  await page.getByLabel("Back by").fill(`${new Date().getUTCFullYear() + 1}-11-22`);
  await pictures(page, "step-1", project);
  await plain(page);
  await page.getByRole("button", { name: "Start handing out" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Hand out" })).toBeVisible();
  const student = page.getByRole("combobox", { name: "Student" }), box = (item: string) => page.getByRole("textbox", { name: item });
  await expect(page.getByText(`20 students still have no concert jacket.`)).toBeVisible();

  // The boxes are in the items' own order, by name. Part of a name, any case; Enter takes the first and moves on; Enter in the last box lends.
  const [one, two] = TRIAL_LIST as [typeof TRIAL_LIST[0], typeof TRIAL_LIST[0]];
  await student.pressSequentially("ma");
  await expect(page.getByRole("option")).toHaveCount(3); // Marisol, Mateo and Maya
  expect((await page.getByRole("option").first().boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await pictures(page, "student-list", project);
  await plain(page);
  // Closed without choosing, the list opens again: by the arrow, and by coming back to the box.
  await student.press("Escape");
  await expect(page.getByRole("option")).toHaveCount(0);
  await student.press("ArrowDown");
  await expect(page.getByRole("option")).toHaveCount(3);
  await box(jacket).focus();
  await expect(page.getByRole("option")).toHaveCount(0);
  await student.focus();
  await expect(page.getByRole("option")).toHaveCount(3);
  await student.fill(one.student.toLowerCase().slice(0, 6));
  await student.press("Enter");
  await expect(student).toHaveValue(one.student);
  await expect(box(pants)).toBeFocused();
  await expect(page.getByRole("button", { name: `Lend to ${one.student.split(" ")[0]}` })).toBeVisible();
  for (const [item, n] of [[pants, one.pants], [jacket, one.jacket], [shako, one.shako]] as const) { await page.keyboard.type(String(n)); if (item !== shako) await page.keyboard.press("Enter"); }
  await expect(box(shako)).toHaveValue(String(one.shako));
  await page.keyboard.press("Enter");
  await expect(page.getByText(`${one.student} has bib pants ${one.pants}, concert jacket ${one.jacket} and shako ${one.shako}.`)).toBeVisible();
  await expect(student).toBeFocused();
  await expect(student).toHaveValue("");
  await expect(box(jacket)).toHaveValue("");
  await expect(page.getByText("19 students still have no concert jacket.")).toBeVisible();

  // A tap on the list chooses too. The first one's jacket is refused by its box, and everything typed stays.
  await student.fill(two.student.slice(0, 5));
  await page.getByRole("option", { name: two.student }).click();
  await expect(box(pants)).toBeFocused();
  await box(jacket).fill(String(one.jacket));
  await box(pants).fill(String(two.pants));
  await page.getByRole("button", { name: /^Lend to/ }).click();
  await expect(page.getByText(`Concert jacket ${one.jacket} is lent to ${one.student}.`)).toBeVisible();
  await expect(box(jacket)).toBeFocused();
  await expect(box(pants)).toHaveValue(String(two.pants));
  await pictures(page, "refused", project);
  await box(jacket).fill(String(two.jacket));

  // The connection is lost once the server has saved it: the form keeps what was typed, and pressing again says it is lent.
  await page.route("**/staff/lent/out**", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort("connectionreset");
  });
  await page.getByRole("button", { name: /^Lend to/ }).click();
  await expect(page.getByText("That didn't go through. Please try again.", { exact: false })).toBeVisible();
  await expect(box(jacket)).toHaveValue(String(two.jacket));
  await page.unroute("**/staff/lent/out**");
  await page.getByRole("button", { name: /^Lend to/ }).click();
  await expect(page.getByText(`${two.student} already has bib pants ${two.pants} and concert jacket ${two.jacket}, so nothing changed.`)).toBeVisible();

  // A size exchange asks first; Esc saves nothing and keeps the form; Swap lends the rest too.
  const bigger = String(TRIAL_LIST.at(-1)!.jacket), name = two.student.split(" ")[0]!;
  await student.fill(two.student.slice(0, 5));
  await student.press("Enter");
  await box(jacket).fill(bigger);
  await box(shako).fill(String(two.shako));
  await box(shako).press("Enter");
  const ask = page.getByRole("dialog", { name: `Swap concert jacket ${two.jacket} for ${bigger}?` });
  await expect(ask).toBeVisible();
  await expect(ask.getByText(`Number ${two.jacket} is taken back, and ${name} gets ${bigger}.`)).toBeFocused();
  await page.keyboard.press("Enter"); // a second Enter from the last box answers nothing
  await expect(ask).toBeVisible();
  await pictures(page, "swap", project, false);
  await plain(page);
  await page.keyboard.press("Escape");
  await expect(ask).toBeHidden();
  await expect(box(jacket)).toHaveValue(bigger);
  await page.getByRole("button", { name: /^Lend to/ }).click();
  await ask.getByRole("button", { name: `Swap for ${bigger}` }).click();
  await expect(ask).toBeHidden();
  await expect(page.getByText(`${two.student} has concert jacket ${bigger} and shako ${two.shako}. Concert jacket ${two.jacket} is back.`)).toBeVisible();
  await expect(student).toBeFocused();
  await pictures(page, "just-lent", project);
  await plain(page);

  // Undo gives the first jacket back; a reload stays on step 2 with the list as it is.
  await page.getByRole("button", { name: `Undo what ${two.student} was lent` }).first().click();
  await expect(page.getByRole("status").filter({ hasText: `${name} has concert jacket ${two.jacket} again.` })).toBeFocused();
  await expect(page.getByText(`Concert jacket ${two.jacket} is back.`, { exact: false })).toHaveCount(0); // the form's answer, no longer so

  // Two swaps in one press: nothing can be changed while it is on its way, and the second question isn't answered by an
  // Enter meant for the first.
  const otherPants = String(TRIAL_LIST.at(-1)!.pants);
  await student.fill(two.student.slice(0, 5));
  await student.press("Enter");
  await box(jacket).fill(bigger);
  await box(pants).fill(otherPants);
  let go = () => {};
  const held = new Promise<void>((r) => { go = r; });
  await page.route("**/staff/lent/out**", async (route) => { if (route.request().method() === "POST") await held; await route.fallback(); });
  await box(shako).press("Enter");
  await expect(box(jacket)).not.toBeEditable();
  await expect(student).not.toBeEditable();
  go();
  await expect(page.getByRole("dialog", { name: `Swap bib pants ${two.pants} for ${otherPants}?` })).toBeVisible();
  await page.getByRole("button", { name: `Swap for ${otherPants}` }).press("Enter");
  const second = ask;
  await expect(second).toBeVisible();
  await expect(second.getByText(`Number ${two.jacket} is taken back`, { exact: false })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(second).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(second).toBeHidden();
  await expect(box(jacket)).toBeEditable();
  await expect(box(pants)).toHaveValue(otherPants);
  await page.unroute("**/staff/lent/out**");
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Hand out" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Just lent" }).getByRole("listitem")).toHaveCount(2);
  await page.getByRole("link", { name: "Back to what you're handing out" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "What are you handing out?" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: new RegExp(`^${jacket}`) })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /^Marching jacket/ })).not.toBeChecked();

  // The family's page has the box, and making the student inactive says what they still have.
  const [who] = await sql`SELECT id, family_id FROM student WHERE name = ${one.student}`;
  await page.goto(familyPage(asAppFamilyId(who!.family_id as string)));
  await expect(page.getByRole("heading", { level: 2, name: "Lent items" })).toBeVisible();
  await pictures(page, "family-page", project);
  await page.goto(`${familyPage(asAppFamilyId(who!.family_id as string))}?change-student-here=${who!.id as string}`);
  await page.getByRole("button", { name: `Make ${one.student} inactive` }).click();
  await expect(page.getByText(`${one.student.split(" ")[0]} still has 3 lent pieces (bib pants, concert jacket and shako), which stay on the list until you take them back.`)).toBeVisible();
  await pictures(page, "inactive", project, false);
});
