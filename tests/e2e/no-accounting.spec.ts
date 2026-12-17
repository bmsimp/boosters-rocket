import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { staffSessionCookie } from "./staff-session";
import { passOffer } from "./journey-helpers";
import { linkTokenHash } from "./signin-links";

/**
 * A club with no accounting system, walked in the browser (stage 5's slice P10, issue 193; the accounting plugin spec,
 * section 8): setup's Your books step chooses No accounting system, staff add a family, a student and a guardian by
 * hand on the Families pages with no books, that guardian signs in by a set-up link to a Home with no money, and Forms
 * lists a form waiting for the family. Browser runs never reach Documenso, so it ends at the form listed, not signed.
 *
 * Setup is reopened as tests/e2e/setup.spec.ts reopens it, with `plugins.on` taken away first, as a new installation has
 * none (screenshots.spec.ts does the same for its picture of the step): that is what makes setup ask for the books.
 * Step 1 (Microsoft sign-in) is not walked: the seed's sign-in and mail are set up, so the step is opened by its address.
 * Setup is put back to finished at once, since the staff and parent pages are sent to /setup while it is open.
 *
 * Each pass (phone, then desktop) makes its own family, student and guardian, named for the pass, and removes them,
 * with everything they made, before and after; the settings it changed (setup's state and code, `plugins.on`, and the
 * payments choice the step saves) are put back as they were, `plugins.on` to ["quickbooks"] as the seed has it.
 */
const sql = postgres(process.env.DATABASE_URL!);

const KEPT_SETTINGS = ["setup.state", "setup.code", "plugins.on", "payments.byHand"] as const;
type Kept = Record<string, { value: unknown } | null>;
let kept: Kept | null = null;

/** The pass's own names: the phone and desktop passes never meet each other's records. */
function namesFor(project: string) {
  const word = project === "phone" ? "Phone" : project === "desktop" ? "Desktop" : project.replace(/[^A-Za-z]/g, "") || "Pass";
  return {
    family: `Ledgerless ${word} Family`,
    student: `Juniper Ledgerless${word}`,
    guardian: `Wren Ledgerless${word}`,
    email: `ledgerless.${word.toLowerCase()}@example.com`,
  };
}

/** Keeps the settings this spec changes, once per pass, so they go back exactly as the seed left them. */
async function keepSettings(): Promise<void> {
  const out: Kept = {};
  for (const key of KEPT_SETTINGS) {
    const [row] = await sql`SELECT value FROM setting WHERE key = ${key}`;
    out[key] = row ? { value: row.value } : null;
  }
  kept = out;
}

async function putSettingsBack(): Promise<void> {
  if (!kept) return;
  for (const key of KEPT_SETTINGS) {
    const was = kept[key];
    if (was) {
      await sql`INSERT INTO setting (key, value) VALUES (${key}, ${sql.json(was.value as never)})
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    } else {
      await sql`DELETE FROM setting WHERE key = ${key}`;
    }
  }
}

/** Setup finished again, as the seed has it, and the club's books back on: the staff and parent pages need both. */
async function finishSetupAgain(): Promise<void> {
  await putSettingsBack();
  // The seed's club keeps QuickBooks on (as parent-no-books.spec.ts puts it back), whatever was kept.
  await sql`INSERT INTO setting (key, value) VALUES ('plugins.on', ${sql.json(["quickbooks"])})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
}

/** Removes the pass's family, student and guardian and everything they made, minding the foreign keys. */
async function tidy(project: string): Promise<void> {
  const n = namesFor(project);
  const families = (await sql`SELECT id FROM family WHERE name = ${n.family}`).map((r) => r.id as string);
  const parents = (await sql`SELECT id FROM parent WHERE email = ${n.email}`).map((r) => r.id as string);
  const students = families.length ? (await sql`SELECT id FROM student WHERE family_id IN ${sql(families)}`).map((r) => r.id as string) : [];
  if (parents.length) {
    await sql`DELETE FROM parent_auth_session WHERE user_id IN (SELECT id FROM parent_auth_user WHERE parent_id IN ${sql(parents)})`;
    await sql`DELETE FROM write_queue WHERE request->>'guardianId' IN (SELECT id::text FROM guardian WHERE parent_id IN ${sql(parents)})`;
  }
  if (families.length) {
    await sql`DELETE FROM parent_auth_session WHERE family_id IN ${sql(families)}`;
    // Forms opens a request for each form the season asks (src/lib/forms/my-forms.ts); its evidence goes with it.
    await sql`DELETE FROM signature_request WHERE family_id IN ${sql(families)}`;
    await sql`DELETE FROM requirement_progress WHERE family_id IN ${sql(families)}`;
    await sql`DELETE FROM requirement_cover WHERE family_id IN ${sql(families)}`;
    await sql`DELETE FROM requirement_reminder WHERE family_id IN ${sql(families)}`;
    await sql`DELETE FROM write_queue WHERE family_id IN ${sql(families)}`;
    await sql`DELETE FROM family_money WHERE family_id IN ${sql(families)}`;
    await sql`DELETE FROM calendar_feed WHERE family_id IN ${sql(families)}`;
    await sql`DELETE FROM parent_email_change WHERE family_id IN ${sql(families)}`;
    await sql`DELETE FROM guardian WHERE family_id IN ${sql(families)}`;
  }
  if (students.length) {
    await sql`DELETE FROM signature_request WHERE student_id IN ${sql(students)}`;
    await sql`DELETE FROM requirement_progress WHERE student_id IN ${sql(students)}`;
    await sql`DELETE FROM write_queue WHERE student_id IN ${sql(students)}`;
    await sql`DELETE FROM club_group_member WHERE student_id IN ${sql(students)}`;
  }
  if (parents.length) {
    await sql`DELETE FROM guardian WHERE parent_id IN ${sql(parents)}`;
    // Their sign-in account, set-up link, device and codes go with them (ON DELETE CASCADE).
    await sql`DELETE FROM parent WHERE id IN ${sql(parents)}`;
  }
  if (families.length) {
    await sql`DELETE FROM student WHERE family_id IN ${sql(families)}`;
    await sql`DELETE FROM family WHERE id IN ${sql(families)}`;
  }
}

/** A set-up link for the guardian, made as src/lib/parents/signin-links.ts makes one (as signin-links.ts does for Zelda). */
async function mintSetupLink(email: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await sql.begin(async (tx) => {
    const [p] = await tx`SELECT id FROM parent WHERE email = ${email} FOR UPDATE`;
    await tx`DELETE FROM parent_signin_token WHERE parent_id = ${p!.id} AND purpose = 'setup' AND used_at IS NULL`;
    await tx`INSERT INTO parent_signin_token (purpose, parent_id, token_hash, expires_at)
             VALUES ('setup', ${p!.id}, ${linkTokenHash("setup", token)}, now() + interval '1 hour')`;
  });
  return token;
}

const box = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

test.describe.configure({ mode: "serial" });
test.beforeAll(async ({}, info) => {
  await tidy(info.project.name);
  await keepSettings();
  // The guardian's set-up link is limited per address and per link (src/lib/parents/password-set.ts): a run's earlier
  // tries never count against this one.
  await sql`DELETE FROM rate_limit_event`;
});
test.afterAll(async ({}, info) => {
  try {
    await finishSetupAgain();
    await tidy(info.project.name);
  } finally {
    await sql.end();
  }
});

test("a club with no accounting system: setup, a family added by hand, its guardian's Home with no money, and its forms", async ({ page, context }, info) => {
  test.setTimeout(180_000);
  const n = namesFor(info.project.name);

  await test.step("setup's Your books step chooses No accounting system", async () => {
    // As a new installation: nothing says which plugins are on, so setup asks for the books (src/lib/setup/books.ts).
    await sql`DELETE FROM setting WHERE key = 'plugins.on'`;
    const out = execFileSync("node", ["scripts/setup-code.mjs", "--reopen"], { encoding: "utf8", env: process.env });
    const code = /Setup code: (\S+)/.exec(out)![1]!;
    try {
      await page.goto("/setup");
      await page.getByLabel("Setup code").fill(code);
      await page.getByRole("button", { name: "Unlock" }).click();
      await expect(page.getByRole("heading", { level: 2, name: /^Step \d: / })).toBeVisible();
      // Step 1, Microsoft sign-in, is the seed's already, and so is the mail: straight to the books by the step's address.
      await page.goto("/setup?step=books");
      await expect(page.getByRole("heading", { name: /^Step \d: Your books$/ })).toBeVisible();
      await page.getByRole("radio", { name: /^No accounting system/ }).check();
      // With none, how payments are kept track of is asked under it.
      await expect(page.getByRole("radio", { name: /^Track payments by hand/ })).toBeVisible();
      await page.getByRole("button", { name: "Next: first Admin" }).click();
      await expect(page).toHaveURL(/\/setup\?step=admin$/);
      await expect(page.getByRole("heading", { name: /^Step \d: First Admin$/ })).toBeVisible();
      const [on] = await sql`SELECT value FROM setting WHERE key = 'plugins.on'`;
      expect(on?.value).toEqual([]);
      const [state] = await sql`SELECT value FROM setting WHERE key = 'setup.state'`;
      expect((state!.value as { books?: unknown }).books).toBe("none");
    } finally {
      // Finished again, as the seed has it, but with the books the step chose: no accounting system, for the rest.
      await putSettingsBack();
      await sql`INSERT INTO setting (key, value) VALUES ('plugins.on', ${sql.json([])})
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    }
  });

  let familyUrl = "";
  await test.step("staff add a family, a student and a guardian by hand", async () => {
    await context.addCookies([staffSessionCookie()]);
    await page.goto("/staff/roster");
    const add = box(page, "Add a family");
    await add.getByLabel("The family's name").fill(n.family);
    await add.getByRole("button", { name: "Add the family" }).click();
    await expect(add.getByText(`Added ${n.family}.`, { exact: false })).toBeVisible();
    // Saved at once in the portal, with nothing sent anywhere: no link to any books.
    const [made] = await sql`SELECT f.id, (SELECT count(*)::int FROM accounting_link l WHERE l.family_id = f.id) AS links FROM family f WHERE f.name = ${n.family}`;
    expect(made!.links).toBe(0);
    await box(page, "Families").getByRole("link", { name: n.family, exact: true }).first().click();
    await expect(page).toHaveURL(new RegExp(`/staff/roster/${made!.id as string}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(n.family);
    familyUrl = new URL(page.url()).pathname;

    await box(page, "Change the family").getByRole("link", { name: "Add a student" }).click();
    const drawer = page.getByRole("dialog", { name: "Add a student" });
    await drawer.getByLabel("The student's name").fill(n.student);
    await drawer.getByRole("button", { name: "Add the student" }).click();
    await expect(drawer.getByText(`Added ${n.student} to`, { exact: false })).toBeVisible();

    await page.goto(familyUrl);
    await expect(box(page, "Students")).toContainText(n.student);
    const signins = box(page, "Portal sign-ins");
    await signins.getByLabel("Name", { exact: true }).fill(n.guardian);
    await signins.getByLabel("Email address they sign in with").fill(n.email);
    await signins.getByRole("button", { name: "Add guardian" }).click();
    await expect(signins.getByText(`Added ${n.guardian}.`, { exact: false })).toBeVisible();
    // A guardian added by staff has no password until they choose one from a set-up link.
    await expect(signins.getByRole("row").filter({ hasText: n.email })).toContainText("Hasn't chosen a password yet");
  });

  await test.step("the guardian signs in by a set-up link, and Home shows no money", async () => {
    await context.clearCookies();
    // The welcome that would carry the link is sent by the worker, which a browser run doesn't start: the link is made
    // here as the portal makes one, and opened as the welcome's reader would open it.
    const token = await mintSetupLink(n.email);
    await page.goto(`/sign-in/set-up/${token}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Choose a password");
    const password = randomBytes(24).toString("base64url");
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByLabel("Type it again").fill(password);
    await page.getByRole("button", { name: "Save my password" }).click();
    // One family, so straight to Home (no chooser).
    await page.waitForURL((u) => u.pathname === "/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(n.family);
    await passOffer(page);
    // No money anywhere (as tests/e2e/parent-no-books.spec.ts): no Payments tab, no money box, no "as of" line.
    await expect(page.getByRole("link", { name: "Payments" })).toHaveCount(0);
    const main = page.getByRole("main");
    await expect(main).not.toContainText("Payments as of");
    await expect(box(page, "Total owed")).toHaveCount(0);
    await expect(box(page, "What you owe")).toHaveCount(0);
    await expect(main).not.toContainText("connected your payments");
    await expect(box(page, "Your students")).toContainText(n.student);
  });

  await test.step("Forms lists a form waiting for the family", async () => {
    await page.goto("/forms");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Forms");
    // The seed's season asks Travel consent of every family and Medical release of every student (scripts/seed-e2e.ts),
    // so the new family and its new student have them, waiting; the form asked of another family alone is not here.
    await expect(page.getByRole("main")).toContainText(`the forms for ${n.family}`);
    await expect(box(page, "Your family")).toContainText("Travel consent");
    await expect(box(page, n.student)).toContainText("Medical release");
    await expect(page.getByRole("main")).not.toContainText("Trailer towing agreement");
    const [{ n: opened }] = await sql`SELECT count(*)::int AS n FROM signature_request r JOIN family f ON f.id = r.family_id
      WHERE f.name = ${n.family} AND r.state = 'not_opened'` as unknown as [{ n: number }];
    expect(opened).toBeGreaterThanOrEqual(2);
  });
});
