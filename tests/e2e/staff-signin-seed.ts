import { createHmac, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import type postgres from "postgres";
import { layoutProblems, MIN_TARGET } from "./a11y-checks";
import { base32Decode, totp } from "../../src/lib/parents/totp";

/**
 * Staff portal sign-in for a browser spec (slice 1, issue #312): the switch, stored as an installation holds it once an
 * Admin has turned it on; and two made-up people, one with a live set-up link. Everything is taken away after,
 * so the seed is found as it was left. The link is made as src/lib/staff/signin/links.ts makes one.
 */
export const NEWCOMER = "e2e-newcomer@example.org";
export const HOLDER = "e2e-holder@example.org";

export const staffLinkHash = (token: string, purpose: "setup" | "reset" = "setup") => createHmac("sha256", process.env.BETTER_AUTH_SECRET!).update(`staff-signin-link:${purpose}:${token}`).digest("hex");

export async function portalSigninOn(sql: postgres.Sql): Promise<void> {
  await sql`INSERT INTO setting (key, value) VALUES ('staff.portal_signin', ${sql.json({ on: true })}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
}

export async function removeStaffSignin(sql: postgres.Sql): Promise<void> {
  await sql`DELETE FROM setting WHERE key = 'staff.portal_signin'`;
  await sql`DELETE FROM staff_auth_passkey WHERE id = 'e2e-admin-key'`;
  await sql`DELETE FROM staff_auth_user WHERE id IN (SELECT auth_user_id FROM staff_user WHERE email IN (${NEWCOMER}, ${HOLDER}))`;
  await sql`DELETE FROM staff_user WHERE email IN (${NEWCOMER}, ${HOLDER})`;
  await sql`DELETE FROM rate_limit_event WHERE kind LIKE 'staff\\_%'`;
  // Else the staff home would tell the seed's Admin of an Admin let back in for the rest of the run.
  await sql`DELETE FROM audit_log WHERE action = 'staff.signin.back_in'`;
}

/** The page as it is now: axe finds nothing, and nothing is cut off, overlapping or too small to press. */
export async function looksRight(page: Page): Promise<void> {
  // A button fades from its busy look to its own: its colors are measured once it is there.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  // An open dialog lies over the page on purpose, so the page's end and the tab bar under it are no finding.
  const open = (await page.locator("dialog:modal").count()) > 0;
  expect((await page.evaluate(layoutProblems, MIN_TARGET)).filter((p) => !(open && /still under .*dialog|nav\.tabs/.test(p.problem)))).toEqual([]);
}

/** The seed's own Admin with a passkey (one no browser holds): their session alone is no way to sign in, and a reset needs an Admin who has one. */
export const seededAdminWithPasskey = (sql: postgres.Sql, origin: string) => sql`INSERT INTO staff_auth_passkey (id, user_id, credential_id, public_key, counter, device_type, backed_up, origin)
  SELECT 'e2e-admin-key', user_id, 'e2e-admin-credential', 'none', 0, 'multiDevice', true, ${origin} FROM staff_auth_session WHERE id = 'e2e-staff-session' ON CONFLICT DO NOTHING`;

/** The holder of a passkey, an Admin too. */
export const holderIsAdmin = (sql: postgres.Sql) => sql`INSERT INTO role_assignment (role_id, staff_user_id) SELECT r.id, s.id FROM role r, staff_user s WHERE r.key = 'admin' AND s.email = ${HOLDER} ON CONFLICT DO NOTHING`;

/** Setup reopened from the server, as its script does it, and this browser let in with the code. Put it back with finishSetup(). */
export async function reopenSetup(page: Page): Promise<void> {
  const out = execFileSync("node", ["scripts/setup-code.mjs", "--reopen"], { encoding: "utf8", env: process.env });
  await page.goto("/setup");
  await page.getByLabel("Setup code").fill(/Setup code: (\S+)/.exec(out)![1]!);
  await page.getByRole("button", { name: "Unlock" }).click();
  await page.getByRole("heading", { level: 2, name: /^Step \d: / }).waitFor();
}
/** Setup finished, as the seed has it, whatever a test left: every other page is sent to it while it is open. */
export async function finishSetup(sql: postgres.Sql): Promise<void> {
  await sql`UPDATE setting SET value = ${sql.json({ status: "finished", step: "admin", adminEmail: null, finishedAt: "2026-11-08T00:00:00Z" })} WHERE key = 'setup.state'`;
  await sql`DELETE FROM setting WHERE key = 'setup.code'`;
}

/** A live link for the newcomer to choose a new password with: its token. */
export async function resetLinkFor(sql: postgres.Sql): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await sql`INSERT INTO staff_signin_token (purpose, staff_user_id, token_hash, expires_at) SELECT 'reset', id, ${staffLinkHash(token, "reset")}, now() + interval '1 hour' FROM staff_user WHERE email = ${NEWCOMER}`;
  return token;
}

/** The newcomer, on the staff list with no sign-in, and a live link of theirs: its token. */
export async function newcomerWithLink(sql: postgres.Sql): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const [p] = await sql`INSERT INTO staff_user (email, name, status) VALUES (${NEWCOMER}, 'Noor Newcomer', 'invited') RETURNING id`;
  await sql`INSERT INTO staff_signin_token (purpose, staff_user_id, token_hash, expires_at) VALUES ('setup', ${p!.id}, ${staffLinkHash(token)}, now() + interval '3 days')`;
  return token;
}

/** What the app shows for the key on the page: this 30 seconds' code, or `steps` from now. */
export const staffAppCode = (key: string, steps = 0) => totp(base32Decode(key.replace(/ /g, ""))!, Date.now() + steps * 30_000);
export const NEWCOMER_PASSWORD = "seven brass lanterns uphill";

/** Someone who signs in with a passkey already (one no browser holds). */
export async function holderOfAPasskey(sql: postgres.Sql, origin: string): Promise<void> {
  await sql`INSERT INTO staff_auth_user (id, name, email, email_verified) VALUES ('e2e-holder', 'Hollis Holder', ${HOLDER}, false)`;
  await sql`INSERT INTO staff_auth_passkey (id, user_id, credential_id, public_key, counter, device_type, backed_up, origin)
    VALUES ('e2e-holder-key', 'e2e-holder', 'e2e-holder-credential', 'none', 0, 'multiDevice', true, ${origin})`;
  await sql`INSERT INTO staff_user (email, name, status, auth_user_id) VALUES (${HOLDER}, 'Hollis Holder', 'active', 'e2e-holder')`;
}

/** The seed's own staff member (signed in by the staff cookie), as someone whose account is Google's; and as it was. */
export async function seededStaffWithGoogle(sql: postgres.Sql): Promise<void> {
  await sql`INSERT INTO staff_auth_account (id, account_id, provider_id, user_id) SELECT 'e2e-google', 'e2e-google', 'google', user_id FROM staff_auth_session WHERE id = 'e2e-staff-session' ON CONFLICT DO NOTHING`;
}
export const seededStaffWithoutGoogle = (sql: postgres.Sql) => sql`DELETE FROM staff_auth_account WHERE id = 'e2e-google'`;

/** The newcomer sets up a password and an app from their link, and signs in: the app's key, and the backup codes. */
export async function newcomerSignsIn(page: Page, token: string): Promise<{ key: string; codes: string[] }> {
  const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await page.goto(`/staff/sign-in/set-up/${token}`);
  await press("Use a password instead");
  await page.getByLabel("Password", { exact: true }).fill(NEWCOMER_PASSWORD);
  await page.getByLabel("Type it again").fill(NEWCOMER_PASSWORD);
  await press("Set up my authenticator app");
  const key = (await page.locator(".app-key").textContent())!;
  await page.getByLabel("Code from your authenticator app").fill(staffAppCode(key));
  await press("Finish setting up");
  await page.locator(".backup-codes").waitFor();
  const codes = await page.locator(".backup-codes code").allTextContents();
  await page.goto("/staff/sign-in");
  await page.getByLabel("Email").fill(NEWCOMER);
  await page.getByLabel("Password", { exact: true }).fill(NEWCOMER_PASSWORD);
  await press("Sign in");
  await page.getByLabel("Code", { exact: true }).fill(codes[0]!);
  await press("Confirm");
  await page.waitForURL(/\/staff$/);
  return { key, codes };
}
