import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import AxeBuilder from "@axe-core/playwright";
import { parentSessionCookie } from "./parent-session";
import { staffSessionCookie } from "./staff-session";

/**
 * A lent piece marked as lost, its family asked to pay, and the piece put back in use (issue #455), at each project's
 * width: what only a browser can show, the dialogs, the Drawer, and each answer taking the focus once its button is gone.
 * The rules are tests/integration/lent-lost.test.ts's. It takes the design review's pictures, light and dark, and on the
 * desktop at 2560 too, in each of the three kinds of club. Its item, loan and payment are its own, taken away after.
 */
const sql = postgres(process.env.DATABASE_URL!);
const ITEM = "Concert jacket", ids = { item: "1e470000-0000-4000-8000-0000000000c1", piece: "1e470000-0000-4000-8000-0000000000c2" };
const clear = async () => {
  await sql`DELETE FROM requirement WHERE lent_loan_id IN (SELECT id FROM lent_loan WHERE piece_id = ${ids.piece})`;
  await sql`DELETE FROM lent_loan WHERE piece_id = ${ids.piece}`;
  await sql`DELETE FROM lent_piece WHERE id = ${ids.piece}`;
  await sql`DELETE FROM lent_item WHERE id = ${ids.item}`;
};
const plugins = (on: string[]) => sql`UPDATE setting SET value = ${sql.json(on)} WHERE key = 'plugins.on'`;
const byHand = (yes: boolean) => sql`INSERT INTO setting (key, value) VALUES ('payments.byHand', ${sql.json({ byHand: yes })}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
let kept: { value: unknown } | undefined;
test.beforeEach(async ({ context }) => {
  await context.addCookies([staffSessionCookie()]);
  [kept] = await sql<{ value: unknown }[]>`SELECT value FROM setting WHERE key = 'payments.byHand'`;
  await clear();
  await sql`INSERT INTO lent_item (id, name, sort, belongs_to, replacement_cents) VALUES (${ids.item}, ${ITEM}, 'uniform', 'club', 18500)`;
  await sql`INSERT INTO lent_piece (id, item_id, number, size) VALUES (${ids.piece}, ${ids.item}, '214', 'M')`;
  await sql`INSERT INTO lent_loan (piece_id, student_id, lent_on, back_by, lent_by)
    SELECT ${ids.piece}, s.id, current_date - 60, current_date + 40, (SELECT id FROM staff_user ORDER BY created_at LIMIT 1) FROM student s WHERE s.name LIKE 'Xochitl%'`;
});
test.afterEach(async () => {
  await clear();
  await plugins(["quickbooks", "documenso"]);
  if (kept) await sql`UPDATE setting SET value = ${sql.json(kept.value as never)} WHERE key = 'payments.byHand'`;
  else await sql`DELETE FROM setting WHERE key = 'payments.byHand'`;
});
test.afterAll(async () => { await sql.end(); });

const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
async function pictures(page: Page, name: string, project: string, fullPage = true) {
  const at = page.viewportSize()!;
  for (const wide of project === "phone" ? [false] : [false, true]) {
    if (wide) await page.setViewportSize({ width: 2560, height: 1300 });
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot({ path: `test-results/screenshots/lost-${name}-${scheme}-${wide ? "2560" : project}.png`, fullPage });
    }
  }
  await page.setViewportSize(at);
  await page.emulateMedia({ colorScheme: "light" });
}
const plain = async (page: Page) => expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(["color-contrast"]).analyze()).violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

test("a piece is marked as lost, its family is asked to pay in a second press, and it is put back in use", async ({ page, context }, info) => {
  test.setTimeout(180_000);
  const project = info.project.name, said = (words: string) => page.getByRole("status").filter({ hasText: words });
  const back = page.getByRole("button", { name: "Put 214 back in use" }), ask = page.getByRole("link", { name: "Ask Xochitl's family to pay for 214" });
  await page.goto(`/staff/lent/pieces/${ids.piece}`);
  await expect(page.getByRole("button", { name: "Take back" })).toBeVisible();
  await pictures(page, "lent", project);
  await page.getByRole("button", { name: "Mark as lost" }).click();
  const sure = page.getByRole("dialog", { name: "Mark concert jacket 214 as lost?" });
  await expect(sure.getByText("It leaves Xochitl's list, and nothing is charged.")).toBeVisible();
  await expect(sure.getByRole("button", { name: "Keep it as lent" })).toBeFocused();
  await pictures(page, "dialog", project, false);
  await sure.getByRole("button", { name: "Mark as lost" }).click();
  await expect(said("Concert jacket 214 is marked as lost. Nothing was charged.")).toBeFocused();
  await expect(page.getByText(/^Lost\. Xochitl .* had it last\.$/)).toBeVisible();

  // With an accounting system on: no way to charge, and a warning before it is put back.
  await page.reload();
  await expect(ask).toHaveCount(0);
  await pictures(page, "books", project);
  await back.click();
  await expect(page.getByRole("dialog").getByText("If the family was billed for it, you need to void that bill yourself.")).toBeVisible();
  await pictures(page, "books-back", project, false);
  await page.getByRole("dialog").getByRole("button", { name: "Keep it as lost" }).click();

  // Payments not tracked: only the way back.
  await plugins(["documenso"]);
  await byHand(false);
  await page.reload();
  await expect(back).toBeVisible();
  await expect(ask).toHaveCount(0);
  await pictures(page, "untracked", project);

  // By hand: a second press, behind a form filled in.
  await byHand(true);
  await page.reload();
  await expect(page.getByText("You check the amount before the family is asked.")).toBeVisible();
  await pictures(page, "by-hand", project);
  await plain(page);
  await ask.click();
  const drawer = page.getByRole("dialog", { name: "Ask Xochitl's family to pay for 214" });
  await expect(drawer.getByLabel("Title")).toHaveValue("Concert jacket 214");
  await expect(drawer.getByLabel("Amount")).toHaveValue("185.00");
  await expect(drawer.getByLabel("Step").locator("option:checked")).toHaveText("Wrap-up");
  await pictures(page, "ask", project, false);
  await plain(page);
  await drawer.getByLabel("Amount").fill("");
  await drawer.getByRole("button", { name: "Ask Xochitl's family to pay" }).click();
  await expect(drawer.getByText("Enter the amount in dollars and cents", { exact: false })).toBeVisible();
  await pictures(page, "ask-refused", project, false);
  await drawer.getByLabel("Amount").fill("150");
  await drawer.getByRole("button", { name: "Ask Xochitl's family to pay" }).click();
  await expect(said("Xochitl's family is asked to pay $150.00 for concert jacket 214, in Wrap-up.")).toBeFocused();
  await expect(drawer).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/staff/lent/pieces/${ids.piece}$`));
  await expect(ask).toHaveCount(0);
  await expect(page.getByText("Xochitl's family was asked to pay for 214.")).toBeVisible();
  await pictures(page, "asked", project);
  await plain(page);

  // The family reads a payment by its title and amount.
  await context.addCookies([parentSessionCookie()]);
  await page.goto("/season");
  await expect(page.getByRole("main")).toContainText("Concert jacket 214");
  await expect(page.getByRole("main")).toContainText("$150.00");
  await expect(page.getByRole("main")).not.toContainText(/\blost\b/i);
  await pictures(page, "season", project);

  // The payment's own page is a press away; and putting the piece back leaves it, after saying so.
  await page.goto(`/staff/lent/pieces/${ids.piece}`);
  await page.getByRole("link", { name: "See the payment" }).click();
  await expect(page).toHaveURL(/\/staff\/seasons\/[^/]+\/requirements\//); // both pages have the same heading
  await expect(page.getByRole("heading", { level: 1, name: "Concert jacket 214" })).toBeVisible();
  await page.goto(`/staff/lent/pieces/${ids.piece}`);
  await back.click();
  await expect(page.getByRole("dialog").getByText("Xochitl's family was asked to pay for it. That payment stays until you remove it from the season.")).toBeVisible();
  await pictures(page, "asked-back", project, false);
  await page.getByRole("dialog").getByRole("button", { name: "Put 214 back in use" }).click();
  await expect(said("Number 214 is ready to lend. Xochitl's family was asked to pay for it. That payment stays until you remove it from the season.")).toBeFocused();
  await expect(page.getByRole("button", { name: "Set aside for repair" })).toBeVisible();
  expect((await sql`SELECT 1 FROM requirement r JOIN lent_loan l ON l.id = r.lent_loan_id WHERE l.piece_id = ${ids.piece}`).length).toBe(1);
});
