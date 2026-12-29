import { test, expect, type Locator } from "@playwright/test";
import postgres from "postgres";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { generateCertificate } from "../../src/lib/auth/certificate-crypto";
import { createSecretBox } from "../../src/lib/crypto/secret-box";
import { E2E_ACCOUNT, connectZelda, googleOnForParents } from "./accounts-seed";
import { keepZeldaProof, setZeldaProof } from "./authenticator-steps";
import { startMailSink } from "../helpers/mail-sink";
import { E2E_HEALTH } from "./health-seed";
import { E2E_DUES } from "./dues-seed";
import { staffSessionCookie } from "./staff-session";
import { E2E_PUSH, IPHONE_SAFARI, canNotify, cantNotify } from "./notification-browser";
import { PARENT_SESSION_TOKEN, parentSessionCookie } from "./parent-session";
import { BULK, seedBulk } from "./bulk-seed";
import { LINKS, seedLinks } from "./links-seed";
import { E2E_CALENDAR } from "./calendar-seed";
import { breakOutsideCalendars, E2E_OUTSIDE, openOutsideCalendars } from "./outside-calendars-seed";
import { E2E_MESSAGE, E2E_SCHEDULED } from "./messages-seed";
import { stopEmailsToken } from "./stop-emails-seed";
import { E2E_LENT } from "./lent-seed";
import { shirtPng } from "./store-photo";
import { E2E_SHOP_ORDERS, openShop, SHOP_BAG, shopOrderAddress } from "./shop-seed";
import { E2E_STORE } from "./store-seed";
import { clearRequests, E2E_REQUEST } from "./guardian-request-seed";
import { clearRegistrations, E2E_REGISTRATION, mintAskLink, registrationOn, welcomes } from "./registration-seed";
import { E2E_FILES, E2E_GROUP_FILES } from "./club-files-seed";
import { MOVER, makeMover, mintMoverLink, removeMover } from "./email-link-seed";
import { QUESTIONS, removeQuestions, seedQuestions } from "./questions-seed";
import { withoutQuickBooksTokens } from "./no-quickbooks-tokens";
import { e2eMailPort, e2ePort } from "./run-config";
import { mailAndBooks, nameTheClub, newClub, unlockSetup } from "./new-club-seed";
import { NO_SUCH_LINK } from "./signin-links";
import { finishSetup, HOLDER, holderIsAdmin, holderOfAPasskey, NEWCOMER, NEWCOMER_PASSWORD, newcomerSignsIn, newcomerWithLink, portalSigninOn, removeStaffSignin, reopenSetup, resetLinkFor, seededAdminWithPasskey, seededStaffWithGoogle, seededStaffWithoutGoogle, staffAppCode } from "./staff-signin-seed";
import { menuButton, pick } from "./row-menu";

/**
 * Pictures for the owner to look at, not a check of pixels: the QuickBooks settings page and its Disconnect asking first, a
 * Drawer and a ConfirmDialog on the design-system gallery, step 2 of setup asking which
 * company with "A different company" chosen (the owner's finding of 2026-11-25), and the switch page, at each project's
 * width (390 and 1440). Each is saved under test-results/screenshots/, which the focused run uploads as the artifact
 * "screenshots" (.github/workflows/focused.yml). The seed's connection is hidden for step 2 and the switch page, its
 * company kept for the roster, and put back; no press is ever selected. And a bulk action's Drawer on Accounting links
 * (Link to their suggested families, before its press), on data tests/e2e/bulk-seed.ts adds and takes away.
 *
 * And the Material 3 Expressive review set (the owner's of 2026-11-26): the parent's Home on a phone, the staff Home (the
 * rail) and Settings › QuickBooks (the list pane) on a desktop, each in light and in dark; Accounting links with a row
 * ticked (the floating toolbar) and its bulk sheet open, at both widths.
 *
 * And the Accounting links redesign (the owner's approval of 2026-11-27): the list with one row's details open and two
 * rows ticked, and a family's Review drawer, at both widths (390: the phone's list and its full-screen drawer).
 *
 * And the Families pages with no books (stage 5's slice P2), and the staff menu and Integrations with no books (slice
 * P3), at both widths.
 *
 * And the parent's Home and Family with no books (stage 5's slice P4): no Payments tab and no money box, at both widths.
 *
 * And email templates (docs/superpowers/specs/2026-11-28-email-templates-design.md): Settings › Emails, one email open
 * (Please sign) with its editor, preview and fields, its Insert field menu open, and a sign-in email (Reset your
 * password), at both widths, the email page in dark too. Nothing is saved.
 *
 * And Web Push's opt-in (docs/agents/push.md): the Display page's Notifications card, off and then on (the browser's
 * permission granted, and a subscription row put in for the seeded session and taken away after), at both widths,
 * light and dark. Nothing is pressed.
 *
 * And Home's offer of notifications (issue #244): the button, an iPhone's steps, and the three answers, at both widths,
 * light and dark. What a press keeps is taken away after.
 *
 * And the check of the portal's requests with a repeated request ID's result (Intuit's requestid, 2026-12-02), at both
 * widths, on a run put in and taken away after.
 *
 * And the Family page naming a parent's other families (issue #216), at both widths, light and dark.
 *
 * And a change of a parent's sign-in email by staff (issue #192): the card in each of its states, and the link's page
 * asking, done and refused, at both widths, light and dark.
 *
 * And staff portal sign-in (issue #312): the sign-in page, the set-up link's page, Settings, Staff and Staff sign-in.
 *
 * And how you sign in, on a staff member's own Your account (issue #424).
 *
 * And a new club's setup with no Microsoft or Google app (issue #452): steps 2 and 5, and step 2 of a reopened setup.
 *
 * And Health's Email words line with Settings › Emails saying Needs a look, and the Family name field (issue #194).
 *
 * And Delete this season (issue #335): its button, its dialog, the words in its place, and Seasons after it.
 *
 * And the portal's address on setup (before the code, and at a step), on Health, and with its mismatch warning (issue
 * #315), at both widths, light and dark.
 *
 * And a parent's request for another guardian (issue #275): the Family card, its Drawer, and staff's Requests pages, at
 * 2560 too.
 *
 * And questions for families (issue #333): Home's To do, the Questions page open, saved, and closed, staff writing and
 * changing a question, the answers and the Drawer that answers for a family, at both widths, light and dark.
 *
 * And a requirement to bring back lent items (issue #453): staff adding and changing one, its progress, and a family's
 * Home, Season and Calendar, at both widths, light and dark.
 *
 * And checking in at a shift another guardian of the family is on too, with the shift's printed sheet (issue #267).
 *
 * And club files (issue #342): the staff page with its Drawers and Remove asking, the parent's page and Home's card.
 * And the Parents list and a person's page with QuickBooks on and with no books (issue #355), light and dark.
 *
 * And what making a family or a student inactive says before the press (issue #332), with no books and with QuickBooks on.
 *
 * And an iPhone's Home Screen steps on the sign-in page and on Display, with the Notifications card's iPhone notice
 * (issue #331).
 *
 * And Health's Staff sign-in line, working and not, the staff home's warning that the portal's email stops with the
 * Microsoft certificate, and the email to Admins (issue #367); and staff passkeys made at another address, on Health and
 * Settings, Staff (issue #454).
 *
 * And a message for a group (issue #400): New message with Chosen groups, the staff list's For, the edit page's line, and
 * a parent's message, light and dark.
 *
 * And a message to one family (issue #277): the button on its page with QuickBooks and with no books, the form, the list,
 * the message, its edit and its delete question, one to a family nobody can sign in for, and a parent's message.
 *
 * And a scheduled message (issue #278): New message with a time and with one refused, the Scheduled card with one that
 * didn't post, a message's page for its writer and for an Admin, one that didn't post, its edit, its delete question and
 * the staff home's line.
 *
 * And billing families for a payment (issue #468): Paid by's button, the bill, who to bill, the dialog, the page afterward
 * with one refused, and a waiver's line about an invoice already made, at both widths, light and dark. Nothing is sent.
 */
// A picture test stopped partway leaves the data it changed for every test after it, so each has at least two minutes,
// not the usual 30 seconds. A test that needs longer sets its own; none sets less.
test.setTimeout(120_000);

const sql = postgres(process.env.DATABASE_URL!);
test.afterAll(async () => { await sql.end(); });
test.beforeEach(async ({ context }) => { await context.addCookies([staffSessionCookie()]); });

const REALM = "9130000000000001";
const shot = (name: string, project: string) => ({ path: `test-results/screenshots/${name}-${project}.png`, fullPage: true });
const SCHEMES = ["light", "dark"] as const;
/** Every animation on the page that ends run to its end (a spring caught midway is not the look). */
const settle = (page: import("@playwright/test").Page) => page.evaluate(() => Promise.all(document.getAnimations()
  .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity) // a busy spinner turns for ever
  .map((a) => a.finished.catch(() => undefined))));

test("the parent's Home on a phone, light and dark, for the owner to look at", async ({ page, context }, info) => {
  test.skip(info.project.name !== "phone", "the phone's picture");
  await context.addCookies([parentSessionCookie()]);
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await settle(page);
    await page.screenshot(shot(`parent-home-${scheme}`, info.project.name));
  }
});

test("the staff Home and Settings › QuickBooks on a desktop, light and dark, for the owner to look at", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the desktop's pictures: the rail and the list pane");
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/staff");
    await expect(page.locator("nav.staff-rail")).toBeVisible();
    await settle(page);
    await page.screenshot(shot(`staff-home-${scheme}`, info.project.name));
    await page.goto("/staff/settings/quickbooks");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("QuickBooks");
    await settle(page);
    await page.screenshot(shot(`quickbooks-settings-${scheme}`, info.project.name));
  }
});

test("the QuickBooks pages, for the owner to look at", async ({ page }, info) => {
  await page.goto("/staff/settings/quickbooks");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("QuickBooks");
  await page.screenshot(shot("quickbooks-settings", info.project.name));

  await sql`UPDATE qbo_connection SET realm_id = NULL`;
  try {
    // The club's app is set to a sandbox and the families came from the real books: "A different company" is chosen.
    await sql`UPDATE setting SET value = ${sql.json({ realmId: REALM, companyName: "E2E Sandbox Company", environment: "production" })} WHERE key = 'roster.source'`;
    await page.goto("/staff/settings/quickbooks/setup?step=connect");
    await expect(page.getByRole("radio", { name: /^A different company/ })).toBeChecked();
    await expect(page.getByRole("heading", { name: "What a switch ends" })).toBeVisible();
    await page.screenshot(shot("setup-step-2-different-company", info.project.name));

    await page.goto("/staff/settings/quickbooks/switch");
    await expect(page.getByRole("button", { name: "Switch companies: sign in to Intuit" })).toBeVisible();
    await page.screenshot(shot("switch-page", info.project.name));
  } finally {
    await sql`UPDATE setting SET value = ${sql.json({ realmId: REALM })} WHERE key = 'roster.source'`;
    await sql`UPDATE qbo_connection SET realm_id = ${REALM}`;
  }
});

/**
 * Settings › QuickBooks › Check the portal's requests, with a sandbox run whose one result is the check of a repeated
 * request ID (`repeat_request_id`, the owner's slice of 2026-12-02): its row under Changing, learned, beside the rows a
 * run made before it holds no result for. The run is put in and taken away after; nothing is pressed.
 */
test("the check of the portal's requests with a repeated request ID's result, for the owner to look at", async ({ page }, info) => {
  const results = [{ key: "repeat_request_id", outcome: "learned", code: null, learned: { second: "accepted", sameRecord: true, made: 1 } }];
  const [run] = await sql`INSERT INTO qbo_check_run (realm_id, environment, writes, tag, started_by_label, outcome, results, finished_at)
    VALUES (${REALM}, 'sandbox', true, '2026-12-02 e2e1', 'admin@example.org', 'passed', ${sql.json(results)}, now()) RETURNING id`;
  try {
    await page.goto("/staff/settings/quickbooks/check");
    await expect(page.getByRole("rowheader", { name: "The same change sent twice with one request ID" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("quickbooks-check-repeat-request-id", info.project.name));
  } finally {
    await sql`DELETE FROM qbo_check_run WHERE id = ${run!.id}`;
  }
});

/**
 * Settings › Boosters Rocket Connect, the portal's one registration with the relay, the core's since it moved out of
 * QuickBooks' setup: not registered yet (the seed's), then registered (a row put in with a public key and a portal id
 * only, nothing that signs, and taken away after), with its row on Integrations, at each project's width.
 */
test("Settings › Boosters Rocket Connect, for the owner to look at", async ({ page }, info) => {
  await page.goto("/staff/settings/connect");
  await expect(page.getByRole("heading", { name: "Not registered yet" })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("connect-not-registered", info.project.name));
  await sql`INSERT INTO qbo_relay (public_key, private_key_ciphertext, private_key_key_id, key_made_at, portal_id, portal_id_saved_at)
    VALUES (${"q3Zt0b9kVnR2wXy5uL8eHfJ1aCdM4pGsT6oKiB7zN0Q"}, 'not-a-key', '00000000', now(), 'brp_a1b2c3d4e5f6g7h8', now())`;
  try {
    await page.goto("/staff/settings/connect");
    await expect(page.getByRole("heading", { name: "Ready to connect" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("connect-registered", info.project.name));
    await page.goto("/staff/settings/integrations");
    await expect(page.getByRole("heading", { name: "Boosters Rocket Connect" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("integrations-with-connect", info.project.name));
    // The item's logo follows the theme: its other file on a dark page.
    if (info.project.name === "desktop") {
      await page.emulateMedia({ colorScheme: "dark" });
      const logo = page.locator('[data-integration="connect"] .logo-connect');
      await expect(logo.locator(".mark-on-dark")).toBeVisible();
      await expect(logo.locator(".mark-on-light")).toBeHidden();
      await settle(page);
      await page.screenshot(shot("integrations-with-connect-dark", info.project.name));
      await page.goto("/staff/settings/connect");
      await expect(page.locator(".integration-head .mark-on-dark")).toBeVisible();
      await settle(page);
      await page.screenshot(shot("connect-registered-dark", info.project.name));
    }
  } finally {
    await sql`DELETE FROM qbo_relay`;
  }
});

/**
 * The Families pages with no books (stage 5's slice P2): QuickBooks is turned off for the pictures (`plugins.on` empty)
 * and turned on again after. The roster, a family's page, and its Add a student drawer, at each project's width.
 */
test("the Families pages with no books, for the owner to look at", async ({ page }, info) => {
  const [family] = await sql`SELECT family_id FROM accounting_link WHERE customer_id = 'E2E-FAMILY' AND family_id IS NOT NULL`;
  await sql`UPDATE setting SET value = ${sql.json(["documenso"])} WHERE key = 'plugins.on'`;
  try {
    await page.goto("/staff/roster");
    await expect(page.getByRole("heading", { name: "Add a family" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("no-books-roster", info.project.name));
    await page.goto(`/staff/roster/${family!.family_id as string}`);
    await expect(page.getByRole("heading", { name: "Change the family" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("no-books-family", info.project.name));
    await page.goto(`/staff/roster/${family!.family_id as string}?add-student-here=1`);
    const drawer = page.getByRole("dialog", { name: "Add a student" });
    await expect(drawer).toBeVisible();
    await drawer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: `test-results/screenshots/no-books-add-student-${info.project.name}.png` });
  } finally {
    await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
  }
});

/**
 * Make active again (issue #254), with no books and with QuickBooks on: an inactive family's page and its Drawer with a
 * student ticked, and an active family with an inactive student's row and the dialog that says who can sign in again
 * (the students rule in force); then the list, the Drawer when its name is taken, with a free one offered, and the
 * answer under the page's head. The families are put in for the pictures and taken away after.
 */
test("Make active again on a family and a student, for the owner to look at", async ({ page }, info) => {
  const [gone] = await sql`INSERT INTO family (name, active) VALUES ('Oakhurst Family', false) RETURNING id`;
  const [here] = await sql`INSERT INTO family (name, active) VALUES ('Elmwood Family', true) RETURNING id`;
  const [ana] = await sql`INSERT INTO parent (name, email) VALUES ('Ana Oakhurst', 'ana.oakhurst@example.com') RETURNING id`;
  await sql`INSERT INTO student (name, active, family_id) VALUES ('Amy Oakhurst', false, ${gone!.id}), ('Bo Oakhurst', false, ${gone!.id}), ('Eve Elmwood', false, ${here!.id})`;
  await sql`INSERT INTO guardian (parent_id, family_id, status) VALUES (${ana!.id}, ${gone!.id}, 'active'), (${ana!.id}, ${here!.id}, 'active')`;
  const [settings] = await sql`SELECT value FROM setting WHERE key = 'parents.settings'`;
  try {
    for (const books of ["no-books", "quickbooks"] as const) {
      await sql`UPDATE setting SET value = ${sql.json(books === "no-books" ? ["documenso"] : ["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
      await page.goto(`/staff/roster/${gone!.id as string}`);
      await expect(page.getByRole("heading", { name: "This family is inactive" })).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`active-again-family-${books}`, info.project.name));
      await page.goto(`/staff/roster/${gone!.id as string}?make-active=1`);
      const drawer = page.getByRole("dialog", { name: "Make Oakhurst Family active again" });
      await expect(drawer).toBeVisible();
      await drawer.getByLabel("Amy Oakhurst").check();
      await drawer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      await page.screenshot({ path: `test-results/screenshots/active-again-drawer-${books}-${info.project.name}.png` });
      await page.goto(`/staff/roster/${here!.id as string}`);
      await expect(page.getByRole("row").filter({ hasText: "Eve Elmwood" })).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`active-again-student-${books}`, info.project.name));
    }
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`/staff/roster/${gone!.id as string}?make-active=1`);
      const drawer = page.getByRole("dialog", { name: "Make Oakhurst Family active again" });
      await expect(drawer).toBeVisible();
      await drawer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      await page.screenshot({ path: `test-results/screenshots/active-again-drawer-${scheme}-${info.project.name}.png` });
    }
    await page.emulateMedia({ colorScheme: "light" });
    await sql`UPDATE setting SET value = ${sql.json({ ...(settings!.value as Record<string, unknown>), requireActiveStudents: true } as never)} WHERE key = 'parents.settings'`;
    await page.goto(`/staff/roster/${here!.id as string}`);
    const eve = page.getByRole("row").filter({ hasText: "Eve Elmwood" });
    if (await menuButton(eve).count()) await pick(eve, "Make active again");
    else await eve.getByRole("button", { name: /^Make active again/ }).click();
    const dialog = page.getByRole("dialog", { name: "Make Eve Elmwood active again?" });
    await expect(dialog).toContainText("Ana Oakhurst will be able to sign in to it, while parent sign-ins are on.");
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: `test-results/screenshots/active-again-dialog-${info.project.name}.png` });
    // With the students rule in force and nobody ticked, then its name taken by an active family, then the answer.
    await sql`UPDATE family SET name = 'Oakhurst Family' WHERE id = ${here!.id}`;
    await page.goto("/staff/roster?q=Oakhurst&show=inactive");
    await expect(page.getByText("Not linked: inactive in the portal")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("active-again-list", info.project.name));
    await page.goto(`/staff/roster/${gone!.id as string}?make-active=1`);
    const taken = page.getByRole("dialog", { name: "Make Oakhurst Family active again" });
    await expect(taken).toContainText("Nobody can sign in to it until it has an active student.");
    await taken.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: `test-results/screenshots/active-again-drawer-rule-${info.project.name}.png` });
    await taken.getByLabel("Amy Oakhurst").check();
    await taken.getByRole("button", { name: "Make Oakhurst Family active again" }).click();
    const offer = taken.getByRole("button", { name: /^Make active as “/ });
    await expect(offer).toBeVisible();
    await page.screenshot({ path: `test-results/screenshots/active-again-offer-${info.project.name}.png` });
    await offer.click();
    await expect(page.getByText(/Made Oakhurst Family active again as .*, with Amy Oakhurst\./)).toBeVisible();
    await expect(taken).toHaveCount(0);
    await page.screenshot({ path: `test-results/screenshots/active-again-answer-${info.project.name}.png` });
  } finally {
    await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
    if (settings) await sql`UPDATE setting SET value = ${sql.json(settings.value as never)} WHERE key = 'parents.settings'`;
    await sql`DELETE FROM guardian WHERE parent_id = ${ana!.id}`;
    await sql`DELETE FROM parent WHERE id = ${ana!.id}`;
    await sql`DELETE FROM student WHERE family_id IN (${gone!.id}, ${here!.id})`;
    await sql`DELETE FROM family WHERE id IN (${gone!.id}, ${here!.id})`;
  }
});

/**
 * What making a family or a student inactive says before the press that does it (issue #332): with no books and, for a
 * family QuickBooks doesn't have, with it on; then a linked family's and a linked student's. Nothing is made inactive.
 */
test("what making a family or a student inactive says, for the owner to look at", async ({ page }, info) => {
  const [oak] = await sql`INSERT INTO family (name, active) VALUES ('Oakhurst Family', true) RETURNING id`;
  const [amy] = await sql`INSERT INTO student (name, active, family_id) VALUES ('Amy Oakhurst', true, ${oak!.id}) RETURNING id`;
  const [linked] = await sql`SELECT family_id FROM accounting_link WHERE customer_id = 'E2E-FAMILY' AND family_id IS NOT NULL`;
  const ask = async (path: string, name: string, says: string, file: string) => {
    await page.goto(path);
    const drawer = page.getByRole("dialog");
    await drawer.getByRole("button", { name: `Make ${name} inactive`, exact: true }).click();
    await expect(drawer).toContainText(says);
    await drawer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: `test-results/screenshots/make-inactive-${file}-${info.project.name}.png` });
  };
  const ITS = "Its places on shifts that haven't started are freed.", THEIRS = "Their places on volunteer shifts that haven't started are freed.";
  try {
    for (const books of ["no-books", "quickbooks"] as const) {
      await sql`UPDATE setting SET value = ${sql.json(books === "no-books" ? ["documenso"] : ["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
      await ask(`/staff/roster/${oak!.id as string}?change-here=1`, "Oakhurst Family", `Its season, forms and volunteer credit are kept. ${ITS}`, `family-${books}`);
      await ask(`/staff/roster/${oak!.id as string}?change-student-here=${amy!.id as string}`, "Amy Oakhurst", THEIRS, `student-${books}`);
    }
    await ask(`/staff/roster/${linked!.family_id as string}?change=E2E-FAMILY`, "Quetzalcoatl Family", ITS, "family-linked");
    await ask(`/staff/roster/${linked!.family_id as string}?change=E2E-S1`, "Xochitl Quetzalcoatl", THEIRS, "student-linked");
  } finally {
    await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
    await sql`DELETE FROM student WHERE id = ${amy!.id}`;
    await sql`DELETE FROM family WHERE id = ${oak!.id}`;
  }
});

/**
 * The parent's Home and Family with no books (stage 5's slice P4, and issue 248): QuickBooks turned off and the stored
 * membership shape taken away for the pictures, as in a club that never had books, and both put back after.
 */
test("the parent's Home, Family and tabs with no books, for the owner to look at", async ({ page, context }, info) => {
  await context.addCookies([parentSessionCookie()]);
  await sql`UPDATE setting SET value = ${sql.json(["documenso"])} WHERE key = 'plugins.on'`;
  const [shape] = await sql`DELETE FROM setting WHERE key = 'membership.shape' RETURNING value`;
  try {
    for (const [path, name] of [["/", "no-books-parent-home"], ["/family", "no-books-parent-family"]] as const) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quetzalcoatl Family");
      await settle(page);
      await page.screenshot(shot(name, info.project.name));
    }
  } finally {
    await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
    if (shape) await sql`INSERT INTO setting (key, value) VALUES ('membership.shape', ${sql.json(shape.value as Record<string, string>)}) ON CONFLICT (key) DO NOTHING`;
  }
});

/**
 * The Parents list and one person's page (issue #355), with QuickBooks on and with no books: the sentences about sending
 * and the "In QuickBooks" column are there only for books the portal writes to. The person is made and taken away here,
 * and nothing is pressed.
 */
test("Parents and a person's page, with books and without, for the owner to look at", async ({ page }, info) => {
  try {
    const id = await makeMover(sql, { setUp: true });
    for (const [on, name] of [[["quickbooks"], "books"], [[], "no-books"]] as const) {
      await sql`UPDATE setting SET value = ${sql.json([...on])} WHERE key = 'plugins.on'`;
      for (const [path, what] of [["/staff/parents", "parents"], [`/staff/parents/${id}`, "person"]] as const) {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        if (!on.length) await expect(page.locator("main")).not.toContainText("QuickBooks");
        for (const scheme of SCHEMES) {
          await page.emulateMedia({ colorScheme: scheme });
          await settle(page);
          await page.screenshot(shot(`${what}-${name}-${scheme}`, info.project.name));
        }
      }
    }
  } finally {
    await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
    await removeMover(sql);
  }
});

/**
 * The staff menu and Settings › Integrations with no books (stage 5's slice P3): QuickBooks is turned off for the
 * pictures and on again after. The staff home with its menu (the rail at 1440, the tab bar at 390), the Families hub
 * on a phone, and Integrations, at each project's width.
 */
test("the staff menu and Integrations with no books, for the owner to look at", async ({ page }, info) => {
  // No books and no store: all that is left of the Money group is Fundraising, which needs neither (tests/e2e/fundraising-seed.ts).
  await sql`UPDATE setting SET value = ${sql.json(["documenso"])} WHERE key = 'plugins.on'`;
  await sql`UPDATE setting SET value = ${sql.json({ where: "none" })} WHERE key = 'store.where'`;
  try {
    await page.goto("/staff");
    if (info.project.name === "phone") {
      await expect(page.locator("nav.staff-tabs")).toBeVisible();
      await expect(page.locator("nav.staff-tabs").getByRole("link", { name: "Money" })).toBeVisible();
    } else {
      await expect(page.locator("nav.staff-rail")).toBeVisible();
      await expect(page.locator("nav.staff-rail").getByRole("link", { name: "Balances" })).toHaveCount(0);
      await expect(page.locator("nav.staff-rail").getByRole("link", { name: "Fundraising" })).toBeVisible();
    }
    await settle(page);
    await page.screenshot(shot("no-books-staff-menu", info.project.name));
    if (info.project.name === "phone") {
      await page.goto("/staff/families");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Families");
      await settle(page);
      await page.screenshot(shot("no-books-families-hub", info.project.name));
    }
    await page.goto("/staff/settings/integrations");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Integrations");
    await expect(page.locator('[data-integration="quickbooks"]')).toHaveCount(0);
    await settle(page);
    await page.screenshot(shot("no-books-integrations", info.project.name));
  } finally {
    await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
    await sql`UPDATE setting SET value = ${sql.json({ where: "portal" })} WHERE key = 'store.where'`;
  }
});

/**
 * Setup's "Your books" step (stage 5's slice P8; mock, screen 1), with No accounting system chosen (the payments choice
 * under it) and with QuickBooks Online chosen, and Settings › Integrations' Accounting kind with QuickBooks on (screen
 * 2a), at each project's width. The step is asked only while nothing says which plugins are on, so the seed's
 * `plugins.on` is taken away and setup reopened for the pictures; nothing is pressed but a radio, and all of it is put back.
 */
test("setup's Your books step and Integrations' Accounting kind, for the owner to look at", async ({ page }, info) => {
  await page.goto("/staff/settings/integrations");
  await expect(page.getByRole("heading", { name: "Accounting", level: 2 })).toBeVisible();
  await expect(page.getByText("One accounting system is on at a time, with one company in it.")).toBeVisible();
  await settle(page);
  await page.screenshot(shot("integrations-accounting", info.project.name));

  const [held] = await sql`SELECT value FROM setting WHERE key = 'setup.state'`;
  const [on] = await sql`SELECT value FROM setting WHERE key = 'plugins.on'`;
  try {
    await sql`DELETE FROM setting WHERE key = 'plugins.on'`;
    const out = execFileSync("node", ["scripts/setup-code.mjs", "--reopen"], { encoding: "utf8", env: process.env });
    const code = /Setup code: (\S+)/.exec(out)![1]!;
    await page.goto("/setup");
    await page.getByLabel("Setup code").fill(code);
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(page.getByRole("heading", { level: 2, name: /^Step \d: / })).toBeVisible();
    await page.goto("/setup?step=books");
    await expect(page.getByRole("heading", { name: /^Step \d: Your books$/ })).toBeVisible();
    await page.getByRole("radio", { name: /^No accounting system/ }).check();
    await expect(page.getByRole("radio", { name: /^Track payments by hand/ })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("setup-books-none", info.project.name));
    await page.getByRole("radio", { name: /^QuickBooks Online/ }).check();
    await expect(page.getByRole("radio", { name: /^Track payments by hand/ })).toHaveCount(0);
    await settle(page);
    await page.screenshot(shot("setup-books-quickbooks", info.project.name));
  } finally {
    await sql`UPDATE setting SET value = ${sql.json(held!.value as Record<string, unknown>)} WHERE key = 'setup.state'`;
    await sql`DELETE FROM setting WHERE key = 'setup.code'`;
    await sql`INSERT INTO setting (key, value) VALUES ('plugins.on', ${sql.json(on!.value as string[])})
              ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  }
});

test("a Drawer and a ConfirmDialog, for the owner to look at", async ({ page }, info) => {
  await page.goto("/staff/settings/design-system?ds-drawer=1");
  const drawer = page.getByRole("dialog", { name: "Change the event" });
  await expect(drawer).toBeVisible();
  await drawer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished))); // slid all the way in, not caught mid-slide
  await page.screenshot({ path: `test-results/screenshots/drawer-${info.project.name}.png` });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Disconnect QuickBooks" }).click();
  await expect(page.getByRole("dialog", { name: "Disconnect QuickBooks?" })).toBeVisible();
  await settle(page); // sprung all the way in, not caught mid-fade
  await page.screenshot({ path: `test-results/screenshots/confirm-dialog-${info.project.name}.png` });
});

test("QuickBooks settings' Disconnect, asking first, for the owner to look at", async ({ page }, info) => {
  await page.goto("/staff/settings/quickbooks");
  await page.getByRole("button", { name: "Disconnect QuickBooks" }).click();
  await expect(page.getByRole("dialog", { name: "Disconnect QuickBooks?" })).toBeVisible();
  await settle(page); // sprung all the way in, not caught mid-fade
  await page.screenshot({ path: `test-results/screenshots/quickbooks-disconnect-${info.project.name}.png` });
});

test("a bulk action's Drawer on Accounting links, for the owner to look at", async ({ page }, info) => {
  const { drop } = await seedBulk(sql);
  try {
    await page.goto("/staff/links");
    const families = page.getByRole("region", { name: "Families" });
    await families.getByRole("checkbox", { name: `Select ${BULK.family}` }).check();
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/links-ticked-${info.project.name}.png` });
    const label = "Link 1 to its suggested family";
    if (info.project.name === "phone") {
      await families.getByRole("button", { name: "1 selected · Actions" }).click();
      await page.getByRole("dialog", { name: "1 family selected" }).getByRole("button", { name: label }).click();
    } else {
      await families.locator(".bulk-bar").getByRole("button", { name: label }).click();
    }
    const drawer = page.getByRole("dialog", { name: label });
    await expect(drawer).toContainText(`“${BULK.linkName}” to ${BULK.family}`);
    await drawer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: `test-results/screenshots/bulk-link-drawer-${info.project.name}.png` });
  } finally {
    await drop();
  }
});

/**
 * The large-screen layout (the owner's approval of 2026-11-27): the Settings Overview's status cards at 1440 (two
 * across beside the compact rail and the list) and 2560 (four across), QuickBooks at 2560 (its cards in columns), and a
 * page with no list pane at 2560 (the expanded rail, the page starting at its pane's edge), in light.
 */
test("the large-screen layout, at 1440 and 2560, for the owner to look at", async ({ browser }, info) => {
  test.skip(info.project.name !== "desktop", "the desktop's pictures");
  const at = async (width: number, address: string, name: string, ready: (page: import("@playwright/test").Page) => Promise<void>) => {
    const context = await browser.newContext({ viewport: { width, height: width >= 2000 ? 1300 : 900 }, colorScheme: "light" });
    await context.addCookies([staffSessionCookie()]);
    const page = await context.newPage();
    await page.goto(address);
    await ready(page);
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/${name}-${width}.png`, fullPage: !name.endsWith("docked") });
    await context.close();
  };
  const overview = async (page: import("@playwright/test").Page) => {
    await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
    await expect(page.locator("nav.compact-rail")).toBeVisible();
  };
  await at(1440, "/staff/settings", "settings-overview", overview);
  await at(2560, "/staff/settings", "settings-overview", overview);
  await at(2560, "/staff/settings/quickbooks", "quickbooks-settings", async (page) => { await expect(page.getByRole("heading", { level: 1 })).toHaveText("QuickBooks"); });
  await at(2560, "/staff/roster", "roster", async (page) => { await expect(page.locator("nav.staff-rail")).toBeVisible(); });
  const { drop } = await seedLinks(sql);
  try {
    const [rivera] = await sql`SELECT family_id FROM accounting_link WHERE customer_id = 'E2E-10' AND family_id IS NOT NULL`;
    await at(2560, `/staff/links?review=${rivera!.family_id}`, "links-review-docked", async (page) => { await expect(page.getByRole("dialog", { name: "Review Rivera Family" })).toBeVisible(); });
  } finally {
    await drop();
  }
  await at(2560, "/staff/settings/design-system?ds-dock=1", "drawer-docked", async (page) => { await expect(page.getByRole("dialog", { name: "Change the shift" })).toBeVisible(); });
});

test("Accounting links with a row's details open and two rows ticked, and a Review drawer, for the owner to look at", async ({ page }, info) => {
  const { drop } = await seedLinks(sql);
  try {
    await page.goto("/staff/links");
    const families = page.getByRole("region", { name: "Families" });
    await families.getByRole("checkbox", { name: `Select ${LINKS.family}` }).check();
    await families.getByRole("checkbox", { name: `Select ${LINKS.other}` }).check();
    await families.getByRole("button", { name: new RegExp(`^Show details\\s*:\\s*${LINKS.family}$`) }).click();
    const panel = page.getByRole("region", { name: `Details: ${LINKS.family}` });
    await expect(panel.getByRole("region", { name: "In your books" })).toContainText(LINKS.booksPhone);
    await settle(page);
    await page.screenshot(shot("links-details-ticked", info.project.name));
    if (info.project.name === "desktop") {
      await page.setViewportSize({ width: 1280, height: 1000 });
      await settle(page);
      await page.screenshot(shot("links-details-ticked-1280", info.project.name));
      await page.setViewportSize({ width: 1440, height: 1000 });
    }
    await panel.getByRole("link", { name: `Review ${LINKS.family}` }).click();
    const review = page.getByRole("dialog", { name: `Review ${LINKS.family}` });
    await expect(review).toBeVisible();
    await review.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: `test-results/screenshots/links-review-drawer-${info.project.name}.png` });
  } finally {
    await drop();
  }
});

/**
 * Show details with contact differences (issue #191, conformance L.20): Ana Rivera's phone, mailing address and sign-in
 * address beside her Parent customer's, each with Send the app's to QuickBooks and Take QuickBooks' into the app, at 390
 * and 1440, for the design review. The take-in is marked done for the picture, and everything is put back after it.
 */
test("Accounting links' Show details with contact differences, for the owner to look at", async ({ page }, info) => {
  const [held] = await sql`SELECT value FROM setting WHERE key = 'parents.contact_take_in'`;
  const [ana] = await sql`SELECT id, phone, address_line1, address_city FROM parent WHERE email = 'ana@example.com'`;
  const [books] = await sql`SELECT email, phone, address_line1, address_city FROM qbo_customer WHERE qbo_id = 'E2E-11'`;
  const now = new Date().toISOString();
  try {
    await sql`INSERT INTO setting (key, value) VALUES ('parents.contact_take_in', ${sql.json({ after: now, doneAt: now, addressesReadAt: now })})
              ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await sql`UPDATE parent SET phone = '(555) 010-2000', address_line1 = '12 Oak Street', address_city = 'Springfield' WHERE id = ${ana!.id}`;
    await sql`UPDATE qbo_customer SET email = 'ana.rivera@example.net', address_line1 = '40 Elm Avenue', address_city = 'Springfield' WHERE qbo_id = 'E2E-11'`;
    // A sign-in of Ana's on record, so her email's Take goes by link (#192's rule), taken away after.
    await sql`INSERT INTO audit_log (door, actor_label, action, target_type, target_id) VALUES ('parent', 'contacts-picture', 'signin', 'parent', ${ana!.id})`;
    await page.goto("/staff/links");
    const families = page.getByRole("region", { name: "Families" });
    // Rivera's differences are all contact details: its Show details is the row's press, tonal (the owner's word of 2026-12-17).
    await expect(families.getByRole("button", { name: /^Show details\s*:\s*Rivera Family$/ })).toHaveClass(/btn-tonal/);
    await families.getByRole("button", { name: /^Show details\s*:\s*Rivera Family$/ }).click();
    const panel = page.getByRole("region", { name: "Details: Rivera Family" });
    await expect(panel.getByRole("button", { name: /Send the app's to QuickBooks/ }).first()).toBeVisible();
    await panel.scrollIntoViewIfNeeded();
    await settle(page);
    await page.screenshot(shot("links-details-contacts", info.project.name));
    // Ana has set up her sign-in, so an email's Take goes by link: it asks first, with the call-back box and a reason.
    await panel.getByRole("button", { name: /^Use what's in QuickBooks\s*:\s*Ana Rivera's email$/ }).click();
    const ask = page.getByRole("dialog", { name: "Use what's in QuickBooks?" });
    await expect(ask).toBeVisible();
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/links-contact-take-email-${info.project.name}.png` });
  } finally {
    await sql`DELETE FROM audit_log WHERE actor_label = 'contacts-picture'`;
    await sql`UPDATE qbo_customer SET email = ${books!.email}, phone = ${books!.phone}, address_line1 = ${books!.address_line1}, address_city = ${books!.address_city} WHERE qbo_id = 'E2E-11'`;
    await sql`UPDATE parent SET phone = ${ana!.phone}, address_line1 = ${ana!.address_line1}, address_city = ${ana!.address_city} WHERE id = ${ana!.id}`;
    if (held === undefined) await sql`DELETE FROM setting WHERE key = 'parents.contact_take_in'`;
    else await sql`UPDATE setting SET value = ${sql.json(held.value as Record<string, unknown>)} WHERE key = 'parents.contact_take_in'`;
  }
});

/**
 * The row of an open Review drawer, marked current as a ticked row is (2026-11-28), as the person sees it: at 390 (the
 * drawer fills the phone's screen), at 1440 (the modal sheet over the table, the row under the scrim) and at 2560
 * (docked beside the table), in light and in dark, for the design review (.claude/agents/design-review.md).
 */
test("Accounting links' current row while a Review drawer is open, at 390, 1440 and 2560, light and dark, for the owner to look at", async ({ browser }, info) => {
  const widths = info.project.name === "phone" ? [390] : [1440, 2560];
  const { drop } = await seedLinks(sql);
  try {
    const [rivera] = await sql`SELECT family_id FROM accounting_link WHERE customer_id = 'E2E-10' AND family_id IS NOT NULL`;
    for (const width of widths) {
      for (const scheme of SCHEMES) {
        const context = await browser.newContext({ viewport: { width, height: width >= 2000 ? 1300 : 900 }, colorScheme: scheme, ...(width === 390 ? { isMobile: true, hasTouch: true } : {}) });
        await context.addCookies([staffSessionCookie()]);
        const page = await context.newPage();
        await page.goto(`/staff/links?review=${rivera!.family_id}`);
        await expect(page.getByRole("dialog", { name: "Review Rivera Family" })).toBeVisible();
        await expect(page.locator('tr[aria-current="true"]')).toHaveCount(1);
        await settle(page);
        await page.screenshot({ path: `test-results/screenshots/links-current-row-${scheme}-${width}.png` });
        await context.close();
      }
    }
  } finally {
    await drop();
  }
});

/**
 * Settings › Backups (in-app backups, PR 110), for the owner to look at before it merges: a few backups on the server
 * with off-site copies off, a row's Restore this backup asking first, the off-site set-up Drawer, and what a staff member
 * with the widest custom role gets (the page is Admin only: Admin.Backups.ReadWrite is both its see and its change, so
 * there is no read-only view, and they are refused). The backup service is stood in for by the rows it writes: a fresh
 * heartbeat, three backups of the running schema and the last good backup. All of it is taken away after.
 */
test("Settings › Backups, for the owner to look at", async ({ page, browser }, info) => {
  const stamps = ["20261127T030000Z", "20261126T030000Z", "20261125T030000Z"];
  const beat = () => sql`INSERT INTO setting (key, value) VALUES ('backup.agent', ${sql.json({ at: new Date().toISOString(), version: 1, freeBytes: 41 * 1024 ** 3, nextAt: "2026-11-28T09:00:00Z", schedule: "03:00", keep: 14, zone: "America/Chicago" })})
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  const m = (await sql<{ m: string }[]>`SELECT max(created_at)::text AS m FROM drizzle.__drizzle_migrations`)[0]!.m;
  for (const [i, s] of stamps.entries()) {
    await sql`INSERT INTO backup_file (backup_at, portal_bytes, documenso_bytes, schema_at) VALUES (${s}, ${3_200_000 + i * 40_000}, ${11_500_000 + i * 90_000}, ${m}) ON CONFLICT (backup_at) DO NOTHING`;
  }
  await sql`INSERT INTO setting (key, value) VALUES ('backup.last_success', ${sql.json({ at: "2026-11-27T03:00:00Z", file: `booster-rocket-${stamps[0]}.dump`, bytes: 3_200_000, documenso: { file: `documenso-${stamps[0]}.dump`, bytes: 11_500_000 } })})
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  const wideId = "e2e-backups-wide";
  try {
    await beat();
    await page.goto("/staff/settings/backups");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Backups");
    await expect(page.getByRole("button", { name: "Back up now" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("backups-list", info.project.name));

    await pick(page.getByRole("row").filter({ has: page.locator(".row-menu") }).first(), "Restore this backup");
    const restore = page.getByRole("dialog", { name: "Restore this backup?" });
    await expect(restore).toContainText("is lost");
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/backups-restore-confirm-${info.project.name}.png` });
    await page.keyboard.press("Escape");

    await beat();
    await page.goto("/staff/settings/backups?offsite=1");
    const drawer = page.getByRole("dialog", { name: "Set up off-site copies" });
    await expect(drawer).toBeVisible();
    await drawer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: `test-results/screenshots/backups-offsite-drawer-${info.project.name}.png` });

    // A staff member whose role holds every permission a custom role can: the page is refused to them.
    const [roleRow] = await sql`INSERT INTO role (key, name) VALUES ('e2e-backups-wide', 'Everything a role can have') RETURNING id`;
    await sql`INSERT INTO role_rule (role_id, kind, pattern) VALUES (${roleRow!.id}, 'include', '*')`;
    const [staff] = await sql`INSERT INTO staff_user (email, name, status, auth_user_id) VALUES ('e2e-wide@example.org', 'Wren Wide', 'active', ${wideId}) RETURNING id`;
    await sql`INSERT INTO staff_auth_user (id, name, email, email_verified) VALUES (${wideId}, 'Wren Wide', 'e2e-wide@example.org', true)`;
    await sql`INSERT INTO role_assignment (role_id, staff_user_id) VALUES (${roleRow!.id}, ${staff!.id})`;
    await sql`INSERT INTO staff_auth_session (id, token, user_id, expires_at) VALUES (${wideId}, 'e2e-backups-wide-token', ${wideId}, now() + interval '1 hour')`;
    const context = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
    const signature = createHmac("sha256", process.env.BETTER_AUTH_SECRET!).update("e2e-backups-wide-token").digest("base64");
    await context.addCookies([{ ...staffSessionCookie(), value: encodeURIComponent(`e2e-backups-wide-token.${signature}`) }]);
    const wide = await context.newPage();
    await wide.goto("/staff/settings/backups");
    await settle(wide);
    await wide.screenshot(shot("backups-without-permission", info.project.name));
    await context.close();
  } finally {
    await sql`DELETE FROM staff_auth_session WHERE id = ${wideId}`;
    await sql`DELETE FROM role_assignment WHERE staff_user_id IN (SELECT id FROM staff_user WHERE auth_user_id = ${wideId})`;
    await sql`DELETE FROM staff_user WHERE auth_user_id = ${wideId}`;
    await sql`DELETE FROM staff_auth_user WHERE id = ${wideId}`;
    await sql`DELETE FROM role WHERE key = 'e2e-backups-wide'`;
    await sql`DELETE FROM backup_file WHERE backup_at IN ${sql(stamps)}`;
    await sql`DELETE FROM setting WHERE key IN ('backup.agent', 'backup.last_success')`;
  }
});

/**
 * Payments by hand (stage 5's slice P5b): QuickBooks is turned off for the pictures and the band fee asks $150 of each
 * family. Settings › Integrations with the payments choice; the band fee's progress page with Mark paid's Drawer open for
 * the signed-in family, and with two rows ticked and the bulk Drawer open; and the parent's Season page, owed and then
 * paid. Everything is put back after: the mark, the amount, the choice and QuickBooks.
 */
test("payments by hand, for the owner to look at", async ({ page, context }, info) => {
  const [fee] = await sql`SELECT id FROM requirement WHERE title = 'Band fee'`;
  const [family] = await sql`SELECT family_id FROM accounting_link WHERE customer_id = 'E2E-FAMILY' AND family_id IS NOT NULL`;
  const feeId = fee!.id as string, familyId = family!.family_id as string;
  await sql`UPDATE setting SET value = ${sql.json(["documenso"])} WHERE key = 'plugins.on'`;
  await sql`UPDATE requirement SET owed_cents = 15000 WHERE id = ${feeId}`;
  try {
    await page.goto("/staff/settings/integrations");
    await expect(page.getByRole("radio", { name: /^Track payments by hand/ })).toBeChecked();
    await settle(page);
    await page.screenshot(shot("payments-choice", info.project.name));
    // The Accounting section alone: QuickBooks Online to turn on, and the payments choice under it.
    await expect(page.getByRole("button", { name: "Turn on QuickBooks Online" })).toBeVisible();
    await page.locator('[data-kind="accounting"]').screenshot({ path: `test-results/screenshots/accounting-turn-on-${info.project.name}.png` });

    await page.goto(`/staff/seasons/progress/${feeId}?mark=${familyId}`);
    const one = page.getByRole("dialog", { name: /^Mark .* paid$/ });
    await expect(one).toBeVisible();
    await expect(one.getByLabel("Amount received")).toHaveValue("150.00");
    await one.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: `test-results/screenshots/mark-paid-one-${info.project.name}.png` });

    await page.goto(`/staff/seasons/progress/${feeId}`);
    const boxes = page.locator("tbody").getByRole("checkbox");
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    await settle(page);
    await page.screenshot(shot("mark-paid-ticked", info.project.name));
    const label = "Mark 2 families paid";
    if (info.project.name === "phone") {
      await page.getByRole("button", { name: "2 selected · Actions" }).click();
      await page.getByRole("dialog", { name: "2 families selected" }).getByRole("button", { name: label }).click();
    } else {
      await page.locator(".bulk-bar").getByRole("button", { name: label }).click();
    }
    const many = page.getByRole("dialog", { name: label });
    await expect(many).toBeVisible();
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/mark-paid-many-${info.project.name}.png` });
    await page.keyboard.press("Escape");

    await context.addCookies([parentSessionCookie()]);
    await page.goto("/season");
    await expect(page.getByText("$150.00 owed")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("parent-season-owed", info.project.name));
    await sql`INSERT INTO requirement_progress (requirement_id, family_id, met_at, paid_cents, paid_on, paid_note) VALUES (${feeId}, ${familyId}, now(), 15000, CURRENT_DATE, 'Check 1201 at practice')`;
    await page.reload();
    await expect(page.getByText("Check 1201")).toHaveCount(0);
    await settle(page);
    await page.screenshot(shot("parent-season-paid", info.project.name));
  } finally {
    await sql`DELETE FROM requirement_progress WHERE requirement_id = ${feeId}`;
    await sql`UPDATE requirement SET owed_cents = NULL WHERE id = ${feeId}`;
    await sql`DELETE FROM setting WHERE key = 'payments.byHand'`;
    await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
  }
});

/**
 * No longer asked with money paid online (issue #474): the Band fee asked of the signed-in family alone, so the Riveras,
 * with credit and an online payment on it, and a family that only paid online are kept apart. All of it is put back after.
 */
test("a payment's No longer asked with online payments, for the owner to look at", async ({ page }, info) => {
  const extra = "d0e50000-0000-4000-8000-0000000004a4";
  const [fee] = await sql`SELECT id, covers, owed_cents FROM requirement WHERE title = 'Band fee'`;
  const familyOf = async (customer: string) => (await sql`SELECT family_id FROM accounting_link WHERE customer_id = ${customer} AND family_id IS NOT NULL`)[0]!.family_id as string;
  const feeId = fee!.id as string, asked = await familyOf("E2E-FAMILY"), paidOnly = await familyOf("E2E-40");
  await sql`UPDATE setting SET value = ${sql.json(["documenso"])} WHERE key = 'plugins.on'`;
  try {
    await sql`UPDATE requirement SET covers = 'chosen', owed_cents = 15000 WHERE id = ${feeId}`;
    await sql`INSERT INTO requirement_cover (requirement_id, family_id) VALUES (${feeId}, ${asked})`;
    await sql`INSERT INTO dues_payment (id, family_id, started_by, dues_cents, total_cents, plugin, provider_ref, state, taken_cents, refunded_cents, paid_at)
      SELECT ${extra}, ${paidOnly}, started_by, 15000, 15000, 'square', 'e2e-dues-474', 'paid', 15000, 0, now() - interval '2 days' FROM dues_payment WHERE id = ${E2E_DUES.other}`;
    await sql`INSERT INTO dues_payment_line (payment_id, requirement_id, family_id, title, cents, refunded_cents, underway, position) VALUES (${extra}, ${feeId}, ${paidOnly}, 'Band fee', 15000, 0, false, 0)`;
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`/staff/seasons/progress/${feeId}`);
      const left = page.getByRole("region", { name: "No longer asked" });
      await expect(left).toContainText("Marks, waivers, fundraising credit and online payments");
      await expect(left).toContainText(`Paid ${E2E_DUES.otherPaid} on Square`);
      await expect(left).toContainText("Paid $150.00 on Square");
      await settle(page);
      await page.screenshot(shot(`no-longer-asked-online-${scheme}`, info.project.name));
    }
  } finally {
    await sql`DELETE FROM dues_payment_line WHERE payment_id = ${extra}`;
    await sql`DELETE FROM dues_payment WHERE id = ${extra}`;
    await sql`DELETE FROM requirement_cover WHERE requirement_id = ${feeId}`;
    await sql`UPDATE requirement SET covers = ${fee!.covers as string}, owed_cents = ${fee!.owed_cents as number | null} WHERE id = ${feeId}`;
    await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
  }
});

/** A payment's page with the day its invoices count from (issue #283): a day saved, and none. The seed is left as it was found. */
test("a payment's Count invoices from, for the owner to look at", async ({ page }, info) => {
  const [fee] = await sql`SELECT r.id, r.count_invoices_from, s.season_id FROM requirement r JOIN season_step s ON s.id = r.step_id WHERE r.title = 'Band fee'`;
  const [source] = await sql`SELECT realm_id FROM family_money LIMIT 1`;
  const feeId = fee!.id as string;
  await sql`INSERT INTO qbo_item (qbo_id, name, type, active, unit_price_cents, realm_id) VALUES ('4101', 'Band fee', 'Service', true, 15000, ${source!.realm_id as string})`;
  try {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`/staff/seasons/${fee!.season_id as string}/requirements/${feeId}`);
      const box = page.getByRole("region", { name: "Paid by" });
      await box.getByLabel("Count invoices from").fill("2027-05-01");
      await box.getByRole("button", { name: "Save product and date" }).click();
      await expect(box.getByText("Saved.")).toBeVisible();
      await expect(box.getByText(/^Met for a family .* dated .* or later, are all paid\./)).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`payment-count-from-${scheme}`, info.project.name));
    }
    // A day only partly typed is refused beside its field, and nothing is saved.
    await page.getByLabel("Count invoices from").focus();
    await page.keyboard.press("Backspace");
    await page.getByRole("button", { name: "Save product and date" }).click();
    await expect(page.getByText("Enter the whole date, or clear it.")).toBeVisible();
    await expect(page.getByText("Saved.")).toHaveCount(0); // the last save's answer doesn't stand beside it
    await settle(page);
    await page.screenshot(shot("payment-count-from-part", info.project.name));
    const [kept] = await sql`SELECT count_invoices_from::text AS day FROM requirement WHERE id = ${feeId}`;
    expect(kept!.day).toBe("2027-05-01");
    await sql`UPDATE requirement SET count_invoices_from = NULL WHERE id = ${feeId}`;
    await page.reload();
    await expect(page.getByLabel("Count invoices from")).toHaveValue("");
    await settle(page);
    await page.screenshot(shot("payment-count-from-none", info.project.name));
  } finally {
    await sql`UPDATE requirement SET count_invoices_from = ${fee!.count_invoices_from as string | null} WHERE id = ${feeId}`;
    await sql`DELETE FROM qbo_item WHERE qbo_id = '4101'`;
  }
});

/**
 * Bill families (issue #468), with nothing sent to QuickBooks: a check and its bills are put in by hand, as the portal
 * keeps them, and taken away after. Paid by with its button, the bill, who to bill, the dialog before its press, the page
 * afterward with one refused and one on its way, and the waiver that leaves an invoice in QuickBooks.
 */
test("billing families for a payment, for the owner to look at", async ({ page }, info) => {
  const [fee] = await sql`SELECT r.id, r.count_invoices_from, s.season_id FROM requirement r JOIN season_step s ON s.id = r.step_id WHERE r.title = 'Band fee'`;
  const [source] = await sql`SELECT value->>'realmId' AS realm FROM setting WHERE key = 'roster.source'`;
  const feeId = fee!.id as string, realm = source!.realm as string;
  const linked = await sql`SELECT customer_id, family_id FROM accounting_link WHERE system = 'quickbooks' AND family_id IS NOT NULL AND realm_id = ${realm}`;
  const familyOf = (customer: string) => linked.find((l) => l.customer_id === customer)!.family_id as string;
  const rivera = familyOf("E2E-10"), okafor = familyOf("E2E-40"), lee = familyOf("E2E-50");
  // Whose invoices were read for each: the family's customer and its active students and parents, as the check keeps them.
  const under = await sql`SELECT qbo_id, parent_qbo_id FROM qbo_customer WHERE active AND type_qbo_id IN ('E2E-T2', 'E2E-T3')`;
  const read = (customer: string) => [customer, ...under.filter((u) => u.parent_qbo_id === customer).map((u) => u.qbo_id as string)].sort();
  const found = Object.fromEntries(linked.map((l) => [l.family_id as string, { read: read(l.customer_id as string), ...(l.customer_id === "E2E-FAMILY" ? { as: "invoiced", invoices: 1, number: "QZ-1017", balanceCents: 0 }
    : l.customer_id === "E2E-FAMILY-2" ? { as: "invoiced", invoices: 1, number: "WS-2201", balanceCents: 15000 } : { as: "none" }) }]));
  const check = (readAt: Date) => sql`INSERT INTO qbo_bill_check (staff_user_id, requirement_id, realm_id, item_qbo_id, amount_cents, due_on, count_from, read_at, found)
    VALUES (${E2E_MESSAGE.posterId}, ${feeId}, ${realm}, '4101', 15000, '2030-10-15', '2026-08-01', ${readAt}, ${sql.json(found as never)})`;
  const bill = (family: string, customer: string, state: string, more: { invoice?: string; code?: string } = {}) => sql`INSERT INTO qbo_bill
    (requirement_id, family_id, customer_qbo_id, item_qbo_id, realm_id, amount_cents, due_on, state, invoice_qbo_id, invoice_number, last_code, asked_by, created_at)
    VALUES (${feeId}, ${family}, ${customer}, '4101', ${realm}, 15000, '2030-10-15', ${state}, ${more.invoice ?? null}, ${more.invoice ?? null}, ${more.code ?? null}, ${E2E_MESSAGE.posterId}, date_trunc('minute', now()))`;
  await sql`INSERT INTO qbo_item (qbo_id, name, type, active, unit_price_cents, realm_id) VALUES ('4101', 'Band fee', 'Service', true, 15000, ${realm})`;
  await sql`UPDATE requirement SET count_invoices_from = '2026-08-01' WHERE id = ${feeId}`;
  try {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`/staff/seasons/${fee!.season_id as string}/requirements/${feeId}`);
      await expect(page.getByRole("region", { name: "Paid by" }).getByRole("link", { name: "Bill families" })).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`bill-families-paid-by-${scheme}`, info.project.name));

      await page.getByRole("link", { name: "Bill families" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Bill families for Band fee" })).toBeVisible();
      await page.getByLabel("Amount for each family").fill("150.00");
      await page.getByLabel("Due date").fill("2030-10-15");
      await settle(page);
      await page.screenshot(shot(`bill-families-1-bill-${scheme}`, info.project.name));

      await check(new Date());
      await page.goto(`/staff/bills/${feeId}?who=1`);
      const press = page.getByRole("button", { name: /^Bill \d+ famil(y|ies)$/ });
      const sheet = page.getByRole("button", { name: /^\d+ selected · Actions$/ }); // on a phone the bar's press is in it
      await expect(info.project.name === "phone" ? sheet : press).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`bill-families-2-who-${scheme}`, info.project.name));

      if (info.project.name === "phone") {
        await sheet.click();
        await expect(press).toBeVisible();
        await settle(page);
        await page.screenshot({ path: `test-results/screenshots/bill-families-2-who-sheet-${scheme}-phone.png` });
      }
      await press.click();
      const ask = page.getByRole("dialog").filter({ hasText: "will be added to QuickBooks" }).last();
      await expect(ask).toContainText("QuickBooks won't email them.");
      await expect(ask.getByRole("button", { name: /^Make \d+ invoices?$/ })).toBeVisible();
      await settle(page);
      await page.screenshot({ path: `test-results/screenshots/bill-families-3-ask-${scheme}-${info.project.name}.png` });
      await ask.getByRole("button", { name: "Go back" }).click(); // nothing is made
      if (info.project.name === "phone") await page.getByRole("button", { name: "Close" }).click();

      // A press refused because the check has changed: said on the page, the dialog and the sheet closed, and who staff
      // unticked still unticked.
      await page.getByRole("checkbox", { name: "Select Lee Family" }).uncheck();
      await sql`UPDATE qbo_bill_check SET id = gen_random_uuid() WHERE requirement_id = ${feeId}`;
      if (info.project.name === "phone") await sheet.click();
      await press.click();
      await ask.getByRole("button", { name: /^Make \d+ invoices?$/ }).click();
      await expect(page.getByText("This page was checked again since it was drawn, so nothing was billed.")).toBeVisible();
      await expect(page.locator("dialog[open]")).toHaveCount(0);
      await expect(page.getByRole("checkbox", { name: "Select Lee Family" })).not.toBeChecked();
      await expect(page.getByRole("checkbox", { name: "Select Okafor Family" })).toBeChecked();
      await settle(page);
      await page.screenshot(shot(`bill-families-3-refused-${scheme}`, info.project.name));
      // Another refusal, on a newer check that finds an invoice gone: that family is ticked, and Lee still isn't.
      await sql`UPDATE qbo_bill_check SET id = gen_random_uuid(), found = jsonb_set(found, ARRAY[${familyOf("E2E-FAMILY-2")}::text], ${sql.json({ as: "none", read: read("E2E-FAMILY-2") } as never)}) WHERE requirement_id = ${feeId}`;
      if (info.project.name === "phone") await sheet.click();
      await press.click();
      await ask.getByRole("button", { name: /^Make \d+ invoices?$/ }).click();
      await expect(page.getByRole("checkbox", { name: "Select Second Family" })).toBeChecked();
      await expect(page.getByRole("checkbox", { name: "Select Lee Family" })).not.toBeChecked();

      await bill(okafor, "E2E-40", "made", { invoice: "1187" });
      await bill(rivera, "E2E-10", "being_made");
      await bill(lee, "E2E-50", "refused", { code: "fault_2500" });
      await page.reload();
      await expect(page.getByText("1 of 3 made, and 1 couldn't be. 1 more follows in the next few minutes.")).toBeVisible();
      await expect(page.getByText("The customer or the product is inactive in QuickBooks.")).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`bill-families-4-after-${scheme}`, info.project.name));

      // One stuck on its way: its row leads to Reconciliation, where its menu settles it.
      await sql`UPDATE qbo_bill SET state = 'stuck', last_code = 'timeout' WHERE requirement_id = ${feeId} AND family_id = ${lee}`;
      await sql`INSERT INTO write_queue (realm_id, request, family_id, state, sent, tries, last_code, asked_by_label)
        SELECT ${realm}, jsonb_build_object('op', 'bill_create', 'billId', id, 'customerQboId', customer_qbo_id, 'itemQboId', item_qbo_id, 'amountCents', amount_cents, 'dueOn', due_on, 'billedOn', '2030-09-01'),
          family_id, 'stuck', true, 8, 'timeout', 'e2e-admin@example.org' FROM qbo_bill WHERE requirement_id = ${feeId} AND state = 'stuck'`;
      await page.reload();
      await expect(page.getByRole("link", { name: /^Open Reconciliation\s*: Lee Family$/ })).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`bill-families-6-stuck-${scheme}`, info.project.name));
      await page.goto("/staff/reconciliation");
      await expect(page.getByRole("button", { name: /^Settle this change\s*: / }).first()).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`bill-families-7-reconciliation-${scheme}`, info.project.name));
      await sql`DELETE FROM write_queue WHERE request->>'op' = 'bill_create'`;

      await page.goto(`/staff/seasons/progress/${feeId}?waive=${okafor}`);
      const waive = page.getByRole("dialog", { name: /^Waive for / });
      await expect(waive.getByText("Invoice 1187 stays in QuickBooks until you void it.")).toBeVisible();
      await settle(page);
      await page.screenshot({ path: `test-results/screenshots/bill-families-5-waive-${scheme}-${info.project.name}.png` });
      await sql`DELETE FROM qbo_bill WHERE requirement_id = ${feeId}`;
      await sql`DELETE FROM qbo_bill_check WHERE requirement_id = ${feeId}`;
    }
  } finally {
    await sql`DELETE FROM write_queue WHERE request->>'op' = 'bill_create'`;
    await sql`DELETE FROM qbo_bill WHERE requirement_id = ${feeId}`;
    await sql`DELETE FROM qbo_bill_check WHERE requirement_id = ${feeId}`;
    await sql`UPDATE requirement SET count_invoices_from = ${fee!.count_invoices_from as string | null} WHERE id = ${feeId}`;
    await sql`DELETE FROM qbo_item WHERE qbo_id = '4101'`;
  }
});

test("Settings › Emails and one email open, for the owner to look at", async ({ page }, info) => {
  await page.goto("/staff/settings/emails");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Emails");
  await settle(page);
  await page.screenshot(shot("emails-list", info.project.name));
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/staff/settings/emails/form_reminder");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Please sign");
    await expect(page.locator(".rte .rte-fixed").first()).toBeVisible();
    await settle(page);
    await page.screenshot(shot(`email-please-sign-${scheme}`, info.project.name));
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByRole("button", { name: "Insert field" }).click();
  await expect(page.getByRole("menuitem").first()).toBeVisible();
  await settle(page);
  await page.screenshot(shot("email-insert-field", info.project.name));
  await page.keyboard.press("Escape");
  await page.goto("/staff/settings/emails/password_reset");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Reset your password");
  await settle(page);
  await page.screenshot(shot("email-password-reset", info.project.name));
});

// Issue #194: Health's "Email words" line, while one email's saved words are set aside (a version put in here and taken
// away after), light and dark; Settings › Emails saying so; and Volunteering due's page with Family name among its fields.
test("Health's Email words line and the Family name field, for the owner to look at", async ({ page }, info) => {
  const [staff] = await sql<{ id: string }[]>`SELECT id FROM staff_user ORDER BY created_at LIMIT 1`;
  const [row] = await sql<{ id: string }[]>`INSERT INTO email_template_version (email_key, n, subject, body, saved_by)
    SELECT 'volunteer_due', coalesce(max(n), 0) + 1, 'Old words', '{"type":"doc","content":[{"type":"paragraph"}]}'::jsonb, ${staff!.id}
    FROM email_template_version WHERE email_key = 'volunteer_due' RETURNING id`;
  try {
    const line = page.locator('li[data-health="email_words"]');
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/staff/settings/health");
      await expect(line).toContainText("Email words");
      await settle(page);
      await line.scrollIntoViewIfNeeded();
      await page.screenshot(shot(`health-email-words-${scheme}`, info.project.name));
      await line.screenshot({ path: `test-results/screenshots/health-email-words-line-${scheme}-${info.project.name}.png` });
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/staff/settings/emails");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Emails");
    await settle(page);
    await page.screenshot(shot("emails-list-needs-a-look", info.project.name));
  } finally {
    await sql`DELETE FROM email_template_version WHERE id = ${row!.id}`;
  }
  await page.goto("/staff/settings/emails/volunteer_due");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Volunteering due");
  await settle(page);
  await page.screenshot(shot("email-volunteering-due", info.project.name));
  await page.getByRole("button", { name: "Insert field" }).click();
  await expect(page.getByRole("menuitem", { name: "Family name" })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("email-volunteering-due-insert-field", info.project.name));
  await page.keyboard.press("Escape");
});

// The calendar's slice C1 (docs/superpowers/specs/2026-11-29-calendar-design.md): the parent's Agenda (FullCalendar's
// list view on our tokens) in light and dark, an event's page and a cancelled one, and the staff Calendar with its Add
// an event Drawer open, at each project's width. Nothing is saved: the Drawer's press is never selected.
test("the calendar, for the owner to look at", async ({ page, context }, info) => {
  await page.goto("/staff/calendar");
  await expect(page.getByRole("heading", { level: 1, name: "Calendar" })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("calendar-staff-list", info.project.name));
  await page.goto("/staff/calendar?add=event");
  const drawer = page.getByRole("dialog", { name: "Add an event" });
  await expect(drawer).toBeVisible();
  await drawer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished))); // slid all the way in
  await page.screenshot({ path: `test-results/screenshots/calendar-staff-add-${info.project.name}.png` });
  await page.goto(`/staff/calendar/${E2E_CALENDAR.game}`);
  await expect(page.getByRole("heading", { level: 1, name: E2E_CALENDAR.gameTitle })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("calendar-staff-event", info.project.name));

  await context.addCookies([parentSessionCookie()]);
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/calendar");
    await expect(page.getByRole("heading", { level: 1, name: "Calendar" })).toBeVisible();
    await expect(page.getByRole("link", { name: new RegExp(E2E_CALENDAR.gameTitle) })).toBeVisible();
    await settle(page);
    await page.screenshot(shot(`calendar-parent-agenda-${scheme}`, info.project.name));
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(`/calendar/${E2E_CALENDAR.game}`);
  await expect(page.getByRole("heading", { level: 1, name: E2E_CALENDAR.gameTitle })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("calendar-parent-event", info.project.name));
  await page.goto(`/calendar/${E2E_CALENDAR.meeting}`);
  await expect(page.getByRole("heading", { level: 1, name: E2E_CALENDAR.meetingTitle })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("calendar-parent-cancelled", info.project.name));
});

// Issue #344, a student can't make it: the parent's event page before a press, once said with a reason, after the day moved
// (light and dark) and with who came; the reason Drawer; the staff event page with who is out, the event form's new part, the
// question before a day moves, Mark who came, the staff home's line and the two emails, at each project's width. Its own event,
// made and taken away here; the day is never moved.
test("a student can't make it, and who came, for the owner to look at", async ({ page, context }, info) => {
  const title = `Winter concert rehearsal (${info.project.name})`;
  const [made] = await sql<{ id: string; staff: string }[]>`INSERT INTO club_event (series_id, title, kind, starts_on, ends_on, all_day, starts_at, ends_at, place, audience, asks_absence, absence_told_to, created_by)
    SELECT gen_random_uuid(), ${title}, 'practice', current_date + 5, current_date + 5, false, '18:00', '20:00', 'Band room', 'everyone', true, created_by, created_by FROM club_event WHERE id = ${E2E_CALENDAR.game} RETURNING id, created_by AS staff`;
  const id = made!.id;
  const slid = (d: ReturnType<typeof page.getByRole>) => d.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const inBothSchemes = async (name: string) => {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot(shot(`${name}-${scheme}`, info.project.name));
    }
    await page.emulateMedia({ colorScheme: "light" });
  };
  const kid = (name: string) => sql`(SELECT id FROM student WHERE name = ${name} LIMIT 1)`;
  try {
    await context.addCookies([parentSessionCookie()]);
    await page.goto(`/calendar/${id}`);
    await expect(page.getByRole("button", { name: "Xochitl Quetzalcoatl can't make it" })).toBeVisible();
    await inBothSchemes("absence-parent-expected");
    await sql`INSERT INTO event_absence (event_id, student_id, said_by, reason) VALUES (${id}, ${kid("Xochitl Quetzalcoatl")}, (SELECT id FROM parent WHERE email = 'zelda@example.com'), 'Away that week'),
      (${id}, ${kid("Wolfgang Secondborn")}, (SELECT id FROM parent WHERE email = 'zelda@example.com'), null)`;
    await page.goto(`/calendar/${id}`);
    await inBothSchemes("absence-parent-out");
    await page.goto(`/calendar/${id}?reason=${(await sql<{ id: string }[]>`SELECT id FROM student WHERE name = 'Xochitl Quetzalcoatl'`)[0]!.id}`);
    await slid(page.getByRole("dialog"));
    await page.screenshot({ path: `test-results/screenshots/absence-parent-reason-${info.project.name}.png` });
    await context.addCookies([staffSessionCookie()]);
    await page.goto(`/staff/calendar/${id}`);
    await inBothSchemes("absence-staff-event");
    await page.goto(`/staff/calendar/${id}?edit=${id}`);
    const change = page.getByRole("dialog", { name: "Change this event" });
    await slid(change);
    await change.getByLabel("Email this person each time (optional)").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/screenshots/absence-staff-form-${info.project.name}.png` });
    await change.getByLabel("Day", { exact: true }).fill(new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10));
    await change.getByRole("button", { name: "Save the event" }).click();
    const move = page.getByRole("dialog", { name: /^Move Winter concert rehearsal/ });
    await expect(move).toBeVisible();
    await slid(move);
    await page.screenshot({ path: `test-results/screenshots/absence-staff-move-${info.project.name}.png` });
    await sql`UPDATE event_absence SET day_moved_at = now(), reason = null WHERE event_id = ${id}`;
    await page.goto(`/calendar/${id}`);
    await page.screenshot(shot("absence-parent-moved", info.project.name));
    await sql`UPDATE event_absence SET day_moved_at = null WHERE event_id = ${id}`;
    await sql`UPDATE club_event SET starts_on = current_date, ends_on = current_date, starts_at = '00:00', ends_at = '23:59' WHERE id = ${id}`;
    await page.goto(`/staff/calendar/${id}/who-came`);
    await expect(page.getByRole("button", { name: "Save who came" })).toBeVisible();
    await inBothSchemes("absence-who-came");
    // Issue #479: once anyone is marked, those with no mark are apart.
    await sql`INSERT INTO event_attendance (event_id, student_id, came, marked_by) SELECT ${id}, id, name <> 'Xochitl Quetzalcoatl', ${made!.staff} FROM student WHERE name IN ('Xochitl Quetzalcoatl', 'Yaretzi Quetzalcoatl')`;
    await page.goto(`/staff/calendar/${id}/who-came`);
    await expect(page.getByRole("region", { name: "Not marked" })).toBeVisible();
    await page.getByRole("region", { name: "Not marked" }).getByRole("radio", { name: "There", exact: true }).first().check();
    await inBothSchemes("absence-who-came-not-marked");
    await sql`DELETE FROM event_attendance WHERE event_id = ${id}`;
    await page.goto(`/staff/calendar/${id}`);
    await page.screenshot(shot("absence-staff-event-on-now", info.project.name));
    await page.goto("/staff");
    await page.getByText(`${title} today: 2 can't make it`).scrollIntoViewIfNeeded();
    await settle(page);
    await page.screenshot({ ...shot("absence-staff-home", info.project.name), fullPage: false });
    await page.goto(`/calendar/${E2E_CALENDAR.rehearsal}`);
    await expect(page.getByRole("main")).toContainText("was marked as not there");
    await inBothSchemes("absence-parent-who-came");
    for (const key of ["absence_notice", "absence_day_moved"]) {
      await page.goto(`/staff/settings/emails/${key}`);
      await expect(page.locator(".rte .rte-fixed").first()).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`email-${key.replace(/_/g, "-")}`, info.project.name));
    }
  } finally {
    await sql`DELETE FROM absence_mail WHERE event_id = ${id}`;
    await sql`DELETE FROM event_absence WHERE event_id = ${id}`;
    await sql`DELETE FROM event_attendance WHERE event_id = ${id}`;
    await sql`DELETE FROM club_event WHERE id = ${id}`;
  }
});

// Issue #471: an event for two groups, one of the family's own (named) and one not (never named); then for everyone, with
// the day moved for the student of Zelda's second family, whom the emailed link is about. Light and dark, at each
// project's width. Its own event, made and taken away here.
test("an event for two groups, and one about the other family's student, for the owner to look at", async ({ page, context }, info) => {
  const [made] = await sql<{ id: string }[]>`INSERT INTO club_event (series_id, title, kind, starts_on, ends_on, all_day, starts_at, ends_at, place, audience, asks_absence, created_by)
    SELECT gen_random_uuid(), ${`Percussion and low brass (${info.project.name})`}, 'practice', current_date + 5, current_date + 5, false, '18:00', '20:00', 'Band room', 'groups', true, created_by
    FROM club_event WHERE id = ${E2E_CALENDAR.game} RETURNING id`;
  const id = made!.id;
  const inBothSchemes = async (name: string) => {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot(shot(`${name}-${scheme}`, info.project.name));
    }
    await page.emulateMedia({ colorScheme: "light" });
  };
  try {
    await sql`INSERT INTO club_event_group (event_id, group_id) VALUES (${id}, ${E2E_CALENDAR.ownGroup}), (${id}, ${E2E_CALENDAR.neighborGroup})`;
    await context.addCookies([parentSessionCookie()]);
    await page.goto(`/calendar/${id}`);
    await expect(page.getByRole("main")).toContainText("Drumline");
    await expect(page.getByRole("main")).not.toContainText(E2E_CALENDAR.neighborGroupName);
    await inBothSchemes("event-two-groups");
    await sql`DELETE FROM club_event_group WHERE event_id = ${id}`;
    await sql`UPDATE club_event SET audience = 'everyone' WHERE id = ${id}`;
    await sql`INSERT INTO event_absence (event_id, student_id, said_by, day_moved_at)
      SELECT ${id}, s.id, p.id, now() FROM student s, parent p WHERE s.name = 'Wolfgang Secondborn' AND p.email = 'zelda@example.com'`;
    await page.goto(`/calendar/${id}`);
    await expect(page.getByRole("button", { name: "Switch to Second Family" })).toBeVisible();
    await inBothSchemes("event-other-family");
    await page.goto(`/calendar/${E2E_CALENDAR.other}`);
    await page.screenshot(shot("event-other-family-group", info.project.name));
  } finally {
    await sql`DELETE FROM event_absence WHERE event_id = ${id}`;
    await sql`DELETE FROM club_event_group WHERE event_id = ${id}`;
    await sql`DELETE FROM club_event WHERE id = ${id}`;
  }
});

// The calendar's slice C6: the parent's Agenda with QuickBooks' due date of the family's own invoice QZ-1041 (seeded due
// in 8 days, scripts/seed-e2e.ts), in words only, by its title and number, at each project's width, scrolled to it.
test("the Agenda with an invoice's due date, for the owner to look at", async ({ page, context }, info) => {
  await context.addCookies([parentSessionCookie()]);
  await page.goto("/calendar");
  const due = page.getByRole("link", { name: /Payment due: Spring trip deposit \(Invoice QZ-1041\)/ });
  await expect(due).toBeVisible();
  // Words only: no amount of the invoice, and nothing of the second family's invoices.
  await expect(page.locator("main")).not.toContainText("$85.00");
  await expect(page.locator("main")).not.toContainText("SF-2051");
  await expect(page.locator("main")).not.toContainText("Harbor cruise deposit");
  await settle(page);
  await page.screenshot(shot("calendar-parent-invoice-due", info.project.name));
  // On a phone the tab bar is fixed over a full page's picture: the item itself, in the middle of the screen, as well.
  await due.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.screenshot({ ...shot("calendar-parent-invoice-due-in-view", info.project.name), fullPage: false });
});

// An invoice's title (what it is for: its message to the customer, else its first line's product, never its private
// note): Payments with QZ-1041 called "Spring trip deposit" and its number on its meta line, QZ-1042 (no title) by its
// number, and the paid band fee, at each project's width.
test("Payments with each invoice called by what it is for, for the owner to look at", async ({ page, context }, info) => {
  await context.addCookies([parentSessionCookie()]);
  await page.goto("/payments");
  const owed = page.locator("main .money .list-row");
  await expect(owed.filter({ hasText: "Spring trip deposit, Xochitl Quetzalcoatl" })).toContainText("Invoice QZ-1041");
  await expect(page.locator("main")).not.toContainText("Harbor cruise deposit");
  await settle(page);
  await page.screenshot(shot("payments-invoice-titles", info.project.name));
  await owed.filter({ hasText: "Spring trip deposit" }).evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.screenshot({ ...shot("payments-invoice-titles-in-view", info.project.name), fullPage: false });
});

// The calendar's slice C2: the parent's Month (FullCalendar's dayGrid on our tokens) and Home's Coming up card, in light
// and dark, at each project's width. For the pictures alone, three more Everyone events on the game's day (so its day
// shows "+1 more") and a two-day trip are stored, and taken away after.
test("the calendar's Month and Home's Coming up, for the owner to look at", async ({ page, context }, info) => {
  const extra = ["ca1e0000-0000-4000-8000-0000000000c1", "ca1e0000-0000-4000-8000-0000000000c2", "ca1e0000-0000-4000-8000-0000000000c3", "ca1e0000-0000-4000-8000-0000000000c4"];
  const [staff] = await sql<{ id: string }[]>`SELECT created_by AS id FROM club_event WHERE id = ${E2E_CALENDAR.game}`;
  await sql`INSERT INTO club_event (id, series_id, title, kind, starts_on, ends_on, all_day, starts_at, ends_at, place, audience, created_by) VALUES
    (${extra[0]!}, ${extra[0]!}, 'Pit crew setup', 'other', current_date + 2, current_date + 2, false, '16:00', '17:30', 'Panther Stadium', 'everyone', ${staff!.id}),
    (${extra[1]!}, ${extra[1]!}, 'Uniform fitting', 'other', current_date + 2, current_date + 2, false, '17:30', '18:30', 'Band room', 'everyone', ${staff!.id}),
    (${extra[2]!}, ${extra[2]!}, 'Section leaders meet', 'meeting', current_date + 2, current_date + 2, false, '18:30', '19:00', 'Band room', 'everyone', ${staff!.id})`;
  await sql`INSERT INTO club_event (id, series_id, title, kind, starts_on, ends_on, all_day, place, audience, created_by) VALUES
    (${extra[3]!}, ${extra[3]!}, 'Winter festival trip', 'other', current_date + 15, current_date + 16, true, 'Lakeside', 'everyone', ${staff!.id})`;
  try {
    await context.addCookies([parentSessionCookie()]);
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/calendar?view=month");
      await expect(page.getByRole("heading", { level: 1, name: "Calendar" })).toBeVisible();
      await expect(page.getByRole("link", { name: new RegExp(E2E_CALENDAR.practiceTitle) }).first()).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`calendar-parent-month-${scheme}`, info.project.name));
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 2, name: "Coming up" })).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`parent-home-coming-up-${scheme}`, info.project.name));
    }
  } finally {
    await sql`DELETE FROM club_event WHERE id IN ${sql(extra)}`;
  }
});

// The calendar's slice C4: the Groups page, a group's page (its students, and everyone else to add with bulk select,
// one row ticked so the floating toolbar shows), and "Who it's for" in the Add an event Drawer with Chosen groups
// chosen and a group ticked, at each project's width. Nothing is saved: no press is ever selected.
test("the calendar's groups, for the owner to look at", async ({ page }, info) => {
  await page.goto("/staff/groups");
  await expect(page.getByRole("heading", { level: 1, name: "Groups" })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("calendar-groups", info.project.name));
  await page.goto(`/staff/groups/${E2E_CALENDAR.ownGroup}`);
  await expect(page.getByRole("heading", { level: 1, name: "Drumline" })).toBeVisible();
  await page.getByRole("region", { name: "Add students" }).getByRole("checkbox").nth(1).check();
  await settle(page);
  await page.screenshot(shot("calendar-group", info.project.name));
  await page.goto("/staff/calendar?add=event");
  const drawer = page.getByRole("dialog", { name: "Add an event" });
  await expect(drawer).toBeVisible();
  await drawer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await drawer.getByRole("radio", { name: /Chosen groups/ }).check();
  await drawer.getByRole("checkbox", { name: /Drumline/ }).check();
  await drawer.getByRole("group", { name: "Who it's for" }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `test-results/screenshots/calendar-who-its-for-${info.project.name}.png` });
});

// Requirements asked of groups (issue #309): the Groups page's Used by, a group's page with the requirement it is on,
// Remove from the group asking first, Change who it is asked of with Chosen groups and a group ticked, and a season
// whose requirement is asked of a group with nobody in it. The group and requirement made for the last are removed
// again after; no press is ever selected.
test("requirements asked of groups, for the owner to look at", async ({ page }, info) => {
  const p = info.project.name, empty = crypto.randomUUID();
  const open = async (dialog: Locator) => { await expect(dialog).toBeVisible(); await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished))); };
  const [at] = await sql`SELECT st.season_id, r.step_id FROM requirement r JOIN season_step st ON st.id = r.step_id WHERE r.id = ${E2E_CALENDAR.ownRequirement}`;
  const seasonId = at!.season_id as string, asked = crypto.randomUUID();
  await sql`INSERT INTO club_group (id, name) VALUES (${empty}, ${`Color guard ${p}`})`;
  try {
    await sql`INSERT INTO requirement (id, step_id, kind, title, required, applies_to, covers, position) VALUES (${asked}, ${at!.step_id as string}, 'checklist', 'Flag pole checked out', false, 'student', 'groups', 300)`;
    await sql`INSERT INTO requirement_cover_group (requirement_id, group_id) VALUES (${asked}, ${empty})`;
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/staff/groups");
      await expect(page.getByRole("columnheader", { name: "Used by" }).first()).toBeAttached();
      await settle(page);
      await page.screenshot(shot(`groups-used-by-${scheme}`, p));
      await page.goto(`/staff/groups/${E2E_CALENDAR.ownGroup}`);
      await expect(page.getByRole("link", { name: E2E_CALENDAR.ownRequirementTitle })).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`group-requirements-${scheme}`, p));
      await page.getByRole("button", { name: /^Remove from the group/ }).first().click();
      await open(page.getByRole("dialog", { name: /^Remove .* from Drumline\?$/ }));
      await page.screenshot({ path: `test-results/screenshots/group-remove-ask-${scheme}-${p}.png` });
      await page.goto(`/staff/seasons/${seasonId}/requirements/${E2E_CALENDAR.ownRequirement}?coverage=1`);
      const drawer = page.getByRole("dialog", { name: "Change who it is asked of" });
      await open(drawer);
      await expect(drawer.getByRole("checkbox", { name: /Drumline/ })).toBeChecked();
      await page.screenshot({ path: `test-results/screenshots/requirement-coverage-${scheme}-${p}.png` });
      await page.goto(`/staff/seasons/${seasonId}`);
      await expect(page.getByText("Asked of no one yet. Choose who it is asked of.").first()).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`season-asked-of-no-one-${scheme}`, p));
    }
    await page.goto("/staff/families");
    await settle(page);
    await page.screenshot(shot("families-hub-groups", p));
  } finally {
    await sql`DELETE FROM requirement WHERE id = ${asked}`;
    await sql`DELETE FROM club_group WHERE id = ${empty}`;
  }
});

// A student's groups on their family's page (issue #409): the page with QuickBooks on and with no books, Choose groups
// open on a student who is in an inactive group too, and the dialog a save that stops a requirement asks first. The
// family and groups are put in for the pictures and taken away after; nothing is saved.
test("a student's groups on their family's page, for the owner to look at", async ({ page }, info) => {
  const p = info.project.name, fam = crypto.randomUUID(), alex = crypto.randomUUID(), sam = crypto.randomUUID();
  const open = async (dialog: Locator) => { await expect(dialog).toBeVisible(); await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished))); };
  const groups = [["Brass", true], ["Class of 2030", true], ["Color guard", true], ["Summer camp", false]].map(([name, active]) => ({ id: crypto.randomUUID(), name: `${name as string} ${p}`, active: active as boolean }));
  const [linked] = await sql`SELECT family_id FROM accounting_link WHERE customer_id = 'E2E-FAMILY' AND family_id IS NOT NULL`;
  const asked = crypto.randomUUID();
  await sql`INSERT INTO family (id, name, active) VALUES (${fam}, 'Maplewood Family', true)`;
  await sql`INSERT INTO student (id, family_id, name, active) VALUES (${alex}, ${fam}, 'Alex Maplewood', true), (${sam}, ${fam}, 'Sam Maplewood', true)`;
  for (const g of groups) await sql`INSERT INTO club_group (id, name, active, inactive_since) VALUES (${g.id}, ${g.name}, ${g.active}, ${g.active ? null : "2026-09-01"})`;
  for (const g of [groups[0]!, groups[1]!, groups[3]!]) await sql`INSERT INTO club_group_member (group_id, student_id) VALUES (${g.id}, ${alex})`;
  await sql`INSERT INTO requirement (id, step_id, kind, title, required, applies_to, covers, position) SELECT ${asked}, step_id, 'checklist', 'Valve oil bought', false, 'student', 'groups', 311 FROM requirement WHERE id = ${E2E_CALENDAR.ownRequirement}`;
  await sql`INSERT INTO requirement_cover_group (requirement_id, group_id) VALUES (${asked}, ${groups[0]!.id})`;
  try {
    for (const books of ["quickbooks", "no-books"] as const) {
      if (books === "no-books") await sql`UPDATE setting SET value = ${sql.json(["documenso"])} WHERE key = 'plugins.on'`;
      for (const scheme of SCHEMES) {
        await page.emulateMedia({ colorScheme: scheme });
        for (const [name, id] of [["linked", linked!.family_id as string], ["family", fam]] as const) {
          await page.goto(`/staff/roster/${id}`);
          await expect(page.getByRole("link", { name: /^Choose groups/ }).or(page.locator(".row-menu .menu-button")).first()).toBeVisible();
          await settle(page);
          await page.screenshot(shot(`student-groups-${books}-${name}-${scheme}`, p));
        }
        if (books === "no-books") continue; // the Drawer is the same one on both pages
        await page.goto(`/staff/roster/${fam}?groups=${alex}`);
        const drawer = page.getByRole("dialog", { name: "Choose groups for Alex Maplewood" });
        await open(drawer);
        await page.screenshot({ path: `test-results/screenshots/student-groups-choose-${scheme}-${p}.png` });
        await drawer.getByRole("checkbox", { name: /^Brass/ }).uncheck();
        await drawer.getByRole("button", { name: "Save groups" }).click();
        await open(page.getByRole("dialog", { name: "Save Alex's groups?" }));
        await page.screenshot({ path: `test-results/screenshots/student-groups-ask-${scheme}-${p}.png` });
      }
    }
  } finally {
    await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
    await sql`DELETE FROM club_group_member WHERE student_id = ${alex}`;
    await sql`DELETE FROM requirement WHERE id = ${asked}`;
    await sql`DELETE FROM club_group WHERE id IN ${sql(groups.map((g) => g.id))}`;
    await sql`DELETE FROM student WHERE family_id = ${fam}`;
    await sql`DELETE FROM family WHERE id = ${fam}`;
  }
});

// Lent items (slice L1 of the lent items spec): the list and Add an item; an item's pieces, all and only the late ones,
// Add pieces, Change this item and Retire asking first; a piece set aside, one lent, and Change this piece; an item with
// no pieces, and a retired one, at each project's width, light and dark. Nothing is saved: no press but opening is made.
test("lent items, for the owner to look at", async ({ page }, info) => {
  test.setTimeout(180_000);
  const p = info.project.name, { jacket, plume, oldShako, setAside, late } = E2E_LENT;
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const [name, path, heading] of [["list", "", "Lent items"], ["item", `/${jacket}`, "Marching jacket"], ["item-late", `/${jacket}?show=late`, "Marching jacket"], ["item-empty", `/${plume}`, "Plume"],
      ["item-retired", `/${oldShako}`, "Shako, old style"], ["piece-set-aside", `/pieces/${setAside}`, "Marching jacket 105"], ["piece-lent", `/pieces/${late}`, "Marching jacket 102"]] as const) {
      await page.goto(`/staff/lent${path}`);
      await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`lent-${name}-${scheme}`, p));
    }
    for (const [name, path, title] of [["add-item", "?add=item", "Add an item"], ["add-pieces", `/${jacket}?add=pieces`, "Add pieces"], ["change-item", `/${jacket}?change=item`, "Change this item"], ["change-piece", `/pieces/${setAside}?change=piece`, "Change this piece"]] as const) {
      await page.goto(`/staff/lent${path}`);
      const drawer = page.getByRole("dialog", { name: title });
      await expect(drawer).toBeVisible();
      await drawer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      await page.screenshot({ path: `test-results/screenshots/lent-${name}-${scheme}-${p}.png` });
    }
    await page.goto(`/staff/lent/${plume}`);
    await page.getByRole("button", { name: "Retire this item" }).click();
    const ask = page.getByRole("dialog", { name: /^Retire/ });
    await expect(ask).toBeVisible();
    await ask.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: `test-results/screenshots/lent-retire-ask-${scheme}-${p}.png` });
  }
  await page.goto("/staff/season");
  await settle(page);
  await page.screenshot(shot("season-hub-lent", p));
});

// Who has had it, on a lent piece's page (issue #460): a jacket lent now and three times before, a lost one, one never
// lent (no box), and one whose student has a long name and is no longer active, at each project's width and, on the
// desktop one, at 2560 too, light and dark. The last one's item, family and student are put in for the pictures and taken away after.
test("who has had a lent piece, for the owner to look at", async ({ page }, info) => {
  const p = info.project.name, { hadBefore, lost, ready } = E2E_LENT, item = crypto.randomUUID(), piece = crypto.randomUUID(), fam = crypto.randomUUID(), gone = crypto.randomUUID();
  const long = "Maximiliana-Josephine Featherstonehaugh-Cholmondeley", own = page.viewportSize()!;
  await sql`INSERT INTO family (id, name, active) VALUES (${fam}, 'Featherstonehaugh-Cholmondeley Family', true)`;
  await sql`INSERT INTO student (id, family_id, name, active) VALUES (${gone}, ${fam}, ${long}, false)`;
  await sql`INSERT INTO lent_item (id, name, sort, belongs_to) VALUES (${item}, ${`Rain cape ${p}`}, 'uniform', 'club')`;
  await sql`INSERT INTO lent_piece (id, item_id, number, size) VALUES (${piece}, ${item}, '9', 'L')`;
  await sql`INSERT INTO lent_loan (piece_id, student_id, lent_on, lent_by, ended_on, ended_how, ended_by, created_at, updated_at)
    SELECT ${piece}, ${gone}, current_date - 400, s.id, current_date - 200, 'returned', s.id, now() - interval '400 days', now() - interval '200 days' FROM (SELECT id FROM staff_user ORDER BY created_at LIMIT 1) s`;
  try {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [name, id, rows] of [["past-loans", hadBefore, 4], ["lost", lost, 1], ["never-lent", ready, 0], ["long-name", piece, 1]] as const) {
        await page.goto(`/staff/lent/pieces/${id}`);
        await expect(page.getByRole("heading", { name: "About this piece" })).toBeVisible();
        await expect(page.getByRole("table", { name: "Loans of this piece" }).getByRole("rowheader")).toHaveCount(rows);
        if (name === "long-name") await expect(page.getByRole("rowheader", { name: `${long}, no longer active` })).toBeVisible();
        for (const wide of p === "desktop" ? [false, true] : [false]) {
          await page.setViewportSize(wide ? { width: 2560, height: 1300 } : own);
          expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), `${name} scrolls sideways`).toBe(false);
          await settle(page);
          await page.screenshot(shot(`lent-had-${name}-${scheme}${wide ? "-2560" : ""}`, p));
        }
        await page.setViewportSize(own);
      }
    }
  } finally {
    await sql`DELETE FROM lent_loan WHERE piece_id = ${piece}`;
    await sql`DELETE FROM lent_piece WHERE id = ${piece}`;
    await sql`DELETE FROM lent_item WHERE id = ${item}`;
    await sql`DELETE FROM student WHERE id = ${gone}`;
    await sql`DELETE FROM family WHERE id = ${fam}`;
  }
});

// Groups made inactive and found by name: a group's Make this group inactive asking first (no press), its Add students
// found by a name (`?q=`), and an inactive group's page (Jazz band, seeded inactive) with Make this group active again,
// at each project's width. Nothing is saved: no press is ever selected but Find, which only reads.
test("a group's Make inactive, its search and an inactive group, for the owner to look at", async ({ page }, info) => {
  await page.goto(`/staff/groups/${E2E_CALENDAR.ownGroup}?q=wolf`);
  await expect(page.getByRole("heading", { level: 1, name: "Drumline" })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: /Find a student/ })).toHaveValue("wolf");
  await settle(page);
  await page.screenshot(shot("calendar-group-search", info.project.name));
  await page.getByRole("button", { name: "Make this group inactive" }).click();
  const dialog = page.getByRole("dialog", { name: "Make this group inactive?" });
  await expect(dialog).toBeVisible();
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await page.screenshot({ path: `test-results/screenshots/calendar-group-inactive-ask-${info.project.name}.png` });
  await dialog.getByRole("button", { name: "Keep it active" }).click();
  await page.goto(`/staff/groups/${E2E_CALENDAR.oldGroup}`);
  await expect(page.getByRole("heading", { level: 1, name: "Jazz band" })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("calendar-group-inactive", info.project.name));
});

// The calendar's slice C3: the parent's Add to my calendar Drawer before a link is made and once it is (the one press
// this takes; the link is removed again after, so the seed is as it was), with Make a new link's ConfirmDialog open, and
// Settings › Calendar links, at each project's width.
test("Add to my calendar and Settings › Calendar links, for the owner to look at", async ({ page, context }, info) => {
  await page.goto("/staff/settings/calendar");
  await expect(page.getByRole("heading", { level: 1, name: "Calendar links" })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("calendar-links-settings", info.project.name));

  await context.addCookies([parentSessionCookie()]);
  try {
    await page.goto("/calendar?add=calendar");
    const drawer = page.getByRole("dialog", { name: "Add the family's calendar to your phone" });
    await expect(drawer).toBeVisible();
    await drawer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: `test-results/screenshots/calendar-add-none-${info.project.name}.png` });
    await drawer.getByRole("button", { name: "Make my calendar link" }).click();
    await expect(drawer.getByRole("button", { name: "Copy the link" })).toBeVisible();
    await page.screenshot({ path: `test-results/screenshots/calendar-add-link-${info.project.name}.png` });
    await drawer.getByRole("button", { name: "Make a new link" }).click();
    const confirm = page.getByRole("dialog", { name: "Make a new link?" });
    await expect(confirm).toBeVisible();
    await confirm.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: `test-results/screenshots/calendar-add-new-link-${info.project.name}.png` });
  } finally {
    await sql`DELETE FROM calendar_feed WHERE parent_id = (SELECT id FROM parent WHERE email = 'zelda@example.com')`;
  }
});

// The calendar's slice C5: the game's Cancel this event dialog with "Email the families" ticked, and Change this event's
// Drawer with its box, while the club's email switch is on (turned on for the pictures and put back as it was), and
// Settings › Emails with the two calendar emails open, at each project's width. Nothing is pressed or saved.
test("the calendar's email about a cancel or a change, for the owner to look at", async ({ page }, info) => {
  const [was] = await sql<{ value: unknown }[]>`SELECT value FROM setting WHERE key = 'messages.email_allowed'`;
  await sql`INSERT INTO setting (key, value) VALUES ('messages.email_allowed', ${sql.json({ emailAllowed: true })})
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  try {
    await page.goto(`/staff/calendar/${E2E_CALENDAR.game}`);
    await page.getByRole("button", { name: "Cancel this event" }).click();
    const dialog = page.getByRole("dialog", { name: "Cancel this event?" });
    await expect(dialog.getByRole("checkbox", { name: "Email the families" })).toBeChecked();
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: `test-results/screenshots/calendar-cancel-email-${info.project.name}.png` });
    await page.keyboard.press("Escape");
    await page.goto(`/staff/calendar/${E2E_CALENDAR.game}?edit=${E2E_CALENDAR.game}`);
    const drawer = page.getByRole("dialog", { name: "Change this event" });
    await expect(drawer.getByRole("checkbox", { name: "Email the families" })).toBeChecked();
    await drawer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await drawer.getByRole("checkbox", { name: "Email the families" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/screenshots/calendar-change-email-${info.project.name}.png` });
  } finally {
    if (was) await sql`UPDATE setting SET value = ${sql.json(was.value as never)} WHERE key = 'messages.email_allowed'`;
    else await sql`DELETE FROM setting WHERE key = 'messages.email_allowed'`;
  }
  await page.goto("/staff/settings/emails");
  await expect(page.getByRole("link", { name: /Event cancelled/ })).toBeVisible();
  await page.getByRole("link", { name: /Event cancelled/ }).scrollIntoViewIfNeeded();
  await settle(page);
  await page.screenshot(shot("emails-list-calendar", info.project.name));
  for (const [key, title] of [["calendar_event_cancelled", "Event cancelled"], ["calendar_event_changed", "Event changed"]] as const) {
    await page.goto(`/staff/settings/emails/${key}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(page.locator(".rte .rte-fixed").first()).toBeVisible();
    await settle(page);
    await page.screenshot(shot(`email-${key.replace(/_/g, "-")}`, info.project.name));
  }
});

/**
 * The staff event page's line on the last email to families (the calendar follow-ups of 2026-11-29): a change email
 * for the practice, 3 sent, 1 waiting (put off well past the run, so no wake sends it) and 1 failed, stored for the
 * picture and taken away after. Counts alone: the page shows no address.
 */
test("the staff event page's line on its last email, for the owner to look at", async ({ page }, info) => {
  const id = E2E_CALENDAR.practice;
  const rows = [["sent", 1], ["sent", 2], ["sent", 3], ["queued", 4], ["failed", 5]] as const;
  // Each project's own addresses, so the two widths never take each other's rows away.
  const address = (n: number) => `e2e-shot-${info.project.name}-${n}@families.example`;
  const like = `e2e-shot-${info.project.name}-%`;
  // One transaction, so the rows share a created_at, as the queue's own are (lastEventMail() counts one batch).
  await sql.begin(async (tx) => {
    await tx`DELETE FROM calendar_mail WHERE event_id = ${id} AND address LIKE ${like}`;
    for (const [status, n] of rows) {
      await tx`INSERT INTO calendar_mail (event_id, kind, event_ids, revision, address, status, tries, sent_at, next_try_at)
        VALUES (${id}, 'changed', ARRAY[${id}]::uuid[], 0, ${address(n)}, ${status}, ${status === "failed" ? 3 : 0},
          ${status === "sent" ? tx`now()` : null}, ${status === "queued" ? tx`now() + interval '7 days'` : null})`;
    }
  });
  try {
    await page.goto(`/staff/calendar/${id}`);
    await expect(page.getByText("The change email to families: 3 sent, 1 waiting, 1 failed. Tell anyone it didn't reach another way.")).toBeVisible();
    await expect(page.getByText(address(1))).toHaveCount(0);
    await settle(page);
    await page.screenshot(shot("calendar-event-email-line", info.project.name));
  } finally {
    await sql`DELETE FROM calendar_mail WHERE event_id = ${id} AND address LIKE ${like}`;
  }
});

test("the Display page's notifications card, off and on, for the owner to look at", async ({ page, context }, info) => {
  await context.addCookies([parentSessionCookie()]);
  // Headless Chromium answers "denied" for notifications whatever it is granted, so the card would show "blocked":
  // for the picture, the page is told the person hasn't been asked yet, then that they said yes. Nothing is pressed.
  const askedAs = (answer: string) => context.addInitScript((v) => {
    Object.defineProperty(Notification, "permission", { get: () => v, configurable: true });
  }, answer);
  await askedAs("default");
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/display");
    const card = page.getByRole("heading", { name: "Notifications" });
    await expect(card).toBeVisible();
    await expect(page.getByRole("button", { name: "Turn on notifications" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot(`notifications-off-${scheme}`, info.project.name));
  }
  await askedAs("granted"); // runs after the first, so it is the one the page reads
  const [session] = await sql<{ id: string; parent_id: string }[]>`SELECT s.id, u.parent_id FROM parent_auth_session s JOIN parent_auth_user u ON u.id = s.user_id WHERE s.token = ${PARENT_SESSION_TOKEN}`;
  await sql`INSERT INTO push_subscription (session_id, parent_id, endpoint, p256dh, auth, shifts)
    VALUES (${session!.id}, ${session!.parent_id}, ${"https://fcm.googleapis.com/fcm/send/e2e-screenshot"}, ${Buffer.alloc(65, 4).toString("base64url")}, ${Buffer.alloc(16, 9).toString("base64url")}, false)`;
  try {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/display");
      await expect(page.getByRole("button", { name: "Save choices" })).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`notifications-on-${scheme}`, info.project.name));
    }
  } finally {
    await sql`DELETE FROM push_subscription WHERE endpoint = ${"https://fcm.googleapis.com/fcm/send/e2e-screenshot"}`;
  }
});

test("an iPhone's Home Screen steps on the sign-in page and on Display, for the owner to look at", async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: info.project.use.viewport!, userAgent: IPHONE_SAFARI });
  try {
    const page = await context.newPage();
    const picture = async (name: string, address: string) => {
      for (const scheme of SCHEMES) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(address);
        await expect(page.getByRole("heading", { name: "Add the portal to your home screen" })).toBeVisible();
        await settle(page);
        await page.screenshot(shot(`${name}-${scheme}`, info.project.name));
      }
    };
    await picture("iphone-steps-sign-in", "/sign-in");
    await cantNotify(context); // signs the parent in too, so the sign-in page comes first
    await picture("iphone-steps-display", "/display");
  } finally {
    await context.close();
  }
});

test("Home's offer of notifications, both forms and its three answers, for the owner to look at", async ({ browser }, info) => {
  const pictures = [
    { name: "turn-on", press: null }, { name: "steps", press: null, iphone: true },
    { name: "turned-on", press: "Turn on notifications", says: "Notifications are on for this device." },
    { name: "put-away", press: "Not now", says: "You can turn them on any time on the Display page." },
    { name: "blocked", press: "Turn on notifications", says: "Notifications are blocked", answer: "denied" as const },
  ];
  try {
    for (const p of pictures) {
      for (const scheme of SCHEMES) {
        const context = await browser.newContext({ viewport: info.project.use.viewport!, colorScheme: scheme, ...(p.iphone ? { userAgent: IPHONE_SAFARI } : {}) });
        await (p.iphone ? cantNotify(context) : canNotify(context, p.answer ?? "granted"));
        await context.addCookies([parentSessionCookie()]);
        const page = await context.newPage();
        await page.goto("/");
        const offer = page.getByRole("region", { name: "Want notifications on this device?" });
        await expect(offer).toBeVisible();
        if (p.press) {
          await offer.getByRole("button", { name: p.press }).click();
          await expect(page.locator(".home-lists .notice").filter({ hasText: p.says })).toBeFocused();
        }
        await settle(page);
        await page.screenshot(shot(`home-notifications-${p.name}-${scheme}`, info.project.name));
        await context.close();
        await sql`DELETE FROM push_subscription WHERE endpoint = ${E2E_PUSH.endpoint}`;
      }
    }
  } finally {
    await sql`DELETE FROM push_subscription WHERE endpoint = ${E2E_PUSH.endpoint}`;
  }
});

// The store core, slice C1 (docs/superpowers/specs/2026-11-29-store-plugin-design.md): the parent's Store with its Bag
// count and Your orders (light and dark), an item, the Bag with its checkout, an order paid and ready to pick up, and
// the staff Store items, Store orders and Settings, Store, at each project's width. The seed's store is the portal's
// own, paid at the booster table: a store plugin's pages are the same but for the pay button's words. Nothing is
// pressed, and "No store", set for one picture of Store settings, is put back.
test("the store, for the owner to look at", async ({ page, context }, info) => {
  await page.goto("/staff/store/items");
  await expect(page.getByRole("heading", { level: 1, name: "Store items" })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("store-staff-items", info.project.name));
  await page.goto("/staff/store/orders");
  await expect(page.getByRole("heading", { level: 1, name: "Store orders" })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("store-staff-orders", info.project.name));
  await page.goto("/staff/settings/store");
  await expect(page.getByRole("heading", { level: 1, name: "Store" })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("store-staff-settings", info.project.name));
  const [where] = await sql`SELECT value FROM setting WHERE key = 'store.where'`;
  try {
    await sql`UPDATE setting SET value = ${sql.json({ where: "none" })} WHERE key = 'store.where'`;
    await page.goto("/staff/settings/store");
    await expect(page.getByRole("radio", { name: /^No store/ })).toBeChecked();
    await settle(page);
    await page.screenshot(shot("store-staff-settings-none", info.project.name));
  } finally {
    await sql`UPDATE setting SET value = ${sql.json(where!.value)} WHERE key = 'store.where'`;
  }

  await context.addCookies([parentSessionCookie()]);
  // A photo taller than its tile, as one copied from Square may be (issue #334): its tile keeps its shape.
  const tall = Buffer.from(shirtPng({ width: 360, height: 640 }));
  const [photo] = await sql`INSERT INTO store_photo (type, size, bytes) VALUES ('png', ${tall.byteLength}, ${tall}) RETURNING id`;
  try {
    await sql`UPDATE store_item SET photo_id = ${photo!.id} WHERE id = ${E2E_STORE.hoodie}`;
    for (const [address, picture] of [["/store", "list"], [`/store/${E2E_STORE.hoodie}`, "item"]] as const) {
      await page.goto(address);
      const tile = (await page.locator(".store-photo", { has: page.locator(`img[src$="${photo!.id}"]`) }).boundingBox())!;
      expect(tile.width / tile.height).toBeCloseTo(4 / 3, 1);
      await settle(page);
      await page.screenshot(shot(`store-parent-tall-photo-${picture}`, info.project.name));
    }
  } finally {
    await sql`UPDATE store_item SET photo_id = null WHERE id = ${E2E_STORE.hoodie}`;
    await sql`DELETE FROM store_photo WHERE id = ${photo!.id}`;
  }
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/store");
    await expect(page.getByRole("heading", { level: 1, name: "Store" })).toBeVisible();
    await expect(page.locator(".store-item", { hasText: "Marching band T-shirt" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot(`store-parent-store-${scheme}`, info.project.name));
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(`/store/${E2E_STORE.shirt}`);
  await expect(page.getByRole("heading", { level: 1, name: "Marching band T-shirt" })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("store-parent-item", info.project.name));
  await page.goto("/store/bag");
  await expect(page.getByRole("heading", { level: 1, name: "Your bag" })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("store-parent-bag", info.project.name));
  await page.goto(`/store/orders/${E2E_STORE.ownPaid}`);
  await expect(page.getByRole("heading", { level: 1, name: "Your order" })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("store-parent-order", info.project.name));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Club store" })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("store-parent-home", info.project.name));
});

/**
 * Sending store orders (docs/superpowers/specs/2026-12-22-store-shipping-design.md, slice H2): To ship with both its
 * Drawers, All with an email that didn't go and Undo sent's confirm, an order's own staff page, the staff home's line,
 * the email's page in Settings, and what the family reads once its order is sent. One order to ship is the seed's; the
 * family's own, sent, is made here and taken out after.
 */
test("store orders to ship, for the owner to look at", async ({ page, context }, info) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(10_000);
  const [own] = await sql`SELECT family_id, placed_by FROM store_order WHERE id = ${E2E_STORE.ownPaid}`;
  const [staff] = await sql`SELECT id FROM staff_user ORDER BY created_at LIMIT 1`;
  const order = "57a0e000-0000-4000-8000-0000000000f1";
  const picture = async (name: string) => {
    await settle(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), name).toBeLessThanOrEqual(0);
    await page.screenshot(shot(name, info.project.name));
  };
  const clear = async () => {
    await sql`DELETE FROM store_order_mail WHERE order_id = ${order}`;
    await sql`DELETE FROM store_order_address WHERE order_id = ${order}`;
    await sql`DELETE FROM store_order_line WHERE order_id = ${order}`;
    await sql`DELETE FROM store_order WHERE id = ${order}`;
  };
  await clear();
  try {
    await sql`INSERT INTO store_order (id, family_id, placed_by, source, state, total_cents, ship_cents, paid_at, created_at, sent_at, sent_by, carrier, tracking)
      VALUES (${order}, ${own!.family_id}, ${own!.placed_by}, 'portal', 'paid', 4600, 1400, now() - interval '3 days', now() - interval '3 days', now(), ${staff!.id}, 'usps', '9400 1000 0000 0000 0000 00')`;
    await sql`INSERT INTO store_order_line (order_id, option_id, item_name, option_name, for_name, quantity, price_cents)
      VALUES (${order}, ${E2E_STORE.hoodieAdultM}, 'Band hoodie', 'Adult M', 'Xochitl', 1, 3200)`;
    await sql`INSERT INTO store_order_address (order_id, name, line1, line2, city, state, zip) VALUES (${order}, 'Zelda Quetzalcoatl', '12 Example Street', 'Apt 4', 'Springfield', 'IL', '62701')`;
    await sql`INSERT INTO store_order_mail (order_id, to_parent_id, status, tries, reason) VALUES (${order}, ${own!.placed_by}, 'failed', 3, 'The mail server refused this address.')`;

    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/staff/store/orders?show=ship");
      await expect(page.getByText("48 Larkspur Parcel Lane")).toBeVisible();
      await expect(page.getByRole("link", { name: "Download addresses" })).toBeVisible();
      await picture(`store-ship-list-${scheme}`);
      await page.goto(`/staff/store/orders?show=ship&mark-sent=${E2E_STORE.otherToShip}`);
      await expect(page.getByRole("dialog")).toContainText("This emails the family now.");
      await picture(`store-ship-mark-sent-${scheme}`);
      await page.goto("/staff/store/orders?show=all");
      await expect(page.getByText("Email not sent").first()).toBeVisible();
      await picture(`store-ship-all-${scheme}`);
      await page.goto(`/staff/store/orders/${order}`);
      await expect(page.getByRole("heading", { level: 1, name: "Store order" })).toBeVisible();
      await expect(page.getByRole("main")).not.toContainText("12 Example Street");
      await picture(`store-ship-order-${scheme}`);
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(`/staff/store/orders?show=ship&mark-sent=${E2E_STORE.otherToShip}`);
    const mark = page.getByRole("dialog");
    await mark.getByLabel("Tracking number (optional)").fill("123");
    await mark.getByRole("button", { name: "Mark as sent" }).click();
    await expect(mark.getByLabel("Tracking number (optional)")).toBeFocused();
    await picture("store-ship-mark-sent-wrong");
    await page.goto(`/staff/store/orders?show=ship&change-address=${E2E_STORE.otherToShip}`);
    await expect(page.getByRole("dialog").getByLabel("ZIP code")).toHaveValue("62701");
    await picture("store-ship-address");
    await page.getByRole("dialog").getByRole("button", { name: "Save the address" }).scrollIntoViewIfNeeded();
    await picture("store-ship-address-end");
    await page.goto(`/staff/store/orders/${order}`);
    await page.getByRole("button", { name: /^Undo sent/ }).first().click();
    await expect(page.getByRole("dialog")).toContainText("The order goes back to To ship.");
    await picture("store-ship-undo-not-emailed");
    await page.goto(`/staff/store/orders/${E2E_STORE.otherToShip}`);
    await expect(page.getByRole("link", { name: "See orders to ship" })).toBeVisible();
    await picture("store-ship-order-unsent");
    if (info.project.name === "desktop") {
      const size = page.viewportSize()!;
      await page.setViewportSize({ width: 2560, height: 1440 });
      await page.goto("/staff/store/orders?show=ship");
      await picture("store-ship-list-2560");
      await page.setViewportSize(size);
    }
    await sql`UPDATE store_order_mail SET status = 'sent', sent_at = now(), reason = null WHERE order_id = ${order}`;
    await page.goto("/staff/store/orders?show=all");
    await pick(page.getByRole("row").filter({ has: page.locator('.row-menu [role="menuitem"]:not([aria-disabled="true"])', { hasText: "Undo sent" }) }).first(), "Undo sent");
    await expect(page.getByRole("dialog")).toContainText("The email has already gone. The order goes back to To ship.");
    await picture("store-ship-undo");
    await page.goto("/staff");
    await expect(page.getByText("1 store order to ship")).toBeVisible();
    await picture("store-ship-staff-home");
    await page.goto("/staff/settings/emails/store_order_sent");
    await expect(page.getByRole("main")).toContainText("Store order sent");
    await picture("store-ship-email");

    await context.addCookies([parentSessionCookie()]);
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`/store/orders/${order}`);
      await expect(page.getByRole("link", { name: "9400 1000 0000 0000 0000 00" })).toHaveAttribute("href", /^https:\/\/tools\.usps\.com\//);
      await picture(`store-ship-parent-order-${scheme}`);
    }
  } finally {
    await clear();
  }
});

/**
 * Discount codes (docs/superpowers/specs/2026-12-22-store-discount-codes-design.md, slice C1), for the owner to look at:
 * QuickBooks is off for the pictures, so the store is paid at the booster table and takes codes, and on again after. A
 * parent types a code that doesn't work and one that does, and takes it out; the bag with a free order; an order with a
 * code; staff's Discount codes, its Drawers and its confirm, and Store orders. The staff page is checked here for
 * scrolling sideways with codes on it, as the seed has none.
 */
test("discount codes, for the owner to look at", async ({ page, context }, info) => {
  // Fifteen pictures: past the default 30 seconds. A stuck press fails by itself, so what the test set is always put back.
  test.setTimeout(120_000);
  page.setDefaultTimeout(10_000);
  const [own] = await sql`SELECT family_id, placed_by FROM store_order WHERE id = ${E2E_STORE.ownPaid}`;
  const [staff] = await sql`SELECT id FROM staff_user ORDER BY created_at LIMIT 1`;
  const id = (n: number) => `57a0e000-0000-4000-8000-0000000000e${n}`;
  const [shirt5, tenth, spring, free, old, order] = [1, 2, 3, 4, 5, 6].map(id) as [string, string, string, string, string, string];
  const codes = [shirt5, tenth, spring, free, old];
  const picture = async (name: string) => { await settle(page); await page.screenshot(shot(name, info.project.name)); };
  await sql`UPDATE setting SET value = ${sql.json(["documenso"])} WHERE key = 'plugins.on'`;
  try {
    await sql`INSERT INTO store_code (id, words, capitals, kind, amount_cents, percent, chosen_items, ends_on, uses_max, once_each, made_by, ended_at, created_at) VALUES
      (${shirt5}, 'SHIRT5', 'SHIRT5', 'amount', 500, null, true, null, 50, true, ${staff!.id}, null, now()),
      (${tenth}, 'WELCOME-10', 'WELCOME-10', 'percent', null, 10, false, (now() + interval '30 days')::date, null, false, ${staff!.id}, null, now() - interval '1 hour'),
      (${spring}, 'SCARF2', 'SCARF2', 'amount', 200, null, true, null, null, true, ${staff!.id}, null, now() - interval '2 hours'),
      (${free}, 'VOLUNTEER', 'VOLUNTEER', 'percent', null, 100, false, null, 5, true, ${staff!.id}, null, now() - interval '3 hours'),
      (${old}, 'FALL5', 'FALL5', 'amount', 500, null, false, null, null, true, ${staff!.id}, now() - interval '20 days', now() - interval '60 days')`;
    await sql`INSERT INTO store_code_item (code_id, item_id) VALUES (${shirt5}, ${E2E_STORE.shirt}), (${spring}, ${E2E_STORE.hidden})`;
    await sql`INSERT INTO store_order (id, family_id, placed_by, source, state, total_cents, code_id, code_words, discount_cents, created_at)
      VALUES (${order}, ${own!.family_id}, ${own!.placed_by}, 'portal', 'table', 1300, ${shirt5}, 'SHIRT5', 500, now() - interval '1 hour')`;
    await sql`INSERT INTO store_order_line (order_id, option_id, item_name, option_name, for_name, quantity, price_cents)
      VALUES (${order}, ${E2E_STORE.shirtYouthL}, 'Marching band T-shirt', 'Youth L', 'The family', 1, 1800)`;

    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/staff/store/codes");
      await expect(page.getByRole("heading", { level: 1, name: "Discount codes" })).toBeVisible();
      await expect(page.getByText("None of its items are in the store")).toBeVisible();
      await picture(`store-codes-staff-${scheme}`);
      // The row's button keeps its words on one line, inside its edges.
      if (info.project.name === "phone") expect(await page.getByRole("button", { name: /^End this code/ }).first().evaluate((b) => { const r = document.createRange(); r.selectNodeContents(b); return r.getBoundingClientRect().height; })).toBeLessThan(30);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/staff/store/codes?make=code");
    const make = page.getByRole("dialog");
    await make.getByLabel("Code", { exact: true }).fill("HOODIE5");
    await make.getByLabel("Amount", { exact: true }).fill("5");
    await make.getByRole("radio", { name: /^Chosen items/ }).check();
    await make.getByLabel("Band hoodie").check();
    await expect(make).toContainText("Takes $5.00 off an order with a Band hoodie. Each family can use it once.");
    await picture("store-codes-make");
    await make.getByRole("button", { name: "Make this code" }).scrollIntoViewIfNeeded();
    await picture("store-codes-make-end");
    await page.goto(`/staff/store/codes?change-code=${shirt5}`);
    await expect(page.getByRole("dialog")).toContainText("only its end and its limit can change");
    await picture("store-codes-change-used");
    await page.goto("/staff/store/codes");
    await page.getByRole("button", { name: /^End this code/ }).first().click();
    await expect(page.getByRole("dialog")).toContainText("Orders already placed keep their discount.");
    await picture("store-codes-end");
    await page.goto("/staff/store/orders?show=all");
    await expect(page.getByText("SHIRT5, −$5.00")).toBeVisible();
    await picture("store-codes-staff-orders");

    await context.addCookies([parentSessionCookie()]);
    await page.goto(`/store/orders/${order}`);
    await expect(page.getByText("−$5.00")).toBeVisible();
    await picture("store-codes-parent-order");
    await sql`UPDATE store_order SET state = 'expired', closed_at = now() WHERE id = ${order}`;
    await page.goto("/store/bag");
    const field = page.getByLabel("Discount code");
    await expect(field).toBeVisible();
    await picture("store-codes-bag-field");
    await field.fill("SHIRT50");
    await page.getByRole("button", { name: "Use this code" }).click();
    await expect(page.getByText("That code doesn't work for what's in your bag. Check it, or ask the club.").first()).toBeVisible();
    await expect(page.locator("form.bag-code")).toContainText("That code doesn't work"); // by its field, not by the main button
    await picture("store-codes-bag-wrong");
    await field.fill("shirt5");
    await page.getByRole("button", { name: "Use this code" }).click();
    await expect(page.getByText("SHIRT5, on Marching band T-shirt")).toBeVisible();
    for (const scheme of SCHEMES) { await page.emulateMedia({ colorScheme: scheme }); await picture(`store-codes-bag-on-${scheme}`); }
    await page.emulateMedia({ colorScheme: "light" });
    await page.getByRole("button", { name: "Remove the code" }).click();
    await expect(field).toBeVisible();
    await sql`INSERT INTO store_bag_code (family_id, code_id, added_by) VALUES (${own!.family_id}, ${old}, ${own!.placed_by})`;
    await page.goto("/store/bag");
    await expect(field).toHaveValue("FALL5");
    await picture("store-codes-bag-stopped");
    await sql`UPDATE store_bag_code SET code_id = ${free} WHERE family_id = ${own!.family_id}`;
    await page.goto("/store/bag");
    await expect(page.getByRole("button", { name: "Place your order" })).toBeVisible();
    await picture("store-codes-bag-free");
  } finally {
    await sql`DELETE FROM store_bag_code WHERE family_id = ${own!.family_id}`;
    await sql`DELETE FROM store_order_line WHERE order_id = ${order}`;
    await sql`DELETE FROM store_order WHERE id = ${order}`;
    await sql`DELETE FROM store_code_item WHERE code_id IN ${sql(codes)}`;
    await sql`DELETE FROM store_code WHERE id IN ${sql(codes)}`;
    await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
  }
});

/**
 * The Square store (the store spec's slice P1), for the owner to look at: Store settings' Connect Square step and Square
 * settings before connecting, Store settings once connected with Disconnect asking first, Store items as Square's item
 * picker, and the parent's hand-off: the bag's Pay on Square and an order waiting on Square. The seed's portal store is
 * turned into Square's for this test alone (its items given Square ids, a connection row and a waiting order put in) and
 * put back after, whatever happens. Nothing calls Square: no press is made but opening the confirm and closing it.
 */
test("the Square store, for the owner to look at", async ({ page, context }, info) => {
  const [where] = await sql`SELECT value FROM setting WHERE key = 'store.where'`;
  const [on] = await sql`SELECT value FROM setting WHERE key = 'plugins.on'`;
  const [paid] = await sql`SELECT family_id, placed_by FROM store_order WHERE id = ${E2E_STORE.ownPaid}`;
  const waiting = "57a0e000-0000-4000-8000-0000000000d1";
  // The portal registered with Boosters Rocket Connect, so Connect Square is offered (a stand-in key: nothing signs).
  const registered = (await sql`SELECT 1 FROM qbo_relay`).length > 0;
  try {
    if (!registered) {
      await sql`INSERT INTO qbo_relay (public_key, private_key_ciphertext, private_key_key_id, key_made_at, portal_id)
        VALUES (${"A".repeat(43)}, 'not-a-key', 'none', now(), 'brp_e2e0000000000001')`;
    }
    await sql`UPDATE setting SET value = ${sql.json({ where: "square" })} WHERE key = 'store.where'`;
    await sql`UPDATE setting SET value = ${sql.json([...(on!.value as string[]).filter((k) => k !== "square"), "square"])} WHERE key = 'plugins.on'`;
    await sql`INSERT INTO square_connection (id) VALUES ('singleton') ON CONFLICT (id) DO NOTHING`;
    await page.goto("/staff/settings/store");
    await expect(page.getByRole("button", { name: "Connect Square" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("square-store-settings-connect", info.project.name));
    await page.goto("/staff/settings/square");
    await expect(page.getByRole("heading", { level: 1, name: "Square" })).toBeVisible();
    // Off in the seed, so tests/e2e/staff-pages.spec.ts can't open it: its sideways check is made here.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await settle(page);
    await page.screenshot(shot("square-settings", info.project.name));

    // Connected: the page reads the row, never the token (a stand-in here), and asks Square nothing.
    await sql`UPDATE square_connection SET token_mode = 'relay', token_environment = 'production', merchant_id = 'MLE2ESELLER', merchant_name = 'FZN Band Boosters',
      location_id = 'LE2EMAIN', location_name = 'Booster table', access_token_ciphertext = 'not-a-token', access_token_key_id = 'none', connected_at = now()`;
    await page.goto("/staff/settings/store");
    await expect(page.getByRole("heading", { name: "Square" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("square-store-settings-connected", info.project.name));
    await page.getByRole("button", { name: "Disconnect Square" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/square-disconnect-${info.project.name}.png` });
    await page.getByRole("button", { name: "Keep it connected" }).click();

    // Square's items: the seed's, given Square's ids, so Store items is Square's picker.
    await sql`UPDATE store_item SET source = 'square', source_id = 'SQITEM' || substr(md5(id::text), 1, 12) WHERE source = 'portal'`;
    await sql`UPDATE store_option SET source_id = 'SQVAR' || substr(md5(id::text), 1, 12) WHERE item_id IN (SELECT id FROM store_item WHERE source = 'square')`;
    await page.goto("/staff/store/items");
    await expect(page.getByRole("heading", { level: 1, name: "Store items" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("square-store-items", info.project.name));

    // The parent's hand-off: the bag's one button, and an order waiting on Square's page.
    await sql`INSERT INTO store_order (id, family_id, placed_by, source, state, total_cents, pay_plugin, provider_ref, pay_url, created_at)
      VALUES (${waiting}, ${paid!.family_id}, ${paid!.placed_by}, 'square', 'waiting', 3800, 'square', 'SQORDERE2E0001', 'https://square.link/u/e2eWaiting', now() - interval '2 minutes')`;
    await sql`INSERT INTO store_order_line (order_id, option_id, item_name, option_name, for_name, quantity, price_cents)
      VALUES (${waiting}, ${E2E_STORE.shirtYouthM}, 'Marching band T-shirt', 'Youth M', 'Xochitl', 1, 1800), (${waiting}, ${E2E_STORE.shirtAdultL}, 'Marching band T-shirt', 'Adult L', 'The family', 1, 2000)`;
    await context.addCookies([parentSessionCookie()]);
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/store/bag");
      await expect(page.getByRole("button", { name: "Pay on Square", exact: true })).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`square-parent-bag-${scheme}`, info.project.name));
      await page.goto(`/store/orders/${waiting}`);
      await expect(page.getByText("We're checking with Square.")).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`square-parent-order-waiting-${scheme}`, info.project.name));
    }

    // Paid there, with sales tax added and then already in the prices, as the family and Store orders show it.
    await sql`UPDATE store_order SET state = 'paid', paid_at = now(), taken_cents = 4085, tax_cents = 285 WHERE id = ${waiting}`;
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`/store/orders/${waiting}`);
      await expect(page.getByText("$40.85")).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`square-parent-order-tax-${scheme}`, info.project.name));
      await page.goto("/staff/store/orders");
      await expect(page.getByText("$2.85 sales tax")).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`square-store-orders-tax-${scheme}`, info.project.name));
    }
    await sql`UPDATE store_order SET taken_cents = 3800, tax_cents = 265 WHERE id = ${waiting}`;
    await page.goto(`/store/orders/${waiting}`);
    await expect(page.getByText("Includes $2.65 sales tax.")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("square-parent-order-tax-included", info.project.name));
  } finally {
    await sql`DELETE FROM store_order_line WHERE order_id = ${waiting}`;
    await sql`DELETE FROM store_order WHERE id = ${waiting}`;
    await sql`UPDATE store_option SET source_id = NULL WHERE item_id IN (SELECT id FROM store_item WHERE source = 'square')`;
    await sql`UPDATE store_item SET source = 'portal', source_id = NULL WHERE source = 'square'`;
    await sql`DELETE FROM square_connection`;
    if (!registered) await sql`DELETE FROM qbo_relay`;
    await sql`UPDATE setting SET value = ${sql.json(where!.value as object)} WHERE key = 'store.where'`;
    await sql`UPDATE setting SET value = ${sql.json(on!.value as string[])} WHERE key = 'plugins.on'`;
  }
});

/**
 * Discount codes with the store in Square and in Stripe (docs/superpowers/specs/2026-12-22-store-discount-codes-design.md,
 * slice C2), for the owner to look at: the bag with the field, with a code on and with nothing left to pay, an order with
 * a code waiting and paid (Square's with sales tax), Discount codes and Store orders. The seed's portal store is turned
 * into each service's for its own test and put back after. Nothing calls either: Check out is never pressed.
 */
for (const svc of [
  { key: "square", name: "Square", pay: "Pay on Square", ref: "SQORDERE2E0002", url: "https://square.link/u/e2eCode", taken: 3531, tax: 231 },
  { key: "stripe", name: "Stripe", pay: /^Pay \$[\d.,]+ on Stripe$/, ref: "cs_test_e2ecode0001", url: "https://checkout.stripe.com/c/pay/cs_test_e2ecode0001", taken: null, tax: null },
]) {
  test(`discount codes with the store in ${svc.name}, for the owner to look at`, async ({ page, context }, info) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(10_000);
    const [where] = await sql`SELECT value FROM setting WHERE key = 'store.where'`;
    const [on] = await sql`SELECT value FROM setting WHERE key = 'plugins.on'`;
    const [own] = await sql`SELECT family_id, placed_by FROM store_order WHERE id = ${E2E_STORE.ownPaid}`;
    const [staff] = await sql`SELECT id FROM staff_user ORDER BY created_at LIMIT 1`;
    const id = (n: number) => `57a0e000-0000-4000-8000-0000c0de00${svc.key === "square" ? "1" : "2"}${n}`;
    const [shirt5, free, order] = [1, 2, 3].map(id) as [string, string, string];
    const picture = async (name: string) => { await settle(page); await page.screenshot(shot(`${svc.key}-codes-${name}`, info.project.name)); };
    try {
      await sql`UPDATE setting SET value = ${sql.json({ where: svc.key })} WHERE key = 'store.where'`;
      await sql`UPDATE setting SET value = ${sql.json([...(on!.value as string[]).filter((k) => k !== svc.key), svc.key])} WHERE key = 'plugins.on'`;
      // Connected, with stand-ins for its key: no page here asks the service anything it needs an answer to.
      if (svc.key === "square") {
        await sql`INSERT INTO square_connection (id, token_mode, token_environment, merchant_id, merchant_name, location_id, location_name, access_token_ciphertext, access_token_key_id, connected_at)
          VALUES ('singleton', 'relay', 'production', 'MLE2ESELLER', 'FZN Band Boosters', 'LE2EMAIN', 'Booster table', 'not-a-token', 'none', now())`;
      } else {
        await sql`INSERT INTO stripe_connection (id, way, account_id, account_name, livemode, key_ciphertext, key_key_id, connected_at)
          VALUES ('singleton', 'own', 'acct_E2E0001', 'FZN Band Boosters', true, 'not-a-key', 'none', now())`;
      }
      await sql`UPDATE store_item SET source = ${svc.key}, source_id = 'E2ECODE' || substr(md5(id::text), 1, 12) WHERE source = 'portal'`;
      await sql`UPDATE store_option SET source_id = 'E2ECODE' || substr(md5(id::text), 1, 12) WHERE item_id IN (SELECT id FROM store_item WHERE source = ${svc.key})`;
      await sql`INSERT INTO store_code (id, words, capitals, kind, amount_cents, percent, chosen_items, uses_max, once_each, made_by, created_at) VALUES
        (${shirt5}, 'SHIRT5', 'SHIRT5', 'amount', 500, null, true, 50, true, ${staff!.id}, now()),
        (${free}, 'VOLUNTEER', 'VOLUNTEER', 'percent', null, 100, false, 5, true, ${staff!.id}, now() - interval '1 hour')`;
      await sql`INSERT INTO store_code_item (code_id, item_id) VALUES (${shirt5}, ${E2E_STORE.shirt})`;

      await context.addCookies([parentSessionCookie()]);
      await page.goto("/store/bag");
      const field = page.getByLabel("Discount code");
      await expect(field).toBeVisible();
      await picture("bag-field");
      await field.fill("shirt5");
      await page.getByRole("button", { name: "Use this code" }).click();
      await expect(page.getByText("SHIRT5, on Marching band T-shirt")).toBeVisible();
      await expect(page.getByRole("button", { name: svc.pay })).toBeVisible();
      for (const scheme of SCHEMES) { await page.emulateMedia({ colorScheme: scheme }); await picture(`bag-on-${scheme}`); }
      await page.emulateMedia({ colorScheme: "light" });
      await sql`UPDATE store_bag_code SET code_id = ${free} WHERE family_id = ${own!.family_id}`;
      await page.goto("/store/bag");
      await expect(page.getByRole("button", { name: "Place your order" })).toBeVisible();
      if (svc.key === "square") {
        // Square counts these sizes, and never hears of a free order: the bag says so before the button is pressed.
        await expect(page.getByText(/can't be free\. Remove the code to pay for/)).toBeVisible();
        await expect(page.getByText("There's nothing to pay.")).toHaveCount(0);
        for (const scheme of SCHEMES) { await page.emulateMedia({ colorScheme: scheme }); await picture(`bag-not-free-${scheme}`); }
        await page.emulateMedia({ colorScheme: "light" });
      } else await picture("bag-free");

      // Two shirts, $38.00, less SHIRT5's $5.00.
      await sql`INSERT INTO store_order (id, family_id, placed_by, source, state, total_cents, code_id, code_words, discount_cents, pay_plugin, provider_ref, pay_url, created_at)
        VALUES (${order}, ${own!.family_id}, ${own!.placed_by}, ${svc.key}, 'waiting', 3300, ${shirt5}, 'SHIRT5', 500, ${svc.key}, ${svc.ref}, ${svc.url}, now() - interval '2 minutes')`;
      await sql`INSERT INTO store_order_line (order_id, option_id, item_name, option_name, for_name, quantity, price_cents)
        VALUES (${order}, ${E2E_STORE.shirtYouthM}, 'Marching band T-shirt', 'Youth M', 'Xochitl', 1, 1800), (${order}, ${E2E_STORE.shirtAdultL}, 'Marching band T-shirt', 'Adult L', 'The family', 1, 2000)`;
      await page.goto(`/store/orders/${order}`);
      await expect(page.getByText(`We're checking with ${svc.name}.`)).toBeVisible();
      await expect(page.getByText("−$5.00")).toBeVisible();
      await picture("order-waiting");
      await sql`UPDATE store_order SET state = 'paid', paid_at = now(), taken_cents = ${svc.taken}, tax_cents = ${svc.tax} WHERE id = ${order}`;
      await page.goto(`/store/orders/${order}`);
      await expect(page.getByText(svc.taken ? "$35.31" : "$33.00").first()).toBeVisible();
      await picture("order-paid");

      await page.goto("/staff/store/codes");
      await expect(page.getByRole("heading", { level: 1, name: "Discount codes" })).toBeVisible();
      await picture("staff");
      await page.goto("/staff/store/orders?show=all");
      await expect(page.getByText("SHIRT5, −$5.00")).toBeVisible();
      await picture("staff-orders");
    } finally {
      await sql`DELETE FROM store_bag_code WHERE family_id = ${own!.family_id}`;
      await sql`DELETE FROM store_order_line WHERE order_id = ${order}`;
      await sql`DELETE FROM store_order WHERE id = ${order}`;
      await sql`DELETE FROM store_code_item WHERE code_id = ${shirt5}`;
      await sql`DELETE FROM store_code WHERE id IN ${sql([shirt5, free])}`;
      await sql`UPDATE store_option SET source_id = NULL WHERE item_id IN (SELECT id FROM store_item WHERE source = ${svc.key})`;
      await sql`UPDATE store_item SET source = 'portal', source_id = NULL WHERE source = ${svc.key}`;
      if (svc.key === "square") await sql`DELETE FROM square_connection`;
      else await sql`DELETE FROM stripe_connection`;
      await sql`UPDATE setting SET value = ${sql.json(where!.value as object)} WHERE key = 'store.where'`;
      await sql`UPDATE setting SET value = ${sql.json(on!.value as string[])} WHERE key = 'plugins.on'`;
    }
  });
}

/**
 * Shipping paid on Square and on Stripe (docs/superpowers/specs/2026-12-22-store-shipping-design.md, slice H3), for the
 * owner to look at: Store settings with Ship orders on, the bag with Ship it chosen, and a paid order to ship, on each.
 * The seed's portal store is turned into each service's for this test alone and put back after, whatever happens.
 * Nothing calls either service: no press is made but choosing Ship it, which reads the portal's own records.
 */
test("shipping on Square and Stripe, for the owner to look at", async ({ page, context }, info) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(10_000);
  const [where] = await sql`SELECT value FROM setting WHERE key = 'store.where'`;
  const [on] = await sql`SELECT value FROM setting WHERE key = 'plugins.on'`;
  const [shipping] = await sql`SELECT value FROM setting WHERE key = 'store.shipping'`;
  const items = await sql`SELECT id, ships FROM store_item WHERE source = 'portal'`;
  const [own] = await sql`SELECT family_id, placed_by FROM store_order WHERE id = ${E2E_STORE.ownPaid}`;
  const order = "57a0e000-0000-4000-8000-0000000000d2";
  const picture = async (name: string) => {
    await settle(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), name).toBeLessThanOrEqual(0);
    await page.screenshot(shot(name, info.project.name));
  };
  const clearOrder = async () => {
    await sql`DELETE FROM store_order_address WHERE order_id = ${order}`;
    await sql`DELETE FROM store_order_line WHERE order_id = ${order}`;
    await sql`DELETE FROM store_order WHERE id = ${order}`;
  };
  const staffCookies = await context.cookies();
  await clearOrder();
  try {
    await sql`INSERT INTO setting (key, value) VALUES ('store.shipping', ${sql.json({ on: true, flatCents: 800, heavyCents: 300 })})
      ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
    // Connected: a page reads each row, never its key (stand-ins here), and asks the service nothing.
    await sql`INSERT INTO square_connection (id, token_mode, token_environment, merchant_id, merchant_name, location_id, location_name, access_token_ciphertext, access_token_key_id, connected_at)
      VALUES ('singleton', 'relay', 'production', 'MLE2ESELLER', 'FZN Band Boosters', 'LE2EMAIN', 'Booster table', 'not-a-token', 'none', now())`;
    await sql`INSERT INTO stripe_connection (id, way, account_id, account_name, livemode, key_ciphertext, key_key_id, connected_at)
      VALUES ('singleton', 'own', 'acct_e2eBoosters', 'FZN Band Boosters', true, 'not-a-key', 'none', now())`;
    for (const service of ["square", "stripe"] as const) {
      const name = service === "square" ? "Square" : "Stripe";
      await sql`UPDATE setting SET value = ${sql.json({ where: service })} WHERE key = 'store.where'`;
      await sql`UPDATE setting SET value = ${sql.json([...(on!.value as string[]).filter((k) => k !== "square" && k !== "stripe"), service])} WHERE key = 'plugins.on'`;
      await sql`UPDATE store_item SET source = ${service}, source_id = 'SHIPITEM' || substr(md5(id::text), 1, 12), ships = 'yes' WHERE id = ANY(${items.map((i) => i.id as string)})`;
      await sql`UPDATE store_option SET source_id = 'SHIPVAR' || substr(md5(id::text), 1, 12) WHERE item_id = ANY(${items.map((i) => i.id as string)})`;
      // Paid there, the tax Square added on the items and the shipping; Stripe adds none.
      await sql`INSERT INTO store_order (id, family_id, placed_by, source, state, total_cents, ship_cents, pay_plugin, provider_ref, paid_at, taken_cents, tax_cents)
        VALUES (${order}, ${own!.family_id}, ${own!.placed_by}, ${service}, 'paid', 4000, 800, ${service}, 'E2ESHIPPEDORDER', now(), ${service === "square" ? 4300 : 4000}, ${service === "square" ? 300 : null})`;
      await sql`INSERT INTO store_order_line (order_id, option_id, item_name, option_name, for_name, quantity, price_cents)
        VALUES (${order}, ${E2E_STORE.hoodieAdultM}, 'Band hoodie', 'Adult M', 'Xochitl', 1, 3200)`;
      await sql`INSERT INTO store_order_address (order_id, name, line1, line2, city, state, zip) VALUES (${order}, 'Zelda Quetzalcoatl', '12 Example Street', 'Apt 4', 'Springfield', 'IL', '62701')`;

      await context.clearCookies();
      await context.addCookies(staffCookies);
      for (const scheme of SCHEMES) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/staff/settings/store");
        await expect(page.getByRole("heading", { name: "Shipping" })).toBeVisible();
        await expect(page.getByText("Square doesn't change tax by address.")).toHaveCount(service === "square" ? 1 : 0);
        await picture(`${service}-ship-settings-${scheme}`);
      }
      await context.addCookies([parentSessionCookie()]);
      for (const scheme of SCHEMES) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/store/bag");
        await page.getByRole("radio", { name: /^Ship it/ }).check();
        await expect(page.getByLabel("ZIP code")).toBeVisible();
        await expect(page.getByRole("button", { name: new RegExp(`^Pay .*on ${name}$`) })).toBeVisible();
        await picture(`${service}-ship-bag-${scheme}`);
        await page.goto(`/store/orders/${order}`);
        await expect(page.getByText("12 Example Street").first()).toBeVisible();
        await picture(`${service}-ship-order-${scheme}`);
      }
      await clearOrder();
    }
  } finally {
    await clearOrder();
    for (const i of items) {
      await sql`UPDATE store_option SET source_id = NULL WHERE item_id = ${i.id}`;
      await sql`UPDATE store_item SET source = 'portal', source_id = NULL, ships = ${i.ships} WHERE id = ${i.id}`;
    }
    await sql`DELETE FROM square_connection`;
    await sql`DELETE FROM stripe_connection`;
    if (shipping) await sql`UPDATE setting SET value = ${sql.json(shipping.value as object)} WHERE key = 'store.shipping'`;
    else await sql`DELETE FROM setting WHERE key = 'store.shipping'`;
    await sql`UPDATE setting SET value = ${sql.json(where!.value as object)} WHERE key = 'store.where'`;
    await sql`UPDATE setting SET value = ${sql.json(on!.value as string[])} WHERE key = 'plugins.on'`;
  }
});

/**
 * Square for dues (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, slice D3), for the owner to look at:
 * Square settings and Integrations' Square row, for dues alone and for both uses, not connected and connected, with
 * Disconnect asking first. The two settings and a connection row are put in for this test alone and put back after.
 * Nothing calls Square.
 */
test("Square for dues, for the owner to look at", async ({ page }, info) => {
  test.setTimeout(180_000);
  const before = await sql`SELECT key, value FROM setting WHERE key IN ('store.where', 'plugins.on', 'dues.service')`;
  const was = (key: string) => before.find((r) => r.key === key)?.value as string[] | object | undefined;
  const set = (key: string, value: object) => sql`INSERT INTO setting (key, value) VALUES (${key}, ${sql.json(value as never)}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  const registered = (await sql`SELECT 1 FROM qbo_relay`).length > 0;
  try {
    if (!registered) {
      await sql`INSERT INTO qbo_relay (public_key, private_key_ciphertext, private_key_key_id, key_made_at, portal_id)
        VALUES (${"A".repeat(43)}, 'not-a-key', 'none', now(), 'brp_e2e0000000000001')`;
    }
    await set("plugins.on", [...(was("plugins.on") as string[]).filter((k) => k !== "square"), "square"]);
    await set("dues.service", { service: "square" });
    for (const use of ["dues", "both"] as const) {
      await set("store.where", { where: use === "both" ? "square" : "none" });
      await sql`DELETE FROM square_connection`;
      await sql`INSERT INTO square_connection (id) VALUES ('singleton')`;
      for (const connected of [false, true]) {
        if (connected) {
          await sql`UPDATE square_connection SET token_mode = 'relay', token_environment = 'production', merchant_id = 'MLE2ESELLER', merchant_name = 'Wrenhallow Boosters',
            location_id = 'LE2EMAIN', location_name = 'Booster table', access_token_ciphertext = 'not-a-token', access_token_key_id = 'none', connected_at = now()`;
        }
        const name = `square-${use}-${connected ? "connected" : "not-connected"}`;
        for (const scheme of SCHEMES) {
          await page.emulateMedia({ colorScheme: scheme });
          await page.goto("/staff/settings/square");
          await expect(page.getByRole("button", { name: connected ? "Disconnect Square" : "Connect Square" })).toBeVisible();
          expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
          await settle(page);
          await page.screenshot(shot(`${name}-settings-${scheme}`, info.project.name));
          if (connected) {
            await page.getByRole("button", { name: "Disconnect Square" }).click();
            await expect(page.getByRole("dialog")).toBeVisible();
            await settle(page);
            await page.screenshot({ path: `test-results/screenshots/${name}-disconnect-${scheme}-${info.project.name}.png` });
            await page.getByRole("button", { name: "Keep it connected" }).click();
          }
          await page.goto("/staff/settings/integrations");
          const row = page.locator('[data-integration="square"]');
          await expect(row).toBeVisible();
          await row.scrollIntoViewIfNeeded();
          await settle(page);
          await page.screenshot(shot(`${name}-integrations-${scheme}`, info.project.name));
        }
      }
    }
  } finally {
    await sql`DELETE FROM square_connection`;
    if (!registered) await sql`DELETE FROM qbo_relay`;
    for (const key of ["store.where", "plugins.on", "dues.service"]) {
      const value = was(key);
      if (value === undefined) await sql`DELETE FROM setting WHERE key = ${key}`; else await set(key, value);
    }
  }
});

/**
 * The public shop, slice S1 (docs/superpowers/specs/2026-12-22-public-shop-design.md), for the owner to look at: the shop
 * and an item with no sign-in, light and dark, the not-found and the closed shop, and Store items with its Public shop
 * column, two rows ticked and the press's Drawer open. The shop is open for this test alone; nothing is saved.
 */
test("the public shop, for the owner to look at", async ({ page, browser }, info) => {
  const shut = await openShop(sql);
  const stranger = await browser.newContext({ viewport: page.viewportSize() });
  try {
    const shop = await stranger.newPage();
    for (const scheme of SCHEMES) {
      await shop.emulateMedia({ colorScheme: scheme });
      await shop.goto("/shop");
      await expect(shop.locator(".store-item")).toHaveCount(2);
      await expect(shop.locator(".store-item img").first()).toHaveJSProperty("complete", true);
      expect(await shop.locator(".store-item img").first().evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      await settle(shop);
      await shop.screenshot(shot(`shop-${scheme}`, info.project.name));
      await shop.locator(".store-item", { hasText: "Marching band T-shirt" }).click();
      await expect(shop.getByRole("heading", { level: 1, name: "Marching band T-shirt" })).toBeVisible();
      await settle(shop);
      await shop.screenshot(shot(`shop-item-${scheme}`, info.project.name));
    }
    await shop.emulateMedia({ colorScheme: "light" });
    expect((await shop.goto(`/shop/${E2E_STORE.ticket}`))?.status()).toBe(404);
    await expect(shop.getByRole("link", { name: "Go to the shop" })).toBeVisible();
    await settle(shop);
    await shop.screenshot(shot("shop-not-found", info.project.name));
    // A family's own way in: the line's link asks a stranger to sign in, and comes back to the Store.
    await shop.goto("/shop");
    await shop.getByRole("link", { name: "Sign in" }).click();
    await expect(shop).toHaveURL(/\/sign-in\?next=%2Fstore$/);

    await page.goto("/staff/store/items");
    await expect(page.getByRole("columnheader", { name: "Public shop" })).toBeAttached();
    await settle(page);
    await page.screenshot(shot("shop-staff-items", info.project.name));
    await page.getByRole("checkbox", { name: "Winter concert ticket" }).check();
    await page.getByRole("checkbox", { name: "Last year's scarf" }).check();
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/shop-staff-ticked-${info.project.name}.png` });
    // On a phone the presses are in the bar's sheet.
    if (info.project.name === "phone") {
      await page.getByRole("button", { name: "2 selected · Actions" }).click();
      await settle(page);
      await page.screenshot({ path: "test-results/screenshots/shop-staff-actions-phone.png" });
    }
    await page.getByRole("button", { name: "Sell in the public shop" }).filter({ visible: true }).click();
    await expect(page.getByRole("dialog", { name: "Sell in the public shop" })).toBeVisible();
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/shop-staff-sell-${info.project.name}.png` });
  } finally { await stranger.close(); await shut(); }
  await page.goto("/shop");
  await expect(page.getByText("The shop isn't open right now.")).toBeVisible();
  await settle(page);
  await page.screenshot(shot("shop-closed", info.project.name));
});

/**
 * The public shop, slices S2 and S3, for the owner to look at: a size put in the bag from its item, the bag full, empty
 * and refused (a field left out, then a price that changed), an order in each state, and for staff the settings card
 * open and closed and Store orders by who bought. No press here reaches Stripe: both refusals come before it is asked.
 */
test("buying in the public shop, and staff's side of it, for the owner to look at", async ({ page, browser }, info) => {
  const shut = await openShop(sql);
  const stranger = await browser.newContext({ viewport: page.viewportSize() });
  const name = info.project.name;
  try {
    const shop = await stranger.newPage();
    await shop.goto("/shop/bag");
    await expect(shop.getByText("Your bag is empty.")).toBeVisible();
    await settle(shop);
    await shop.screenshot(shot("shop-bag-empty", name));

    await shop.goto(`/shop/${E2E_STORE.hoodie}`);
    await shop.getByRole("button", { name: "Add to bag" }).click();
    await expect(shop.getByRole("link", { name: "Bag (1)" })).toBeVisible();
    await settle(shop);
    await shop.screenshot(shot("shop-item-added", name));
    await shop.evaluate((bag) => window.sessionStorage.setItem("shop-bag", bag), SHOP_BAG);
    for (const scheme of SCHEMES) {
      await shop.emulateMedia({ colorScheme: scheme });
      await shop.goto("/shop/bag");
      await expect(shop.getByRole("button", { name: "Pay $82.00 on Stripe" })).toBeVisible();
      await settle(shop);
      await shop.screenshot(shot(`shop-bag-${scheme}`, name));
    }
    await shop.emulateMedia({ colorScheme: "light" });
    const pay = shop.getByRole("button", { name: /Stripe/ });
    await pay.click();
    await expect(shop.getByLabel("Your name", { exact: true })).toBeFocused();
    await settle(shop);
    await shop.screenshot(shot("shop-bag-fields", name));
    await sql`UPDATE store_option SET price_cents = 1900 WHERE id = ${E2E_STORE.shirtYouthM}`;
    await shop.getByLabel("Your name", { exact: true }).fill("Marisol Vandermeer");
    await shop.getByLabel("Email", { exact: true }).fill("marisol@example.org");
    await pay.click();
    await expect(shop.getByText("The total is now $83.00")).toBeVisible();
    await settle(shop);
    await shop.screenshot(shot("shop-bag-refused", name));

    // Too few left of one item: said right above the button, which goes to it instead of paying.
    await sql`UPDATE store_option SET stock = 1, held = 0 WHERE id = ${E2E_STORE.hoodieAdultM}`;
    await shop.goto("/shop/bag");
    const short = shop.getByText("There aren't enough left of one item.");
    await expect(short).toBeVisible();
    await pay.click({ force: true }); // aria-disabled, which a click waits out, but a person can press it
    await expect(shop.locator(".notice:focus")).toContainText("There aren't enough left of one item.");
    await settle(shop);
    await shop.screenshot(shot("shop-bag-short", name));

    for (const [state, id] of Object.entries(E2E_SHOP_ORDERS)) {
      await shop.goto(shopOrderAddress(id));
      await expect(shop.getByRole("heading", { level: 1, name: "Your order" })).toBeVisible();
      await settle(shop);
      await shop.screenshot(shot(`shop-order-${state}`, name));
    }

    for (const [to, label] of [["everyone", "Everyone"], ["families", "Families"], ["shop", "Public shop"]] as const) {
      await page.goto("/staff/store/orders");
      await page.getByRole("navigation", { name: "Sold to" }).getByRole("link", { name: label }).click();
      await expect(page.getByRole("navigation", { name: "Sold to" }).locator("[aria-current]")).toHaveText(label);
      await settle(page);
      await page.screenshot(shot(`shop-staff-orders-${to}`, name));
    }
    await page.goto("/staff/settings/store");
    await expect(page.getByRole("button", { name: "Close the shop" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("shop-settings-open", name));
    await sql`UPDATE setting SET value = jsonb_set(value, '{open}', 'false') WHERE key = 'store.public'`;
    await page.goto("/staff/settings/store");
    await expect(page.getByRole("button", { name: "Open the shop" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("shop-settings-closed", name));
    await page.getByRole("button", { name: "Open the shop" }).click();
    await expect(page.getByRole("dialog", { name: "Open the public shop?" })).toBeVisible();
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/shop-settings-asks-${name}.png` });
  } finally {
    await sql`UPDATE store_option SET price_cents = 1800 WHERE id = ${E2E_STORE.shirtYouthM}`;
    await sql`UPDATE store_option SET stock = 10, held = 1 WHERE id = ${E2E_STORE.hoodieAdultM}`;
    await stranger.close();
    await shut();
  }
});

// The portal's own store, slice C2 (docs/superpowers/specs/2026-11-29-store-plugin-design.md): Change this item's Drawer
// with the T-shirt's photo, Mark paid's Drawer on an order to pay at the booster table, and the parent's item page with
// its photo, at each project's width. Nothing is saved or pressed.
test("the portal's store with a photo and Mark paid, for the owner to look at", async ({ page, context }, info) => {
  await page.goto(`/staff/store/items?change-item=${E2E_STORE.shirt}`);
  const editor = page.getByRole("dialog", { name: "Change Marching band T-shirt" });
  await expect(editor).toBeVisible();
  await expect(editor.getByRole("img", { name: "The item's photo" })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("store-c2-item-editor", info.project.name));

  await page.goto(`/staff/store/orders?show=waiting&mark-paid=${E2E_STORE.ownTable}`);
  const markPaid = page.getByRole("dialog", { name: "Mark the order paid" });
  await expect(markPaid).toBeVisible();
  await expect(markPaid.getByRole("button", { name: "Mark this order paid" })).toBeVisible();
  await settle(page);
  await page.screenshot(shot("store-c2-mark-paid", info.project.name));

  await context.addCookies([parentSessionCookie()]);
  await page.goto(`/store/${E2E_STORE.shirt}`);
  await expect(page.getByRole("heading", { level: 1, name: "Marching band T-shirt" })).toBeVisible();
  await expect(page.locator(`.store-photo img[src="/store/photos/${E2E_STORE.shirtPhoto}"]`)).toBeVisible();
  await settle(page);
  await page.screenshot(shot("store-c2-parent-item", info.project.name));
});

// QuickBooks checkout for the store, slice P3 (docs/superpowers/specs/2026-11-29-store-plugin-design.md): the
// parent's order page as the Pay online step (its invoice made, its link kept), and an order QuickBooks showed paid, at
// each project's width. The two orders and their invoices' rows are stored here and taken away after; nothing is
// pressed and nothing reaches Intuit.
test("the store's QuickBooks checkout, for the owner to look at", async ({ page, context }, info) => {
  const waiting = "57a0e000-0000-4000-8000-0000000000e1", paid = "57a0e000-0000-4000-8000-0000000000e2";
  const [own] = await sql<{ familyId: string; placedBy: string }[]>`SELECT family_id AS "familyId", placed_by AS "placedBy" FROM store_order WHERE id = ${E2E_STORE.ownPaid}`;
  try {
    await sql`INSERT INTO store_order (id, family_id, placed_by, source, state, total_cents, pay_plugin, provider_ref, pay_url, paid_at, created_at) VALUES
      (${waiting}, ${own!.familyId}, ${own!.placedBy}, 'portal', 'waiting', 3600, 'quickbooks', ${waiting}, 'https://connect.intuit.com/t/scs-v1-e2e-screenshot', null, now() - interval '5 minutes'),
      (${paid}, ${own!.familyId}, ${own!.placedBy}, 'portal', 'paid', 2600, 'quickbooks', ${paid}, null, now() - interval '1 hour', now() - interval '2 hours')`;
    await sql`INSERT INTO store_order_line (order_id, option_id, item_name, option_name, for_student_id, for_name, quantity, price_cents) VALUES
      (${waiting}, ${E2E_STORE.shirtYouthM}, 'Marching band T-shirt', 'Youth M', null, 'Xochitl', 2, 1800),
      (${paid}, ${E2E_STORE.shirtYouthL}, 'Marching band T-shirt', 'Youth L', null, 'Xochitl', 1, 1800),
      (${paid}, ${E2E_STORE.ticketOne}, 'Winter concert ticket', 'One seat', null, 'The family', 1, 800)`;
    await sql`INSERT INTO qbo_store_invoice (order_id, family_id, customer_qbo_id, realm_id, state, invoice_qbo_id, invoice_sync_token, pay_url) VALUES
      (${waiting}, ${own!.familyId}, 'E2E-FAMILY', ${REALM}, 'invoiced', '7701', '0', 'https://connect.intuit.com/t/scs-v1-e2e-screenshot'),
      (${paid}, ${own!.familyId}, 'E2E-FAMILY', ${REALM}, 'paid', '7702', '0', null)`;

    await context.addCookies([parentSessionCookie()]);
    await page.goto(`/store/orders/${waiting}`);
    await expect(page.getByRole("link", { name: "Pay $36.00 online" })).toHaveAttribute("href", "https://connect.intuit.com/t/scs-v1-e2e-screenshot");
    await settle(page);
    await page.screenshot(shot("store-p3-pay-online", info.project.name));
    await page.goto(`/store/orders/${paid}`);
    await expect(page.getByText("Thank you. Your order is paid.")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("store-p3-paid-order", info.project.name));
  } finally {
    await sql`DELETE FROM qbo_store_invoice WHERE order_id IN (${waiting}, ${paid})`;
    await sql`DELETE FROM store_order_line WHERE order_id IN (${waiting}, ${paid})`;
    await sql`DELETE FROM store_order WHERE id IN (${waiting}, ${paid})`;
  }
});

// Shipping on a QuickBooks invoice (docs/superpowers/specs/2026-12-22-store-shipping-design.md, slice H4): Store
// settings' Shipping card with no product, with one and with one that can't be billed any more; Retire's dialog on the
// product shipping is billed as; a bag being shipped, its button naming the online payment; and the shipped order
// waiting for payment and paid. Everything is stored here and put back after. The family's link names a customer whose id
// is digits for the bag's pictures alone (the seed's are not, on purpose), and no QuickBooks token is held then: nothing
// is checked out, saved or retired, and nothing reaches Intuit.
test("shipping on QuickBooks invoices, for the owner to look at", async ({ page, context }, info) => {
  test.setTimeout(120_000);
  const waiting = "57a0e000-0000-4000-8000-0000000000e5", paid = "57a0e000-0000-4000-8000-0000000000e6", soldAs = "57a0e000-0000-4000-8000-0000000000e7";
  const portalItems = [E2E_STORE.shirt, E2E_STORE.hoodie, E2E_STORE.ticket];
  const [own] = await sql<{ familyId: string; placedBy: string }[]>`SELECT family_id AS "familyId", placed_by AS "placedBy" FROM store_order WHERE id = ${E2E_STORE.ownPaid}`;
  const picture = async (name: string) => {
    await settle(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), name).toBeLessThanOrEqual(0);
    await page.screenshot(shot(name, info.project.name));
  };
  const ships = (product: string | null, on: boolean) => {
    const value = sql.json({ on, flatCents: 800, heavyCents: 300, ...(product ? { product: { id: product, scope: REALM } } : {}) });
    return sql`INSERT INTO setting (key, value) VALUES ('store.shipping', ${value}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  };
  const storeIn = (where: string) => sql`UPDATE setting SET value = ${sql.json({ where })} WHERE key = 'store.where'`;
  const orders = [waiting, paid];
  try {
    await sql`INSERT INTO setting (key, value) VALUES ('quickbooks.store.books', ${sql.json({ realmId: REALM, readAt: new Date().toISOString(), tracksQuantity: true, salesTax: true, accounts: [] })}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await sql`INSERT INTO qbo_item (qbo_id, name, type, active, unit_price_cents, taxable, category, realm_id) VALUES
      ('9301', 'Shipping and handling', 'Service', true, 800, true, null, ${REALM}), ('9302', 'Spirit wear sales', 'NonInventory', true, 1800, true, null, ${REALM})`;

    // Store settings, the store in QuickBooks.
    await storeIn("quickbooks");
    const states = [["none", null, true, false], ["chosen", "9301", true, true], ["gone", "9301", false, true]] as const;
    for (const [state, product, active, on] of states) {
      await ships(product, on);
      await sql`UPDATE qbo_item SET active = ${active} WHERE qbo_id = '9301' AND realm_id = ${REALM}`;
      for (const scheme of SCHEMES) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/staff/settings/store");
        const field = page.getByLabel("QuickBooks product");
        await expect(field).toBeVisible();
        await expect(field).toHaveValue(state === "chosen" ? "9301" : "");
        await expect(page.getByText("can't be billed any more. Choose another product.")).toHaveCount(state === "gone" ? 1 : 0);
        await picture(`store-h4-settings-${state}-${scheme}`);
      }
    }
    await page.emulateMedia({ colorScheme: "light" });
    if (info.project.name === "desktop") {
      const size = page.viewportSize()!;
      await page.setViewportSize({ width: 2560, height: 1440 });
      await page.goto("/staff/settings/store");
      await picture("store-h4-settings-gone-2560");
      await page.setViewportSize(size);
    }
    await sql`UPDATE qbo_item SET active = true WHERE qbo_id = '9301' AND realm_id = ${REALM}`;

    // Retire, on the product shipping is billed as. Nothing is pressed in it.
    await sql`INSERT INTO store_item (id, source, source_id, name, shown, place) VALUES (${soldAs}, 'quickbooks', '9301', 'Shipping and handling', false, 1)`;
    await sql`INSERT INTO store_option (item_id, source_id, name, price_cents, stock, stock_at_source, place) VALUES (${soldAs}, '9301', 'One size', 800, null, false, 1)`;
    await page.goto("/staff/store/items");
    await page.getByRole("checkbox", { name: /Shipping and handling/ }).check();
    if (info.project.name === "phone") await page.getByRole("button", { name: /selected · Actions/ }).click();
    await page.getByRole("button", { name: "Retire 1 item" }).click();
    const retire = page.getByRole("dialog");
    await expect(retire.getByText("Shipping and handling is used for shipping store orders. No new invoice for it can be made from the portal. Families can't have orders shipped until you choose another product in Store settings.")).toBeVisible();
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot({ path: `test-results/screenshots/store-h4-retire-${scheme}-${info.project.name}.png` });
    }
    await page.emulateMedia({ colorScheme: "light" });

    // The family's side, in the portal's own store paid through QuickBooks.
    await storeIn("portal");
    await sql`INSERT INTO qbo_store_item (item_id, item_qbo_id, realm_id) SELECT id, '9302', ${REALM} FROM store_item WHERE id IN ${sql(portalItems)}`;
    await sql`UPDATE store_item SET ships = 'yes' WHERE id IN ${sql(portalItems)}`;
    await context.addCookies([parentSessionCookie()]);
    await sql`INSERT INTO qbo_customer (qbo_id, display_name, active, type_qbo_id, sync_token) VALUES ('7700', 'Quetzalcoatl Family', true, 'E2E-T1', '0')`;
    await withoutQuickBooksTokens(sql, async () => {
      await sql`UPDATE accounting_link SET customer_id = '7700' WHERE family_id = ${own!.familyId} AND realm_id = ${REALM}`;
      await page.goto("/store/bag");
      await page.getByRole("radio", { name: /^Ship it/ }).check();
      await page.getByLabel("ZIP code").fill("62701");
      await expect(page.getByText("Total before tax")).toHaveCount(0); // the bag's total is as it was (mayAddTax() is left alone)
      for (const scheme of SCHEMES) {
        await page.emulateMedia({ colorScheme: scheme });
        await picture(`store-h4-bag-${scheme}`);
      }
      await page.emulateMedia({ colorScheme: "light" });
      await sql`UPDATE accounting_link SET customer_id = 'E2E-FAMILY' WHERE family_id = ${own!.familyId} AND realm_id = ${REALM}`;
    });

    await sql`INSERT INTO store_order (id, family_id, placed_by, source, state, total_cents, ship_cents, pay_plugin, provider_ref, pay_url, paid_at, created_at) VALUES
      (${waiting}, ${own!.familyId}, ${own!.placedBy}, 'portal', 'waiting', 4400, 800, 'quickbooks', ${waiting}, 'https://connect.intuit.com/t/scs-v1-e2e-screenshot', null, now() - interval '5 minutes'),
      (${paid}, ${own!.familyId}, ${own!.placedBy}, 'portal', 'paid', 2600, 800, 'quickbooks', ${paid}, null, now() - interval '1 hour', now() - interval '2 hours')`;
    await sql`INSERT INTO store_order_line (order_id, option_id, item_name, option_name, for_name, quantity, price_cents) VALUES
      (${waiting}, ${E2E_STORE.shirtYouthM}, 'Marching band T-shirt', 'Youth M', 'Xochitl', 2, 1800),
      (${paid}, ${E2E_STORE.shirtYouthL}, 'Marching band T-shirt', 'Youth L', 'Xochitl', 1, 1800)`;
    for (const id of orders) await sql`INSERT INTO store_order_address (order_id, name, line1, line2, city, state, zip) VALUES (${id}, 'Zelda Quetzalcoatl', '12 Example Street', 'Apt 4', 'Springfield', 'IL', '62701')`;
    await sql`INSERT INTO qbo_store_invoice (order_id, family_id, customer_qbo_id, realm_id, state, invoice_qbo_id, invoice_sync_token, pay_url) VALUES
      (${waiting}, ${own!.familyId}, 'E2E-FAMILY', ${REALM}, 'invoiced', '7704', '0', 'https://connect.intuit.com/t/scs-v1-e2e-screenshot'),
      (${paid}, ${own!.familyId}, 'E2E-FAMILY', ${REALM}, 'paid', '7705', '0', null)`;
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`/store/orders/${waiting}`);
      await expect(page.getByRole("link", { name: "Pay $44.00 online" })).toBeVisible();
      await expect(page.getByText("12 Example Street").first()).toBeVisible();
      await picture(`store-h4-order-waiting-${scheme}`);
      await page.goto(`/store/orders/${paid}`);
      await expect(page.getByText("12 Example Street").first()).toBeVisible();
      await picture(`store-h4-order-paid-${scheme}`);
    }
    // Its invoice came out wrong and its void hasn't gone through: no way to pay it, and why.
    await sql`UPDATE qbo_store_invoice SET state = 'being_voided', pay_url = null WHERE order_id = ${waiting}`;
    await sql`UPDATE store_order SET pay_url = null WHERE id = ${waiting}`;
    await sql`INSERT INTO write_queue (realm_id, request, state, sent, last_code, next_try_at) VALUES
      (${REALM}, ${sql.json({ op: "store_invoice_void", orderId: waiting, invoiceQboId: "7704", customerQboId: "7700", why: "wrong_total" })}, 'waiting', false, 'busy', ${new Date(Date.now() + 3_600_000).toISOString()})`;
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`/store/orders/${waiting}`);
      await expect(page.getByText("Please don't pay it.")).toBeVisible();
      await expect(page.getByRole("link", { name: /^Pay / })).toHaveCount(0);
      await picture(`store-h4-order-wrong-${scheme}`);
    }
  } finally {
    await sql`DELETE FROM write_queue WHERE request->>'orderId' = ${waiting}`;
    await sql`UPDATE accounting_link SET customer_id = 'E2E-FAMILY' WHERE customer_id = '7700'`;
    await sql`DELETE FROM qbo_customer WHERE qbo_id = '7700'`;
    await sql`DELETE FROM qbo_store_invoice WHERE order_id IN ${sql(orders)}`;
    await sql`DELETE FROM store_order_address WHERE order_id IN ${sql(orders)}`;
    await sql`DELETE FROM store_order_line WHERE order_id IN ${sql(orders)}`;
    await sql`DELETE FROM store_order WHERE id IN ${sql(orders)}`;
    await sql`DELETE FROM qbo_store_item WHERE item_id IN ${sql(portalItems)}`;
    await sql`DELETE FROM store_option WHERE item_id = ${soldAs}`;
    await sql`DELETE FROM store_item WHERE id = ${soldAs}`;
    await sql`UPDATE store_item SET ships = 'no' WHERE id IN ${sql(portalItems)}`;
    await sql`DELETE FROM qbo_item WHERE qbo_id IN ('9301', '9302') AND realm_id = ${REALM}`;
    await sql`DELETE FROM setting WHERE key IN ('store.shipping', 'quickbooks.store.books')`;
    await storeIn("portal");
  }
});

// Undo this payment on an order marked paid by hand (issue #339): Store orders with its button and its confirm open, light
// and dark, at each project's width; then its press, the answer under the page's head, and the parent's order to pay
// again. The order is stored here and taken away after, and its size put back as it was.
test("undoing an order's payment by hand, for the owner to look at", async ({ page, context }, info) => {
  const byHand = "57a0e000-0000-4000-8000-0000000000e4";
  const [own] = await sql<{ familyId: string; placedBy: string }[]>`SELECT family_id AS "familyId", placed_by AS "placedBy" FROM store_order WHERE id = ${E2E_STORE.ownPaid}`;
  const [staff] = await sql<{ id: string }[]>`SELECT id FROM staff_user ORDER BY created_at LIMIT 1`;
  const [size] = await sql<{ stock: number; held: number }[]>`SELECT stock, held FROM store_option WHERE id = ${E2E_STORE.shirtYouthM}`;
  try {
    await sql`INSERT INTO store_order (id, family_id, placed_by, source, state, total_cents, paid_at, paid_by, paid_cents, paid_on, staff_note, created_at)
      VALUES (${byHand}, ${own!.familyId}, ${own!.placedBy}, 'portal', 'paid', 3600, now(), ${staff!.id}, 3600, current_date, 'Paid by check', now() - interval '9 days')`;
    await sql`INSERT INTO store_order_line (order_id, option_id, item_name, option_name, for_name, quantity, price_cents)
      VALUES (${byHand}, ${E2E_STORE.shirtYouthM}, 'Marching band T-shirt', 'Youth M', 'Xochitl', 2, 1800)`;
    const undoable = page.getByRole("row").filter({ has: page.locator('.row-menu [role="menuitem"]:not([aria-disabled="true"])', { hasText: "Undo this payment" }) });
    // The button's words stay within its shape, on two lines at most, and the page never scrolls sideways.
    const fits = async () => {
      const box = await menuButton(undoable).evaluate((b) => {
        const words = document.createRange();
        words.selectNode(b.querySelector(".menu-label")!.firstChild!); // the words drawn, not the ones only read out
        const w = words.getBoundingClientRect(), r = b.getBoundingClientRect();
        return { inside: w.top >= r.top && w.bottom <= r.bottom && w.left >= r.left && w.right <= r.right, lines: Math.round(w.height / parseFloat(getComputedStyle(b).lineHeight)),
          sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth };
      });
      expect(box).toMatchObject({ inside: true, sideways: false });
      expect(box.lines).toBeLessThanOrEqual(2);
    };
    await page.goto("/staff/store/orders?show=all");
    await settle(page);
    await fits();
    await page.screenshot(shot("store-undo-paid-all", info.project.name));
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/staff/store/orders");
      await settle(page);
      await fits();
      await expect(undoable).toHaveCount(1);
      await settle(page);
      await page.screenshot(shot(`store-undo-paid-${scheme}`, info.project.name));
      await pick(undoable, "Undo this payment");
      const confirm = page.getByRole("dialog", { name: /^Undo the payment for .+\?$/ });
      await expect(confirm).toContainText("Marching band T-shirt Youth M ×2, $36.00.");
      await expect(confirm).toContainText("The family sees the order as not paid yet.");
      await settle(page);
      await page.screenshot({ path: `test-results/screenshots/store-undo-paid-confirm-${scheme}-${info.project.name}.png` });
      await confirm.getByRole("button", { name: "Keep it paid" }).click();
      await expect(confirm).toHaveCount(0);
    }
    await pick(undoable, "Undo this payment");
    await page.getByRole("dialog").getByRole("button", { name: "Undo this payment" }).click();
    await expect(page.getByText("Payment undone. The order is waiting to be paid at the booster table again.")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await settle(page);
    await page.screenshot(shot("store-undo-paid-done", info.project.name));
    await context.addCookies([parentSessionCookie()]);
    await page.goto(`/store/orders/${byHand}`);
    await expect(page.getByText("Pay at the booster table", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Paid by check")).toHaveCount(0);
    await settle(page);
    await page.screenshot(shot("store-undo-paid-parent", info.project.name));
  } finally {
    await sql`DELETE FROM store_order_line WHERE order_id = ${byHand}`;
    await sql`DELETE FROM store_order WHERE id = ${byHand}`;
    await sql`UPDATE store_option SET stock = ${size!.stock}, held = ${size!.held} WHERE id = ${E2E_STORE.shirtYouthM}`;
  }
});

// Cancel this order for an order QuickBooks holds no invoice for (issue #188): Store orders with such an order, and its
// confirm open, at each project's width; then its press refused, the answer under the page's head. The order and its
// invoice's row are stored here and taken away after; the press is made with no QuickBooks token held, so nothing is
// cancelled and nothing reaches Intuit.
test("an order QuickBooks has no invoice for, for the owner to look at", async ({ page }, info) => {
  const stuck = "57a0e000-0000-4000-8000-0000000000e3";
  const [own] = await sql<{ familyId: string; placedBy: string }[]>`SELECT family_id AS "familyId", placed_by AS "placedBy" FROM store_order WHERE id = ${E2E_STORE.ownPaid}`;
  try {
    await sql`INSERT INTO store_order (id, family_id, placed_by, source, state, total_cents, pay_plugin, provider_ref, created_at)
      VALUES (${stuck}, ${own!.familyId}, ${own!.placedBy}, 'portal', 'waiting', 3600, 'quickbooks', ${stuck}, now() - interval '9 days')`;
    await sql`INSERT INTO store_order_line (order_id, option_id, item_name, option_name, for_name, quantity, price_cents)
      VALUES (${stuck}, ${E2E_STORE.shirtYouthM}, 'Marching band T-shirt', 'Youth M', 'Xochitl', 2, 1800)`;
    await sql`INSERT INTO qbo_store_invoice (order_id, family_id, customer_qbo_id, realm_id, state, invoice_qbo_id, invoice_sync_token, flag)
      VALUES (${stuck}, ${own!.familyId}, '7700', ${REALM}, 'invoiced', '7703', '0', 'missing')`;
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/staff/store/orders?show=waiting");
      const row = page.getByRole("row").filter({ hasText: "$36.00" }).filter({ has: page.locator(".row-menu") }).first();
      await expect(row).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`store-no-invoice-${scheme}`, info.project.name));
    }
    const presses = page.getByRole("row").filter({ has: page.locator('.row-menu [role="menuitem"]:not([aria-disabled="true"])', { hasText: "Cancel this order" }) });
    const words = page.getByText("QuickBooks has no invoice for this order.");
    for (let i = 0; i < await presses.count(); i++) {
      await pick(presses.nth(i), "Cancel this order");
      if (await words.isVisible()) break;
      await page.keyboard.press("Escape");
    }
    await expect(words).toBeVisible();
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/store-no-invoice-confirm-${info.project.name}.png` });
    await withoutQuickBooksTokens(sql, async () => {
      await page.getByRole("dialog").getByRole("button", { name: "Cancel this order" }).click();
      await expect(page.getByText("QuickBooks isn't connected, so this order's invoice couldn't be checked and nothing was cancelled.")).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await settle(page);
      await page.screenshot(shot("store-no-invoice-refused", info.project.name));
    });
    expect((await sql`SELECT state FROM store_order WHERE id = ${stuck}`)[0]!.state).toBe("waiting");
  } finally {
    await sql`DELETE FROM qbo_store_invoice WHERE order_id = ${stuck}`;
    await sql`DELETE FROM store_order_line WHERE order_id = ${stuck}`;
    await sql`DELETE FROM store_order WHERE id = ${stuck}`;
  }
});

/**
 * A discount code with the store paid through QuickBooks (issue #467, slice C3), for the owner to look at: the seed's
 * store, whose families pay by QuickBooks' invoice. The bag with a code, the free bag, a size QuickBooks counts that
 * can't be free, the order waiting with its Pay button and while its invoice is being made, and Discount codes while
 * discounts are allowed, turned off, and not read yet. Nothing is checked out and nothing reaches Intuit.
 */
test("a discount code through QuickBooks, for the owner to look at", async ({ page, context }, info) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(10_000);
  const [own] = await sql`SELECT family_id, placed_by FROM store_order WHERE id = ${E2E_STORE.ownPaid}`;
  const [staff] = await sql`SELECT id FROM staff_user ORDER BY created_at LIMIT 1`;
  const id = (n: number) => `57a0e000-0000-4000-8000-0000000000d${n}`;
  const [five, all, order] = [1, 2, 3].map(id) as [string, string, string];
  const picture = async (name: string) => { await settle(page); await page.screenshot(shot(name, info.project.name)); };
  const books = async (allowsDiscounts: boolean | null) => {
    const value = sql.json({ realmId: REALM, readAt: new Date().toISOString(), accounts: [], tracksQuantity: true, salesTax: false, allowsDiscounts });
    await sql`INSERT INTO setting (key, value) VALUES ('quickbooks.store.books', ${value}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  };
  const counted = async (on: boolean) => sql`UPDATE store_option SET stock_at_source = ${on} WHERE id = ${E2E_STORE.shirtYouthL}`;
  const lines = await sql`SELECT * FROM store_bag_line WHERE family_id = ${own!.family_id}`;
  try {
    await sql`INSERT INTO store_code (id, words, capitals, kind, amount_cents, percent, chosen_items, ends_on, uses_max, once_each, made_by, created_at) VALUES
      (${five}, 'SHIRT5', 'SHIRT5', 'amount', 500, null, false, null, 50, true, ${staff!.id}, now()),
      (${all}, 'VOLUNTEER', 'VOLUNTEER', 'percent', null, 100, false, null, 5, true, ${staff!.id}, now() - interval '1 hour')`;
    await books(true);
    await page.goto("/staff/store/codes");
    await expect(page.getByRole("heading", { level: 1, name: "Discount codes" })).toBeVisible();
    await expect(page.getByText("allow discounts")).toHaveCount(0);
    await picture("store-codes-qbo-staff-on");
    await books(false);
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/staff/store/codes");
      await expect(page.getByText("isn't set to allow discounts, so codes don't work.")).toBeVisible();
      await picture(`store-codes-qbo-staff-off-${scheme}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    }
    await page.emulateMedia({ colorScheme: "light" });
    await books(null);
    await page.goto("/staff/store/codes");
    await expect(page.getByText("We haven't been able to check whether")).toBeVisible();
    await picture("store-codes-qbo-staff-unknown");

    // The shirt sells a product of QuickBooks', and the family's customer has a number there for the pictures (no id in the seed is one), so this family pays online.
    await sql`INSERT INTO qbo_customer (qbo_id, display_name, active, parent_qbo_id, type_qbo_id, email, phone, sync_token) VALUES ('9401', 'Quetzalcoatl Family picture', true, null, 'E2E-T1', null, null, '0')`;
    await sql`UPDATE accounting_link SET customer_id = '9401' WHERE family_id = ${own!.family_id} AND realm_id = ${REALM}`;
    await sql`INSERT INTO qbo_item (qbo_id, name, type, active, unit_price_cents, taxable, realm_id) VALUES ('9301', 'Marching band T-shirt', 'NonInventory', true, 1800, false, ${REALM})`;
    await sql`INSERT INTO qbo_store_item (item_id, item_qbo_id, realm_id) VALUES (${E2E_STORE.shirt}, '9301', ${REALM})`;
    await books(true);
    await sql`DELETE FROM store_bag_line WHERE family_id = ${own!.family_id}`;
    await sql`INSERT INTO store_bag_line (family_id, option_id, quantity, added_by) VALUES (${own!.family_id}, ${E2E_STORE.shirtYouthL}, 2, ${own!.placed_by})`;
    await sql`INSERT INTO store_bag_code (family_id, code_id, added_by) VALUES (${own!.family_id}, ${five}, ${own!.placed_by})`;
    await context.addCookies([parentSessionCookie()]);
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/store/bag");
      await expect(page.getByText("−$5.00")).toBeVisible();
      await expect(page.getByRole("button", { name: "Pay $31.00 online" })).toBeVisible();
      await picture(`store-codes-qbo-bag-${scheme}`);
    }
    await sql`UPDATE store_bag_code SET code_id = ${all} WHERE family_id = ${own!.family_id}`;
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/store/bag");
    await expect(page.getByRole("button", { name: "Place your order" })).toBeVisible();
    await picture("store-codes-qbo-bag-free");
    await counted(true);
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/store/bag");
      await expect(page.getByText(/can't be free\. Remove the code to pay for/)).toBeVisible();
      await picture(`store-codes-qbo-bag-counted-${scheme}`);
    }
    await page.emulateMedia({ colorScheme: "light" });

    await sql`INSERT INTO store_order (id, family_id, placed_by, source, state, total_cents, code_id, code_words, discount_cents, pay_plugin, provider_ref, pay_url, created_at)
      VALUES (${order}, ${own!.family_id}, ${own!.placed_by}, 'portal', 'waiting', ${3600 - 500}, ${five}, 'SHIRT5', 500, 'quickbooks', ${order}, 'https://connect.intuit.com/t/scs-v1-picture', now())`;
    await sql`INSERT INTO store_order_line (order_id, option_id, item_name, option_name, for_name, quantity, price_cents)
      VALUES (${order}, ${E2E_STORE.shirtYouthL}, 'Marching band T-shirt', 'Youth L', 'The family', 2, 1800)`;
    await page.goto(`/store/orders/${order}`);
    await expect(page.getByRole("link", { name: "Pay $31.00 online" })).toBeVisible();
    await picture("store-codes-qbo-order-waiting");
    await sql`UPDATE store_order SET pay_url = null WHERE id = ${order}`;
    await page.goto(`/store/orders/${order}`);
    await expect(page.getByRole("link", { name: /^Pay \$/ })).toHaveCount(0);
    await picture("store-codes-qbo-order-making");
  } finally {
    await counted(false);
    await sql`DELETE FROM store_bag_code WHERE family_id = ${own!.family_id}`;
    await sql`DELETE FROM store_bag_line WHERE family_id = ${own!.family_id}`;
    for (const l of lines) await sql`INSERT INTO store_bag_line ${sql(l)}`;
    await sql`DELETE FROM store_order_line WHERE order_id = ${order}`;
    await sql`DELETE FROM store_order WHERE id = ${order}`;
    await sql`DELETE FROM store_code WHERE id IN ${sql([five, all])}`;
    await sql`DELETE FROM qbo_store_item WHERE item_id = ${E2E_STORE.shirt} AND item_qbo_id = '9301'`;
    await sql`DELETE FROM qbo_item WHERE qbo_id = '9301' AND realm_id = ${REALM}`;
    await sql`UPDATE accounting_link SET customer_id = 'E2E-FAMILY' WHERE family_id = ${own!.family_id} AND realm_id = ${REALM}`;
    await sql`DELETE FROM qbo_customer WHERE qbo_id = '9401'`;
    await sql`DELETE FROM setting WHERE key = 'quickbooks.store.books'`;
  }
});

// The QuickBooks-native store, slice Q1 (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 9): Items
// from QuickBooks with the seed's portal items listed as items from before, three sweatpants ticked (light, dark and at
// 2560), Group as sizes open on them, Change store details (with a price that follows QuickBooks' too), and Create an item in QuickBooks (with a photo and sizes too), at each project's width. The store is moved into QuickBooks here, its items,
// QuickBooks' list and accounts stored, and all of it put back after; nothing is pressed and nothing reaches Intuit.
test("the store in QuickBooks, for the owner to look at", async ({ page }, info) => {
  test.setTimeout(120_000); // its pictures take close to the usual 30 seconds; stopped partway, it leaves the store in QuickBooks for every test after it
  // An open Drawer, slid all the way in, as the window shows it: a full-page picture resizes the page under it.
  const drawerShot = async (drawer: import("@playwright/test").Locator, name: string) => {
    await drawer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: `test-results/screenshots/${name}-${info.project.name}.png` });
  };
  const ids = { tee: "57a0e000-0000-4000-8000-0000000000f1", ym: "57a0e000-0000-4000-8000-0000000000f2", yl: "57a0e000-0000-4000-8000-0000000000f3", am: "57a0e000-0000-4000-8000-0000000000f4", ticket: "57a0e000-0000-4000-8000-0000000000f5",
    group: "57a0e000-0000-4000-8000-0000000000f6", empty: "57a0e000-0000-4000-8000-0000000000f7" };
  const books = { realmId: REALM, readAt: new Date().toISOString(), tracksQuantity: true, salesTax: true, accounts: [
    { id: "79", name: "Sales of Product Income", type: "Income" }, { id: "80", name: "Spirit wear sales", type: "Income" }, { id: "81", name: "Inventory Asset", type: "Other Current Asset" },
    { id: "82", name: "Cost of Goods Sold", type: "Cost of Goods Sold" }] };
  try {
    await sql`UPDATE setting SET value = ${sql.json({ where: "quickbooks" })} WHERE key = 'store.where'`;
    await sql`INSERT INTO setting (key, value) VALUES ('quickbooks.store.books', ${sql.json(books)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await sql`INSERT INTO qbo_item (qbo_id, name, type, active, unit_price_cents, taxable, qty_on_hand, category, realm_id) VALUES
      ('9201', 'Spirit tee', 'NonInventory', true, 1800, true, null, 'Spirit wear', ${REALM}),
      ('9202', 'Sweatpants Youth M', 'Inventory', true, 2400, true, 9, 'Spirit wear', ${REALM}),
      ('9203', 'Sweatpants Youth L', 'Inventory', true, 2400, true, 6, 'Spirit wear', ${REALM}),
      ('9204', 'Sweatpants Adult M', 'Inventory', true, 2600, true, 0, 'Spirit wear', ${REALM}),
      ('9205', 'Spring concert ticket', 'Service', true, 800, false, null, 'Tickets', ${REALM})`;
    await sql`INSERT INTO store_item (id, source, source_id, name, shown, place) VALUES
      (${ids.tee}, 'quickbooks', '9201', 'Spirit tee', true, 1), (${ids.ym}, 'quickbooks', '9202', 'Sweatpants Youth M', false, 2),
      (${ids.yl}, 'quickbooks', '9203', 'Sweatpants Youth L', false, 3), (${ids.am}, 'quickbooks', '9204', 'Sweatpants Adult M', false, 4),
      (${ids.ticket}, 'quickbooks', '9205', 'Spring concert ticket', true, 5)`;
    await sql`INSERT INTO store_option (item_id, source_id, name, price_cents, stock, stock_at_source, place) VALUES
      (${ids.tee}, '9201', 'One size', 1800, 30, false, 1), (${ids.ym}, '9202', 'One size', 2400, 9, true, 1), (${ids.yl}, '9203', 'One size', 2400, 6, true, 1),
      (${ids.am}, '9204', 'One size', 2600, 0, true, 1), (${ids.ticket}, '9205', 'One size', 800, null, false, 1)`;
    await sql`UPDATE store_item SET shown = false WHERE source = 'portal'`;

    await page.goto("/staff/store/items");
    await expect(page.getByRole("heading", { name: "Items from QuickBooks" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("store-q1-items", info.project.name));

    for (const name of ["Sweatpants Youth M", "Sweatpants Youth L", "Sweatpants Adult M"]) await page.getByRole("checkbox", { name: new RegExp(name) }).check();
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot(shot(`store-q1-ticked-${scheme}`, info.project.name));
    }
    await page.emulateMedia({ colorScheme: "light" });
    if (info.project.name === "desktop") {
      const size = page.viewportSize()!;
      await page.setViewportSize({ width: 2560, height: 1440 });
      await settle(page);
      await page.screenshot(shot("store-q1-ticked-2560", info.project.name));
      await page.setViewportSize(size);
    }
    if (info.project.name === "phone") await page.getByRole("button", { name: /selected · Actions/ }).click();
    await page.getByRole("button", { name: "Group 3 items as sizes" }).click();
    const group = page.getByRole("dialog", { name: "Group 3 items as sizes" });
    await expect(group.getByLabel("Name in the store")).toHaveValue("Sweatpants");
    await drawerShot(group, "store-q1-group");

    await page.goto(`/staff/store/items?details=${ids.tee}`);
    const details = page.getByRole("dialog", { name: "Spirit tee" });
    await expect(details.getByLabel("In stock")).toBeVisible();
    await drawerShot(details, "store-q1-details");
    await details.getByRole("button", { name: "Add a size" }).click();
    await expect(details.getByText("Once saved, stock and filled-in prices for these sizes are kept here")).toBeVisible();
    await details.getByRole("button", { name: "Save store details" }).scrollIntoViewIfNeeded();
    await drawerShot(details, "store-q1-details-sizes");

    // Sizes kept here (issue #340): one whose price follows QuickBooks', its field blank, beside one with a price typed.
    await sql`UPDATE store_item SET own_sizes = true, source_price_cents = 1800 WHERE id = ${ids.tee}`;
    await sql`UPDATE store_option SET source_id = null, name = 'Youth M', price_follows = true WHERE item_id = ${ids.tee}`;
    await sql`INSERT INTO store_option (item_id, name, price_cents, stock, place) VALUES (${ids.tee}, 'Adult L', 2000, 12, 2)`;
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`/staff/store/items?details=${ids.tee}`);
      await expect(details.getByText("Leave a price blank to use QuickBooks' price ($18.00).")).toBeVisible();
      await expect(details.getByLabel("Price").first()).toHaveValue("");
      await details.getByRole("button", { name: "Save store details" }).scrollIntoViewIfNeeded();
      await drawerShot(details, `store-price-follows-${scheme}`);
    }
    await page.emulateMedia({ colorScheme: "light" });
    await sql`DELETE FROM store_option WHERE item_id = ${ids.tee} AND name = 'Adult L'`;
    await sql`UPDATE store_option SET source_id = '9201', name = 'One size', price_follows = false WHERE item_id = ${ids.tee}`;
    await sql`UPDATE store_item SET own_sizes = false, source_price_cents = null WHERE id = ${ids.tee}`;

    await page.goto("/staff/store/items?create=item");
    const create = page.getByRole("dialog", { name: "Create an item in QuickBooks" });
    await expect(create.getByRole("group", { name: "Sales tax" })).toBeVisible();
    await drawerShot(create, "store-q1-create");
    // Its photo and sizes (issue #343), pressed with no sales tax chosen, which the portal refuses before anything is
    // queued or asked of QuickBooks: the photo and sizes stay in the form.
    await create.getByLabel("Name", { exact: true }).fill("Band hoodie");
    await create.getByLabel("Price", { exact: true }).fill("32");
    const photoField = create.getByLabel("Photo (optional)");
    await photoField.scrollIntoViewIfNeeded();
    await drawerShot(create, "store-create-additions-empty");
    await photoField.setInputFiles({ name: "hoodie.png", mimeType: "image/png", buffer: Buffer.from(shirtPng()) });
    await expect(create.getByRole("img", { name: "The item's photo" })).toBeVisible();
    await expect(create.getByText("Photo added. It's saved when you create the item.")).toBeVisible();
    await expect(create.getByText("Its photo isn't sent to QuickBooks.")).toBeVisible();
    for (const [i, [name, price, stock]] of [["Youth M", "", ""], ["Adult L", "34", "12"], ["Adult XL", "36.50", "8"]].entries()) {
      await create.getByRole("button", { name: "Add a size" }).click();
      await create.getByLabel(`Size ${i + 1}`, { exact: true }).fill(name!);
      await create.getByLabel("Price", { exact: true }).nth(i + 1).fill(price!);
      await create.getByLabel("In stock", { exact: true }).nth(i).fill(stock!);
    }
    await expect(create.getByText("Its photo and sizes aren't sent to QuickBooks.")).toBeVisible();
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await photoField.scrollIntoViewIfNeeded();
      await create.getByRole("img", { name: "The item's photo" }).evaluate((el) => el.scrollIntoView({ block: "start" }));
      await settle(page);
      await drawerShot(create, `store-create-additions-${scheme}`);
    }
    await page.emulateMedia({ colorScheme: "light" });
    await create.getByRole("button", { name: "Create this item in QuickBooks" }).click();
    await expect(create.getByText("Choose Taxable or Tax exempt.")).toBeVisible();
    await expect(create.getByRole("img", { name: "The item's photo" })).toBeVisible();
    await expect(create.getByLabel("Size 3", { exact: true })).toHaveValue("Adult XL");
    await drawerShot(create, "store-create-additions-refused");
    // A product QuickBooks counts has no sizes here; they are back once it isn't one.
    await create.getByRole("radio", { name: /Product counted in QuickBooks/ }).check();
    await expect(create.getByRole("group", { name: "Sizes (optional)" })).toHaveCount(0);
    await create.getByRole("radio", { name: /^Service/ }).check();
    await expect(create.getByLabel("Size 1", { exact: true })).toHaveValue("Youth M");
    await sql`DELETE FROM store_photo WHERE held_by IS NOT NULL`;

    // Change in QuickBooks (docs/superpowers/specs/2026-12-22-quickbooks-item-changes-design.md): an item a season's payment uses too.
    await sql`UPDATE qbo_item SET description = 'Soft cotton tee in the club''s colors.' WHERE qbo_id = '9201' AND realm_id = ${REALM}`;
    await sql`INSERT INTO requirement (step_id, kind, item_qbo_id, title, required, applies_to, covers, position)
      SELECT step_id, 'payment', '9201', 'Spirit wear package', required, applies_to, covers, 99 FROM requirement WHERE kind = 'payment' LIMIT 1`;
    await page.goto(`/staff/store/items?change=${ids.tee}`);
    const change = page.getByRole("dialog", { name: "Change Spirit tee in QuickBooks" });
    await expect(change.getByText("Also used for Spirit wear package")).toBeVisible();
    await expect(change.getByLabel("Price")).toHaveValue("18.00");
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page); // its colors change over a moment
      await drawerShot(change, `store-i1-change-${scheme}`);
    }
    await page.emulateMedia({ colorScheme: "light" });
    await change.getByRole("button", { name: "Save to QuickBooks" }).click(); // nothing changed: nothing is asked of QuickBooks
    await expect(change.getByText("Nothing to save")).toBeVisible();
    await drawerShot(change, "store-i1-change-answer");
    await page.keyboard.press("Escape");

    // Retire (slice I2): the tee, which that payment uses, and the ticket ticked; its confirm. Nothing is pressed in it.
    await page.goto("/staff/store/items");
    for (const name of ["Spirit tee", "Spring concert ticket"]) await page.getByRole("checkbox", { name: new RegExp(name) }).check();
    if (info.project.name === "phone") await page.getByRole("button", { name: /selected · Actions/ }).click();
    await settle(page);
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot(shot(`store-i2-ticked-${scheme}`, info.project.name));
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.getByRole("button", { name: "Retire 2 items" }).click();
    const retire = page.getByRole("dialog", { name: "Retire 2 items?" });
    await expect(retire.getByText(/^Spirit tee is used for Spirit wear package, .*No new invoice for it can be made from the portal\.$/)).toBeVisible();
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await drawerShot(retire, `store-i2-retire-${scheme}`);
    }
    await page.emulateMedia({ colorScheme: "light" });
    // Retired items, with one whose bring back is on its way.
    await page.goto("/staff/store/items?show=retired");
    await expect(page.getByText("No retired items.")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("store-i2-retired-none", info.project.name));
    await sql`UPDATE store_item SET shown = false, gone_at = now(), retired_at = '2026-12-20T18:00:00Z' WHERE id IN (${ids.tee}, ${ids.ticket})`;
    await sql`INSERT INTO write_queue (realm_id, request, state, sent, last_code, next_try_at) VALUES
      (${REALM}, ${sql.json({ op: "store_item_active", itemQboId: "9205", active: true, name: "Spring concert ticket" })}, 'waiting', false, 'busy', ${new Date(Date.now() + 3_600_000).toISOString()})`;
    await page.goto("/staff/store/items?show=retired");
    await expect(page.getByText("Change on its way")).toBeVisible();
    await page.getByRole("checkbox", { name: /Spirit tee/ }).check();
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot(shot(`store-i2-retired-${scheme}`, info.project.name));
    }
    await page.emulateMedia({ colorScheme: "light" });
    if (info.project.name === "desktop") {
      const size = page.viewportSize()!;
      await page.setViewportSize({ width: 2560, height: 1440 });
      await settle(page);
      await page.screenshot(shot("store-i2-retired-2560", info.project.name));
      await page.setViewportSize(size);
    }
    if (info.project.name === "phone") await page.getByRole("button", { name: /selected · Actions/ }).click();
    await page.getByRole("button", { name: "Bring back 1 item" }).click();
    await drawerShot(page.getByRole("dialog", { name: "Bring back 1 item" }), "store-i2-bring-back");
    await sql`DELETE FROM write_queue WHERE request->>'op' = 'store_item_active'`;
    await sql`UPDATE store_item SET shown = true, gone_at = null, retired_at = null WHERE id IN (${ids.tee}, ${ids.ticket})`;
    await sql`DELETE FROM requirement WHERE item_qbo_id = '9201'`;

    // The widest rows there are: a shown group of two prices between two shown items (so both Move buttons), and a group
    // none of whose sizes can be sold. At every laptop width the table stays inside its card and no button past it.
    await sql`INSERT INTO store_item (id, source, source_id, name, shown, place) VALUES
      (${ids.group}, 'quickbooks', ${`group-${ids.group}`}, 'Sweatpants', true, 2), (${ids.empty}, 'quickbooks', ${`group-${ids.empty}`}, 'Marching band jackets', true, 3)`;
    await sql`UPDATE store_option SET item_id = ${ids.group}, name = CASE source_id WHEN '9202' THEN 'Youth M' WHEN '9203' THEN 'Youth L' ELSE 'Adult M' END WHERE item_id IN (${ids.ym}, ${ids.yl}, ${ids.am})`;
    await sql`UPDATE store_item SET gone_at = now(), shown = false WHERE id IN (${ids.ym}, ${ids.yl}, ${ids.am})`;
    // Counted in QuickBooks and not, in one group, with a longer name and a three-digit price.
    await sql`UPDATE store_option SET stock_at_source = false, price_cents = 12500 WHERE item_id = ${ids.group} AND source_id = '9204'`;
    await sql`UPDATE store_item SET name = 'Sweatshirts' WHERE id = ${ids.group}`;
    const size = page.viewportSize()!;
    for (const textSize of ["standard", "large", "larger"]) for (const width of info.project.name === "desktop" ? [840, 1200, 1280, 1440, 1599, 1600, 1919, 1920, 2560] : [390]) {
      await page.setViewportSize({ width, height: size.height });
      await page.goto("/staff/store/items");
      await expect(page.getByText("Can't be sold now")).toBeVisible();
      await page.evaluate((t) => { document.documentElement.dataset.text = t; }, textSize);
      await settle(page);
      const past = await page.locator(".store-table").evaluate((table) => {
        const edge = table.closest(".box")!.getBoundingClientRect().right; // a table reaches its card's edge
        return Math.max(table.getBoundingClientRect().right, ...[...table.querySelectorAll(".btn:not(dialog *)")].map((b) => b.getBoundingClientRect().right)) - edge;
      });
      expect.soft(Math.round(past), `the table past its card at ${width}px, ${textSize} text`).toBeLessThanOrEqual(0);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `sideways scroll at ${width}px, ${textSize} text`).toBe(0);
      // Every row button is fully round, a 48px target, and holds all its words.
      const buttons = await page.locator(".store-table .row-menu .btn:not(dialog *)").evaluateAll((all) => all.map((b) => {
        const r = b.getBoundingClientRect();
        return { label: (b.textContent ?? "").slice(0, 40), round: parseFloat(getComputedStyle(b).borderTopLeftRadius) >= r.height / 2, tall: Math.round(r.height), clipped: b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1 };
      }));
      // The tick box for every row is there to see and press wherever the table has its row boxes' column or cards.
      if (width >= 840) {
        const all = await page.locator(".store-table thead .bulk-check label").boundingBox();
        expect.soft(all && Math.min(all.width, all.height) >= 48 && all.x >= 0, `the select-all box at ${width}px, ${textSize} text: ${JSON.stringify(all)}`).toBe(true);
        const lefts = await page.locator(".store-table .bulk-check input").evaluateAll((boxes) => [...new Set(boxes.map((b) => Math.round(b.getBoundingClientRect().left)))]);
        expect.soft(lefts.length === 1 || Math.max(...lefts) - Math.min(...lefts) <= 1, `the tick boxes in one line at ${width}px, ${textSize} text: ${lefts}`).toBe(true);
      }
      expect.soft(buttons.length, "row buttons").toBeGreaterThan(2);
      expect.soft(buttons.filter((b) => !b.round || b.tall < 48 || b.clipped), `row buttons at ${width}px, ${textSize} text`).toEqual([]);
      if (textSize !== "standard" && [390, 1200, 1440, 1920].includes(width)) await page.screenshot(shot(`store-q1-grouped-${textSize}-${width}`, info.project.name));
      if (textSize === "standard" && (width === 1200 || width === size.width)) await page.screenshot(shot(`store-q1-grouped${width === 1200 ? "-1200" : ""}`, info.project.name));
    }
    await page.setViewportSize(size);

    // A group's change starts with which size. Then one on its way for the ticket, and one that needs a look for the tee.
    await page.goto(`/staff/store/items?change=${ids.group}`);
    const sized = page.getByRole("dialog", { name: "Change Sweatshirts in QuickBooks" });
    await expect(sized.getByLabel("Size", { exact: true })).toBeVisible();
    await drawerShot(sized, "store-i1-change-group");
    for (const [item, name, state] of [["9205", "Spring concert ticket", "waiting"], ["9201", "Spirit tee", "stuck"]] as const) {
      const fields = { name, priceCents: 800, description: "", taxable: false };
      await sql`INSERT INTO write_queue (realm_id, request, state, sent, last_code, next_try_at) VALUES
        (${REALM}, ${sql.json({ op: "store_item_update", itemQboId: item, was: fields, change: { priceCents: 900 } })}, ${state}, false, ${state === "stuck" ? "item_moved_on" : "busy"}, ${state === "stuck" ? null : new Date(Date.now() + 3_600_000).toISOString()})`;
    }
    await page.goto("/staff/store/items");
    await expect(page.getByText("Change on its way")).toBeVisible();
    await expect(page.getByText("Change needs a look")).toBeVisible();
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot(shot(`store-i1-open-${scheme}`, info.project.name));
    }
    await page.emulateMedia({ colorScheme: "light" });
    if (info.project.name === "desktop") {
      await page.setViewportSize({ width: 2560, height: 1440 });
      await settle(page);
      await page.screenshot(shot("store-i1-open-2560", info.project.name));
      await page.setViewportSize(size);
    }
    await page.goto("/staff/reconciliation");
    await expect(page.getByText("Spirit tee").first()).toBeVisible();
    await settle(page);
    await page.screenshot(shot("store-i1-reconciliation", info.project.name));
    await sql`DELETE FROM write_queue WHERE request->>'op' = 'store_item_update'`;

    // Read items pressed again less than a minute after staff's last read began: refused before anything is asked.
    await sql`INSERT INTO setting (key, value) VALUES ('store.catalog.pace.quickbooks', ${sql.json({ scope: REALM, triedAt: new Date().toISOString(), failures: 0, failed: false, okAt: new Date().toISOString(), reading: null, staffAt: new Date(Date.now() - 5_000).toISOString() })})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    // And with no token it could use, should that limit ever fail: nothing could reach Intuit.
    await withoutQuickBooksTokens(sql, async () => {
      await page.goto("/staff/store/items");
      await page.getByRole("button", { name: "Read items from QuickBooks" }).click();
      await expect(page.getByText(/The last read of the items began less than a minute ago\. You can read them again in \d+ seconds?\./)).toBeVisible();
      await settle(page);
      await page.screenshot(shot("store-q1-read-limit", info.project.name));
    });
    await sql`DELETE FROM setting WHERE key = 'store.catalog.pace.quickbooks'`;

    // The portal's store before it has moved into QuickBooks: staff read that it hasn't, and why.
    await sql`UPDATE setting SET value = ${sql.json({ where: "portal" })} WHERE key = 'store.where'`;
    await sql`UPDATE store_item SET shown = true WHERE id IN (${E2E_STORE.shirt}, ${E2E_STORE.hoodie}, ${E2E_STORE.ticket})`;
    await page.goto("/staff/store/items");
    await expect(page.getByText("This store hasn't moved to QuickBooks yet")).toBeVisible();
    await expect(page.getByText("Press Read items from QuickBooks to see what would move.")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("store-q1-not-moved", info.project.name));
    // A whole list has been read, and none of the items families see would move: there is no move to review.
    await sql`INSERT INTO setting (key, value) VALUES ('quickbooks.items.read', ${sql.json({ realmId: REALM, at: new Date().toISOString() })}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await page.goto("/staff/store/items");
    await expect(page.getByText("Moving now would leave families with no items")).toBeVisible();
    await expect(page.getByRole("link", { name: "Review moving this store" })).toHaveCount(0);
    await settle(page);
    await page.screenshot(shot("store-q1-move-blocked", info.project.name));
    // One item tied to a priced product (one no store item is yet), and one to the same: Store items leads to the page that moves the store.
    await sql`INSERT INTO qbo_item (qbo_id, name, type, active, unit_price_cents, taxable, category, realm_id) VALUES ('9206', 'Spirit wear sales', 'NonInventory', true, 1800, true, 'Sales', ${REALM})`;
    await sql`INSERT INTO qbo_store_item (item_id, item_qbo_id, realm_id) VALUES (${E2E_STORE.shirt}, '9206', ${REALM}), (${E2E_STORE.hoodie}, '9206', ${REALM})`;
    for (const textSize of ["standard", "large", "larger"]) for (const width of info.project.name === "desktop" ? [1440, 1920] : [390]) {
      const name = textSize === "standard" && width !== 1920 ? "" : `-${textSize}-${width}`;
      await page.setViewportSize({ width, height: size.height });
      await page.goto("/staff/store/items");
      await page.evaluate((t) => { document.documentElement.dataset.text = t; }, textSize);
      await expect(page.getByText("Would be hidden by the move")).toHaveCount(2);
      await settle(page);
      await page.screenshot(shot(`store-q1-move-ready${name}`, info.project.name));
      await expect(page.getByRole("link", { name: "Review moving this store" })).toHaveAttribute("href", "/staff/store/items/move"); // its own page: store-move.spec.ts
    }
    await page.setViewportSize(size);
    // One of them tied to a product already in the store from QuickBooks: nothing can move, and Store settings sends no one back here.
    await sql`UPDATE qbo_store_item SET item_qbo_id = '9201' WHERE item_id = ${E2E_STORE.hoodie}`;
    await page.goto("/staff/store/items");
    await expect(page.getByText("A product chosen here is already in the store from QuickBooks, so these items can't move, but an Admin can choose QuickBooks in Store settings instead.")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("store-q1-already-there", info.project.name));
    await page.goto("/staff/settings/store");
    for (const [place, words] of [["QuickBooks Online", "Your current items leave the store, and none of them moves with it."], ["Square", "Your items won't move with the store,"]] as const) {
      await page.getByRole("radio", { name: new RegExp(`^${place}`) }).check();
      await expect(page.getByText(words)).toBeVisible();
      await expect(page.locator("main").getByRole("link", { name: "Open Store items" })).toHaveCount(0);
      await settle(page);
      await page.screenshot(shot(`store-q1-settings-already-there-${place === "Square" ? "other" : "books"}`, info.project.name));
    }
    await sql`UPDATE qbo_store_item SET item_qbo_id = '9206' WHERE item_id = ${E2E_STORE.hoodie}`;
    await sql`UPDATE setting SET value = ${sql.json({ where: "quickbooks" })} WHERE key = 'store.where'`;

    await page.goto("/staff/settings/store");
    await expect(page.getByRole("heading", { name: "Where is the club's store?" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("store-q1-settings", info.project.name));
    await sql`UPDATE setting SET value = ${sql.json({ where: "portal" })} WHERE key = 'store.where'`;
    await page.goto("/staff/settings/store");
    await page.getByRole("radio", { name: /^QuickBooks Online/ }).check();
    await expect(page.getByText("To bring items along, use Store items instead.")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("store-q1-settings-move", info.project.name));
    await page.getByRole("radio", { name: /^Square/ }).check(); // any other choice leaves the items too
    await expect(page.getByText("Your items won't move with the store, and you can't choose the portal's store again while QuickBooks Online is on.")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("store-q1-settings-other", info.project.name));
  } finally {
    await sql`DELETE FROM write_queue WHERE request->>'op' IN ('store_item_update', 'store_item_active')`;
    await sql`DELETE FROM requirement WHERE item_qbo_id = '9201'`;
    await sql`DELETE FROM store_option WHERE item_id IN (${ids.tee}, ${ids.ym}, ${ids.yl}, ${ids.am}, ${ids.ticket}, ${ids.group})`;
    await sql`DELETE FROM store_item WHERE id IN (${ids.tee}, ${ids.ym}, ${ids.yl}, ${ids.am}, ${ids.ticket}, ${ids.group}, ${ids.empty})`;
    await sql`DELETE FROM qbo_item WHERE qbo_id IN ('9201', '9202', '9203', '9204', '9205', '9206') AND realm_id = ${REALM}`;
    await sql`DELETE FROM qbo_store_item WHERE item_id IN (${E2E_STORE.shirt}, ${E2E_STORE.hoodie})`;
    await sql`DELETE FROM setting WHERE key IN ('quickbooks.store.books', 'store.catalog.pace.quickbooks', 'quickbooks.items.read')`;
    await sql`UPDATE store_item SET shown = true WHERE id IN (${E2E_STORE.shirt}, ${E2E_STORE.hoodie}, ${E2E_STORE.ticket})`;
    await sql`UPDATE setting SET value = ${sql.json({ where: "portal" })} WHERE key = 'store.where'`;
  }
});

// Issue #367: the Microsoft certificate with most of its two years left, then 20 days, on Health and the staff home, with
// mail through Microsoft 365. The app, its certificate and the mail setting are put in here and put back after.
test("the Microsoft certificate expiring, on Health, the staff home and in the email, for the owner to look at", async ({ page }, info) => {
  const [mail] = await sql<{ value: postgres.JSONValue }[]>`SELECT value FROM setting WHERE key = 'mail'`;
  const box = createSecretBox({ current: process.env.SETTINGS_ENCRYPTION_KEY! });
  const g = await generateCertificate("e2e staff"), id = crypto.randomUUID(), key = box.seal(g.privateKeyPem, `certificate:${id}`);
  const line = page.locator('li[data-health="staff_signin"]');
  const clear = async () => {
    await sql`DELETE FROM auth_provider WHERE key = 'staff-microsoft'`;
    await sql`DELETE FROM provider_certificate WHERE provider_key = 'staff-microsoft'`;
  };
  await clear();
  try {
    await sql`INSERT INTO auth_provider (key, config) VALUES ('staff-microsoft', ${sql.json({ tenantId: "7c9e6679-7425-40de-944b-e07fc1f90ae7", clientId: "0f8fad5b-d9cb-469f-a165-70867728950e" })})`;
    await sql`INSERT INTO provider_certificate (id, provider_key, status, certificate_pem, thumbprint_s256, thumbprint_sha1, not_after, private_key_ciphertext, private_key_key_id, activated_at)
      VALUES (${id}, 'staff-microsoft', 'active', ${g.certificatePem}, ${g.thumbprintS256}, ${g.thumbprintSha1}, ${g.notAfter}, ${key.ciphertext}, ${key.keyId}, now())`;
    const graph = sql.json({ method: "graph", mailbox: "webmaster@example.org" });
    await sql`INSERT INTO setting (key, value) VALUES ('mail', ${graph}) ON CONFLICT (key) DO UPDATE SET value = ${graph}`;
    for (const [state, says] of [["working", "Staff can sign in with Microsoft"], ["expiring", "the portal's email stops with it"]] as const) {
      if (state === "expiring") await sql`UPDATE provider_certificate SET not_after = now() + interval '20 days' WHERE id = ${id}`;
      for (const scheme of SCHEMES) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/staff/settings/health");
        await expect(line).toContainText(says);
        await settle(page);
        await line.scrollIntoViewIfNeeded();
        await page.screenshot(shot(`health-staff-signin-${state}-${scheme}`, info.project.name));
        await line.screenshot({ path: `test-results/screenshots/health-staff-signin-line-${state}-${scheme}-${info.project.name}.png` });
      }
    }
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/staff");
      await expect(page.getByText("the portal's email stops with it")).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`staff-home-certificate-${scheme}`, info.project.name));
    }
    // Issue #454: the certificate's warning beside the staff passkeys a new address stopped, on the one line.
    await removeStaffSignin(sql);
    await portalSigninOn(sql);
    await holderOfAPasskey(sql, "https://old.example.org");
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/staff/settings/health");
      await expect(line).toContainText("the portal's email stops with it");
      await expect(line).toContainText("1 person has 1 staff passkey made at another web address, so it doesn't work now.");
      await settle(page);
      await line.scrollIntoViewIfNeeded();
      await page.screenshot(shot(`health-staff-signin-both-${scheme}`, info.project.name));
      await line.screenshot({ path: `test-results/screenshots/health-staff-signin-line-both-${scheme}-${info.project.name}.png` });
    }
  } finally {
    await clear();
    await removeStaffSignin(sql);
    if (mail) await sql`UPDATE setting SET value = ${sql.json(mail.value)} WHERE key = 'mail'`;
    else await sql`DELETE FROM setting WHERE key = 'mail'`;
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/staff/settings/emails/certificate_expiring");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Microsoft certificate expiring");
  await settle(page);
  await page.screenshot(shot("email-certificate-expiring", info.project.name));
});

// Issue #454: staff passkeys and the portal's address. Health's line while everyone's passkey works, and the address box
// saying whom a change would lock out; then, with the passkey made at another address, the line's count and the row on
// Settings, Staff. The passkey's holder is put in here and taken away after.
test("staff passkeys and a new address, on Health and Settings, Staff, for the owner to look at", async ({ page, baseURL }, info) => {
  const line = page.locator('li[data-health="staff_signin"]'), row = page.locator("li.staff-person", { hasText: "Hollis Holder" });
  const look = async (name: string, scheme: string) => { await settle(page); await page.screenshot(shot(`${name}-${scheme}`, info.project.name)); };
  try {
    for (const [state, origin] of [["working", new URL(baseURL!).origin], ["stopped", "https://old.example.org"]] as const) {
      await removeStaffSignin(sql);
      await portalSigninOn(sql);
      await holderOfAPasskey(sql, origin);
      for (const scheme of SCHEMES) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/staff/settings/health");
        await expect(line).toContainText("Staff can sign in with a passkey, or a password and an authenticator app.");
        const box = page.getByText("If you change this address, 1 staff member will be locked out");
        if (state === "working") await expect(box).toBeVisible();
        else {
          await expect(box).toHaveCount(0);
          await expect(line).toContainText("They have no other way in. Settings, Staff shows who.");
          await expect(line.getByRole("link", { name: "Open staff settings" })).toBeVisible();
        }
        await look(`staff-passkeys-health-${state}`, scheme);
        await line.screenshot({ path: `test-results/screenshots/staff-passkeys-line-${state}-${scheme}-${info.project.name}.png` });
        await page.goto("/staff/settings/staff");
        await expect(row).toContainText(state === "working" ? "Signs in with a passkey." : "Can't sign in now Their passkey was made at another web address, so it doesn't work.");
        // The label is as wide as its words, not the row.
        if (state === "stopped") expect((await row.locator(".badge").boundingBox())!.width).toBeLessThan(200);
        await look(`staff-passkeys-people-${state}`, scheme);
      }
    }
  } finally {
    await removeStaffSignin(sql);
  }
});

// Web Push's Health line (the follow-ups to PR #142, docs/agents/push.md): the Notifications line on the Health page, with
// the keys made (the Display page makes them when the worker hasn't, as no worker runs beside these tests) and taken
// away after when this test made them. Light and dark, at each width. Nothing is pressed.
test("the Health page's Notifications line, for the owner to look at", async ({ page, context }, info) => {
  const hadKeys = (await sql`SELECT 1 FROM setting WHERE key = 'push.vapid'`).length > 0;
  const parent = await context.browser()!.newContext();
  try {
    await parent.addCookies([parentSessionCookie()]);
    const display = await parent.newPage();
    await display.goto("/display");
    await expect(display.getByRole("heading", { name: "Notifications" })).toBeVisible();
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/staff/settings/health");
      const line = page.locator('li[data-health="push"]');
      await expect(line).toContainText("Notifications");
      await expect(line).toContainText("In the last day:");
      await settle(page);
      await line.scrollIntoViewIfNeeded();
      await page.screenshot(shot(`health-push-${scheme}`, info.project.name));
      await line.screenshot({ path: `test-results/screenshots/health-push-line-${scheme}-${info.project.name}.png` });
    }
  } finally {
    await parent.close();
    if (!hadKeys) await sql`DELETE FROM setting WHERE key = 'push.vapid'`;
  }
});

// The Health page's line about the calls to QuickBooks (docs/agents/quickbooks-writes.md, "The count of calls"): with
// nothing counted, 5 full days counted and 30, at each width, on counts put in here and taken away after. Days are
// counted back from today, so the 30 cover last month too. Light at each width, and dark for the longest words.
test("the Health page's line about calls to QuickBooks, for the owner to look at", async ({ page }, info) => {
  const reads = (days: number) => sql`INSERT INTO qbo_call_count (day, environment, kind, reason, outcome, count)
    SELECT (now() AT TIME ZONE 'UTC')::date - back, 'production', kind, reason, '2xx', n FROM generate_series(0, ${days}::int) AS back,
      (VALUES ('query', 'money_run', 320), ('record', 'money_run', 260), ('query', 'parent', 45), ('query', 'store_orders', 30), ('query', 'roster', 2), ('write', 'write_queue', 4)) AS v(kind, reason, n)`;
  const line = page.locator('li[data-health="quickbooks_calls"]');
  const look = async (name: string, says: string) => {
    await page.goto("/staff/settings/health");
    await expect(line).toContainText(says);
    await settle(page);
    await page.screenshot(shot(`health-calls-${name}`, info.project.name));
    await line.screenshot({ path: `test-results/screenshots/health-calls-line-${name}-${info.project.name}.png` });
  };
  await sql`DELETE FROM qbo_call_count`;
  try {
    await look("none", "No calls to QuickBooks have been counted yet.");
    await reads(6);
    await look("5-days", "in the 5 full days counted so far");
    await sql`DELETE FROM qbo_call_count`;
    await reads(31);
    await look("30-days", "in the last 30 full days");
    await page.emulateMedia({ colorScheme: "dark" });
    await look("30-days-dark", "in the last 30 full days");
  } finally {
    await sql`DELETE FROM qbo_call_count`;
  }
});

test("the Family page naming a parent's other families, for the owner to look at", async ({ page, context }, info) => {
  // Issue #216: Zelda is in two families, and Your families names her other one beside Switch family. Both widths, light
  // and dark. Nothing is pressed.
  await context.addCookies([parentSessionCookie()]);
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/family");
    await expect(page.getByRole("region", { name: "Your families" })).toContainText("also a guardian in Second Family");
    await settle(page);
    await page.screenshot(shot(`family-your-families-${scheme}`, info.project.name));
  }
});

/**
 * Forms and volunteering "coming soon" (issue 214): Settings › Forms, volunteering and lending with forms in use and volunteering
 * coming soon, the parent's Volunteer page and Display page while it is, the staff Volunteering page's line, and the
 * parent's Forms page with forms coming soon too, at both widths. Both are put back in use after; nothing is pressed.
 */
test("forms and volunteering coming soon, for the owner to look at", async ({ page, context }, info) => {
  const put = (value: { forms: boolean; volunteering: boolean; lending: boolean }) =>
    sql`INSERT INTO setting (key, value) VALUES ('parts.in_use', ${sql.json(value)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  await put({ forms: true, volunteering: false, lending: true });
  try {
    await page.goto("/staff/settings/parts");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Forms, volunteering and lending");
    await settle(page);
    await page.screenshot(shot("parts-settings", info.project.name));
    await page.goto("/staff/volunteer");
    await expect(page.getByText("Families see volunteering as coming soon.")).toBeVisible();
    await page.screenshot(shot("parts-staff-volunteer", info.project.name));
    await context.addCookies([parentSessionCookie()]);
    await page.goto("/volunteer");
    await expect(page.getByText("Volunteer sign-ups are coming soon")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("parts-parent-volunteer", info.project.name));
    await page.goto("/display");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Display");
    await settle(page);
    await page.screenshot(shot("parts-parent-display", info.project.name));
    await put({ forms: false, volunteering: false, lending: true });
    await page.goto("/forms");
    await expect(page.getByText("Forms are coming soon")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("parts-parent-forms", info.project.name));
  } finally {
    await put({ forms: true, volunteering: true, lending: true });
  }
});

test("the staff sign-in page after a sign-in that didn't finish, for the owner to look at", async ({ page, context }, info) => {
  // Issue #200, at both widths, light and dark: signed out (this file's staff cookie taken off again), its one message
  // above the sign-in buttons. The browser seed sets up no staff sign-in, so the page says so under it.
  await context.clearCookies();
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/api/auth/staff/callback/google?state=e2e-no-such-state&code=x");
    await expect(page.locator("main").getByRole("alert")).toContainText("That sign-in didn't finish. Please try again.");
    await settle(page);
    await page.screenshot(shot(`staff-sign-in-unfinished-${scheme}`, info.project.name));
  }
});

test("staff portal sign-in, for the owner to look at", async ({ page, browser, baseURL }, info) => {
  // Issues #312 and #405, at both widths, light and dark, with portal sign-in on: the sign-in page's ways and its code step; a set-up
  // link's page, live, done and refused, and each step of its password way; Settings, Staff's people and Add someone; Staff sign-in's card.
  test.setTimeout(120_000);
  await removeStaffSignin(sql);
  await portalSigninOn(sql);
  try {
    await holderOfAPasskey(sql, new URL(baseURL!).origin);
    const token = await newcomerWithLink(sql);
    const visitor = await browser.newContext({ baseURL, viewport: info.project.use.viewport });
    const out = await visitor.newPage();
    for (const scheme of SCHEMES) {
      await out.emulateMedia({ colorScheme: scheme });
      await page.emulateMedia({ colorScheme: scheme });
      const look = async (on: typeof page, name: string) => { await settle(on); await on.screenshot(shot(`staff-portal-${name}-${scheme}`, info.project.name)); };
      await out.goto("/staff/sign-in");
      await expect(out.getByRole("button", { name: "Sign in with a passkey" })).toBeVisible();
      await look(out, "sign-in");
      await out.goto(`/staff/sign-in/set-up/${token}`);
      await expect(out.getByRole("button", { name: "Add a passkey" })).toBeVisible();
      await look(out, "set-up");
      await out.goto(`/staff/sign-in/set-up/${NO_SUCH_LINK}`);
      await expect(out.locator("main")).toContainText("This link doesn't work any more.");
      await look(out, "set-up-refused");
      await page.goto("/staff/settings/staff");
      await expect(page.getByRole("button", { name: /^Email a new link/ })).toBeVisible();
      await look(page, "people");
      await page.goto("/staff/settings/sign-in");
      await expect(page.locator("#staff-portal")).toContainText("On. 1 person signs in this way.");
      await look(page, "settings");
      // The seed has no Microsoft or Google set up, so the card says to set one up first and has no button to turn it off.
      await expect(page.locator("#staff-portal")).toContainText("Set up Microsoft or Google before turning this off.");
      await page.goto("/staff/settings/integrations");
      await expect(page.locator("main")).toContainText("Portal sign-in");
      await look(page, "integrations");
    }
    // The password way, each step in both schemes on the one page, since a reload starts it over.
    const both = async (name: string) => {
      for (const scheme of SCHEMES) { await out.emulateMedia({ colorScheme: scheme }); await settle(out); await out.screenshot(shot(`staff-portal-${name}-${scheme}`, info.project.name)); }
    };
    const press = (name: string) => out.getByRole("button", { name, exact: true }).click();
    const heading = (name: string) => expect(out.getByRole("heading", { level: 1 })).toHaveText(name);
    await out.goto(`/staff/sign-in/set-up/${token}`);
    await press("Use a password instead");
    await heading("Choose a password");
    await both("password-choose");
    await out.getByLabel("Password", { exact: true }).fill(NEWCOMER_PASSWORD);
    await out.getByLabel("Type it again").fill(NEWCOMER_PASSWORD);
    await press("Set up my authenticator app");
    await heading("Set up your authenticator app");
    await both("password-app");
    const key = (await out.locator(".app-key").textContent())!;
    await out.getByLabel("Code from your authenticator app").fill(staffAppCode(key));
    await press("Finish setting up");
    await heading("Your backup codes");
    await both("password-codes");
    await out.getByLabel("I've saved my backup codes somewhere safe").check();
    await press("Finish my set-up");
    await expect(out.locator("main")).toContainText("Your password and authenticator app are set up.");
    await both("password-done");
    await out.goto("/staff/sign-in");
    const signIn = async (password: string) => {
      await out.getByLabel("Email").fill(NEWCOMER);
      await out.getByLabel("Password", { exact: true }).fill(password);
      await press("Sign in");
    };
    await signIn("not the password at all");
    await expect(out.locator("main").getByRole("alert")).toBeVisible();
    await both("password-refused");
    await signIn(NEWCOMER_PASSWORD);
    await heading("One more step");
    await both("password-code-step");
    await removeStaffSignin(sql);
    await portalSigninOn(sql);
    const another = await newcomerWithLink(sql);
    await visitor.credentials.install();
    await out.goto(`/staff/sign-in/set-up/${another}`);
    await out.getByRole("button", { name: "Add a passkey" }).click();
    await expect(out.locator("main")).toContainText("Your passkey is added.");
    await settle(out);
    await out.screenshot(shot("staff-portal-set-up-done", info.project.name));
    await visitor.close();
  } finally { await removeStaffSignin(sql); }
});

test("the ways back in to staff portal sign-in, for the owner to look at", async ({ page, browser, baseURL }, info) => {
  // Issue #442, at both widths, light and dark: Reset my password and its answer; the reset link's page, live, refused and
  // done; an Admin's Reset sign-in, its confirm and its answer; the second-Admin line; another Admin's line on the staff
  // home; and Get an Admin back in, from setup's card to its first step. The sign-in page itself is in the test above.
  test.setTimeout(150_000);
  await removeStaffSignin(sql);
  await portalSigninOn(sql);
  const visitor = await browser.newContext({ baseURL, viewport: info.project.use.viewport });
  try {
    await seededAdminWithPasskey(sql, new URL(baseURL!).origin);
    const own = await visitor.newPage(), dialog = page.locator("dialog[open]");
    const look = async (on: typeof page, name: string) => {
      for (const scheme of SCHEMES) { await on.emulateMedia({ colorScheme: scheme }); await settle(on); await on.screenshot(shot(`staff-back-${name}-${scheme}`, info.project.name)); }
    };
    await newcomerSignsIn(own, await newcomerWithLink(sql));
    await visitor.clearCookies();
    await own.goto("/staff/sign-in/password");
    await look(own, "ask");
    await own.getByLabel("Email").fill("nobody-here@example.org");
    await own.getByRole("button", { name: "Email me a link" }).click();
    await expect(own.locator("main")).toContainText("If that address signs in here with a password");
    await look(own, "asked");
    await own.goto(`/staff/sign-in/reset/${NO_SUCH_LINK}`);
    await expect(own.locator("main")).toContainText("This link doesn't work any more.");
    await look(own, "link-refused");
    await own.goto(`/staff/sign-in/reset/${await resetLinkFor(sql)}`);
    await look(own, "new-password");
    await own.getByLabel("New password").fill("eight copper kettles uphill");
    await own.getByLabel("Type it again").fill("eight copper kettles uphill");
    await own.getByRole("button", { name: "Save my new password" }).click();
    await expect(own.locator("main")).toContainText("Your new password is saved");
    await look(own, "password-saved");

    await page.goto("/staff/settings/staff");
    await expect(page.locator("main")).toContainText("Add a second Admin");
    await look(page, "second-admin");
    await page.getByRole("button", { name: /^Reset sign-in/ }).click();
    await expect(dialog).toBeVisible();
    await look(page, "reset-confirm");
    await dialog.getByLabel("Why? (staff only)").fill("Lost the phone");
    await dialog.getByLabel("I called them back on a number the club already has").check();
    await dialog.getByRole("button", { name: "Reset sign-in" }).click();
    await expect(page.locator("main")).toContainText("sign-in is reset");
    await look(page, "reset-answer");

    // Someone who signs in with Google and reads students' health details: the confirm's longest.
    await holderOfAPasskey(sql, new URL(baseURL!).origin);
    await sql`INSERT INTO staff_auth_account (id, account_id, provider_id, user_id) VALUES ('e2e-holder-google', 'e2e-holder-google', 'google', 'e2e-holder')`;
    await sql`INSERT INTO health_reader (staff_user_id, added_by) SELECT id, id FROM staff_user WHERE email = ${HOLDER}`;
    await page.goto("/staff/settings/staff");
    await page.getByRole("button", { name: /^Reset sign-in.*Hollis Holder/ }).click();
    await expect(dialog).toContainText("They can still sign in with their Google account");
    await look(page, "reset-confirm-longest");
    await sql`DELETE FROM health_reader WHERE staff_user_id IN (SELECT id FROM staff_user WHERE email = ${HOLDER})`;
    await sql`DELETE FROM staff_auth_account WHERE id = 'e2e-holder-google'`;
    // The card a club sees after this update, with portal sign-in off, and what its button asks.
    await sql`DELETE FROM setting WHERE key = 'staff.portal_signin'`;
    await page.goto("/staff/settings/sign-in");
    await look(page, "card-off");
    await page.getByRole("button", { name: "Turn on portal sign-in" }).click();
    await expect(dialog).toBeVisible();
    await look(page, "turn-on-confirm");
    await portalSigninOn(sql);

    await holderIsAdmin(sql);
    await reopenSetup(own);
    await look(own, "setup-card");
    await own.getByRole("link", { name: "Get an Admin back in" }).click();
    await expect(own.getByLabel("The Admin's email")).toBeVisible();
    await look(own, "admin-email");
    await own.getByLabel("The Admin's email").fill(NEWCOMER);
    await own.getByRole("button", { name: "Set up a new sign-in" }).click();
    await expect(own.locator("main").getByRole("alert")).toBeVisible();
    await look(own, "admin-refused");
    await own.getByLabel("The Admin's email").fill(HOLDER);
    await own.getByRole("button", { name: "Set up a new sign-in" }).click();
    await expect(own.getByRole("heading", { level: 1 })).toHaveText("Set up a new sign-in");
    await look(own, "admin-set-up");
    await visitor.credentials.install();
    await own.getByRole("button", { name: "Add a passkey" }).click();
    await expect(own.locator("main")).toContainText("Your passkey is added.");
    await look(own, "admin-done");
    await page.goto("/staff");
    await expect(page.locator("main")).toContainText("Hollis Holder was given a new way in from the setup page");
    await look(page, "home-line");
  } finally {
    await visitor.close();
    await finishSetup(sql);
    await removeStaffSignin(sql);
  }
});

test("a new club's staff sign-in and first Admin in setup, for the owner to look at", async ({ browser, baseURL }, info) => {
  // Issue #452, at both widths, light and dark: step 2 new, with Microsoft saved, and reopened with portal sign-in off;
  // step 5 empty, refused and with Microsoft saved; then the set-up there: passkey, password, app, backup codes, the end.
  test.setTimeout(180_000);
  const sink = await startMailSink({ secure: true, port: e2eMailPort(), key: readFileSync(".e2e/sink-key.pem", "utf8"), cert: readFileSync(".e2e/sink-cert.pem", "utf8") });
  const visitor = await browser.newContext({ baseURL, viewport: info.project.use.viewport });
  const own = await visitor.newPage();
  const look = async (name: string) => {
    for (const scheme of SCHEMES) { await own.emulateMedia({ colorScheme: scheme }); await settle(own); await own.screenshot(shot(`setup-new-${name}-${scheme}`, info.project.name)); }
  };
  const press = (name: string) => own.getByRole("button", { name, exact: true }).click();
  const microsoft = async () => {
    const g = await generateCertificate("e2e active"), id = crypto.randomUUID();
    const sealed = createSecretBox({ current: process.env.SETTINGS_ENCRYPTION_KEY! }).seal(g.privateKeyPem, `certificate:${id}`);
    await sql`INSERT INTO provider_certificate (id, provider_key, status, certificate_pem, thumbprint_s256, thumbprint_sha1, not_after, private_key_ciphertext, private_key_key_id, activated_at)
      VALUES (${id}, 'staff-microsoft', 'active', ${g.certificatePem}, ${g.thumbprintS256}, ${g.thumbprintSha1}, ${g.notAfter}, ${sealed.ciphertext}, ${sealed.keyId}, now())`;
    await sql`INSERT INTO auth_provider (key, config) VALUES ('staff-microsoft', ${sql.json({ tenantId: "0f8fad5b-d9cb-469f-a165-70867728950e", clientId: "11111111-2222-3333-4444-555555555555" })})`;
  };
  const noMicrosoft = async () => { await sql`DELETE FROM auth_provider WHERE key = 'staff-microsoft'`; await sql`DELETE FROM provider_certificate WHERE provider_key = 'staff-microsoft'`; };
  const putBack = await newClub(sql);
  try {
    await unlockSetup(own);
    await nameTheClub(own);
    await look("staff");
    await own.getByRole("link", { name: "Set up Google" }).click();
    await expect(own.getByLabel("Client secret")).toBeVisible();
    await look("staff-google");
    await own.goto("/setup?step=staff");
    await own.getByRole("button", { name: "Next: outgoing mail" }).click();
    await mailAndBooks(own, e2eMailPort());
    await look("admin");
    await microsoft();
    await own.goto("/setup?step=staff");
    await expect(own.locator("main")).toContainText("Microsoft is set up.");
    await look("staff-microsoft-saved");
    await own.goto("/setup?step=admin");
    await expect(own.getByRole("button", { name: "Sign in with Microsoft" })).toBeVisible();
    await look("admin-microsoft-saved");
    await noMicrosoft();
    await own.goto("/setup?step=admin");
    await own.getByLabel("Name", { exact: true }).fill("  ");
    await own.getByLabel("Email", { exact: true }).fill(NEWCOMER);
    await press("Set up my sign-in");
    await expect(own.locator("main").getByRole("alert")).toBeVisible();
    await look("admin-refused");
    await own.getByLabel("Name", { exact: true }).fill("Noor Newcomer");
    await press("Set up my sign-in");
    await expect(own.getByRole("button", { name: "Add a passkey" })).toBeVisible();
    await look("passkey");
    await press("Use a password instead");
    await own.getByLabel("Password", { exact: true }).fill(NEWCOMER_PASSWORD);
    await own.getByLabel("Type it again").fill(NEWCOMER_PASSWORD);
    await look("password");
    await press("Set up my authenticator app");
    const key = (await own.locator(".app-key").textContent())!;
    await look("app");
    await own.getByLabel("Code from your authenticator app").fill(staffAppCode(key));
    await press("Finish setting up");
    await expect(own.locator(".backup-codes li")).toHaveCount(10);
    await look("codes");
    await own.getByRole("checkbox").check();
    await press("Finish my set-up");
    await expect(own.locator("main")).toContainText("Setup is finished");
    await look("done");
    await putBack();
    await reopenSetup(own);
    await own.goto("/setup?step=staff");
    await expect(own.locator("main")).toContainText("Set up at least one.");
    await look("staff-reopened-off");
  } finally {
    await noMicrosoft();
    await putBack();
    await finishSetup(sql);
    await visitor.close();
    await sink.close();
  }
});

test("how you sign in, on a staff member's own Your account, for the owner to look at", async ({ page, browser, baseURL }, info) => {
  // Issue #424, at both widths, light and dark: a Google account's one line; portal sign-in's card with a passkey, a
  // password, an app and codes; each Drawer and confirm; new codes; showing it's you; and signed out everywhere.
  test.setTimeout(150_000);
  await removeStaffSignin(sql);
  await portalSigninOn(sql);
  const visitor = await browser.newContext({ baseURL, viewport: info.project.use.viewport });
  try {
    await seededStaffWithGoogle(sql);
    const look = async (on: typeof page, name: string) => {
      for (const scheme of SCHEMES) { await on.emulateMedia({ colorScheme: scheme }); await settle(on); await on.screenshot(shot(`staff-account-${name}-${scheme}`, info.project.name)); }
    };
    await page.goto("/staff/account");
    await expect(page.locator("main")).toContainText("You sign in with Google.");
    await look(page, "google");
    await visitor.credentials.install();
    const own = await visitor.newPage(), dialog = own.locator("dialog[open]");
    own.setDefaultTimeout(20_000);
    const press = (name: string) => own.getByRole("button", { name, exact: true }).click();
    await newcomerSignsIn(own, await newcomerWithLink(sql));
    await own.goto("/staff/account?signin=add-passkey");
    await dialog.getByLabel("Name (optional)").fill("Noor's phone");
    await look(own, "add-passkey");
    await dialog.getByRole("button", { name: "Add this passkey" }).click();
    await expect(own.locator("main")).toContainText("Your passkey is added.");
    await look(own, "show-its-you");
    await press("Use my passkey");
    await expect(own.locator("main")).toContainText("Thank you, that's you.");
    await own.reload();
    await look(own, "card");
    await own.goto("/staff/account?signin=password");
    await look(own, "password");
    await own.goto("/staff/account?signin=app");
    await dialog.getByRole("button", { name: "Show the QR code" }).click();
    await expect(dialog.locator(".app-qr")).toBeVisible();
    await look(own, "new-app");
    await own.goto("/staff/account");
    await press("Remove this passkey : Noor's phone");
    await look(own, "remove");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await press("Make new backup codes");
    await dialog.getByRole("button", { name: "Make new backup codes" }).click();
    await expect(own.locator(".backup-codes")).toBeVisible();
    await look(own, "codes");
    await own.goto("/staff/account");
    await press("Sign out everywhere");
    await dialog.getByRole("button", { name: "Sign out everywhere" }).click();
    await expect(own.locator("main")).toContainText("You're signed out everywhere, this device too.");
    await look(own, "signed-out");
  } finally { await visitor.close(); await seededStaffWithoutGoogle(sql); await removeStaffSignin(sql); }
});

/**
 * The club's own logo (issue #195): Change club settings with no logo, a logo chosen and saved (uploaded through the page,
 * redrawn by the browser), on White and then on the club's color; the Club page's Logo row; the parent's Home and the
 * staff Home with the logo in the club bar; and the logo removed again through its confirm. At both widths, light and dark
 * where the bar shows it. The club's logo is taken away after, whatever happens.
 */
test("the club's logo, saved and removed, for the owner to look at", async ({ page, context }, info) => {
  const { logoPng } = await import("../helpers/pictures");
  const p = info.project.name;
  const bar = page.locator("header.bar .monogram-logo img");
  try {
    await page.goto("/staff/settings/club/edit");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("logo-edit-none", p));
    await page.getByLabel("Club logo").setInputFiles({ name: "club-logo.png", mimeType: "image/png", buffer: Buffer.from(logoPng(300, 100)) });
    await page.getByRole("radio", { name: "White" }).check();
    await settle(page);
    await page.screenshot(shot("logo-edit-chosen", p));
    await page.getByRole("button", { name: "Save the logo" }).click();
    await expect(page.getByText("Saved. Every page now shows your logo.")).toBeVisible();
    await expect(bar).toBeVisible();
    await settle(page);
    await page.screenshot(shot("logo-edit-saved-white", p));
    await page.getByRole("radio", { name: "The club's color" }).check();
    await page.getByRole("button", { name: "Save the logo" }).click();
    await expect(page.locator("header.bar .monogram-logo[data-behind='color']")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("logo-edit-saved-color", p));
    await page.goto("/staff/settings/club");
    await expect(page.getByRole("img", { name: "Club logo" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("logo-club-page", p));
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/staff");
      await expect(bar).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`logo-staff-home-${scheme}`, p));
    }
    await page.goto("/staff/settings/club/edit");
    await page.getByRole("button", { name: "Remove the logo" }).click();
    await page.getByRole("dialog", { name: "Remove the logo?" }).getByRole("button", { name: "Remove the logo" }).click();
    await expect(page.getByText("Removed. Every page shows your short name again.")).toBeVisible();
    await expect(bar).toHaveCount(0);
    await settle(page);
    await page.screenshot(shot("logo-edit-removed", p));
    // The parent's Home with a logo, put back by hand for the picture.
    await sql`INSERT INTO club_logo (type, bytes, version, width, height, behind) VALUES ('png', ${Buffer.from(logoPng(300, 100))}, 'e2e0000000000195', 300, 100, 'white')`;
    await context.addCookies([parentSessionCookie()]);
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/");
      await expect(bar).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`logo-parent-home-${scheme}`, p));
    }
  } finally {
    await sql`DELETE FROM club_logo`;
  }
});

/**
 * The smaller screen fixes of issue #195: a season's requirements as a table, the signed forms matrix naming each form's
 * step, and a shift's page titled with its event. At both widths, light and dark. Nothing is pressed.
 */
test("a season's requirements, the signed forms matrix and a shift's page, for the owner to look at", async ({ page, context }, info) => {
  const { E2E_VOLUNTEER } = await import("./volunteer-seed");
  const p = info.project.name;
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/staff/seasons");
    await page.getByRole("link", { name: "Fall 2026" }).click();
    await expect(page.getByRole("region", { name: "2. Uniforms" }).getByRole("columnheader").first()).toHaveText("Requirement");
    await settle(page);
    await page.screenshot(shot(`season-requirements-${scheme}`, p));
    await page.goto("/staff/forms");
    await expect(page.locator(".matrix thead .t-note").first()).toBeAttached(); // on a phone the rows are stacked and the header hidden
    await settle(page);
    await page.screenshot(shot(`forms-matrix-${scheme}`, p));
  }
  await context.addCookies([parentSessionCookie()]);
  await page.goto(`/volunteer/shifts/${E2E_VOLUNTEER.griddle}`);
  await expect(page).not.toHaveTitle(/^Sign up for a shift/);
  await settle(page);
  await page.screenshot(shot("shift-page", p));
});

/**
 * Delete this season (issue #335): the button on a season with nothing recorded, its dialog, the words in its place on
 * the current season, and Seasons after a delete. At 390, 1440 and 2560, light and dark. The delete is never pressed.
 */
test("Delete this season, for the owner to look at", async ({ page }, info) => {
  const name = `Spring 2027 ${info.project.name}`;
  const [made] = await sql`INSERT INTO season (name) VALUES (${name}) RETURNING id`;
  try {
    const [fall] = await sql`SELECT id FROM season WHERE name = 'Fall 2026'`;
    const wide = info.project.name === "desktop";
    for (const width of wide ? [1440, 2560] : [390]) {
      await page.setViewportSize({ width, height: wide ? 900 : 844 });
      const at = width === 2560 ? "-2560" : "";
      for (const scheme of SCHEMES) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(`/staff/seasons/${made!.id as string}`);
        await settle(page);
        await page.screenshot(shot(`season-delete-${scheme}${at}`, info.project.name));
        await page.goto(`/staff/seasons/${made!.id as string}?change=season`);
        await page.getByRole("dialog").getByRole("button", { name: "Delete this season" }).click();
        await expect(page.getByRole("dialog", { name: `Delete ${name}?` })).toBeVisible();
        await settle(page);
        await page.screenshot({ ...shot(`season-delete-asking-${scheme}${at}`, info.project.name), fullPage: false });
        await page.goto(`/staff/seasons/${fall!.id as string}?change=season`);
        await settle(page);
        await page.screenshot(shot(`season-delete-refused-${scheme}${at}`, info.project.name));
        await page.goto("/staff/seasons?deleted=1");
        await settle(page);
        await page.screenshot(shot(`season-deleted-${scheme}${at}`, info.project.name));
      }
    }
  } finally {
    await sql`DELETE FROM season WHERE id = ${made!.id as string}`;
  }
});

/**
 * The form part of a requirement's page (issue #273), with no template attached and with one, for someone who may change
 * it: the line about health details by the button. At 390, 1440 and 2560, light and dark. The seed has no Documenso, so
 * one that answers nothing is stored for the pictures and taken away after. Nothing is pressed.
 */
test("where a form's template is attached and changed, for the owner to look at", async ({ page }, info) => {
  const token = createSecretBox({ current: process.env.SETTINGS_ENCRYPTION_KEY! }).seal("e2e-token", "forms:api-token");
  const rows = await sql`SELECT r.id, r.title, s.season_id FROM requirement r JOIN season_step s ON s.id = r.step_id
                         WHERE r.kind = 'form' AND r.title IN ('Medical release', 'Travel consent')`;
  expect(rows).toHaveLength(2);
  const widths = info.project.name === "phone" ? [390] : [1440, 2560];
  await sql`INSERT INTO setting (key, value) VALUES ('forms', ${sql.json({ origin: "http://127.0.0.1:9", tokenCiphertext: token.ciphertext, tokenKeyId: token.keyId })})`;
  try {
    for (const r of rows) for (const scheme of SCHEMES) for (const width of widths) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`/staff/seasons/${r.season_id}/requirements/${r.id}`);
      // Said once to whoever reads it: each way of signing says it, and the way not chosen is hidden.
      await expect(page.getByText("Don't ask for allergies, medicines or other health details: signed forms are kept for good.").filter({ visible: true })).toHaveCount(1);
      await settle(page);
      const name = r.title === "Medical release" ? "form-template-attach" : "form-template-change";
      await page.screenshot({ path: `test-results/screenshots/${name}-${scheme}-${width}.png`, fullPage: true });
    }
  } finally {
    await sql`DELETE FROM setting WHERE key IN ('forms', 'forms.status')`;
  }
});

/**
 * Checking in with another guardian's place on the shift (issue #267): Zelda, a student and another guardian of the
 * family, none checked in, on a shift of its own that is taken away after; then the shift's printed sheet. At both
 * widths, light and dark. Nothing is pressed.
 */
test("checking in beside another guardian, and the check-in sheet, for the owner to look at", async ({ page, context }, info) => {
  const { E2E_VOLUNTEER } = await import("./volunteer-seed");
  const code = "e2eTwoGuardiansCheckInCode000000001";
  const [shift] = await sql`INSERT INTO volunteer_shift (event_id, starts_at, ends_at, places, role, checkin_code)
    SELECT event_id, starts_at, ends_at, 6, 'Popcorn', ${code} FROM volunteer_shift WHERE id = ${E2E_VOLUNTEER.openShift} RETURNING id`;
  try {
    const [zelda] = await sql`SELECT family_id, filler_parent_id AS id, filler_name AS name FROM volunteer_signup WHERE shift_id = ${E2E_VOLUNTEER.openShift} AND filler_kind = 'guardian' AND cancelled_at IS NULL`;
    const [student] = await sql`SELECT id, name FROM student WHERE family_id = ${zelda!.family_id} AND active ORDER BY name LIMIT 1`;
    await sql`INSERT INTO volunteer_signup (shift_id, family_id, signed_up_by, filler_kind, filler_parent_id, student_id, filler_name, created_at) VALUES
      (${shift!.id}, ${zelda!.family_id}, ${zelda!.id}, 'guardian', ${zelda!.id}, NULL, ${zelda!.name}, now() - interval '3 minutes'),
      (${shift!.id}, ${zelda!.family_id}, ${zelda!.id}, 'student', NULL, ${student!.id}, ${student!.name}, now() - interval '2 minutes'),
      (${shift!.id}, ${zelda!.family_id}, gen_random_uuid(), 'guardian', gen_random_uuid(), NULL, 'Quincy Quetzalcoatl', now() - interval '1 minute')`;
    const both = async (name: string) => {
      for (const scheme of SCHEMES) {
        await page.emulateMedia({ colorScheme: scheme });
        await settle(page);
        await page.screenshot(shot(`${name}-${scheme}`, info.project.name));
      }
    };
    await page.goto(`/staff/volunteer/check-in/${shift!.id}`);
    await expect(page.getByText("Each guardian scans for themselves and for their students")).toBeVisible();
    await both("check-in-sheet");
    await context.addCookies([parentSessionCookie()]);
    await page.goto(`/volunteer/check-in/${code}`);
    await expect(page.getByText("Quincy Quetzalcoatl checks in from their own sign-in.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Check in me and my student", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /Quincy/ })).toHaveCount(0);
    await both("check-in-two-guardians");
  } finally {
    await sql`DELETE FROM volunteer_signup WHERE shift_id = ${shift!.id}`;
    await sql`DELETE FROM volunteer_shift WHERE id = ${shift!.id}`;
  }
});

/**
 * The waitlist (issue #258): a full shift on the Volunteer page and its own page before and after a press, a wait in Your
 * sign-ups, the staff event page with two waiting, and a buy-out's page while still in line. At both widths, light and
 * dark. The shift is this test's own and is taken away after.
 */
test("the volunteer waitlist, for the owner to look at", async ({ page, context }, info) => {
  const { fullShift } = await import("./waitlist-seed");
  const { E2E_BUYOUT } = await import("./buyout-seed");
  const shift = await fullShift(sql, { requirementId: E2E_BUYOUT.invoiced });
  const both = async (name: string) => {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot(shot(`${name}-${scheme}`, info.project.name));
    }
  };
  try {
    await shift.waitFromOther();
    await context.addCookies([parentSessionCookie()]);
    await page.goto(`/volunteer/shifts/${shift.id}`);
    await expect(page.getByRole("heading", { name: "Join the waitlist" })).toBeVisible();
    await both("waitlist-join");
    await page.getByRole("button", { name: "Put me on the waitlist" }).click();
    await expect(page.getByText("You're on the waitlist, 2nd in line.")).toBeVisible();
    await both("waitlist-joined");
    await page.goto("/volunteer");
    await expect(page.getByText("You're 2nd in line.")).toBeVisible();
    await both("waitlist-volunteer");
    await page.goto(`/volunteer/pay-instead/${E2E_BUYOUT.invoiced}/family`);
    await expect(page.getByText("You're still on the waitlist for Pancake breakfast.")).toBeVisible();
    await both("waitlist-pay-instead");
    await page.goto(`/staff/volunteer/${shift.eventId}`);
    await expect(page.getByText("Waiting for a place, first in line first")).toBeVisible();
    await both("waitlist-staff");
  } finally {
    await shift.remove();
  }
});

/**
 * A change of a parent's sign-in email by staff (issue #192), on a person of its own: the card for someone who has never
 * set up their sign-in, for someone who has, and while a link waits; the link's page asking, refused and done. The press
 * that confirms is made once, on that person, who is removed after.
 */
test("a staff change of a sign-in email, for the owner to look at", async ({ page, browser }, info) => {
  const both = async (p: import("@playwright/test").Page, name: string) => {
    for (const scheme of SCHEMES) {
      await p.emulateMedia({ colorScheme: scheme });
      await settle(p);
      await p.screenshot(shot(`${name}-${scheme}`, info.project.name));
    }
  };
  const card = page.getByRole("region", { name: "Sign-in email" });
  const visitor = await browser.newContext({ viewport: page.viewportSize()! }); // no session at all
  try {
    const fresh = await makeMover(sql, { setUp: false });
    await page.goto(`/staff/parents/${fresh}`);
    await expect(card).toContainText("so a new email counts at once");
    await both(page, "signin-email-at-once");
    const id = await makeMover(sql, { setUp: true });
    await page.goto(`/staff/parents/${id}`);
    await expect(card.getByRole("button", { name: "Email the confirmation link" })).toBeVisible();
    await both(page, "signin-email-by-link");
    const token = await mintMoverLink(sql, id);
    await page.goto(`/staff/parents/${id}`);
    await expect(card).toContainText(`Waiting for ${MOVER.newEmail} to confirm`);
    await both(page, "signin-email-waiting");
    const link = await visitor.newPage();
    await link.goto(`/sign-in/email/${token}`);
    await expect(link.getByRole("button", { name: "Yes, use this address" })).toBeVisible();
    await both(link, "email-link-question");
    await link.getByRole("button", { name: "Yes, use this address" }).click();
    await expect(link.getByText("Done. From now on, sign in with your new email.")).toBeVisible();
    await both(link, "email-link-done");
    await link.goto(`/sign-in/email/${token}`);
    await expect(link.getByText("This link has expired or has already been used.")).toBeVisible();
    await both(link, "email-link-refused");
  } finally {
    await visitor.close();
    await removeMover(sql);
  }
});

// Issue #315: what a change of the portal's address does to passkeys, wherever the address is shown. The mismatch is the
// same server reached by number instead of by name. Setup is reopened for the pictures and put back.
test("the portal's address and its passkeys, on setup and Health, for the owner to look at", async ({ page }, info) => {
  const both = async (name: string) => {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot(shot(`${name}-${scheme}`, info.project.name));
    }
  };
  const words = page.getByText("Choose it for good: passkeys work only at this address");
  await page.goto("/staff/settings/health");
  await expect(words).toBeVisible();
  await both("address-health");

  const [held] = await sql`SELECT value FROM setting WHERE key = 'setup.state'`;
  try {
    const out = execFileSync("node", ["scripts/setup-code.mjs", "--reopen"], { encoding: "utf8", env: process.env });
    const code = /Setup code: (\S+)/.exec(out)![1]!;
    await page.goto(`http://127.0.0.1:${e2ePort()}/setup`);
    await expect(page.getByText("Any passkeys already made stop working when you do.")).toBeVisible();
    await both("address-setup-mismatch");
    await page.goto("/setup");
    await expect(words).toBeVisible();
    await both("address-setup-locked");
    await page.getByLabel("Setup code").fill(code);
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(page.getByRole("heading", { level: 2, name: /^Step \d: / })).toBeVisible();
    await expect(words).toBeVisible();
    await both("address-setup-step");
  } finally {
    await sql`UPDATE setting SET value = ${sql.json(held!.value as Record<string, unknown>)} WHERE key = 'setup.state'`;
    await sql`DELETE FROM setting WHERE key = 'setup.code'`;
  }
});

/**
 * A parent's request for another guardian (issue #275): the Family card with one waiting, one added and one declined,
 * and its Drawer; the staff home's line, the Requests list, the seeded request, its Decline asking first, one whose
 * address the portal knows, and an answered one with its note. The requests put in here are taken away after.
 */
test("a request for another guardian, for the owner to look at", async ({ browser }, info) => {
  test.setTimeout(180_000);
  const widths = info.project.name === "phone" ? [390] : [1440, 2560];
  const [zelda] = await sql`SELECT p.id, l.family_id FROM parent p, accounting_link l WHERE p.email = 'zelda@example.com' AND l.customer_id = 'E2E-FAMILY' AND l.family_id IS NOT NULL`;
  const [staff] = await sql`SELECT id FROM staff_user ORDER BY created_at LIMIT 1`;
  const put = async (name: string, email: string, state: string, note: string | null = null) => (await sql`INSERT INTO guardian_request (family_id, asked_by, name, email, state, note, answered_by, answered_at)
    VALUES (${zelda!.family_id}, ${zelda!.id}, ${name}, ${email}, ${state}, ${note}, ${state === "waiting" ? null : staff!.id}, ${state === "waiting" ? null : new Date()}) RETURNING id`)[0]!.id as string;
  try {
    const declined = await put("Jordan Alvarez", "jordan@e2e-asked.example", "declined", "Not on the school's contact card.");
    await put("Casey Alvarez", "casey@e2e-asked.example", "added");
    const known = await put("Ana Rivera", "ana@example.com", "waiting");
    for (const width of widths) {
      for (const scheme of SCHEMES) {
        const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 }, colorScheme: scheme, ...(width === 390 ? { isMobile: true, hasTouch: true } : {}) });
        await context.addCookies([parentSessionCookie(), staffSessionCookie()]);
        const page = await context.newPage();
        const take = async (name: string, fullPage = true) => { await settle(page); await page.screenshot({ path: `test-results/screenshots/request-${name}-${scheme}-${width}.png`, fullPage }); };
        await page.goto("/family");
        await expect(page.getByRole("region", { name: "Add another guardian" })).toContainText("The club added Casey Alvarez.");
        await take("family");
        await page.goto("/family?ask=guardian");
        await expect(page.getByRole("dialog", { name: "Ask the club to add someone" })).toBeVisible();
        await take("ask", false);
        for (const [name, path] of [["staff-home", ""], ["list", "/roster/requests"], ["new", `/roster/requests/${E2E_REQUEST.id}`], ["known", `/roster/requests/${known}`], ["answered", `/roster/requests/${declined}`]] as const) {
          await page.goto(`/staff${path}`);
          await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
          await take(name);
        }
        await page.goto(`/staff/roster/requests/${E2E_REQUEST.id}`);
        await page.getByRole("button", { name: "Decline this request" }).click();
        await expect(page.getByRole("dialog", { name: "Decline this request" })).toBeVisible();
        await take("decline", false);
        await context.close();
      }
    }
  } finally {
    await clearRequests(sql);
  }
});

/**
 * A new family registers itself (issue #284): Settings, New families as it needs something, ready and on, and its QR
 * code; the club's link open and stopped, the answer, and the family's page empty, filled in and used; Requests with the
 * link, the seeded registration, one whose addresses and names the portal knows, one from a guardian welcomed before,
 * one part made, and its Decline; and the page of the email they are sent (issue #473).
 */
test("a new family's registration, for the owner to look at", async ({ browser }, info) => {
  test.setTimeout(240_000);
  const widths = info.project.name === "phone" ? [390] : [1440, 2560];
  const [rivera] = await sql`SELECT family_id FROM accounting_link WHERE customer_id = 'E2E-10' AND family_id IS NOT NULL`;
  const put = async (name: string, familyName: string, email: string, made: string | null) => {
    const [r] = await sql`INSERT INTO registration (name, family_name, email, family_id) VALUES (${name}, ${familyName}, ${email}, ${made}) RETURNING id`;
    await sql`INSERT INTO registration_student (registration_id, position, name) VALUES (${r!.id}, 1, 'Sam Rivera')`;
    return r!.id as string;
  };
  try {
    for (const width of widths) {
      for (const scheme of SCHEMES) {
        await clearRegistrations(sql);
        const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 }, colorScheme: scheme, ...(width === 390 ? { isMobile: true, hasTouch: true } : {}) });
        await context.addCookies([staffSessionCookie()]);
        const page = await context.newPage();
        const take = async (name: string, fullPage = true) => { await settle(page); await page.screenshot({ path: `test-results/screenshots/register-${name}-${scheme}-${width}.png`, fullPage }); };
        const see = async (name: string, path: string) => { await page.goto(path); await expect(page.getByRole("heading", { level: 1 })).toBeVisible(); await take(name); };
        await see("settings-missing", "/staff/settings/new-families");
        await welcomes(sql, true);
        await see("settings-off", "/staff/settings/new-families");
        const club = await registrationOn(sql);
        await see("settings-on", "/staff/settings/new-families");
        await see("code", "/staff/settings/new-families/code");
        await see("link", `/sign-in/register/${club}`);
        await see("link-off", `/sign-in/register/${NO_SUCH_LINK}`);
        const mailed = await mintAskLink(sql);
        await see("family", `/sign-in/register/continue/${mailed}`);
        await page.getByLabel("Your name").fill("Jordan Alvarez");
        await page.getByLabel("Family name").fill("Alvarez Family");
        await page.getByLabel("Student 1").fill("Maya Alvarez");
        await page.getByRole("button", { name: "Add another student" }).click();
        await page.getByLabel("Student 2").fill("Leo Alvarez");
        await page.getByLabel("Their name").fill("Casey Alvarez");
        await page.getByRole("button", { name: "Send to the club" }).click();
        await expect(page.getByText("Enter the other guardian's email address.")).toBeVisible();
        await take("family-refused");
        await page.getByLabel("Their email").fill("casey@e2e-registered.example");
        await page.getByRole("button", { name: "Send to the club" }).click();
        await expect(page.getByRole("heading", { level: 1, name: "Sent" })).toBeVisible();
        await take("family-sent");
        await see("family-used", `/sign-in/register/continue/${mailed}`);
        const known = await put("Ana Rivera", "Rivera Family", "ana@example.com", null);
        await sql`INSERT INTO parent (name, email, welcomed_at) VALUES ('Robin Alvarez', 'robin@e2e-registered.example', now() - interval '1 year') ON CONFLICT DO NOTHING`;
        const returning = await put("Robin Alvarez", "Alvarez Family", "robin@e2e-registered.example", null);
        const part = await put("Jordan Rivera", "Rivera Family", "jordan@e2e-registered.example", rivera!.family_id as string);
        await see("staff-home", "/staff");
        await see("requests", "/staff/roster/requests");
        await see("staff-new", `/staff/roster/requests/new-family/${E2E_REGISTRATION.id}`);
        await see("staff-known", `/staff/roster/requests/new-family/${known}`);
        await see("staff-returning", `/staff/roster/requests/new-family/${returning}`);
        await page.goto("/staff/settings/emails/registration_added");
        await expect(page.locator(".rte .rte-fixed").first()).toBeVisible();
        await take("email-added");
        await see("staff-part", `/staff/roster/requests/new-family/${part}`);
        await page.goto(`/staff/roster/requests/new-family/${E2E_REGISTRATION.id}`);
        await page.getByRole("button", { name: "Decline this request" }).click();
        await expect(page.getByRole("dialog", { name: "Decline this request" })).toBeVisible();
        await take("staff-decline", false);
        await context.close();
      }
    }
  } finally {
    await sql`DELETE FROM parent WHERE email = 'robin@e2e-registered.example'`;
    await clearRegistrations(sql);
  }
});

test("questions for families, for the owner to look at", async ({ page, context }, info) => {
  const p = info.project.name;
  const both = async (name: string) => {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot(shot(`${name}-${scheme}`, p));
    }
  };
  const q = await seedQuestions(sql);
  try {
    await context.addCookies([parentSessionCookie()]);
    await page.goto("/");
    await expect(page.getByRole("link", { name: new RegExp(`^Answer ?: ${QUESTIONS.size}`) }).first()).toBeVisible();
    await both("questions-home");
    await page.goto("/season/questions");
    const card = page.getByRole("region", { name: /^Yaretzi/ });
    await card.getByLabel(QUESTIONS.size).selectOption({ label: "Adult M" });
    await card.getByLabel("Veggie wrap").check();
    await both("questions-open");
    await page.getByRole("button", { name: "Save answers" }).click();
    await expect(page.locator("form.questions > .notice")).toContainText("Saved.");
    await both("questions-saved");
    // Every due date gone by: what was answered, and what wasn't.
    await sql`UPDATE requirement SET due_on = '2026-08-06' WHERE id IN ${sql([q.size.id, q.lunch.id, q.ride.id])}`;
    await page.reload();
    await expect(page.locator("main")).toContainText("Ask the club if this needs to change.");
    await both("questions-closed");
    await page.goto("/season");
    await both("questions-season");

    await page.goto(`/staff/seasons/progress/${q.size.id}`);
    await expect(page.getByRole("region", { name: "Answers", exact: true })).toBeVisible();
    await both("questions-answers");
    await pick(page.locator(".progress-rows tbody tr").filter({ hasText: "Yaretzi" }), "Change this answer");
    await expect(page.getByRole("dialog").getByLabel("Answer")).toBeVisible();
    await both("questions-answer-drawer");
    await page.goto(`/staff/seasons/${q.seasonId}/requirements/${q.size.id}`);
    await both("questions-change");
    await page.goto(`/staff/seasons/${q.seasonId}`);
    await page.getByRole("region", { name: "4. Wrap-up" }).getByRole("link", { name: "Add a requirement to Wrap-up" }).click();
    await page.getByRole("dialog").getByLabel("Kind").selectOption("question");
    await both("questions-add");
  } finally {
    await removeQuestions(sql, q);
  }
});

test("a requirement to bring back lent items, for the owner to look at", async ({ page, context }, info) => {
  // Issue #453: staff add one, its own page and its progress, then a family's Home, Season and Calendar. Zelda's Xochitl
  // has two jackets out and Yaretzi no uniform. It is put in the current step and taken away after; nothing is saved from a page.
  const p = info.project.name;
  const both = async (name: string) => {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot(shot(`${name}-${scheme}`, p));
    }
  };
  const TITLE = "Bring back your uniform";
  const [step] = await sql`SELECT s.id, s.season_id FROM season_step s JOIN season x ON x.id = s.season_id WHERE x.is_current AND s.name = 'Uniforms'`;
  const [r] = await sql`INSERT INTO requirement (step_id, kind, return_of, title, required, applies_to, due_on, covers, position)
    VALUES (${step!.id as string}, 'return', 'uniform', ${TITLE}, true, 'student', current_date + 10, 'everyone', 90) RETURNING id`;
  try {
    await page.goto(`/staff/seasons/${step!.season_id as string}`);
    await page.getByRole("region", { name: "4. Wrap-up" }).getByRole("link", { name: "Add a requirement to Wrap-up" }).click();
    const drawer = page.getByRole("dialog");
    await drawer.getByLabel("Kind").selectOption("return");
    await drawer.getByLabel("Uniforms").check();
    await expect(drawer.getByText("Families who still have something are reminded 14 and 3 days before.")).toBeVisible();
    await expect(drawer.getByText("Asked of")).toHaveCount(0);
    await both("return-add");
    await page.goto(`/staff/seasons/${step!.season_id as string}/requirements/${r!.id as string}`);
    await expect(page.getByRole("radio", { name: "Uniforms" })).toBeChecked();
    await both("return-change");
    await page.goto(`/staff/seasons/progress/${r!.id as string}`);
    await expect(page.locator(".progress-rows")).toContainText("2 uniform pieces to bring back");
    await both("return-progress");
    await context.addCookies([parentSessionCookie()]);
    await page.goto("/");
    await expect(page.getByRole("region", { name: "To do" })).toContainText("2 uniform pieces to bring back");
    await both("return-home");
    await page.goto("/season");
    await expect(page.getByRole("main")).toContainText("No uniform to bring back");
    await both("return-season");
    await page.goto("/calendar");
    await expect(page.getByRole("link", { name: new RegExp(`${TITLE} due for Xochitl`) }).first()).toHaveAttribute("href", "/family");
    await both("return-calendar");
  } finally {
    await sql`DELETE FROM requirement WHERE id = ${r!.id as string}`;
  }
});

test("students' health details, for the owner to look at", async ({ page, browser }, info) => {
  // Issue #306, at both widths, light and dark: the switch off and on, the readers' list, a student, making a sheet and
  // the sheet as a page and as it prints; then the guardian's Home, Family, details, form and refusal. Rows and settings
  // are put back as the seed had them; nothing is saved from a page.
  const p = info.project.name, h = E2E_HEALTH;
  const [was] = await sql`SELECT value FROM setting WHERE key = 'student_health'`;
  const kept = await sql`SELECT * FROM student_health WHERE student_id = ${h.own}`;
  const parent = await browser.newContext({ viewport: page.viewportSize()!, baseURL: info.project.use.baseURL });
  await parent.addCookies([parentSessionCookie()]);
  const mine = await parent.newPage();
  try {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await mine.emulateMedia({ colorScheme: scheme });
      const look = async (on: typeof page, name: string) => { await settle(on); await on.screenshot(shot(`health-details-${name}-${scheme}`, p)); };
      await page.goto("/staff/settings/student-health");
      await expect(page.getByRole("button", { name: "Turn off student health details" })).toBeVisible();
      await look(page, "settings-on");
      await page.goto("/staff/settings/student-health?readers=1");
      await look(page, "settings-readers");
      await page.goto("/staff/student-health");
      await look(page, "readers-list");
      await page.goto(`/staff/student-health/${h.own}`);
      await expect(page.getByText(h.allergies)).toBeVisible();
      await expect(page.getByText("Left blank by the family")).toBeVisible();
      await look(page, "reader-student");
      await page.goto("/staff/student-health?sheet=1");
      await page.getByLabel("Trip", { exact: true }).selectOption({ index: 2 });
      await look(page, "sheet-form");
      await page.goto(`/staff/student-health/sheets/${h.sheet}`);
      await look(page, "sheet");
      await mine.goto("/family");
      await look(mine, "guardian-family");
      await mine.goto(`/family/health/${h.own}`);
      await expect(mine.getByText(h.allergies)).toBeVisible();
      await look(mine, "guardian-saved");
      await mine.getByRole("button", { name: /^Delete/ }).click();
      await look(mine, "guardian-delete");
      await mine.goto(`/family/health/${h.own}`);
      await mine.getByRole("button", { name: /^Change/ }).click();
      await expect(mine.getByLabel(/has no allergies/)).toBeFocused();
      await look(mine, "guardian-form");
      await mine.getByRole("button", { name: "Add a second contact" }).click();
      await expect(mine.locator("#contact-1-name")).toBeFocused();
      await mine.getByRole("button", { name: "Remove the second contact" }).click();
      await expect(mine.getByRole("button", { name: "Add a second contact" })).toBeFocused();
      await mine.getByLabel(/has no allergies/).check();
      await mine.getByRole("button", { name: /^Save/ }).click();
      await expect(mine.getByText("Clear one of them.")).toBeVisible();
      await look(mine, "guardian-refused");
      await sql`DELETE FROM student_health WHERE student_id = ${h.own}`;
      await mine.goto("/");
      await expect(mine.getByRole("link", { name: "Add Xochitl's health details" })).toBeVisible();
      await look(mine, "guardian-home");
      await sql`INSERT INTO student_health ${sql(kept)}`;
      await sql`DELETE FROM setting WHERE key = 'student_health'`;
      await page.goto("/staff/settings/student-health");
      await expect(page.getByRole("button", { name: "Turn on student health details" })).toBeVisible();
      await look(page, "settings-off");
      await sql`INSERT INTO setting (key, value) VALUES ('student_health', ${sql.json(was!.value)})`;
    }
    // As it prints: the page alone, no menu, no buttons.
    await page.goto(`/staff/student-health/sheets/${h.sheet}`);
    await page.emulateMedia({ media: "print", colorScheme: "light" });
    await expect(page.getByRole("button", { name: "Print this sheet" })).toBeHidden();
    await expect(page.locator("header.bar")).toBeHidden();
    await expect(page.getByText("Destroy this after the trip.")).toBeVisible();
    // The whole paper, not the column the menu left behind.
    expect((await page.locator("main.health-sheet").boundingBox())!.width).toBeGreaterThan((page.viewportSize()?.width ?? 0) * 0.9);
    await page.screenshot(shot("health-details-sheet-print", p));
    // Someone who chose Dark still prints black, the labels too.
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await expect(page.locator(".health-sheet dt").first()).toHaveCSS("color", "rgb(0, 0, 0)");
    await expect(page.locator("html")).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await page.screenshot(shot("health-details-sheet-print-dark", p));
    // Making one prints it as it opens, once.
    await page.emulateMedia({ media: null });
    await page.addInitScript(() => { window.print = () => { sessionStorage.setItem("printed", String(Number(sessionStorage.getItem("printed") ?? 0) + 1)); }; });
    await page.goto(`/staff/student-health/sheets/${h.sheet}?print=1`);
    await expect(page).toHaveURL(new RegExp(`/sheets/${h.sheet}$`));
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem("printed"))).toBe("1");
    await page.reload();
    await expect(page.getByRole("button", { name: "Print this sheet" })).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("printed"))).toBe("1");
  } finally {
    await page.emulateMedia({ media: null });
    await sql`INSERT INTO setting (key, value) VALUES ('student_health', ${sql.json(was!.value)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await sql`INSERT INTO student_health ${sql(kept)} ON CONFLICT (student_id) DO NOTHING`;
    await parent.close();
  }
});

test("a save of who can read health details from an older page, for the owner to look at", async ({ page }, info) => {
  // Issue #476, at both widths, light and dark: the list changes while the page is open, so the save is refused and the
  // ticks are drawn again as the list is now; the same when turning health details on, where the date picked stays.
  const p = info.project.name, id = crypto.randomUUID();
  const [was] = await sql`SELECT value FROM setting WHERE key = 'student_health'`;
  const readers = await sql`SELECT * FROM health_reader`;
  const asSeeded = async () => { await sql`DELETE FROM health_reader`; await sql`INSERT INTO health_reader ${sql(readers)}`; };
  const refused = page.getByText("Who can read them changed since you opened this page, so nothing was saved.");
  const dana = page.getByRole("checkbox", { name: "Dana Reyes" }), seeded = page.getByRole("checkbox", { name: "E2E Admin" });
  await sql`INSERT INTO staff_user (id, email, name, status) VALUES (${id}, ${`dana-${id}@example.com`}, 'Dana Reyes', 'active')`;
  try {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      const look = async (name: string) => { await settle(page); await page.screenshot(shot(`health-readers-${name}-${scheme}`, p)); };
      await page.goto("/staff/settings/student-health?readers=1");
      await expect(seeded).toBeChecked();
      await dana.check();
      await sql`DELETE FROM health_reader`; // another Admin takes the only reader off
      await page.getByRole("button", { name: "Save who can read them" }).click();
      await expect(refused).toBeVisible();
      await expect(seeded).not.toBeChecked();
      await expect(dana).not.toBeChecked();
      expect(await sql`SELECT 1 FROM health_reader`).toHaveLength(0);
      await look("changed");
      await asSeeded();

      await sql`DELETE FROM setting WHERE key = 'student_health'`;
      await page.goto("/staff/settings/student-health");
      await page.getByLabel(/^A lawyer has answered/).check();
      const day = page.getByLabel("Delete all health details on"), last = (await day.getAttribute("max"))!;
      await day.fill(last);
      await sql`INSERT INTO health_reader (staff_user_id, added_by) VALUES (${id}, ${id})`; // another Admin adds one
      await page.getByRole("button", { name: "Turn on student health details" }).click();
      await expect(refused).toBeVisible();
      await expect(dana).toBeChecked();
      await expect(seeded).toBeChecked();
      await expect(day).toHaveValue(last);
      await expect(page.getByLabel(/^A lawyer has answered/)).toBeChecked();
      await look("changed-turning-on");
      await asSeeded();
      await sql`INSERT INTO setting (key, value) VALUES ('student_health', ${sql.json(was!.value)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    }
  } finally {
    await page.emulateMedia({ colorScheme: null });
    await asSeeded();
    await sql`INSERT INTO setting (key, value) VALUES ('student_health', ${sql.json(was!.value)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await sql`DELETE FROM staff_user WHERE id = ${id}`;
  }
});

/** Club files (issues #342 and #426), at both widths, light and dark: nothing is saved, and no file is chosen. */
test("club files, for the owner to look at", async ({ page, browser }, info) => {
  const both = async (p: import("@playwright/test").Page, name: string, fullPage = true) => {
    for (const scheme of SCHEMES) {
      await p.emulateMedia({ colorScheme: scheme });
      await settle(p);
      await p.screenshot({ ...shot(`${name}-${scheme}`, info.project.name), fullPage });
    }
  };
  const [handbook] = E2E_FILES;
  await page.goto("/staff/files");
  await expect(page.getByRole("link", { name: handbook!.name, exact: true })).toBeVisible();
  await both(page, "club-files-staff");
  await page.getByRole("link", { name: "Add a file" }).click();
  await expect(page.getByRole("dialog", { name: "Add a file" }).getByLabel("Name families will see")).toBeVisible();
  await both(page, "club-files-add", false);
  // Chosen groups with two ticked, scrolled to how many families that is.
  const add = page.getByRole("dialog", { name: "Add a file" });
  await add.getByRole("radio", { name: /^Chosen groups/ }).check();
  for (const { group } of Object.values(E2E_GROUP_FILES)) await add.getByRole("checkbox", { name: new RegExp(`^${group} \\(`) }).check();
  await add.getByText("This goes to 2 families.").scrollIntoViewIfNeeded();
  await both(page, "club-files-add-groups", false);
  if (info.project.name === "desktop") {
    const was = page.viewportSize()!;
    await page.setViewportSize({ width: 2560, height: 1440 });
    await both(page, "club-files-add-groups-2560", false);
    await page.goto("/staff/files");
    await expect(page.getByRole("link", { name: handbook!.name, exact: true })).toBeVisible();
    await both(page, "club-files-staff-2560");
    await page.setViewportSize(was);
  }
  for (const [param, title] of [["replace", `Replace ${handbook!.name}`], ["rename", `Change the name of ${handbook!.name}`]] as const) {
    await page.goto(`/staff/files?${param}=${handbook!.id}`);
    await expect(page.getByRole("dialog", { name: title })).toBeVisible();
    await both(page, `club-files-${param}`, false);
  }
  await page.goto("/staff/files");
  await pick(page.getByRole("row").filter({ has: page.getByRole("link", { name: handbook!.name, exact: true }) }), "Remove this file");
  await expect(page.getByRole("dialog", { name: `Remove ${handbook!.name}?` })).toBeVisible();
  await both(page, "club-files-remove", false);
  const context = await browser.newContext({ viewport: page.viewportSize()! });
  try {
    await context.addCookies([parentSessionCookie()]);
    const parent = await context.newPage();
    await parent.goto("/files");
    await expect(parent.getByRole("link", { name: `Download ${handbook!.name}` })).toBeVisible();
    await expect(parent.locator(".list-row").filter({ hasText: E2E_GROUP_FILES.own.name })).toContainText("For Drumline");
    await both(parent, "club-files-parent");
    await parent.goto("/");
    await expect(parent.getByRole("link", { name: "See club files" })).toBeVisible();
    await both(parent, "club-files-home");
  } finally {
    await context.close();
  }
});

/**
 * Outside calendars for staff (issue #404), at both widths, light and dark: Integrations with the plugin off and on, the
 * list empty and with each state, Add a calendar and its refusal of a secret address, a calendar's page before and after
 * families see it, one that can't be read, Change, and the three dialogs. The rows are put in here and taken away after,
 * each read a moment ago, so nothing is asked of any address and no press that reads is made.
 */
test("outside calendars, for the owner to look at", async ({ page }, info) => {
  test.setTimeout(240_000);
  const p = info.project.name, base = "/staff/settings/outside-calendars";
  const both = async (name: string, fullPage = true) => {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot({ ...shot(`outside-calendars-${name}-${scheme}`, p), fullPage });
    }
    // Off in the seed, so tests/e2e/staff-pages.spec.ts can't open these pages: their sideways check is made here.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), name).toBeLessThanOrEqual(0);
  };
  const [on] = await sql`SELECT value FROM setting WHERE key = 'plugins.on'`;
  const [staff] = await sql`SELECT id FROM staff_user ORDER BY created_at LIMIT 1`;
  const box = createSecretBox({ current: process.env.SETTINGS_ENCRYPTION_KEY! });
  const ids = ["0ca1e000-0000-4000-8000-000000000001", "0ca1e000-0000-4000-8000-000000000002", "0ca1e000-0000-4000-8000-000000000003", "0ca1e000-0000-4000-8000-000000000004"] as const;
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  try {
    await page.goto("/staff/settings/integrations");
    await expect(page.getByRole("button", { name: "Turn on outside calendars" })).toBeVisible();
    await both("integrations-off");
    await page.getByRole("button", { name: "Turn on outside calendars" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Outside calendars" })).toBeVisible();
    await expect(page.getByText("No calendars yet.")).toBeVisible();
    await both("none");
    for (const [i, [name, host, shown, readAgo]] of ([["Westfield Schools", "www.westfield.example", true, 0.1], ["Mr. Ortiz's band calendar", "calendar.google.com", true, 0.1], ["City parks", "parks.example", true, 3], ["Westfield Public Library", "library.example", false, 0.1]] as const).entries()) {
      const id = ids[i]!, sealed = box.seal(`https://${host}/calendar.ics`, `outside-calendar:${id}`), late = readAgo > 1;
      await sql`INSERT INTO outside_calendar (id, name, address_ciphertext, address_key_id, host, shown_at, tried_at, read_at, failures, last_code, events_found, events_left_off, added_by, created_at)
        VALUES (${id}, ${name}, ${sealed.ciphertext}, ${sealed.keyId}, ${host}, ${shown ? sql`now()` : null}, now(), now() - ${`${readAgo} days`}::interval, ${late ? 4 : 0}, ${late ? "bad_status" : null}, 148, ${i === 3 ? 12 : 0}, ${staff!.id}, now() + ${`${i} seconds`}::interval)`;
      const events = [["Early release day", "", 3, null, null], ["School board meeting", "District office", 9, "19:00", "21:00"], ["No school: teacher work day", "", 15, null, null], ["Kindergarten open house", "All elementary schools", 25, "18:00", "20:00"], ["Book fair", "Library", 30, "15:30", null], ["School board meeting", "District office", 39, "19:00", "21:00"]] as const;
      for (const [n, [title, place, in_, from, to]] of events.entries()) {
        await sql`INSERT INTO outside_calendar_event (key, calendar_id, title, place, details, starts_on, ends_on, all_day, starts_at, ends_at, cancelled)
          VALUES (${`e2e-${i}-${n}`}, ${id}, ${title}, ${place}, '', ${day(in_)}, ${day(n === 2 ? in_ + 1 : in_)}, ${from === null}, ${from}, ${to}, ${n === 4})`;
      }
      await sql`INSERT INTO outside_calendar_left_out (calendar_id, title) VALUES (${id}, 'School board meeting')`;
    }
    await page.goto(base);
    await expect(page.getByRole("link", { name: "City parks" })).toBeVisible();
    await both("list");
    await page.getByRole("button", { name: "Turn off outside calendars" }).click();
    await expect(page.getByRole("dialog", { name: "Turn off outside calendars?" })).toBeVisible();
    await both("turn-off", false);
    await page.goto("/staff/settings/integrations");
    await expect(page.locator('[data-integration="outside-calendars"]')).toBeVisible();
    await both("integrations-on");
    // The Drawer, and what it says to Google's secret address, which is refused before anything is asked.
    await page.goto(`${base}?add=calendar`);
    const add = page.getByRole("dialog", { name: "Add a calendar" });
    await add.getByLabel("Name families will see").fill("Mr. Ortiz's band calendar");
    await both("add", false);
    await add.getByLabel("Address of the calendar").fill("https://calendar.google.com/calendar/ical/band%40example.com/private-0123/basic.ics");
    await add.getByRole("button", { name: "Find its events" }).click();
    await expect(add.getByText("This is the calendar's secret address.")).toBeVisible();
    await expect(add.getByLabel("Name families will see")).toHaveValue("Mr. Ortiz's band calendar");
    await both("add-refused", false);
    // Before families see it, then after.
    await page.goto(`${base}/${ids[3]}`);
    await expect(page.getByRole("button", { name: "Show to families" })).toBeVisible();
    await both("not-shown");
    await page.getByRole("button", { name: "Remove this calendar" }).click();
    await expect(page.getByRole("dialog", { name: "Remove Westfield Public Library?" })).toBeVisible();
    await both("remove", false);
    await page.getByRole("button", { name: "Keep this calendar" }).click();
    await page.getByRole("button", { name: "Put back : School board meeting" }).first().click();
    await expect(page.getByText('Put back: every "School board meeting".')).toBeVisible();
    await page.getByRole("button", { name: "Show to families" }).click();
    await expect(page.getByText("Westfield Public Library is shown to families.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Read it again" })).toBeVisible();
    await both("shown");
    await page.getByRole("button", { name: "Stop showing this calendar" }).click();
    await expect(page.getByRole("dialog", { name: "Stop showing Westfield Public Library?" })).toBeVisible();
    await both("stop", false);
    await page.goto(`${base}/${ids[0]}?change=calendar`);
    const change = page.getByRole("dialog", { name: "Change this calendar" });
    await change.getByLabel("New address of the calendar").fill("https://new.example.org/calendar.ics");
    await expect(change.getByText("Families see the new events as soon as they're found.")).toBeVisible();
    await both("change", false);
    // What was typed and cancelled is gone; a new name says it was saved, in the Drawer, and the page has it.
    await change.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("link", { name: "Change this calendar" }).click();
    await expect(change.getByLabel("New address of the calendar")).toHaveValue("");
    await change.getByLabel("Name families will see").fill("Westfield");
    await change.getByRole("button", { name: "Save the name" }).click();
    await expect(change.getByText("Saved.")).toBeVisible();
    await expect(page.locator("h1", { hasText: "Westfield" })).toHaveText("Westfield");
    await both("changed", false);
    await page.goto(`${base}/${ids[2]}`);
    await expect(page.getByRole("heading", { name: "Can't be read" })).toBeVisible();
    await both("cant-be-read");
    // Removed: the list says so.
    await page.goto(`${base}/${ids[3]}`);
    await page.getByRole("button", { name: "Stop showing this calendar" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Stop showing this calendar" }).click();
    await page.getByRole("button", { name: "Remove this calendar" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove this calendar" }).click();
    await expect(page.getByText("The calendar is removed.")).toBeVisible();
    await expect.poll(() => page.evaluate(() => (document.activeElement === document.body ? "" : document.activeElement?.textContent ?? "")), "the answer has the focus").toContain("The calendar is removed.");
    await both("removed");
    // Turned off by its own button: Integrations says so, and the page is gone.
    await page.goto(base);
    await page.getByRole("button", { name: "Turn off outside calendars" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Turn off outside calendars" }).click();
    await expect(page.getByText("Outside calendars are off.")).toBeVisible();
    await both("integrations-turned-off");
  } finally {
    await sql`DELETE FROM outside_calendar WHERE id = ANY(${[...ids]}::uuid[])`;
    await sql`UPDATE setting SET value = ${sql.json(on!.value as postgres.JSONValue)} WHERE key = 'plugins.on'`;
  }
});

/** A message for a group (issue #400), at both widths, light and dark: nothing is posted; the one shown is put in and taken away after. */
test("a message for a group, for the owner to look at", async ({ page, browser }, info) => {
  const both = async (p: import("@playwright/test").Page, name: string) => {
    for (const scheme of SCHEMES) {
      await p.emulateMedia({ colorScheme: scheme });
      await settle(p);
      await p.screenshot(shot(`${name}-${scheme}`, info.project.name));
    }
  };
  const body = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Sectionals move to 5:30 this Friday. Bring your sticks and a water bottle." }] }] };
  const [was] = await sql<{ value: unknown }[]>`SELECT value FROM setting WHERE key = 'messages.email_allowed'`;
  await sql`INSERT INTO setting (key, value) VALUES ('messages.email_allowed', ${sql.json({ emailAllowed: true })})
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  const [m] = await sql<{ id: string }[]>`INSERT INTO message (posted_by, audience) VALUES (${E2E_MESSAGE.posterId}, 'groups') RETURNING id`;
  const context = await browser.newContext({ viewport: page.viewportSize()! });
  try {
    await sql`INSERT INTO message_group (message_id, group_id) VALUES (${m!.id}, ${E2E_CALENDAR.ownGroup})`;
    await sql`INSERT INTO message_version (message_id, n, title, body) VALUES (${m!.id}, 1, 'Drumline sectionals on Friday', ${sql.json(body)})`;
    await page.goto("/staff/messages/new");
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await page.getByLabel("Title", { exact: true }).fill("Drumline sectionals on Friday");
    await page.getByRole("radio", { name: /^Chosen groups/ }).check();
    await page.getByRole("checkbox", { name: /Drumline/ }).check();
    await expect(page.getByText("This goes to 1 family.", { exact: true })).toBeVisible();
    await both(page, "message-groups-new");
    await page.goto("/staff/messages");
    await expect(page.getByRole("link", { name: "Drumline sectionals on Friday" })).toBeVisible();
    await both(page, "message-groups-list");
    await page.goto(`/staff/messages/${m!.id}`);
    await expect(page.getByText("For Drumline")).toBeVisible();
    await both(page, "message-groups-staff");
    await page.goto(`/staff/messages/${m!.id}/edit`);
    await expect(page.getByText("This message is for Drumline.")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await both(page, "message-groups-edit");
    await context.addCookies([parentSessionCookie()]);
    const parent = await context.newPage();
    await parent.goto(`/messages/${m!.id}`);
    await expect(parent.locator("main")).toContainText("For Drumline");
    await both(parent, "message-groups-parent");
    await parent.goto("/messages");
    await both(parent, "message-groups-parent-list");
  } finally {
    await context.close();
    await sql`DELETE FROM message_group WHERE message_id = ${m!.id}`;
    await sql`DELETE FROM message_version WHERE message_id = ${m!.id}`;
    await sql`DELETE FROM message WHERE id = ${m!.id}`;
    if (was) await sql`UPDATE setting SET value = ${sql.json(was.value as never)} WHERE key = 'messages.email_allowed'`;
    else await sql`DELETE FROM setting WHERE key = 'messages.email_allowed'`;
  }
});

/**
 * Connected Google and Microsoft accounts (issue #406), at both widths, light and dark: the card asking again, with its
 * button, connected and refused; the words before a change of sign-in email; and what staff see. Google is on for these alone.
 */
test("connected accounts, for the owner to look at", async ({ page, browser }, info) => {
  const both = async (p: import("@playwright/test").Page, name: string) => {
    for (const scheme of SCHEMES) {
      await p.emulateMedia({ colorScheme: scheme });
      await settle(p);
      await p.screenshot(shot(`${name}-${scheme}`, info.project.name));
    }
  };
  const putProofBack = await keepZeldaProof(sql), google = await googleOnForParents(sql);
  const context = await browser.newContext({ viewport: page.viewportSize()! }), visitor = await browser.newContext({ viewport: page.viewportSize()! });
  try {
    await context.addCookies([parentSessionCookie()]);
    const parent = await context.newPage();
    const card = parent.getByRole("region", { name: "Google", exact: true });
    await setZeldaProof(sql, false);
    await parent.goto("/family/sign-in");
    await expect(card.getByText("Not connected")).toBeVisible();
    await both(parent, "accounts-asking");
    await setZeldaProof(sql, true);
    await parent.goto("/family/sign-in");
    await expect(card.getByRole("button", { name: "Connect Google" })).toBeVisible();
    await both(parent, "accounts-connect");
    await parent.goto("/family/sign-in?google=refused");
    await expect(card.getByText("We couldn't connect that Google account.")).toBeVisible();
    await both(parent, "accounts-refused");
    await connectZelda(sql);
    await parent.goto("/family/sign-in?google=connected");
    await expect(card.getByRole("button", { name: "Disconnect Google" })).toBeVisible();
    await both(parent, "accounts-connected");
    // With Microsoft connected too, both are listed.
    await sql`INSERT INTO parent_connected_account (parent_id, provider, account_id, shown_email, how)
      SELECT parent_id, 'microsoft', 'e2e-microsoft-zelda', ${E2E_ACCOUNT.shown}, 'settings' FROM parent_connected_account WHERE account_id = ${E2E_ACCOUNT.id}`;
    await parent.goto("/family/sign-in");
    await expect(parent.getByRole("button", { name: "Disconnect Microsoft" })).toBeVisible();
    await both(parent, "accounts-both");
    const [zelda] = await sql<{ parent_id: string }[]>`SELECT parent_id FROM parent_connected_account WHERE account_id = ${E2E_ACCOUNT.id}`;
    await page.goto(`/staff/parents/${zelda!.parent_id}`);
    await expect(page.getByText("Connected account", { exact: true })).toBeVisible();
    await both(page, "accounts-staff");
    const token = await mintMoverLink(sql, await makeMover(sql, { setUp: true }));
    const link = await visitor.newPage();
    await link.goto(`/sign-in/email/${token}`);
    await expect(link.getByText("Google or Microsoft account will be disconnected")).toBeVisible();
    await both(link, "accounts-email-link");
  } finally {
    await context.close();
    await visitor.close();
    await removeMover(sql);
    await google.restore();
    await putProofBack();
  }
});

/**
 * Outside calendars as families see them (issue #421), at both widths and on a wide screen, light and dark: the Agenda and
 * the Month with a school's calendar and with none, an event's page and a cancelled one, and the line when the
 * calendars can't be read. Put there and taken away here (tests/e2e/outside-calendars-seed.ts); nothing is asked of any address.
 */
test("a school's calendar on the family's Calendar, for the owner to look at", async ({ page, context }, info) => {
  test.setTimeout(240_000);
  await context.addCookies([parentSessionCookie()]);
  const size = page.viewportSize()!, both = async (name: string) => {
    for (const [width, suffix] of info.project.name === "desktop" ? [[size.width, ""], [2560, "-2560"]] as const : [[size.width, ""]] as const) {
      await page.setViewportSize({ width, height: size.height });
      for (const scheme of SCHEMES) {
        await page.emulateMedia({ colorScheme: scheme });
        await settle(page);
        await page.screenshot(shot(`other-calendars-${name}-${scheme}`, `${info.project.name}${suffix}`));
      }
    }
    await page.setViewportSize(size);
  };
  const views = async (when: string) => {
    for (const [view, address] of [["agenda", "/calendar"], ["month", "/calendar?view=month"]] as const) {
      await page.goto(address);
      await expect(page.locator(".calendar-frame a").first()).toBeVisible();
      await both(`${view}-${when}`);
    }
  };
  await views("off");
  const close = await openOutsideCalendars(sql);
  try {
    await views("on");
    await page.goto("/calendar?add=calendar");
    const drawer = page.getByRole("dialog", { name: "Add the family's calendar to your phone" });
    await expect(drawer).toContainText("Events from other calendars, like a school's, aren't included.");
    await drawer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: `test-results/screenshots/other-calendars-drawer-${info.project.name}.png` });
    for (const [name, key, title] of [["event", E2E_OUTSIDE.play, E2E_OUTSIDE.playTitle], ["cancelled", E2E_OUTSIDE.picnic, E2E_OUTSIDE.picnicTitle]] as const) {
      await page.goto(`/calendar/outside/${key}`);
      await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
      await both(name);
    }
    const mend = await breakOutsideCalendars(sql);
    try {
      await views("failed");
      await page.goto(`/calendar/outside/${E2E_OUTSIDE.play}`);
      await both("event-failed");
    } finally { await mend(); }
  } finally { await close(); }
});

/** A message to one family (issue #277), at both widths, light and dark: nothing is posted; the one shown is put in and taken away after. */
test("a message to one family, for the owner to look at", async ({ page, browser }, info) => {
  test.setTimeout(180_000);
  const both = async (p: import("@playwright/test").Page, name: string) => {
    for (const scheme of SCHEMES) {
      await p.emulateMedia({ colorScheme: scheme });
      await settle(p);
      await p.screenshot(shot(`${name}-${scheme}`, info.project.name));
    }
  };
  const body = (text: string) => sql.json({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  const familyOf = async (customer: string) => (await sql<{ family_id: string }[]>`SELECT family_id FROM accounting_link WHERE customer_id = ${customer} AND family_id IS NOT NULL`)[0]!.family_id;
  const own = await familyOf("E2E-FAMILY");
  const [was] = await sql<{ value: unknown }[]>`SELECT value FROM setting WHERE key = 'messages.email_allowed'`;
  await sql`INSERT INTO setting (key, value) VALUES ('messages.email_allowed', ${sql.json({ emailAllowed: true })})
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  // Ids of its own, so whatever was put in is taken away even when a line below fails.
  const [m, gone, nobody] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const context = await browser.newContext({ viewport: page.viewportSize()! });
  try {
    await sql`INSERT INTO message (id, posted_by, audience, family_id) VALUES (${m}, ${E2E_MESSAGE.posterId}, 'family', ${own})`;
    await sql`INSERT INTO message (id, posted_by, audience, deleted_at, deleted_by) VALUES (${gone}, ${E2E_MESSAGE.posterId}, 'family', now(), ${E2E_MESSAGE.posterId})`;
    await sql`INSERT INTO family (id, name, active) VALUES (${nobody}, 'Nobody Yet', true)`;
    await sql`INSERT INTO message_version (message_id, n, title, body, saved_at) VALUES
      (${m}, 1, 'About your trip deposit', ${body("Your deposit came back from the bank.")}, now() - interval '1 day'),
      (${m}, 2, 'About your trip deposit', ${body("Your deposit came back from the bank. No rush: write to me and we will sort it out together.")}, now())`;
    await page.goto(`/staff/roster/${own}`);
    await expect(page.getByRole("link", { name: "Message this family" })).toBeVisible();
    await both(page, "message-family-button");
    await sql`UPDATE setting SET value = ${sql.json(["documenso"])} WHERE key = 'plugins.on'`;
    await page.goto(`/staff/roster/${own}`);
    await expect(page.getByRole("link", { name: "Message this family" })).toBeVisible();
    await both(page, "message-family-button-no-books");
    await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
    await page.goto(`/staff/messages/new?family=${own}`);
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await page.getByLabel("Title", { exact: true }).fill("About your trip deposit");
    await both(page, "message-family-new");
    await page.goto(`/staff/messages/new?family=${nobody}`);
    await expect(page.getByText("This goes to 0 parents in the Nobody Yet family.")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await both(page, "message-family-new-nobody");
    await page.goto("/staff/messages");
    await expect(page.getByRole("link", { name: "About your trip deposit" })).toBeVisible();
    await both(page, "message-family-list");
    await page.goto(`/staff/messages/${m}`);
    await expect(page.getByRole("heading", { name: "Earlier versions" })).toBeVisible();
    await both(page, "message-family-staff");
    await page.getByRole("button", { name: "Delete message" }).click();
    await expect(page.getByText(/^Delete this message\? This family stops/)).toBeVisible();
    await both(page, "message-family-delete");
    await page.goto(`/staff/messages/${m}/edit`);
    await expect(page.getByText(/^This message is for the /)).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await both(page, "message-family-edit");
    await context.addCookies([parentSessionCookie()]);
    const parent = await context.newPage();
    await parent.goto(`/messages/${m}`);
    await expect(parent.locator("main")).toContainText("For the ");
    await both(parent, "message-family-parent");
  } finally {
    await context.close();
    await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
    await sql`DELETE FROM message_version WHERE message_id = ${m}`;
    await sql`DELETE FROM message WHERE id IN (${m}, ${gone})`;
    await sql`DELETE FROM family WHERE id = ${nobody}`;
    if (was) await sql`UPDATE setting SET value = ${sql.json(was.value as never)} WHERE key = 'messages.email_allowed'`;
    else await sql`DELETE FROM setting WHERE key = 'messages.email_allowed'`;
  }
});

/** A scheduled message (issue #278), at both widths, light and dark: nothing is scheduled; those shown are put in and taken away after. */
test("a scheduled message, for the owner to look at", async ({ page }, info) => {
  test.setTimeout(180_000);
  const both = async (name: string) => {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot(shot(`${name}-${scheme}`, info.project.name));
    }
  };
  const body = (text: string) => sql.json({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  const [was] = await sql<{ value: unknown }[]>`SELECT value FROM setting WHERE key = 'messages.email_allowed'`;
  await sql`INSERT INTO setting (key, value) VALUES ('messages.email_allowed', ${sql.json({ emailAllowed: true })})
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  const [stopped, theirs, dana] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  try {
    await sql`INSERT INTO staff_user (id, email, name, status) VALUES (${dana}, ${`dana-${dana}@example.com`}, 'Dana Reyes', 'active')`;
    await sql`INSERT INTO message_scheduled (id, written_by, title, body, audience, email, file_ids, post_at, state, reason) VALUES
      (${stopped}, ${E2E_MESSAGE.posterId}, 'Uniform fitting moved', ${body("Fittings are in the choir room now.")}, 'everyone', true, '{}', now() - interval '2 days', 'stopped', 'late'),
      (${theirs}, ${dana}, 'Buses for the away game', ${body("Buses leave at 4 from the back lot.")}, 'everyone', true, '{}', now() + interval '3 days', 'waiting', null)`;
    await page.goto("/staff/messages/new");
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await page.getByLabel("Title", { exact: true }).fill("Buses for the away game");
    await both("message-scheduled-now");
    await page.getByRole("radio", { name: "At a day and time", exact: true }).check();
    await page.getByLabel("Day", { exact: true }).fill(new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10));
    await page.getByLabel("Time", { exact: true }).fill("08:00");
    await page.getByRole("textbox", { name: "Message", exact: true }).click();
    await page.keyboard.type("Buses leave at 4 from the back lot.");
    await both("message-scheduled-new");
    await page.getByRole("button", { name: "Schedule message", exact: true }).click();
    await expect(page.getByText("That time has passed. Choose a later one.")).toBeVisible();
    await both("message-scheduled-refused");
    await page.goto("/staff/messages");
    await expect(page.getByText("Didn't post: the portal was off at that time.")).toBeVisible();
    await both("message-scheduled-list");
    await page.goto(`/staff/messages/scheduled/${E2E_SCHEDULED.id}`);
    await expect(page.getByRole("link", { name: "Edit", exact: true })).toBeVisible();
    await both("message-scheduled-writer");
    await page.goto(`/staff/messages/scheduled/${theirs}`);
    await expect(page.getByText("Only Dana Reyes, who wrote it, can edit it.")).toBeVisible();
    await both("message-scheduled-admin");
    await page.getByRole("button", { name: "Delete this scheduled message" }).click();
    await expect(page.getByText("It won't post, and it can't be brought back.")).toBeVisible();
    await both("message-scheduled-delete");
    await page.goto(`/staff/messages/scheduled/${stopped}`);
    await expect(page.getByText("Didn't post: the portal was off at that time.")).toBeVisible();
    await both("message-scheduled-stopped");
    await page.goto(`/staff/messages/scheduled/${E2E_SCHEDULED.id}/edit`);
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await both("message-scheduled-edit");
    await page.goto("/staff");
    await expect(page.getByText("1 scheduled message didn't post")).toBeVisible();
    await both("message-scheduled-home");
  } finally {
    await sql`DELETE FROM message_scheduled WHERE id IN (${stopped}, ${theirs})`;
    await sql`DELETE FROM staff_user WHERE id = ${dana}`;
    if (was) await sql`UPDATE setting SET value = ${sql.json(was.value as never)} WHERE key = 'messages.email_allowed'`;
    else await sql`DELETE FROM setting WHERE key = 'messages.email_allowed'`;
  }
});

/** One message pinned, finding one, who has opened it and stopping the emails (issue #279), at both widths, light and dark: what is shown is put in and taken away after. */
test("a pinned message, finding one, who opened it and stopping the emails, for the owner to look at", async ({ page, browser }, info) => {
  test.setTimeout(240_000);
  const both = async (p: import("@playwright/test").Page, name: string) => {
    for (const scheme of SCHEMES) {
      await p.emulateMedia({ colorScheme: scheme });
      await settle(p);
      await p.screenshot(shot(`${name}-${scheme}`, info.project.name));
    }
  };
  const body = sql.json({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Bring sunscreen, a water bottle and lunch every day." }] }] });
  const titles = ["Band camp packing list", "Uniform fittings on Saturday", "Bus times for the away game", "Concert tickets are on sale", "Thank you, car wash crew", "Parent meeting notes", "Fall schedule", "Reeds and valve oil", "Lost jacket", "Section leaders named", "Camp forms are due"];
  const ids = titles.map(() => crypto.randomUUID());
  const own = (await sql<{ family_id: string }[]>`SELECT family_id FROM accounting_link WHERE customer_id = 'E2E-FAMILY' AND family_id IS NOT NULL`)[0]!.family_id;
  const [was] = await sql<{ value: unknown }[]>`SELECT value FROM setting WHERE key = 'messages.email_allowed'`;
  await sql`INSERT INTO setting (key, value) VALUES ('messages.email_allowed', ${sql.json({ emailAllowed: true })})
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  const signedIn = await browser.newContext({ viewport: page.viewportSize()! }), stranger = await browser.newContext({ viewport: page.viewportSize()! });
  try {
    for (const [i, title] of titles.entries()) {
      await sql`INSERT INTO message (id, posted_by, posted_at) VALUES (${ids[i]!}, ${E2E_MESSAGE.posterId}, now() - make_interval(days => ${titles.length - i}))`;
      await sql`INSERT INTO message_version (message_id, n, title, body, search_text) VALUES (${ids[i]!}, 1, ${title}, ${body}, ${`${title.toLowerCase()} bring sunscreen, a water bottle and lunch every day.`})`;
    }
    await sql`UPDATE message SET pinned_at = now(), pinned_by = ${E2E_MESSAGE.posterId} WHERE id = ${ids[1]!}`;
    await signedIn.addCookies([parentSessionCookie()]);
    const parent = await signedIn.newPage();
    await parent.goto(`/messages/${ids[0]!}`);
    await expect(parent.getByText("The club can see that you've opened this message.")).toBeVisible();
    await both(parent, "message-opened-parent");

    await page.goto(`/staff/messages/${ids[0]!}`);
    await page.getByRole("button", { name: "Pin to the top" }).click();
    await expect(page.getByText('This replaces "Uniform fittings on Saturday" at the top.')).toBeVisible();
    await both(page, "message-pin-asks");
    await page.getByRole("dialog").getByRole("button", { name: "Pin to the top" }).click();
    await expect(page.getByText("Pinned to the top of Messages.")).toBeVisible();
    await both(page, "message-pin-done");
    await page.goto("/staff/messages");
    await expect(page.getByRole("searchbox", { name: "Find a message" })).toBeVisible();
    await both(page, "message-pin-list");
    await page.goto("/staff/messages?q=camp");
    await both(page, "message-find-staff");
    await page.goto(`/staff/messages/${ids[0]!}/readers`);
    await expect(page.getByRole("row", { name: /Zelda/ })).toContainText("Opened");
    await both(page, "message-readers");

    await parent.goto("/messages");
    await expect(parent.getByText("Pinned", { exact: true })).toBeVisible();
    await both(parent, "message-pin-parent");
    await parent.goto("/messages?q=camp");
    await both(parent, "message-find-parent");
    await parent.goto("/messages?q=trombones");
    await expect(parent.getByText('No messages with "trombones".')).toBeVisible();
    await both(parent, "message-find-none");

    await parent.goto("/display");
    const card = parent.getByRole("region", { name: "Emails" });
    await parent.getByRole("checkbox", { name: "Email me club messages" }).uncheck();
    await card.getByRole("button", { name: "Save", exact: true }).click();
    await expect(card.getByText("Saved. We won't email you club messages anymore.")).toBeVisible();
    await both(parent, "message-emails-display");
    await sql`UPDATE parent SET message_emails = false WHERE id IN (SELECT parent_id FROM guardian WHERE family_id = ${own})`;
    await page.goto(`/staff/messages/new?family=${own}`);
    await expect(page.getByText("No one in this family gets message emails. They'll see it in the portal.")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await both(page, "message-emails-none");

    const link = await stranger.newPage();
    await link.goto(`/sign-in/stop-emails/${await stopEmailsToken(sql)}`);
    await expect(link.getByRole("button", { name: "Stop these emails" })).toBeVisible();
    await both(link, "message-stop-emails");
    await link.getByRole("button", { name: "Stop these emails" }).click();
    await expect(link.getByText("We won't email you club messages anymore.")).toBeVisible();
    await both(link, "message-stop-emails-done");
    await link.goto("/sign-in/stop-emails/sample");
    await expect(link.getByText("This link doesn't work. You can turn these emails off in the portal, under Display.")).toBeVisible();
    await both(link, "message-stop-emails-bad");
  } finally {
    await signedIn.close();
    await stranger.close();
    await sql`UPDATE parent SET message_emails = true WHERE NOT message_emails`;
    await sql`DELETE FROM rate_limit_event WHERE kind LIKE 'stop_emails%'`;
    await sql`DELETE FROM message_version WHERE message_id IN ${sql(ids)}`;
    await sql`DELETE FROM message WHERE id IN ${sql(ids)}`;
    if (was) await sql`UPDATE setting SET value = ${sql.json(was.value as never)} WHERE key = 'messages.email_allowed'`;
    else await sql`DELETE FROM setting WHERE key = 'messages.email_allowed'`;
  }
});
