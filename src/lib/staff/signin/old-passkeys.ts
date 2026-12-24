// Staff passkeys and the portal's address (the staff sign-in spec, section 8): a passkey works only at the address it was
// made at, so a change of address stops every one. Who has one that stopped, who has nothing else to get in with, and whom
// another change would lock out. Settings, Staff's rows and Health's counts read the same answer, so they can't disagree.
// Counts and ids alone: it names nobody and writes nothing. Staff only. Server only.
import "server-only";
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { staffAuthPasskey, staffUser } from "@/lib/db/schema";
import { passkeyOrigin } from "@/lib/auth/passkey-origin";
import { portalSigninOn } from "./state";
import { portalWaysIn } from "./ways-in";

/** `old`: their passkeys made at another address, or at one never recorded. `here`: whether one was made at the portal's address now. `password`: whether a password with an app the portal can open lets them in. */
export type PasskeyStanding = { old: number; here: boolean; password: boolean };

/** Whether a passkey that stopped working was all they had to sign in with. */
export const lockedOut = (s: PasskeyStanding): boolean => s.old > 0 && !s.here && !s.password;

/** How each staff member who has a passkey stands, by `staff_user` id. A person with a passkey has no Microsoft or Google account here: one kind of sign-in each. */
export async function passkeyStandings(): Promise<Map<string, PasskeyStanding & { off: boolean }>> {
  const ways = await portalWaysIn(db);
  const rows = await db.select({ id: staffUser.id, status: staffUser.status,
    old: sql<number>`count(*) FILTER (WHERE ${staffAuthPasskey.origin} IS DISTINCT FROM ${passkeyOrigin()})`.mapWith(Number),
    here: ways.passkey(staffUser.authUserId), password: ways.password(staffUser.authUserId) })
    .from(staffUser).innerJoin(staffAuthPasskey, eq(staffAuthPasskey.userId, staffUser.authUserId)).groupBy(staffUser.id);
  return new Map(rows.map(({ id, status, ...s }) => [id, { ...s, off: status === "disabled" }]));
}

/** `passkeys` that stopped working, of `people`, of whom `lockedOut` have no other way in; and `onlyHere`, how many have nothing but a passkey made at the address now. Nobody whose sign-in is turned off counts. */
export type StaffPasskeyCounts = { passkeys: number; people: number; lockedOut: number; onlyHere: number };

/** The counts for Health, or null while portal sign-in is off. */
export async function staffPasskeyCounts(): Promise<StaffPasskeyCounts | null> {
  if (!(await portalSigninOn())) return null;
  const all = [...(await passkeyStandings()).values()].filter((s) => !s.off), old = all.filter((s) => s.old > 0);
  return { passkeys: old.reduce((sum, s) => sum + s.old, 0), people: old.length, lockedOut: old.filter(lockedOut).length,
    onlyHere: all.filter((s) => s.here && !s.password).length };
}
