// Whether taking the Admin role from someone, or turning their sign-in off, would leave no Admin who could get in (the
// staff sign-in spec, rule 5). Server only.
import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { lockAdmins } from "@/lib/auth/bootstrap";
import { workingStaffProviders } from "@/lib/auth/providers";
import { holdSwitch } from "./state";
import { anAdminCouldGetIn } from "./ways-in";

export const NO_OTHER_ADMIN = "No other Admin could sign in after this. Another Admin has to sign in once first.";

/** The locks a change of who is an Admin takes, in the order of ./state.ts: it may ask which providers work. */
export async function holdAdmins(tx: Tx): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('booster.auth_provider'))`);
  await lockAdmins(tx);
}

/**
 * Asked while portal sign-in is on, since only then can an Admin's way in have gone with a provider or be a passkey;
 * while it is off the count of active Admins decides alone, as it always has. True only when this person is the last
 * who could get in, so someone who couldn't is never kept an Admin for it. In the caller's transaction, after holdAdmins().
 */
export async function isLastWhoCouldGetIn(tx: Tx, staffUserId: string): Promise<boolean> {
  if (!(await holdSwitch(tx, "share"))) return false;
  const ways = { providers: await workingStaffProviders(tx), portal: true };
  return (await anAdminCouldGetIn(tx, ways)) && !(await anAdminCouldGetIn(tx, ways, staffUserId));
}
