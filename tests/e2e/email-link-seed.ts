import { createHmac, randomBytes } from "node:crypto";
import type postgres from "postgres";

/**
 * A parent whose sign-in email staff change (src/lib/parents/staff-email-change.ts, issue #192): a person of their own,
 * never Zelda, since a confirmed change ends every session and device its person holds, the one every later spec signs
 * in with among them. They are a guardian in the Second Family, with no record in the books, so nothing is queued.
 * Whoever makes them removes them (removeMover()), and the seed is as it was.
 */
export const MOVER = { name: "Morgan Vale", email: "morgan.vale@e2e-moving.example", newEmail: "morgan.new@e2e-moving.example" } as const;

export async function removeMover(sql: postgres.Sql): Promise<void> {
  await sql.begin(async (tx) => {
    for (const p of await tx<{ id: string }[]>`SELECT id FROM parent WHERE email IN (${MOVER.email}, ${MOVER.newEmail})`) {
      await tx`DELETE FROM guardian WHERE parent_id = ${p.id}`;
      await tx`DELETE FROM parent WHERE id = ${p.id}`;
    }
  });
}

/** Makes them afresh and returns their id: `setUp` gives them a password (no one can type it: it is not a real hash). */
export async function makeMover(sql: postgres.Sql, o: { setUp: boolean }): Promise<string> {
  await removeMover(sql);
  const [f] = await sql<{ family_id: string }[]>`SELECT family_id FROM accounting_link WHERE customer_id = 'E2E-FAMILY-2' AND family_id IS NOT NULL`;
  const [p] = await sql<{ id: string }[]>`INSERT INTO parent (name, email) VALUES (${MOVER.name}, ${MOVER.email}) RETURNING id`;
  const user = `e2e-mover-${p!.id}`;
  await sql`INSERT INTO parent_auth_user (id, name, email, email_verified, parent_id) VALUES (${user}, ${MOVER.name}, ${MOVER.email}, true, ${p!.id})`;
  await sql`INSERT INTO guardian (family_id, parent_id, is_primary, status) VALUES (${f!.family_id}, ${p!.id}, false, 'active')`;
  if (o.setUp) await sql`INSERT INTO parent_auth_account (id, account_id, provider_id, user_id, password, updated_at) VALUES (${user}, ${user}, 'credential', ${user}, 'no-password', now())`;
  return p!.id;
}

/**
 * A link staff asked for, for this person, in place of any other: its token, stored as src/lib/parents/email-link.ts
 * stores it, an HMAC-SHA256 keyed with BETTER_AUTH_SECRET over `email-link:<token>`. Who asked is nobody's id: the page
 * shows nothing of it.
 */
export async function mintMoverLink(sql: postgres.Sql, parentId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const hash = createHmac("sha256", process.env.BETTER_AUTH_SECRET!).update(`email-link:${token}`).digest("hex");
  await sql`DELETE FROM parent_email_change WHERE parent_id = ${parentId}`;
  await sql`INSERT INTO parent_email_change (parent_id, asked_by_staff, new_email, token_hash, expires_at)
            VALUES (${parentId}, '00000000-0000-4000-8000-000000000001', ${MOVER.newEmail}, ${hash}, now() + interval '1 day')`;
  return token;
}
