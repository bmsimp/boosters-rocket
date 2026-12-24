// Whether portal sign-in is on, and the lock everything that depends on it takes. The switch itself is ./switch.ts.
// Server only.
import "server-only";
import { eq, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { setting, staffAuthAccount, staffAuthPasskey } from "@/lib/db/schema";

/** The setting: `{ on: true }` while it is on. Nothing stored, or anything else, is off. A new club's setup stores it on (./switch.ts). */
export const PORTAL_SIGNIN_SETTING = "staff.portal_signin";

export async function portalSigninOn(q: Pick<typeof db, "select"> = db): Promise<boolean> {
  const [row] = await q.select({ value: setting.value }).from(setting).where(eq(setting.key, PORTAL_SIGNIN_SETTING));
  return (row?.value as { on?: unknown } | null | undefined)?.on === true;
}

/**
 * Holds the switch where it is until the transaction ends. A set-up, a sign-in and a link's sending share it; turning it
 * on or off takes it alone, so none of them can finish against a switch that is being turned off. Locks are taken in one
 * order: `booster.auth_provider`, `booster.admins`, this, `booster.bootstrap_admin`, `booster.setup`, the person's
 * `staff_user` row, then their links.
 */
export async function holdSwitch(tx: Tx, how: "share" | "alone"): Promise<boolean> {
  await tx.execute(how === "alone" ? sql`SELECT pg_advisory_xact_lock(hashtext('booster.staff_portal_signin'))`
    : sql`SELECT pg_advisory_xact_lock_shared(hashtext('booster.staff_portal_signin'))`);
  return portalSigninOn(tx);
}

/**
 * Whether a sign-in account is portal sign-in's: it holds a passkey, or a password (which is only ever made with an
 * authenticator app, ./setup-password.ts). `userId` is a `staff_auth_user` id, such as `staff_user.auth_user_id`.
 */
export const isPortalAccount = (userId: SQLWrapper | string): SQL<boolean> => sql<boolean>`(${userId} IN (SELECT ${staffAuthPasskey.userId} FROM ${staffAuthPasskey})
  OR ${userId} IN (SELECT ${staffAuthAccount.userId} FROM ${staffAuthAccount} WHERE ${staffAuthAccount.providerId} = 'credential'))`;
