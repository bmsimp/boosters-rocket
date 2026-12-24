// How each staff member stands with portal sign-in, for Settings, Staff. Server only.
import "server-only";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, healthReader, staffAuthAccount, staffSigninToken, staffUser } from "@/lib/db/schema";
import { lockedOut, passkeyStandings } from "./old-passkeys";

/** `passkey`: signs in with one that works at the portal's address now. `oldPasskeys`: how many they have when none does (./old-passkeys.ts), and `lockedOut`: nothing else lets them in. `password`: signs in with a password and an authenticator app. `account`: signs in with a Microsoft or Google account. `noSignIn`: has set nothing up and never signed in, or was reset.
 * `linkSentAt`: when the set-up link they haven't used was emailed. `wasReset`: an Admin reset their sign-in, and since then they have set nothing up and hold no link. `healthReader`: named to read students' health details, which a reset ends. */
export type StaffSignin = { passkey: boolean; oldPasskeys: number; lockedOut: boolean; password: boolean; account: "Microsoft" | "Google" | null; noSignIn: boolean; linkSentAt: string | null; wasReset: boolean; healthReader: boolean };

export async function staffSignins(): Promise<Map<string, StaffSignin>> {
  const [people, passkeys, accounts, links, resets, readers] = await Promise.all([
    db.select({ id: staffUser.id, authUserId: staffUser.authUserId, status: staffUser.status }).from(staffUser),
    passkeyStandings(),
    db.select({ id: staffUser.id, provider: staffAuthAccount.providerId }).from(staffAuthAccount).innerJoin(staffUser, eq(staffUser.authUserId, staffAuthAccount.userId))
      .where(inArray(staffAuthAccount.providerId, ["credential", "microsoft", "google"])),
    db.select({ id: staffSigninToken.staffUserId, at: staffSigninToken.createdAt }).from(staffSigninToken)
      .where(and(eq(staffSigninToken.purpose, "setup"), isNull(staffSigninToken.usedAt))).orderBy(desc(staffSigninToken.createdAt)),
    // The newest of what gave or took each person's sign-in, by the audit log.
    db.selectDistinctOn([auditLog.targetId], { id: auditLog.targetId, action: auditLog.action, row: auditLog.id }).from(auditLog)
      .where(inArray(auditLog.action, ["staff.signin.reset", "staff.signin.set_up", "staff.signin.back_in", "staff.bind", "staff.portal_signin.off"])).orderBy(auditLog.targetId, desc(auditLog.id)),
    db.select({ id: healthReader.staffUserId }).from(healthReader),
  ]);
  const off = resets.find((r) => r.action === "staff.portal_signin.off")?.row ?? 0;
  const linkOf = (id: string) => links.find((l) => l.id === id)?.at.toISOString() ?? null;
  const has = (id: string, provider: string) => accounts.some((a) => a.id === id && a.provider === provider);
  const passkeyOf = (id: string) => {
    const k = passkeys.get(id);
    return { passkey: k?.here === true, oldPasskeys: k && !k.off && !k.here ? k.old : 0, lockedOut: k !== undefined && !k.off && lockedOut(k) };
  };
  return new Map(people.map((p) => [p.id, { ...passkeyOf(p.id), password: has(p.id, "credential"),
    account: has(p.id, "microsoft") ? "Microsoft" as const : has(p.id, "google") ? "Google" as const : null, noSignIn: p.authUserId === null,
    
    wasReset: p.authUserId === null && p.status !== "disabled" && linkOf(p.id) === null && resets.some((r) => r.id === p.id && r.action === "staff.signin.reset" && r.row > off), healthReader: readers.some((r) => r.id === p.id),
    linkSentAt: linkOf(p.id) }]));
}
