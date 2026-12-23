// How each staff member stands with portal sign-in, for Settings, Staff. Server only.
import "server-only";
import { desc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { staffAuthAccount, staffAuthPasskey, staffSigninToken, staffUser } from "@/lib/db/schema";

/** `passkey`: signs in with one. `password`: signs in with a password and an authenticator app. `noSignIn`: has set nothing up and never signed in. `linkSentAt`: when their last set-up link was emailed. */
export type StaffSignin = { passkey: boolean; password: boolean; noSignIn: boolean; linkSentAt: string | null };

export async function staffSignins(): Promise<Map<string, StaffSignin>> {
  const [people, passkeys, passwords, links] = await Promise.all([
    db.select({ id: staffUser.id, authUserId: staffUser.authUserId }).from(staffUser),
    db.selectDistinct({ id: staffUser.id }).from(staffAuthPasskey).innerJoin(staffUser, eq(staffUser.authUserId, staffAuthPasskey.userId)),
    db.selectDistinct({ id: staffUser.id }).from(staffAuthAccount).innerJoin(staffUser, eq(staffUser.authUserId, staffAuthAccount.userId))
      .where(eq(staffAuthAccount.providerId, "credential")),
    db.select({ id: staffSigninToken.staffUserId, at: staffSigninToken.createdAt }).from(staffSigninToken).orderBy(desc(staffSigninToken.createdAt)),
  ]);
  return new Map(people.map((p) => [p.id, { passkey: passkeys.some((k) => k.id === p.id), password: passwords.some((k) => k.id === p.id), noSignIn: p.authUserId === null,
    linkSentAt: links.find((l) => l.id === p.id)?.at.toISOString() ?? null }]));
}
