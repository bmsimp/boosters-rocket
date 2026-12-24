// An Admin's reset of how another staff member signs in (the staff sign-in spec, section 5): everything they sign in with
// goes, and a link to set up a new sign-in is emailed to them. And what the staff home tells other Admins of it, and of an
// Admin let back in from setup (./back-in.ts). Staff only: it reaches any staff member's sign-in. The reason is for staff
// alone, and is kept in the audit row and nowhere else. Server only.
import "server-only";
import { and, count, desc, eq, gt, inArray, isNull, ne, notExists, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { auditLog, staffAuthAccount, staffAuthPasskey, staffAuthSession, staffAuthUser, staffAuthenticator, staffBackupCode, staffUser } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { workingStaffProviders } from "@/lib/auth/providers";
import { mailWorking } from "@/lib/mail/settings";
import { giveBackRateLimit, takeRateLimitPlace } from "@/lib/parents/rate-limit";
import { dropHealthReader } from "@/lib/student-health/readers";
import { holdsAdminRole } from "../roles";
import { holdAdmins, NO_OTHER_ADMIN } from "./last-admin";
import { dropUnusedStaffLinks, emailStaffSetupLink, NO_MAIL } from "./links";
import { holdSwitch } from "./state";
import { anAdminCouldGetIn } from "./ways-in";

const PERMISSION = "Staff.Users.ReadWrite";
export const MOST_STAFF_RESET_REASON = 500;

export type StaffResetOutcome = { ok: true; message: string; status?: "attention" } | { ok: false; errors: string[] };
type Refusal = "invalid" | "own_sign_in" | "mail_not_working" | "rate_limited" | "not_admin" | "portal_signin_off" | "gone" | "turned_off" | "no_sign_in" | "no_other_admin";
const SAID: Record<Refusal, string> = {
  invalid: "Say why, and tick the box once you've called them back on a number the club already has.",
  own_sign_in: "You can't reset your own sign-in. Change it on Your account, or ask another Admin.",
  mail_not_working: NO_MAIL,
  rate_limited: "Their sign-in has been reset several times today. Try again tomorrow.",
  not_admin: "Only an Admin can reset someone's sign-in.",
  portal_signin_off: "Portal sign-in is off, so there is nothing to reset.",
  gone: "That person is no longer on the staff list.",
  turned_off: "Their sign-in is turned off. Turn it back on first.",
  no_sign_in: "They have no sign-in to reset.",
  no_other_admin: NO_OTHER_ADMIN,
};

/** What they had, counted for the audit row before it goes. */
async function had(tx: Tx, userId: string) {
  const n = (r: { n: number }[]) => Number(r[0]?.n ?? 0);
  const passkeys = n(await tx.select({ n: count() }).from(staffAuthPasskey).where(eq(staffAuthPasskey.userId, userId)));
  const sessionsEnded = n(await tx.select({ n: count() }).from(staffAuthSession).where(eq(staffAuthSession.userId, userId)));
  const app = n(await tx.select({ n: count() }).from(staffAuthenticator).where(eq(staffAuthenticator.userId, userId))) > 0;
  const backupCodes = n(await tx.select({ n: count() }).from(staffBackupCode).where(and(eq(staffBackupCode.userId, userId), isNull(staffBackupCode.usedAt))));
  const providers = (await tx.select({ id: staffAuthAccount.providerId }).from(staffAuthAccount).where(eq(staffAuthAccount.userId, userId))).map((a) => String(a.id));
  return { passkeys, password: providers.includes("credential"), app, backupCodes, accounts: providers.filter((p) => p !== "credential"), sessionsEnded };
}

/**
 * The reset. In this order: what was sent (a reason, and the call back confirmed); never one's own; mail working, asked
 * before anything goes since the new link can only be emailed; three a day for one person, a refused press not counted. Then one transaction under the
 * locks every change of who is an Admin takes, so two Admins resetting each other at once can't both go through: the
 * asker still an active Admin, the person with a sign-in and not turned off, and another Admin who could get in. Their
 * sign-in account goes, and with it their sessions, passkeys, password, app, codes, or Microsoft or Google account, with
 * every unused link; they count as not yet signed in, so they stop reading students' health details; their name, email
 * and roles stay. A sign-in, a set-up, a change or a password reset under way finds the account gone. Then the mail with
 * their new set-up link: one that fails leaves the reset as it is, and the answer says so.
 */
export async function resetStaffSignin(staffUserId: string, given: { reason: unknown; calledBack: unknown }, o: { actor: Actor & { id: string }; ip: string | null; now?: Date }): Promise<StaffResetOutcome> {
  const refuse = async (why: Refusal, tx?: Tx): Promise<{ ok: false; errors: string[] }> => {
    await writeAudit({ actor: o.actor, action: "staff.signin.reset_refused", permission: PERMISSION, targetType: "staff_user", targetId: staffUserId, after: { reason: why }, ip: o.ip }, tx);
    return { ok: false, errors: [SAID[why]] };
  };
  const reason = typeof given.reason === "string" ? given.reason.trim() : "";
  if (!reason || reason.length > MOST_STAFF_RESET_REASON || given.calledBack !== true) return refuse("invalid");
  if (staffUserId.toLowerCase() === o.actor.id.toLowerCase()) return refuse("own_sign_in");
  if (!(await mailWorking())) return refuse("mail_not_working");
  const { take, placeId } = await takeRateLimitPlace("staff_reset_person", staffUserId.toLowerCase(), o.now);
  if (take !== "taken") return take === "first_refusal" ? refuse("rate_limited") : { ok: false, errors: [SAID.rate_limited] };
  const done = await db.transaction(async (tx) => {
    await holdAdmins(tx);
    const on = await holdSwitch(tx, "share");
    const [me] = await tx.select({ status: staffUser.status }).from(staffUser).where(eq(staffUser.id, o.actor.id));
    if (me?.status !== "active" || !(await holdsAdminRole(tx, o.actor.id))) return refuse("not_admin", tx);
    if (!on) return refuse("portal_signin_off", tx);
    const [p] = await tx.select().from(staffUser).where(eq(staffUser.id, staffUserId)).for("update");
    if (!p) return refuse("gone", tx);
    if (p.status === "disabled") return refuse("turned_off", tx);
    if (p.authUserId === null) return refuse("no_sign_in", tx);
    if (!(await anAdminCouldGetIn(tx, { providers: await workingStaffProviders(tx), portal: true }, p.id))) return refuse("no_other_admin", tx);
    const removed = await had(tx, p.authUserId);
    const linksRemoved = await dropUnusedStaffLinks(tx, p.id);
    await tx.update(staffUser).set({ authUserId: null, status: "invited", updatedAt: o.now ?? new Date() }).where(eq(staffUser.id, p.id));
    await dropHealthReader(tx, p.id, o);
    // With it any account of the same address that is bound to nobody (a Microsoft or Google sign-in refused before they
    // were on the list): a session it still had would be bound to them by its next page (resolveStaff()).
    const unbound = await tx.delete(staffAuthUser).where(and(sql`lower(${staffAuthUser.email}) = ${p.email.toLowerCase()}`, ne(staffAuthUser.id, p.authUserId),
      notExists(tx.select({ id: staffUser.id }).from(staffUser).where(eq(staffUser.authUserId, staffAuthUser.id))))).returning({ id: staffAuthUser.id });
    await tx.delete(staffAuthUser).where(eq(staffAuthUser.id, p.authUserId));
    await writeAudit({ actor: o.actor, action: "staff.signin.reset", permission: PERMISSION, targetType: "staff_user", targetId: p.id,
      before: { status: p.status }, after: { status: "invited", reason, calledBack: true, ...removed, linksRemoved, ...(unbound.length ? { unusedAccountsRemoved: unbound.length } : {}) }, ip: o.ip }, tx);
    return { ok: true as const, name: p.name, email: p.email };
  });
  if (!done.ok) { await giveBackRateLimit(placeId); return done; } // nothing was reset
  const link = await emailStaffSetupLink(staffUserId, { ...o, afterReset: true }).catch(() => null);
  if (link?.ok) return { ok: true, message: `${done.name}'s sign-in is reset. We've emailed ${done.email} a link to set up a new one. It works for 3 days.` };
  return { ok: true, status: "attention", message: `${done.name}'s sign-in is reset, but the email with their new link didn't go. ${link ? `${link.errors.join(" ")} ` : ""}Use Email a new link on their row to try again.` };
}

/* ---- What other Admins are told ---- */

const SHOWN_MS = 7 * 24 * 60 * 60 * 1000;
const MOST_SHOWN = 50;
/** `by`: who reset it; null for an Admin let back in from setup. Never the reason, which is in the audit log. */
export type RecentStaffReset = { auditId: number; kind: "reset" | "back_in"; by: string | null; staffUserId: string; name: string | null; at: string };

/** The last 7 days' resets but the viewer's own, and the Admins let back in from setup but the viewer, newest first, from the audit log. */
export async function recentStaffResets(viewerStaffId: string, now = new Date()): Promise<{ resets: RecentStaffReset[]; more: boolean }> {
  const by = sql<string | null>`(SELECT b.name FROM staff_user b WHERE b.id::text = ${auditLog.actorId}::text)`;
  const rows = await db.select({ auditId: auditLog.id, action: auditLog.action, by, label: auditLog.actorLabel, id: auditLog.targetId, name: staffUser.name, at: auditLog.at })
    .from(auditLog).leftJoin(staffUser, sql`${staffUser.id}::text = ${auditLog.targetId}`)
    .where(and(inArray(auditLog.action, ["staff.signin.reset", "staff.signin.back_in"]), gt(auditLog.at, new Date(now.getTime() - SHOWN_MS)),
      or(and(eq(auditLog.action, "staff.signin.reset"), ne(auditLog.actorId, viewerStaffId)), and(eq(auditLog.action, "staff.signin.back_in"), ne(auditLog.targetId, viewerStaffId)))))
    .orderBy(desc(auditLog.at), desc(auditLog.id)).limit(MOST_SHOWN + 1);
  return { more: rows.length > MOST_SHOWN, resets: rows.slice(0, MOST_SHOWN).flatMap((r) => (r.id === null ? [] : [{ auditId: Number(r.auditId), kind: r.action === "staff.signin.back_in" ? "back_in" as const : "reset" as const,
    by: r.action === "staff.signin.back_in" ? null : r.by ?? r.label, staffUserId: r.id, name: r.name, at: r.at.toISOString() }])) };
}
