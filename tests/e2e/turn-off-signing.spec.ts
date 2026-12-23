import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import { staffSessionCookie } from "./staff-session";

/**
 * Turning Documenso off and on again (docs/superpowers/specs/2026-12-21-signing-design.md, section 5; mock screen 7),
 * in the browser, at both widths. The seed holds a form waiting in Documenso, so its page first says "Not yet" with
 * where to settle it and offers no button. That form is set aside for the rest: the dialog, then Integrations, which
 * says it is off and offers it again, its page Not found, and "Turn on Documenso" on to its setup. The form and
 * `plugins.on` are put back after. Pictures, light and dark, under test-results/screenshots/ (the focused run's artifact).
 */
const sql = postgres(process.env.DATABASE_URL!);
test.afterAll(async () => { await sql.end(); });
test.beforeEach(async ({ context }) => { await context.addCookies([staffSessionCookie()]); });

const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations()
  .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
async function look(page: Page, name: string, project: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/signing-${name}-${project}${colorScheme === "dark" ? "-dark" : ""}.png`, fullPage: true });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("Documenso is refused off while a form waits there, then turned off, and on again", async ({ page }, info) => {
  const held = (await sql`SELECT id, state FROM signature_request WHERE signed_in = 'documenso' AND document_id IS NOT NULL AND state IN ('waiting', 'signed')`) as unknown as { id: string; state: string }[];
  const owed = (await sql`SELECT id FROM signature_request WHERE evidence_owed`).map((r) => r.id as string);
  const [on] = await sql`SELECT value FROM setting WHERE key = 'plugins.on'`;
  expect(held.length).toBeGreaterThan(0);
  try {
    await page.goto("/staff/settings/forms");
    const notYet = page.getByRole("region", { name: /Not yet/ });
    await expect(notYet).toContainText("waiting for a signature in Documenso.");
    // One form leads to itself, more to the list.
    const [n] = await sql`SELECT count(*)::int AS n FROM signature_request WHERE signed_in = 'documenso' AND document_id IS NOT NULL AND state = 'waiting'`;
    if (n!.n === 1) await expect(notYet.getByRole("link", { name: "Open the form" })).toHaveAttribute("href", /^\/staff\/forms\/requests\/[0-9a-f-]{36}$/);
    else await expect(notYet.getByRole("link", { name: "Open Signed forms" })).toHaveAttribute("href", "/staff/forms");
    await expect(page.getByRole("button", { name: "Turn off Documenso", exact: true })).toHaveCount(0);
    await look(page, "refused", info.project.name);
    // The way out for a Documenso that is gone for good says what is lost; it is looked at here, never pressed.
    await page.getByRole("button", { name: "Turn off Documenso anyway" }).click();
    const anyway = page.getByRole("dialog", { name: "Turn off Documenso anyway?" });
    await expect(anyway).toContainText(/The portal loses any signatures on \d+ forms? Documenso hasn't finished/);
    await expect(anyway.getByRole("button", { name: "Keep it on" })).toBeFocused();
    await look(page, "anyway", info.project.name);
    await anyway.getByRole("button", { name: "Keep it on" }).click();
    await expect(anyway).toBeHidden();

    await sql`UPDATE signature_request SET state = 'declined' WHERE id = ANY(${held.map((r) => r.id)}::uuid[])`;
    await sql`UPDATE signature_request SET evidence_owed = false WHERE id = ANY(${owed}::uuid[])`;
    await page.reload();
    await page.getByRole("button", { name: "Turn off Documenso" }).click();
    const dialog = page.getByRole("dialog", { name: "Turn off Documenso?" });
    await expect(dialog).toContainText(/Families will see "Not ready yet" on \d+ forms? until staff write/);
    await expect(dialog).toContainText("Signed forms and Documenso's settings are kept.");
    await expect(dialog.getByRole("button", { name: "Keep it on" })).toBeFocused();
    await look(page, "dialog", info.project.name);
    await dialog.getByRole("button", { name: "Turn off Documenso" }).click();

    await expect(page).toHaveURL(/\/staff\/settings\/integrations\?was=documenso$/);
    const signing = page.getByRole("region", { name: "Signing", exact: true });
    await expect(page.getByText("Documenso is off. Families can still sign forms in the portal.")).toBeVisible();
    await expect(signing).toContainText("If a form needs its own PDF, turn on one signing service.");
    await look(page, "integrations-off", info.project.name);
    expect((await page.goto("/staff/settings/forms"))?.status()).toBe(404);

    await page.goto("/staff/settings/integrations");
    await page.getByRole("button", { name: "Turn on Documenso" }).click();
    await expect(page).toHaveURL(/\/staff\/settings\/forms\/setup$/);
    await page.goto("/staff/settings/integrations");
    await expect(signing.getByRole("link", { name: /Documenso/ })).toHaveAttribute("href", "/staff/settings/forms");
    await look(page, "integrations-on", info.project.name);
  } finally {
    for (const r of held) await sql`UPDATE signature_request SET state = ${r.state} WHERE id = ${r.id}`;
    await sql`UPDATE signature_request SET evidence_owed = true WHERE id = ANY(${owed}::uuid[])`;
    await sql`UPDATE setting SET value = ${sql.json(on!.value as string[])} WHERE key = 'plugins.on'`;
  }
});
