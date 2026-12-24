// Choosing a new password from its emailed link (the staff sign-in spec, section 5). The app, the backup codes and the
// passkeys stay, every session ends, and nobody is signed in: the person signs in next with the new password and their
// app. Server only.
import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { staffAuthAccount, staffAuthSession, staffSigninToken, staffUser } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { STAFF_SIGNIN_COPY as COPY } from "./copy";
import { dropUnusedStaffLinks, staffResetVerdict } from "./links";
import { breachSaid, readNewStaffPassword } from "./new-password";
import { refuseSetUp, takeStaffLink, type SetUpResult } from "./setup";
import { holdSwitch } from "./state";

/**
 * In this order: the limits and the link, as a set-up link's; the new password (readNewStaffPassword()); then, in one
 * transaction holding the switch, the person's row and the link, still good: the hash in the old one's row, whose new
 * time refuses a sign-in waiting on the old password; every session ended; the link spent and their other unused ones
 * gone; and the audit row, which also refuses a sign-in finishing at that moment (newestSignedOut(), ./signin-stands.ts).
 */
export async function resetStaffPassword(token: unknown, password: unknown, again: unknown, o: { ip: string | null; now?: Date }): Promise<SetUpResult> {
  const now = o.now ?? new Date();
  const link = await takeStaffLink(token, { ip: o.ip, now }, "reset");
  if (!link.ok) return link;
  const refuse = (reason: string, said: string) => refuseSetUp(reason, link.who, said, o.ip, {}, "reset");
  const chosen = await readNewStaffPassword(password, again, COPY.setUpFailed);
  if (!chosen.ok) return refuse(chosen.reason, chosen.said);
  const refused = await db.transaction(async (tx): Promise<string | null> => {
    await holdSwitch(tx, "share");
    const [p] = await tx.select({ authUserId: staffUser.authUserId }).from(staffUser).where(eq(staffUser.id, link.who.id)).for("update");
    const live = await staffResetVerdict(link.hash, { now, tx, lock: true });
    if (!live.ok) return live.reason;
    const userId = p!.authUserId!; // the verdict read their password through it
    await tx.update(staffAuthAccount).set({ password: chosen.hash, updatedAt: now }).where(and(eq(staffAuthAccount.userId, userId), eq(staffAuthAccount.providerId, "credential")));
    const ended = await tx.delete(staffAuthSession).where(eq(staffAuthSession.userId, userId)).returning({ id: staffAuthSession.id });
    await tx.update(staffSigninToken).set({ usedAt: now }).where(eq(staffSigninToken.id, live.link.id));
    await dropUnusedStaffLinks(tx, link.who.id);
    await writeAudit({ actor: { door: "staff", id: link.who.id, label: live.link.email }, action: "staff.signin.password_reset", targetType: "staff_user", targetId: link.who.id,
      after: { ...breachSaid(chosen.notChecked), sessionsEnded: ended.length }, ip: o.ip }, tx);
    return null;
  }).catch(() => { throw new Error("staff_password_reset_store_failed"); }); // a failed query's error carries the hash
  return refused ? refuse(refused, COPY.resetNoGood) : { ok: true, message: COPY.resetDone };
}
