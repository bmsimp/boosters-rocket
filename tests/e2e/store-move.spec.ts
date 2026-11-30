import { test, expect } from "@playwright/test";
import postgres from "postgres";
import { staffSessionCookie } from "./staff-session";
import { E2E_STORE } from "./store-seed";
import { withoutQuickBooksTokens } from "./no-quickbooks-tokens";

/**
 * The review of the portal's store's move into QuickBooks (the store spec, section 9.5), at both widths: the press
 * confirms the list staff have looked at, and no other. When the list changes while the review is open (a colleague's
 * edit here, as a press's own read can), any answer draws the new list, and the press is gone until staff say they have
 * checked it. Every press here is refused by the read's limits, before anything is asked of QuickBooks, and runs with
 * no token it could use, so that nothing could reach Intuit or Boosters Rocket Connect if a limit failed
 * (./no-quickbooks-tokens.ts, which also checks that nothing was tried). All of it is put back after.
 */
const sql = postgres(process.env.DATABASE_URL!);
const REALM = "9130000000000001";
const PACE = "store.catalog.pace.quickbooks";
test.afterAll(async () => { await sql.end(); });
test.beforeEach(async ({ context }) => { await context.addCookies([staffSessionCookie()]); });

/** The state of QuickBooks' reads, by the database's clock: staff's last began just now, or one is under way. */
const limited = (why: "too_soon" | "reading") => sql`INSERT INTO setting (key, value) SELECT ${PACE}, jsonb_build_object('scope', ${REALM}::text, 'triedAt', t, 'failures', 0, 'failed', false, 'okAt', t,
    'staffAt', CASE WHEN ${why === "too_soon"} THEN t END,
    'reading', CASE WHEN ${why === "reading"} THEN jsonb_build_object('id', 'e2e', 'until', to_char((clock_timestamp() + interval '4 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END)
  FROM (SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS t) AS now
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;

test("the press confirms only a list staff have checked, whatever the answer drew", async ({ page }, info) => {
  const [hoodie] = await sql`SELECT name FROM store_item WHERE id = ${E2E_STORE.hoodie}`;
  const changed = page.getByRole("dialog").getByText("This list has changed");
  const go = page.getByRole("dialog").getByRole("button", { name: "Move this store and hide 2 items" });
  const seen = page.getByRole("dialog").getByRole("button", { name: "I've checked the new list" });
  try {
    await sql`INSERT INTO qbo_item (qbo_id, name, type, active, unit_price_cents, realm_id) VALUES ('9301', 'Shirt sales', 'NonInventory', true, 1800, ${REALM})`;
    await sql`INSERT INTO setting (key, value) VALUES ('quickbooks.items.read', ${sql.json({ realmId: REALM, at: new Date().toISOString() })}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await sql`INSERT INTO qbo_store_item (item_id, item_qbo_id, realm_id) VALUES (${E2E_STORE.shirt}, '9301', ${REALM})`;
    await withoutQuickBooksTokens(sql, async () => {
      await page.goto("/staff/store/items");
      await page.getByRole("link", { name: "Review the move to QuickBooks" }).click();
      const top = page.getByRole("dialog").getByRole("heading", { name: "1 item will move" });
      await expect(top).toBeFocused(); // inside the list, so the keyboard scrolls it

      // Nothing changed: the answer says when, and the press stays.
      await limited("too_soon");
      await go.click();
      await expect(page.getByText("Nothing moved, as QuickBooks was read less than a minute ago.")).toBeVisible();
      await expect(page.getByText(/Wait \d+ seconds? before you try again\./)).toBeVisible();
      await expect(go).toBeVisible();
      await expect(changed).toHaveCount(0);

      for (const [why, name, words] of [["too_soon", "Hoodie, renamed", "was read less than a minute ago"], ["reading", "Hoodie, renamed again", "is being read already"]] as const) {
        await sql`UPDATE store_item SET name = ${name} WHERE id = ${E2E_STORE.hoodie}`; // a colleague's change, while this review is open
        await limited(why);
        await go.click();
        await expect(page.getByText(`Nothing moved, as QuickBooks ${words}`)).toBeVisible();
        await expect(page.getByRole("dialog").getByText(name, { exact: true })).toBeVisible(); // the new list
        await expect(changed).toBeVisible();
        await expect(go).toHaveCount(0);
        if (why === "too_soon") {
          await seen.scrollIntoViewIfNeeded();
          await page.getByRole("dialog").evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
          await page.screenshot({ path: `test-results/screenshots/store-q1-move-changed-${info.project.name}.png` });
        }
        await page.getByRole("dialog").getByRole("button", { name: "Go to the top of the list" }).click();
        await expect(top).toBeFocused();
        await seen.click();
        await expect(changed).toHaveCount(0);
        await expect(go).toBeFocused(); // the press that takes its place
      }

      // Closed on a changed list and opened again without a load, it starts on the list as it is.
      await sql`UPDATE store_item SET name = 'Hoodie, once more' WHERE id = ${E2E_STORE.hoodie}`;
      await limited("too_soon");
      await go.click();
      await expect(changed).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.getByRole("link", { name: "Review the move to QuickBooks" }).click();
      await expect(page.getByRole("dialog").getByText("Hoodie, once more", { exact: true })).toBeVisible();
      await expect(go).toBeVisible();
      await expect(changed).toHaveCount(0);

      // Closed while the press runs, opened again before it is refused, and closed again: the page has the answer it promised.
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      await page.route("**/staff/store/items*", async (route) => {
        if (route.request().method() === "POST") await gate;
        await route.continue();
      });
      await limited("too_soon");
      const refused = "Nothing moved, as QuickBooks was read less than a minute ago.";
      const checking = page.getByText("The move is still being checked. Its answer will show here.");
      await go.click();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0); // at once, though the press goes on
      await expect(checking).toBeVisible();
      await page.getByRole("link", { name: "Review the move to QuickBooks" }).click();
      await limited("too_soon"); // a minute from now, however long that took
      release();
      await expect(page.getByRole("dialog").getByText(refused)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(checking).toHaveCount(0);
      await expect(page.getByText(refused)).toBeVisible();
      await page.unrouteAll({ behavior: "wait" });
      expect((await sql`SELECT value FROM setting WHERE key = 'store.where'`)[0]!.value).toEqual({ where: "portal" });
    });
  } finally {
    await sql`UPDATE store_item SET name = ${hoodie!.name as string} WHERE id = ${E2E_STORE.hoodie}`;
    await sql`DELETE FROM qbo_store_item WHERE item_id = ${E2E_STORE.shirt}`;
    await sql`DELETE FROM qbo_item WHERE qbo_id = '9301' AND realm_id = ${REALM}`;
    await sql`DELETE FROM setting WHERE key IN (${PACE}, 'quickbooks.items.read')`;
  }
});
