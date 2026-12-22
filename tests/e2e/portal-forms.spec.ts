import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import postgres from "postgres";
import { parentSessionCookie } from "./parent-session";
import { staffSessionCookie } from "./staff-session";
import { E2E_PORTAL_FORM, removePortalForm } from "./portal-form-seed";

/**
 * A form signed in the portal, from staff writing it to a parent signing and opening it, with no Documenso anywhere
 * (docs/superpowers/specs/2026-12-21-signing-design.md; design/mocks/signing/index.html, screens 1 to 6), at 390 and 1440.
 * The form is this spec's own, asked of the Quetzalcoatl family alone, and is taken away after. Each screen's picture is
 * saved for the owner to look at, light and dark (test-results/screenshots/).
 */
const sql = postgres(process.env.DATABASE_URL!);
let requirementId = "";
test.beforeEach(async () => {
  const [step] = await sql`SELECT s.id FROM season_step s JOIN season n ON n.id = s.season_id WHERE n.is_current AND s.name = 'Join'`;
  const [r] = await sql`INSERT INTO requirement (step_id, kind, title, required, applies_to, covers, position) VALUES (${step!.id}, 'form', 'Bus trip consent', false, 'family', 'chosen', 190) RETURNING id`;
  requirementId = r!.id as string;
  await sql`INSERT INTO requirement_cover (requirement_id, family_id) SELECT ${requirementId}, family_id FROM accounting_link WHERE customer_id = 'E2E-FAMILY' AND family_id IS NOT NULL`;
});
test.afterEach(async () => { await removePortalForm(sql, requirementId); });
test.afterAll(async () => { await sql.end(); });

const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), `${page.url()} scrolls sideways`).toBe(false);
/** The screen's picture in both looks, and no accessibility finding in it. */
async function look(page: Page, name: string, project: string): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.screenshot({ path: `test-results/screenshots/portal-form-${name}-${colorScheme}-${project}.png`, fullPage: true, animations: "disabled" });
  }
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await noSidewaysScroll(page);
  const { violations } = await new AxeBuilder({ page }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), name).toEqual([]);
}

test("staff write a form, a parent signs it, and both can open what was signed", async ({ page, context }, info) => {
  test.setTimeout(120_000);
  const p = info.project.name;
  const [step] = await sql`SELECT s.season_id FROM requirement r JOIN season_step s ON s.id = r.step_id WHERE r.id = ${requirementId}`;
  const staffPage = `/staff/seasons/${step!.season_id}/requirements/${requirementId}`;
  await context.addCookies([staffSessionCookie()]);
  await page.goto(staffPage);
  const card = page.getByRole("region", { name: "The form to sign" });
  const words = card.getByRole("textbox", { name: "The form's words" });
  await expect(words).toBeVisible();
  await expect(card).not.toContainText("Documenso");
  await look(page, "1a-write", p);
  await card.getByRole("button", { name: "Save the form" }).click();
  await expect(card.getByRole("alert")).toContainText("Write the words families will sign.");
  await words.click();
  await page.keyboard.type("My family may travel with the band to the events on this season's calendar.");
  await card.getByRole("button", { name: "Save the form" }).click();
  await expect(card.getByRole("status")).toContainText("Saved. Families can sign it now.");
  await expect(card.getByRole("status")).toBeFocused();
  await expect(card.getByRole("button", { name: "Change the form" })).toBeVisible();
  await look(page, "1b-saved", p);

  await context.clearCookies();
  await context.addCookies([parentSessionCookie()]);
  await page.goto("/forms");
  await page.getByRole("link", { name: /Bus trip consent/ }).click();
  await expect(page.getByRole("heading", { level: 2 })).toHaveText("Before you sign");
  await page.getByRole("button", { name: "I agree to sign electronically" }).click();
  const box = page.getByRole("region", { name: "Read and sign" });
  await expect(box).toContainText("My family may travel with the band");
  await expect(box.locator(".form-words")).toBeFocused();
  await look(page, "3-read", p);

  // No name: said by the field, which takes the focus. Nothing is sent.
  await box.getByRole("button", { name: "Sign this form" }).click();
  await expect(box.getByLabel("Type your full name")).toBeFocused();
  await expect(box).toContainText("Type your full name to sign this form.");
  await look(page, "3-no-name", p);

  // Staff save new words while the form is open: the parent reads again, with the name empty.
  await box.getByLabel("Type your full name").fill("Zelda Quetzalcoatl");
  const body = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "My family rides the bus both ways." }] }] });
  await sql`INSERT INTO form_version (requirement_id, n, body, sha256) VALUES (${requirementId}, 2, ${body}, encode(sha256(convert_to(${body}, 'UTF8')), 'hex'))`;
  await box.getByRole("button", { name: "Sign this form" }).click();
  const notice = page.getByRole("main").getByRole("alert");
  await expect(notice).toContainText("You haven't signed yet. The club changed this form while you were reading, so please read it again and then sign.");
  await expect(notice).toBeFocused();
  await expect(box).toContainText("My family rides the bus both ways.");
  await expect(box.getByLabel("Type your full name")).toHaveValue("");
  await look(page, "5-changed", p);

  await box.getByLabel("Type your full name").fill("Zelda Quetzalcoatl");
  await box.getByLabel("Type your full name").press("Enter");
  const done = page.getByText("Thank you! There's nothing more to do. We'll email you a copy.");
  await expect(done).toBeFocused();
  await expect(notice).toHaveCount(0);
  await look(page, "4a-signed", p);

  await page.getByRole("link", { name: "Open the signed form" }).click();
  await expect(page).toHaveURL(/\/forms\/[0-9a-f-]{36}\/record$/);
  await expect(page.getByRole("region", { name: "What was signed" })).toContainText("My family rides the bus both ways.");
  await expect(page.getByRole("region", { name: "Who signed" })).toContainText("Zelda Quetzalcoatl");
  await look(page, "6-record", p);
  // On paper: the words and who signed, with none of the portal around them.
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("button", { name: "Print the signed form", includeHidden: true })).toBeHidden();
  await expect(page.locator("nav.tabs")).toBeHidden();
  await expect(page.getByText("My family rides the bus both ways.")).toBeVisible();
  await page.screenshot({ path: `test-results/screenshots/portal-form-6-print-${p}.png`, fullPage: true });
  // From dark mode too: dark ink on white paper.
  await page.emulateMedia({ media: "print", colorScheme: "dark" });
  await page.screenshot({ path: `test-results/screenshots/portal-form-6-print-dark-${p}.png`, fullPage: true });
  const inks = await page.locator(".record-page *").evaluateAll((all) => [...new Set(all.map((el) => getComputedStyle(el).color))]);
  expect(inks).toEqual(["rgb(0, 0, 0)"]);
  await page.emulateMedia({ media: "screen", colorScheme: "light" });

  // Staff open the same, with its record code.
  await context.clearCookies();
  await context.addCookies([staffSessionCookie()]);
  const [e] = await sql`SELECT e.id, f.sha256 FROM signed_form_evidence e JOIN signed_form_file f ON f.evidence_id = e.id WHERE e.requirement_id = ${requirementId}`;
  await page.goto(`/staff/forms/evidence/${e!.id}`);
  await expect(page.getByRole("region", { name: "Record code" })).toContainText(e!.sha256 as string);
  await expect(page.getByRole("main")).not.toContainText(/Documenso|sealed/i);
  await look(page, "6-staff-evidence", p);
});

test("a form still waiting for another guardian, for the parent and for staff who start it again", async ({ page, context }, info) => {
  const p = info.project.name;
  const [zelda] = await sql`SELECT id, name, email FROM parent WHERE email = 'zelda@example.com'`;
  await sql`UPDATE requirement SET form = ${sql.json({ signedIn: "portal", signers: "every" })} WHERE id = ${requirementId}`;
  const body = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "My family rides the bus both ways." }] }] });
  const [v] = await sql`INSERT INTO form_version (requirement_id, n, body, sha256) VALUES (${requirementId}, 1, ${body}, encode(sha256(convert_to(${body}, 'UTF8')), 'hex')) RETURNING id`;
  const at = new Date().toISOString();
  const [r] = await sql`INSERT INTO signature_request (requirement_id, family_id, state, signed_in, signers_mode, subject_name, signers)
    SELECT ${requirementId}, family_id, 'waiting', 'portal', 'every', 'Quetzalcoatl Family', ${sql.json([{ parentId: zelda!.id, recipientId: null, name: zelda!.name, email: zelda!.email, signedAt: at },
      { parentId: crypto.randomUUID(), recipientId: null, name: "Quill Quetzalcoatl", email: "quill@example.com", signedAt: null }])} FROM accounting_link WHERE customer_id = 'E2E-FAMILY' AND family_id IS NOT NULL RETURNING id`;
  await sql`INSERT INTO form_signature (request_id, parent_id, version_id, form_title, typed_name, name, email, signed_at) VALUES (${r!.id}, ${zelda!.id}, ${v!.id}, 'Bus trip consent', 'Zelda Quetzalcoatl', ${zelda!.name}, ${zelda!.email}, ${at})`;
  await context.addCookies([parentSessionCookie()]);
  await page.goto(`/forms/${r!.id}`);
  await expect(page.getByRole("region", { name: "This form" })).toContainText("Thank you, you've signed. It still needs Quill Quetzalcoatl to sign, and then we'll email you a copy.");
  await look(page, "4b-waiting", p);

  await context.clearCookies();
  await context.addCookies([staffSessionCookie()]);
  await page.goto(`/staff/forms/requests/${r!.id}`);
  await expect(page.getByRole("region", { name: "Start again" })).toContainText("The form's words changed after a guardian signed");
  await look(page, "staff-request", p);
  await page.goto("/staff/settings/parts");
  await look(page, "settings-parts", p);
  await page.goto("/staff/settings/emails/form_copy_words");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Signed copy, signed in the portal");
  await page.screenshot({ path: `test-results/screenshots/portal-form-email-${p}.png`, fullPage: true });
});

test("the seeded signed form opens for its own family, and another family's answers 404", async ({ page, context }) => {
  await context.addCookies([parentSessionCookie()]);
  await page.goto(`/forms/${E2E_PORTAL_FORM.own}/record`);
  await expect(page.getByRole("main")).toContainText(E2E_PORTAL_FORM.words);
  const res = await page.goto(`/forms/${E2E_PORTAL_FORM.other}/record`);
  expect(res?.status()).toBe(404);
  await expect(page.locator("body")).not.toContainText(E2E_PORTAL_FORM.otherTyped);
});
