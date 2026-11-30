import { test, expect } from "@playwright/test";
import postgres from "postgres";
import { staffSessionCookie } from "./staff-session";

/**
 * Turning QuickBooks off and on again (stage 5's slice P9, docs/superpowers/specs/2026-11-28-accounting-plugin-design.md,
 * section 5), in the browser, at both widths. The seed holds a change waiting and one stuck on Reconciliation, so the
 * page first says "Not yet" with where to settle them, and offers no button. They are set aside for the rest, the
 * dialog is opened and pictured, and QuickBooks is turned off with payments by hand: the person lands on Integrations,
 * which says it is off, QuickBooks' page answers Not found, and "Turn on QuickBooks Online" takes them to its setup.
 * The run's connection holds made-up tokens, so they are hidden before the press (nothing is revoked at Intuit: nothing
 * in this run reaches it). Everything is put back after: the queue, the connection, the marks the carry-over made, the
 * payments choice, `plugins.on` and whether staff may still move the portal's store (turning QuickBooks on ends that). Pictures under test-results/screenshots/ (the focused run's artifact).
 */
const sql = postgres(process.env.DATABASE_URL!);
test.afterAll(async () => { await sql.end(); });
test.beforeEach(async ({ context }) => { await context.addCookies([staffSessionCookie()]); });

const shot = (name: string, project: string) => ({ path: `test-results/screenshots/${name}-${project}.png`, fullPage: true });
const settle = (page: import("@playwright/test").Page) => page.evaluate(() => Promise.all(document.getAnimations()
  .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
  .map((a) => a.finished.catch(() => undefined))));
const CARRIED = "Paid in QuickBooks";

test("QuickBooks is refused off while changes are on their way, then turned off with payments by hand, and on again", async ({ page }, info) => {
  const held = await sql`SELECT id, state FROM write_queue WHERE state IN ('waiting', 'stuck')`;
  const [conn] = await sql`SELECT * FROM qbo_connection`;
  const marksBefore = (await sql`SELECT id FROM requirement_progress`).map((r) => r.id as string);
  const [choice] = await sql`SELECT value FROM setting WHERE key = 'payments.byHand'`;
  const [move] = await sql`SELECT value FROM setting WHERE key = 'store.books_move'`;
  try {
    // Decided before: what is half done, and where to settle it, in place of the button.
    await page.goto("/staff/settings/quickbooks");
    const notYet = page.getByRole("region", { name: /Not yet/ });
    await expect(notYet).toContainText("2 changes are still being sent to QuickBooks. Wait for them, or give them up on Reconciliation, then try again.");
    await expect(notYet.getByRole("link", { name: "Open Reconciliation" })).toHaveAttribute("href", "/staff/reconciliation");
    await expect(page.getByRole("button", { name: "Turn off QuickBooks Online" })).toHaveCount(0);
    await notYet.scrollIntoViewIfNeeded();
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/turn-off-refused-${info.project.name}.png` });

    // Set aside, as if they had gone through: the dialog, with what stops, what is kept, and the payments choice.
    await sql`UPDATE write_queue SET state = 'done' WHERE id IN ${sql(held.map((r) => r.id as string))}`;
    await page.reload();
    await page.getByRole("button", { name: "Turn off QuickBooks Online" }).click();
    const dialog = page.getByRole("dialog", { name: "Turn off QuickBooks Online?" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Families stop seeing invoices and Pay, and the portal stops sending changes to QuickBooks.");
    await expect(dialog).toContainText("Its links are kept if you turn it on again with the same company, but this store's items can't move to it after that.");
    await expect(dialog.getByRole("radio", { name: /^Track payments by hand/ })).toBeChecked();
    await expect(dialog.getByRole("button", { name: "Keep it on" })).toBeFocused();
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot(shot("turn-off-dialog", info.project.name));
    await dialog.getByRole("button", { name: "Keep it on" }).click();
    await expect(dialog).toBeHidden();

    // The run's tokens are made up: hidden, so the press revokes nothing anywhere.
    await sql`UPDATE qbo_connection SET realm_id = NULL, access_token_ciphertext = NULL, access_token_key_id = NULL, refresh_token_ciphertext = NULL, refresh_token_key_id = NULL`;
    await page.reload();
    await page.getByRole("button", { name: "Turn off QuickBooks Online" }).click();
    await page.getByRole("dialog", { name: "Turn off QuickBooks Online?" }).getByRole("button", { name: "Turn off QuickBooks Online" }).click();
    await expect(page).toHaveURL(/\/staff\/settings\/integrations\?off=byHand&was=quickbooks$/);
    await expect(page.getByText("QuickBooks Online is off. Families QuickBooks showed as paid are marked paid, and staff mark the rest by hand.")).toBeVisible();
    expect((await page.goto("/staff/settings/quickbooks"))?.status()).toBe(404);

    // On again: the same button as for a first time, then on to its setup to connect.
    await page.goto("/staff/settings/integrations");
    await page.getByRole("button", { name: "Turn on QuickBooks Online" }).click();
    await expect(page).toHaveURL(/\/staff\/settings\/quickbooks\/setup$/);
    const [on] = await sql`SELECT value FROM setting WHERE key = 'plugins.on'`;
    expect(on!.value).toEqual(["quickbooks"]);
  } finally {
    for (const r of held) await sql`UPDATE write_queue SET state = ${r.state as string} WHERE id = ${r.id as string}`;
    // The connection as the seed made it, whole: the turn-off forgot its tokens.
    if (conn) { await sql`DELETE FROM qbo_connection`; await sql`INSERT INTO qbo_connection ${sql(conn)}`; }
    await sql`DELETE FROM requirement_progress WHERE paid_note = ${CARRIED} AND NOT (id = ANY(${marksBefore}::uuid[]))`;
    if (choice) await sql`UPDATE setting SET value = ${sql.json(choice.value as never)} WHERE key = 'payments.byHand'`;
    else await sql`DELETE FROM setting WHERE key = 'payments.byHand'`;
    await sql`UPDATE setting SET value = ${sql.json(["quickbooks"])} WHERE key = 'plugins.on'`;
    if (move) await sql`UPDATE setting SET value = ${sql.json(move.value as never)} WHERE key = 'store.books_move'`;
    else await sql`DELETE FROM setting WHERE key = 'store.books_move'`;
  }
});
