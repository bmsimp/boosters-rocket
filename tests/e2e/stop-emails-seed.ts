import { createHmac } from "node:crypto";
import type postgres from "postgres";
import { PARENT_SESSION_TOKEN } from "./parent-session";

/** The seeded parent's own link to stop club message emails, signed as src/lib/parents/message-emails.ts signs one: her record's id, then an HMAC-SHA256 of it keyed with BETTER_AUTH_SECRET. */
export async function stopEmailsToken(sql: postgres.Sql): Promise<string> {
  const [p] = await sql<{ id: string }[]>`SELECT u.parent_id AS id FROM parent_auth_session s JOIN parent_auth_user u ON u.id = s.user_id WHERE s.token = ${PARENT_SESSION_TOKEN}`;
  const id = Buffer.from(p!.id.replaceAll("-", ""), "hex");
  return Buffer.concat([id, createHmac("sha256", process.env.BETTER_AUTH_SECRET!).update("club-message-emails:stop:").update(id).digest()]).toString("base64url");
}
