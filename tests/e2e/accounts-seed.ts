import type postgres from "postgres";
import { generateCertificate } from "../../src/lib/auth/certificate-crypto";
import { createSecretBox } from "../../src/lib/crypto/secret-box";
import { ZELDA_EMAIL } from "./signin-links";

/**
 * Google switched on for parents, from outside src/ (issue #406): the club's app saved and sealed as a save seals it, and
 * the setting the club's switch writes (account-switch.ts). `restore()` puts both back as they were, and removes Zelda's connections (the
 * seed has none).
 */
export const E2E_ACCOUNT = { clientId: "22222222-3333-4444-5555-666666666666.apps.googleusercontent.com", id: "e2e-google-sub-zelda", shown: "zelda.outside@e2e-accounts.example" } as const;
const KEY = "parents.outside_accounts";

export async function googleOnForParents(sql: postgres.Sql): Promise<{ restore: () => Promise<void> }> {
  const apps = await sql`SELECT * FROM auth_provider WHERE key = 'parent-google'`, on = await sql`SELECT * FROM setting WHERE key = ${KEY}`;
  const clear = async () => {
    await sql`DELETE FROM parent_connected_account WHERE parent_id = (SELECT id FROM parent WHERE email = ${ZELDA_EMAIL})`;
    await sql`DELETE FROM auth_provider WHERE key = 'parent-google'`;
    await sql`DELETE FROM setting WHERE key = ${KEY}`;
  };
  await clear();
  const sealed = createSecretBox({ current: process.env.SETTINGS_ENCRYPTION_KEY! }).seal("e2e-secret", "parent-google");
  await sql`INSERT INTO auth_provider (key, config, secret_ciphertext, secret_key_id) VALUES ('parent-google', ${sql.json({ clientId: E2E_ACCOUNT.clientId })}, ${sealed.ciphertext}, ${sealed.keyId})`;
  await sql`INSERT INTO setting (key, value) VALUES (${KEY}, ${sql.json({ google: true, microsoft: false })})`;
  return { restore: async () => {
    await clear();
    if (apps.length > 0) await sql`INSERT INTO auth_provider ${sql(apps)}`;
    if (on.length > 0) await sql`INSERT INTO setting ${sql(on)}`;
  } };
}

/** Microsoft on as well, after googleOnForParents(), whose own `restore()` puts the setting back: its app, and a certificate in use. */
export async function microsoftOnToo(sql: postgres.Sql): Promise<{ restore: () => Promise<void> }> {
  const clear = async () => {
    await sql`DELETE FROM auth_provider WHERE key = 'parent-microsoft'`;
    await sql`DELETE FROM provider_certificate WHERE provider_key = 'parent-microsoft'`;
  };
  await clear();
  const g = await generateCertificate("e2e parents"), id = crypto.randomUUID();
  const key = createSecretBox({ current: process.env.SETTINGS_ENCRYPTION_KEY! }).seal(g.privateKeyPem, `certificate:${id}`);
  await sql`INSERT INTO provider_certificate (id, provider_key, status, certificate_pem, thumbprint_s256, thumbprint_sha1, not_after, private_key_ciphertext, private_key_key_id, activated_at)
    VALUES (${id}, 'parent-microsoft', 'active', ${g.certificatePem}, ${g.thumbprintS256}, ${g.thumbprintSha1}, now() + interval '300 days', ${key.ciphertext}, ${key.keyId}, now())`;
  await sql`INSERT INTO auth_provider (key, config) VALUES ('parent-microsoft', ${sql.json({ tenantId: "7c9e6679-7425-40de-944b-e07fc1f90ae7", clientId: "0f8fad5b-d9cb-469f-a165-70867728950e" })})`;
  await sql`UPDATE setting SET value = ${sql.json({ google: true, microsoft: true })} WHERE key = ${KEY}`;
  return { restore: clear };
}

export async function connectZelda(sql: postgres.Sql): Promise<void> {
  await sql`INSERT INTO parent_connected_account (parent_id, provider, account_id, shown_email, how)
    SELECT id, 'google', ${E2E_ACCOUNT.id}, ${E2E_ACCOUNT.shown}, 'settings' FROM parent WHERE email = ${ZELDA_EMAIL}`;
}
