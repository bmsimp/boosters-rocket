import { createHmac, randomBytes } from "node:crypto";
import type postgres from "postgres";
import { base32Decode, totp } from "../../src/lib/parents/totp";

/**
 * Staff portal sign-in for a browser spec (slice 1, issue #312): the switch, stored as an installation holds it, since no
 * release lets it be turned on yet; and two made-up people, one with a live set-up link. Everything is taken away after,
 * so the seed is found as it was left. The link is made as src/lib/staff/signin/links.ts makes one.
 */
export const NEWCOMER = "e2e-newcomer@example.org";
export const HOLDER = "e2e-holder@example.org";

export const staffLinkHash = (token: string) => createHmac("sha256", process.env.BETTER_AUTH_SECRET!).update(`staff-signin-link:setup:${token}`).digest("hex");

export async function portalSigninOn(sql: postgres.Sql): Promise<void> {
  await sql`INSERT INTO setting (key, value) VALUES ('staff.portal_signin', ${sql.json({ on: true })}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
}

export async function removeStaffSignin(sql: postgres.Sql): Promise<void> {
  await sql`DELETE FROM setting WHERE key = 'staff.portal_signin'`;
  await sql`DELETE FROM staff_auth_user WHERE id IN (SELECT auth_user_id FROM staff_user WHERE email IN (${NEWCOMER}, ${HOLDER}))`;
  await sql`DELETE FROM staff_user WHERE email IN (${NEWCOMER}, ${HOLDER})`;
  await sql`DELETE FROM rate_limit_event WHERE kind LIKE 'staff\\_%'`;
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
