// The one way a portal sign-in to the staff side is finished (the staff sign-in spec, section 8), as the parents' is by
// parent-signin-finish.ts and with none of its code. Nothing else makes such a session or sets its cookie:
// tests/unit/staff-one-way-in.test.ts reads every source file for it. The staff instance refuses every session made
// outside this scope except one from Microsoft's or Google's own return (mayMakeStaffSession(), below). Server only.
import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { and, eq } from "drizzle-orm";
import type { GenericEndpointContext } from "better-auth";
import { setSessionCookie } from "better-auth/cookies";
import { db } from "@/lib/db/client";
import { staffAuthUser } from "@/lib/db/schema";
import { refuseGoneAccount, staffSigninStands, type StaffProof } from "@/lib/staff/signin/signin-stands";
import { isPortalAccount } from "@/lib/staff/signin/state";

const finishing = new AsyncLocalStorage<true>();
/** Whether the session being made or recorded now is this finish's own. */
export const isStaffFinishing = (): boolean => finishing.getStore() === true;

type HookContext = { path?: string; params?: unknown } | null | undefined;
/**
 * The staff instance's `session.create.before`: this finish's session, or one Microsoft's or Google's own return makes
 * (`/callback/microsoft`, `/callback/google`) for an account with no passkey and no password here, since a person has one
 * kind of sign-in. Any other, an ID token posted to /sign-in/social and the passkey library's own among them, is refused before
 * a row exists.
 */
export async function mayMakeStaffSession(userId: string, ctx: HookContext): Promise<boolean> {
  if (isStaffFinishing()) return true;
  const provider = (ctx?.params as { id?: unknown } | undefined)?.id;
  if (ctx?.path !== "/callback/:id" || (provider !== "microsoft" && provider !== "google")) return false;
  const [portal] = await db.select({ id: staffAuthUser.id }).from(staffAuthUser).where(and(eq(staffAuthUser.id, userId), isPortalAccount(staffAuthUser.id)));
  return portal === undefined;
}

/**
 * Finishes a sign-in whose passkey, or password and second step, have been checked, in this order: the session is made;
 * then staffSigninStands() reads again, under the person's row, that portal sign-in is on, the person is active and what
 * they proved still stands, and writes the sign-in's audit row; only then is the cookie set. Refused, or failed, the session is deleted and no cookie
 * is set.
 */
export async function finishStaffSignin(ctx: GenericEndpointContext, proof: StaffProof, ip: string | null): Promise<boolean> {
  const user = await ctx.context.internalAdapter.findUserById(proof.authUserId);
  if (!user) return refuseGoneAccount(proof, ip);
  let session;
  try {
    session = await finishing.run(true, () => ctx.context.internalAdapter.createSession(user.id));
  } catch (e) {
    // The account went between the two reads (portal sign-in was turned off): refused. Anything else is a failure.
    if (await ctx.context.internalAdapter.findUserById(proof.authUserId)) throw e;
    return refuseGoneAccount(proof, ip);
  }
  let stands = false;
  try {
    stands = await staffSigninStands(proof, session.id, ip);
  } finally {
    if (!stands) await ctx.context.internalAdapter.deleteSession(session.token);
  }
  if (!stands) return false;
  await setSessionCookie(ctx, { session, user });
  return true;
}
