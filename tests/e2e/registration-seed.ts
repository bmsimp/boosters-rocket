import { createHmac, randomBytes } from "node:crypto";
import type postgres from "postgres";
import { createSecretBox } from "../../src/lib/crypto/secret-box";

/**
 * A new family's registration (issue #284) as scripts/seed-e2e.ts stores it, waiting for staff. No spec answers it, so
 * both passes of a run find it; one that needs a registration to answer makes its own.
 */
export const E2E_REGISTRATION = { id: "9a4d0000-0000-4000-8000-0000000000b1", name: "Isolde Farrow", familyName: "Farrow Family", email: "isolde@e2e-registered.example",
  otherName: "Lysander Farrow", otherEmail: "lysander@e2e-registered.example", students: ["Peregrine Farrow", "Clementine Farrow"] } as const;

const token = () => randomBytes(32).toString("base64url");
/** As src/lib/registration/ stores a link: an HMAC-SHA256 keyed with BETTER_AUTH_SECRET, under the link's own name. */
const hashed = (name: "registration-link" | "registration-ask", t: string) => createHmac("sha256", process.env.BETTER_AUTH_SECRET!).update(`${name}:${t}`).digest("hex");

/** Registration on, as an Admin's press leaves it, and the welcomes it needs (the seed has them off): the club's token. */
export async function registrationOn(sql: postgres.Sql): Promise<string> {
  const t = token();
  const sealed = createSecretBox({ current: process.env.SETTINGS_ENCRYPTION_KEY! }).seal(t, "setting:registration.link");
  const until = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  await welcomes(sql, true);
  await sql`INSERT INTO setting (key, value) VALUES ('registration.link', ${sql.json({ hash: hashed("registration-link", t), ciphertext: sealed.ciphertext, keyId: sealed.keyId, until })})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  return t;
}
export const welcomes = (sql: postgres.Sql, on: boolean) => sql`UPDATE setting SET value = jsonb_set(value, '{welcome}', ${sql.json(on)}) WHERE key = 'parents.settings'`;

/** The token of a link mailed to this address, good for a day. */
export async function mintAskLink(sql: postgres.Sql, email = "newcomer@e2e-registered.example"): Promise<string> {
  const t = token();
  await sql`INSERT INTO registration_ask (email, token_hash, expires_at) VALUES (${email}, ${hashed("registration-ask", t)}, now() + interval '1 day')`;
  return t;
}

/** Registration as the seed has it: off, no link waiting, no count, and the one registration seeded. */
export async function clearRegistrations(sql: postgres.Sql): Promise<void> {
  await sql`DELETE FROM setting WHERE key = 'registration.link'`;
  await welcomes(sql, false);
  await sql`DELETE FROM registration_ask`;
  await sql`DELETE FROM registration WHERE id <> ${E2E_REGISTRATION.id}`;
  await sql`DELETE FROM rate_limit_event WHERE kind LIKE 'register_%'`;
}
