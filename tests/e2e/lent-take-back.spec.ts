import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import AxeBuilder from "@axe-core/playwright";
import { TRIAL, TRIAL_LIST, storeLentTrial } from "./lent-trial-seed";
import { staffSessionCookie } from "./staff-session";

/**
 * Take back (issue #422) as a volunteer uses it, at each project's width: what only a browser can show, the list that
 * follows what is typed, where the focus goes after each press, what stays after a lost connection, and an item's ticked
 * pieces. Its rules are tests/integration/lent-take-back.test.ts's. It takes its pictures for the design review, light
 * and dark, and on the desktop at 2560 too. Its students, pieces and loans are its own, taken away after.
 */
const sql = postgres(process.env.DATABASE_URL!);
let trial: Awaited<ReturnType<typeof storeLentTrial>>;
const [one, two, three] = TRIAL_LIST as [typeof TRIAL_LIST[0], typeof TRIAL_LIST[0], typeof TRIAL_LIST[0]];
test.beforeAll(async () => {
  trial = await sql.begin((tx) => storeLentTrial(tx));
  const [keeper] = await sql`SELECT id FROM staff_user ORDER BY created_at LIMIT 1`;
  for (const [i, s] of [one, two, three].entries()) {
    for (const [item, number] of [[TRIAL.items.jacket, s.jacket], [TRIAL.items.pants, s.pants], [TRIAL.items.shako, s.shako]] as const) {
      // The third student's are late.
      await sql`INSERT INTO lent_loan (piece_id, student_id, lent_on, back_by, lent_by)
        SELECT p.id, s.id, current_date - 60, current_date + ${i === 2 ? -10 : 40}::int, ${keeper!.id as string} FROM lent_piece p JOIN lent_item i ON i.id = p.item_id, student s
        WHERE i.id IN ${sql(trial.itemIds)} AND i.name = ${item} AND p.number = ${String(number)} AND s.name = ${s.student}`;
    }
  }
});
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
      await page.screenshot({ path: `test-results/screenshots/take-back-${name}-${scheme}-${wide ? "2560" : project}.png`, fullPage });
    }
  }
  await page.setViewportSize(at);
  await page.emulateMedia({ colorScheme: "light" });
}
const plain = async (page: Page) => expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(["color-contrast"]).analyze()).violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

test("what is typed for the next piece is kept while the page's lists are still being read again", async ({ page }) => {
  const { jacket, pants } = TRIAL.items, [first, second] = [TRIAL_LIST[4]!, TRIAL_LIST[5]!];
  const [keeper] = await sql`SELECT id FROM staff_user ORDER BY created_at LIMIT 1`;
  for (const [item, number, student] of [[jacket, first.jacket, first.student], [pants, second.pants, second.student]] as const) {
    await sql`INSERT INTO lent_loan (piece_id, student_id, lent_on, lent_by) SELECT p.id, s.id, current_date, ${keeper!.id as string} FROM lent_piece p JOIN lent_item i ON i.id = p.item_id, student s
      WHERE i.id IN ${sql(trial.itemIds)} AND i.name = ${item} AND p.number = ${String(number)} AND s.name = ${student}`;
  }
  await page.goto("/staff/lent/in");
  const box = page.getByRole("textbox", { name: "Number or student" }), said = (words: string) => page.getByRole("status").filter({ hasText: words });
  await box.fill(String(first.jacket));
  // The page's lists name families, which taking a piece back never reads: with that table held, the piece is saved and
  // answered while the lists can't be read again.
  const hold = await sql.reserve();
  try {
    await hold`BEGIN`;
    await hold`LOCK TABLE family IN ACCESS EXCLUSIVE MODE`;
    await page.getByRole("button", { name: `Take back ${first.jacket} from ${first.student}, ${jacket}` }).click();
    await expect(said(`${jacket} ${first.jacket} is back from ${first.student}.`)).toBeVisible();
    await expect(box).toBeFocused();
    await page.keyboard.type(String(second.pants));
    await expect(box).toHaveValue(String(second.pants));
    // Nor is the next press ignored.
    await page.getByRole("button", { name: `Take back ${second.pants} from ${second.student}, ${pants}` }).click();
    await expect(said(`${pants} ${second.pants} is back from ${second.student}.`)).toBeVisible();
    await expect(box).toHaveValue("");
  } finally {
    await hold`ROLLBACK`;
    hold.release();
  }
  await expect(page.getByRole("list", { name: "Just taken back" }).getByRole("listitem")).toHaveCount(2);
  await sql`DELETE FROM lent_loan WHERE piece_id IN (SELECT id FROM lent_piece WHERE item_id IN ${sql(trial.itemIds)} AND number IN ${sql([String(first.jacket), String(second.pants)])}) AND lent_on = current_date`;
});

test("pieces are taken back by number and by name, undone, and many at once", async ({ page }, info) => {
  test.setTimeout(180_000);
  const project = info.project.name, { jacket, pants, shako } = TRIAL.items;
  await page.goto("/staff");
  await expect(page.getByText(/^\d+ lent pieces are past their back-by date\.$/)).toBeVisible();
  await pictures(page, "home", project);
  await page.goto("/staff/lent");
  await pictures(page, "list", project);
  await page.getByRole("link", { name: "Take back" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Take back" })).toBeVisible();
  await pictures(page, "empty", project);
  const box = page.getByRole("textbox", { name: "Number or student" }), said = (words: string) => page.getByRole("status").filter({ hasText: words });

  // By number: type it, one press, and the box is empty with the focus. Enter alone only goes to what was found.
  await box.fill("999");
  await expect(page.getByText("Nothing with number 999 is out.").first()).toBeVisible();
  await pictures(page, "nothing", project);
  await box.fill(String(one.jacket));
  const row = page.getByRole("button", { name: `Take back ${one.jacket} from ${one.student}, ${jacket}` });
  await expect(row).toBeVisible();
  expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(40); // drawn 40px in its 48px target
  await pictures(page, "number", project);
  await box.press("Enter");
  await expect(page.getByText(`Number ${one.jacket}`, { exact: true })).toBeFocused();
  await row.click();
  await expect(said(`${jacket} ${one.jacket} is back from ${one.student}.`)).toBeVisible();
  await expect(box).toHaveValue("");
  await expect(box).toBeFocused();

  // By name: part of it, one press for the whole set.
  await box.pressSequentially(two.student.toLowerCase().slice(0, -2));
  await expect(page.getByRole("list", { name: two.student }).getByRole("listitem")).toHaveCount(3);
  await pictures(page, "student", project);
  await plain(page);
  await page.getByRole("button", { name: "Take back all 3 pieces" }).click();
  await expect(said(`are back from ${two.student}.`)).toBeVisible();
  await expect(box).toHaveValue("");
  await expect(box).toBeFocused();
  await pictures(page, "just-taken-back", project);
  await plain(page);

  // Undo gives the set back whole, and says so where it was pressed.
  await page.getByRole("button", { name: /^Undo taking back/ }).filter({ hasText: two.student }).click();
  await expect(said(`${two.student} has ${pants.toLowerCase()} ${two.pants}, ${jacket.toLowerCase()} ${two.jacket} and ${shako.toLowerCase()} ${two.shako} again.`)).toBeFocused();
  await expect(page.getByText(`are back from ${two.student}.`)).toHaveCount(0); // no longer so
  await expect(page.getByRole("list", { name: "Just taken back" }).getByRole("listitem")).toHaveCount(1);

  // One of a set: the name stays for the rest, and the last one clears it.
  await box.fill(two.student);
  await page.getByRole("button", { name: `Take back ${two.jacket} from ${two.student}, ${jacket}` }).click();
  await expect(said(`${jacket} ${two.jacket} is back from ${two.student}.`)).toBeFocused();
  await expect(box).toHaveValue(two.student);
  await expect(page.getByRole("button", { name: "Take back all 2 pieces" })).toBeVisible();

  // The connection is lost once the server has saved it: the box keeps what was typed, and pressing again says it is back.
  await box.fill(String(two.pants));
  await page.route("**/staff/lent/in**", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort("connectionreset");
  });
  const again = page.getByRole("button", { name: `Take back ${two.pants} from ${two.student}, ${pants}` });
  await again.click();
  await expect(page.getByText("That didn't go through. Please try again.", { exact: false })).toBeVisible();
  await expect(box).toHaveValue(String(two.pants));
  await page.unroute("**/staff/lent/in**");
  await again.click();
  await expect(said(`${pants} ${two.pants} is back already, so nothing changed.`)).toBeVisible();
  await expect(box).toBeFocused();

  // An item's page: the lent rows alone have a box; a date for those ticked, then taken back.
  await page.goto(`/staff/lent/${trial.itemIds[0]!}?show=lent`);
  await expect(page.getByRole("checkbox")).toHaveCount(2); // the header's and the third student's
  await page.getByRole("checkbox", { name: `Select ${three.jacket}` }).check();
  await pictures(page, "item-ticked", project, false);
  const open = async (name: string, ticked = 1) => {
    if (project === "phone") await page.getByRole("button", { name: `${ticked} selected · Actions` }).click();
    await page.getByRole("button", { name }).last().click();
    const drawer = page.getByRole("dialog", { name });
    await expect(drawer).toBeVisible();
    return drawer;
  };
  const dates = await open("Change the back-by date"), next = `${new Date().getUTCFullYear() + 1}-11-22`;
  await expect(dates.getByLabel("Date", { exact: true })).not.toHaveValue(""); // the date the ticked pieces share
  await pictures(page, "item-date", project, false);
  await plain(page);
  await dates.getByLabel("Date", { exact: true }).fill(next);
  await dates.getByRole("button", { name: "Change the date for 1 piece" }).click();
  await expect(page.getByText("1 done.")).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.locator(`time[datetime="${next}"]`)).toBeVisible();

  // Two ticked, and one of them came back meanwhile: it is skipped, its box goes, and it is no longer counted as ticked.
  const spare = TRIAL_LIST[3]!;
  const [other] = await sql`INSERT INTO lent_loan (piece_id, student_id, lent_on, lent_by) SELECT p.id, l.student_id, current_date, l.lent_by
    FROM lent_piece p, lent_loan l JOIN lent_piece lp ON lp.id = l.piece_id WHERE p.item_id = ${trial.itemIds[0]!} AND p.number = ${String(spare.jacket)}
    AND lp.item_id = ${trial.itemIds[0]!} AND lp.number = ${String(three.jacket)} AND l.ended_on IS NULL RETURNING id`;
  await page.goto(`/staff/lent/${trial.itemIds[0]!}?show=lent`);
  for (const n of [three.jacket, spare.jacket]) await page.getByRole("checkbox", { name: `Select ${n}`, exact: true }).check();
  await sql`UPDATE lent_loan SET ended_on = current_date, ended_how = 'returned', ended_by = lent_by, updated_at = now() WHERE id = ${other!.id as string}`;
  const skips = await open("Change the back-by date", 2);
  // Their dates differ, so the box is empty, and pressing on is refused; No date is a choice of its own.
  await expect(skips.getByLabel("Date", { exact: true })).toHaveValue("");
  await skips.getByRole("button", { name: "Change the date for 2 pieces" }).click();
  await expect(skips.getByText("Choose today or a later day, or No date.")).toBeVisible();
  await pictures(page, "item-date-needed", project, false);
  await skips.getByRole("radio", { name: /^No date/ }).check();
  await expect(skips.getByLabel("Date", { exact: true })).toHaveCount(0);
  await pictures(page, "item-no-date", project, false);
  await skips.getByRole("radio", { name: /^A date/ }).check();
  await skips.getByLabel("Date", { exact: true }).fill(`${new Date().getUTCFullYear() + 1}-11-23`);
  await skips.getByRole("button", { name: "Change the date for 2 pieces" }).click();
  await expect(page.getByText("so its date didn't change.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByRole("checkbox")).toHaveCount(2);
  await expect(page.locator(".bulk-bar")).toBeHidden();

  await page.goto(`/staff/lent/${trial.itemIds[0]!}?show=lent`);
  await page.getByRole("checkbox", { name: `Select ${three.jacket}` }).check();
  const back = await open("Take back 1 piece");
  await pictures(page, "item-take-back", project, false);
  await back.getByRole("button", { name: "Take back 1 piece" }).click();
  await expect(page.getByText("1 taken back.")).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByText("Nothing is lent.")).toBeVisible();

  // A lent piece's own page.
  const [shakoPiece] = await sql`SELECT id FROM lent_piece WHERE item_id = ${trial.itemIds[2]!} AND number = ${String(three.shako)}`;
  await page.goto(`/staff/lent/pieces/${shakoPiece!.id as string}`);
  await pictures(page, "piece", project);
  await page.getByRole("button", { name: "Take back" }).click();
  await expect(said(`${shako} ${three.shako} is back from ${three.student}.`)).toBeVisible();
  await expect(page.getByRole("button", { name: "Set aside for repair" })).toBeVisible();
});
