// Whether an Admin could still get in (the staff sign-in spec, rule 5 and section 7): what turning portal sign-in off,
// and removing Microsoft or Google, ask first. Server only.
import "server-only";
import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { db, Tx } from "@/lib/db/client";
import { passkeyOrigin } from "@/lib/auth/passkey-origin";
import { secretBox } from "@/lib/crypto/secret-box";
import { staffAuthenticator } from "@/lib/db/schema";

export type OutsideAccount = "microsoft" | "google";

/**
 * What lets a sign-in account in through portal sign-in now, as conditions on its `staff_auth_user` id: a passkey made at
 * the portal's address now, or a password with an authenticator app whose secret the portal can still open. The one rule,
 * for the last Admin below and for the counts after a change of address (./old-passkeys.ts).
 */
export async function portalWaysIn(q: Pick<typeof db, "selectDistinct">): Promise<Record<"passkey" | "password", (userId: SQLWrapper) => SQL<boolean>>> {
  const sealedWith = await q.selectDistinct({ keyId: staffAuthenticator.secretKeyId }).from(staffAuthenticator);
  const opens = sealedWith.map((r) => r.keyId).filter((id) => secretBox().hasKey(id)).join(",");
  return {
    passkey: (userId) => sql<boolean>`EXISTS (SELECT 1 FROM staff_auth_passkey p WHERE p.user_id = ${userId} AND p.origin = ${passkeyOrigin()})`,
    password: (userId) => sql<boolean>`EXISTS (SELECT 1 FROM staff_auth_account a JOIN staff_authenticator t ON t.user_id = a.user_id
        WHERE a.user_id = ${userId} AND a.provider_id = 'credential' AND a.password IS NOT NULL AND t.secret_key_id = ANY(string_to_array(${opens}, ',')))`,
  };
}

/**
 * Whether any active Admin could sign in with only these ways left: `providers`, the outside accounts that still work,
 * and `portal`, whether portal sign-in is on. Only a sign-in the Admin has already used or set up counts: an account
 * of one of those providers bound to them, a passkey made at the portal's address now, or a password with an
 * authenticator app whose secret the portal can still open. An Admin who was added and never signed in doesn't count, nor one whose account is the other provider's, since the portal never moves a person
 * from one account to another by itself. `without` leaves one
 * person out: whether any other Admin could. In the caller's transaction, holding `booster.admins`.
 */
export async function anAdminCouldGetIn(tx: Tx, left: { providers: OutsideAccount[]; portal: boolean }, without: string | null = null): Promise<boolean> {
  const ways = await portalWaysIn(tx), account = sql`s.auth_user_id`;
  const rows = await tx.execute(sql`SELECT 1 FROM staff_user s
    JOIN role_assignment ra ON ra.staff_user_id = s.id JOIN role r ON r.id = ra.role_id AND r.key = 'admin'
    WHERE s.status = 'active' AND s.auth_user_id IS NOT NULL AND s.id IS DISTINCT FROM ${without}::uuid AND (
      EXISTS (SELECT 1 FROM staff_auth_account a WHERE a.user_id = s.auth_user_id
        AND ((a.provider_id = 'microsoft' AND ${left.providers.includes("microsoft")}::boolean) OR (a.provider_id = 'google' AND ${left.providers.includes("google")}::boolean)))
      OR (${left.portal}::boolean AND (${ways.passkey(account)} OR ${ways.password(account)})))
    LIMIT 1`);
  return Array.from(rows as ArrayLike<unknown>).length > 0;
}
