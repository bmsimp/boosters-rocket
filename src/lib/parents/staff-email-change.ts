// Staff only (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): staff change a parent's sign-in email from
// the parent's page (issue #192; open questions 8, 22 and 36 of the app-owned families spec). It reads and changes any
// person's sign-in address and can name who else holds one. Two ways, by whether the person has ever set up their
// sign-in: at once when they never have (changeEmailAtOnce()), and otherwise by a link the new address confirms with no
// session (askEmailChange(), then ./email-link.ts). The reason staff give is for staff: it is in the ask's audit row and
// nowhere else, in no mail and on no parent's page.
import "server-only";
import { randomBytes } from "node:crypto";
import { and, eq, gt, inArray, isNotNull, isNull } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { auditLog, parent, parentAuthAccount, parentAuthSession, parentAuthUser, parentEmailChange } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { normalizeEmail } from "@/lib/email";
import { currentBrand, sendMail } from "@/lib/mail/send";
import { staffEmailConfirmMessage, staffEmailNoticeMessage } from "@/lib/mail/messages";
import { holderOf, moveSigninEmail } from "./email-address";
import { EMAIL_CHANGE_TTL_MS } from "./email-change";
import { emailLinkAddress, hashEmailLinkToken } from "./email-link";
import { hasSecondFactor } from "./passkeys";
import type { StaffOp } from "./people";
import { takeRateLimit } from "./rate-limit";
import { enterableGuardianRows, lockEmail } from "./sessions";
import { getParentSettings, holdParentSettings, parentDoorClosed, type ParentSettings } from "./settings";
import { LINK_TOKEN_BYTES } from "./signin-links";

/** The most a reason may hold, as a reset's (signin-reset.ts). */
export const MOST_EMAIL_REASON = 500;

type Reader = Pick<typeof db, "select">;

/**
 * Whether the person has ever set up their sign-in (the owner's decision 2 of issue #192): a password, a passkey or an
 * authenticator app in force, or a sign-in at any time. What is gone now is told by its audit row, which nothing deletes:
 * `signin`, or `parent.password.set` or `parent.account.connected`, since a parent of several families who stopped at the
 * chooser, or whose sign-in failed after either, has no `signin` row, and a reset takes what they chose and their session. A session still there counts too.
 */
async function hasSetUp(q: Reader, parentId: string): Promise<boolean> {
  if (await hasSecondFactor(parentId, q)) return true;
  const [password] = await q.select({ id: parentAuthAccount.id }).from(parentAuthAccount).innerJoin(parentAuthUser, eq(parentAuthUser.id, parentAuthAccount.userId))
    .where(and(eq(parentAuthUser.parentId, parentId), eq(parentAuthAccount.providerId, "credential"))).limit(1);
  if (password) return true;
  const [session] = await q.select({ id: parentAuthSession.id }).from(parentAuthSession).innerJoin(parentAuthUser, eq(parentAuthUser.id, parentAuthSession.userId))
    .where(eq(parentAuthUser.parentId, parentId)).limit(1);
  if (session) return true;
  const [before] = await q.select({ id: auditLog.id }).from(auditLog)
    .where(and(inArray(auditLog.action, ["signin", "parent.password.set", "parent.account.connected"]), eq(auditLog.door, "parent"), eq(auditLog.targetId, parentId))).limit(1);
  return before !== undefined;
}

/** What the card on the parent's page is drawn from: whether they ever set up, and the change staff asked for that still waits. */
export type SigninEmailState = { setUp: boolean; waiting: { newEmail: string; until: string } | null };
export async function signinEmailState(parentId: string): Promise<SigninEmailState> {
  const [setUp, [row]] = await Promise.all([
    hasSetUp(db, parentId),
    db.select({ newEmail: parentEmailChange.newEmail, expiresAt: parentEmailChange.expiresAt }).from(parentEmailChange)
      .where(and(eq(parentEmailChange.parentId, parentId), isNotNull(parentEmailChange.askedByStaff), isNull(parentEmailChange.usedAt), gt(parentEmailChange.expiresAt, new Date()))),
  ]);
  return { setUp, waiting: row ? { newEmail: row.newEmail, until: row.expiresAt.toISOString() } : null };
}

/**
 * Why nothing was changed: the address isn't one (`invalid_email`); the box isn't ticked or there is no reason
 * (`invalid`); too many in an hour (`rate_limited`); the person isn't there (`not_found`), is blocked, or can't sign in to
 * any family (`no_access`); parent sign-ins are off, for a change by link (`signins_off`); the club is at Strict, the
 * person has set up and the staff member may not reset a sign-in (`needs_admin`); the person has set up since the page
 * was drawn, or the request is gone (`stale`: reload); it is the address they have (`same`); or another person signs in
 * with it (`taken`, with their name). Each is audited `parent.email.staff_refused`; a full hour once, as every limit is.
 */
export type EmailRefusal = "invalid_email" | "invalid" | "rate_limited" | "not_found" | "blocked" | "no_access" | "signins_off" | "needs_admin" | "stale" | "same";
export type EmailRefused = { ok: false; reason: EmailRefusal } | { ok: false; reason: "taken"; name: string };
/** The staff member, and whether they hold `Parents.SignInReset.ReadWrite`, which a change at Strict needs for a person who has set up (decision 4). */
export type EmailOp = StaffOp & { mayReset: boolean };

type Person = { id: string; name: string; email: string };
type Ready = { ok: true; person: Person; settings: ParentSettings };

const refusedRow = (o: EmailOp, reason: string, targetId: string | null, tx?: Tx) => writeAudit({ actor: o.actor, action: "parent.email.staff_refused", permission: o.permission,
  ...(targetId ? { targetType: "parent", targetId } : {}), after: { reason }, ip: o.ip }, tx);

/** A refusal of what was typed, before anything of the person is read or counted. */
async function badInput(reason: "invalid_email" | "invalid", parentId: string, o: EmailOp): Promise<EmailRefused> {
  await refusedRow(o, reason, parentId);
  return { ok: false, reason };
}

/** Counts one change or ask against the person, before anything of them is read: a full hour is audited once. */
async function overLimit(parentId: string, o: EmailOp): Promise<boolean> {
  const take = await takeRateLimit("staff_email_person", parentId);
  if (take === "first_refusal") await refusedRow(o, "rate_limited", parentId);
  return take !== "taken";
}

/**
 * Takes the locks, in the order above lockedPerson() (./sessions.ts): the parents' settings lock shared (the level and
 * the door are read, so a switch to Strict falls wholly before or after this), both address locks, the person's row FOR
 * UPDATE; and under them decides whether this way of changing (`byLink` or at once) is open to this staff member for this
 * person now. A refusal writes its audit row in `tx` and changes nothing.
 */
async function ready(tx: Tx, parentId: string, newEmail: string, byLink: boolean, o: EmailOp): Promise<Ready | EmailRefused> {
  await holdParentSettings(tx);
  const refuse = async (reason: EmailRefusal, targetId: string | null = parentId): Promise<EmailRefused> => { await refusedRow(o, reason, targetId, tx); return { ok: false, reason }; };
  const [seen] = await tx.select({ email: parent.email }).from(parent).where(eq(parent.id, parentId));
  for (const address of [...new Set([seen?.email ?? newEmail, newEmail])].sort()) await lockEmail(tx, address);
  const [p] = await tx.select({ id: parent.id, name: parent.name, email: parent.email, blocked: parent.blocked }).from(parent).where(eq(parent.id, parentId)).for("update");
  if (!p) return refuse("not_found", null);
  const settings = await getParentSettings(tx);
  const setUp = await hasSetUp(tx, p.id);
  if (setUp && settings.level === "strict" && !o.mayReset) return refuse("needs_admin");
  // Set up since the page was drawn, or never set up after all; or their address changed as this waited for its lock.
  if (setUp !== byLink || p.email !== seen?.email) return refuse("stale");
  if (p.blocked) return refuse("blocked");
  const [account] = await tx.select({ id: parentAuthUser.id }).from(parentAuthUser).where(eq(parentAuthUser.parentId, p.id));
  if (!account || (await enterableGuardianRows(p.id, tx)).length === 0) return refuse("no_access");
  if (byLink && parentDoorClosed(settings)) return refuse("signins_off");
  if (p.email === newEmail) return refuse("same");
  const holder = await holderOf(tx, newEmail, p.id);
  if (holder) { await refusedRow(o, "address_taken", p.id, tx); return { ok: false, reason: "taken", name: holder.name }; }
  return { ok: true, person: { id: p.id, name: p.name, email: p.email }, settings };
}

/**
 * Changes the address at once, for a person who has never set up their sign-in: there is nothing of theirs to take over,
 * and the old address may be one nobody reads. Read again under the person's lock: someone who set up meanwhile is left
 * as they are (`stale`). What the old address was sent stops working and the new one goes on to the books
 * (moveSigninEmail()), and the new address, never welcomed, is owed the welcome when welcome emails are on, whatever the
 * old one was sent; while they are off, nothing is. The old address is mailed nothing. Works while sign-ins are off.
 */
export async function changeEmailAtOnce(sentId: string, rawEmail: string, o: EmailOp): Promise<{ ok: true; name: string; email: string } | EmailRefused> {
  const parentId = sentId.toLowerCase();
  const email = normalizeEmail(rawEmail);
  if (!email) return badInput("invalid_email", parentId, o);
  if (await overLimit(parentId, o)) return { ok: false, reason: "rate_limited" };
  return db.transaction(async (tx) => {
    const r = await ready(tx, parentId, email, false, o);
    if (!r.ok) return r;
    const moved = await moveSigninEmail(tx, { parentId: r.person.id, from: r.person.email, to: email }, { actor: o.actor, ip: o.ip });
    const welcomeOwed = r.settings.welcome && r.settings.signin;
    await tx.update(parent).set({ welcomedAt: null, welcomeTriedAt: null, welcomeOwed }).where(eq(parent.id, r.person.id));
    await writeAudit({ actor: o.actor, action: "parent.email.staff_change", permission: o.permission, targetType: "parent", targetId: r.person.id,
      before: { email: r.person.email }, after: { email, welcomeOwed, ...moved }, ip: o.ip }, tx);
    return { ok: true as const, name: r.person.name, email };
  });
}

/**
 * Asks for the change of a person who has set up their sign-in: the call-back box ticked and a reason, at either level.
 * It stores the request in place of any other of theirs, then, after the commit, mails the new address the link and the
 * old one a notice; nothing else changes until the new address says yes (confirmEmailFromLink(), ./email-link.ts). A link
 * that couldn't be handed over is of no use to anyone, so its request is removed, the old address is told nothing, and
 * staff are told (`mail_failed`).
 */
export async function askEmailChange(sentId: string, raw: { email: string; reason: string; calledBack: boolean }, o: EmailOp):
  Promise<{ ok: true; email: string } | EmailRefused | { ok: false; reason: "mail_failed" }> {
  const parentId = sentId.toLowerCase();
  const email = normalizeEmail(raw.email);
  const reason = raw.reason.trim();
  if (!reason || reason.length > MOST_EMAIL_REASON || raw.calledBack !== true) return badInput("invalid", parentId, o);
  if (!email) return badInput("invalid_email", parentId, o);
  const staffId = o.actor.id;
  if (staffId === null) throw new Error("askEmailChange: no staff member");
  if (await overLimit(parentId, o)) return { ok: false, reason: "rate_limited" };

  const token = randomBytes(LINK_TOKEN_BYTES).toString("base64url");
  const asked = await db.transaction(async (tx) => {
    const r = await ready(tx, parentId, email, true, o);
    if (!r.ok) return r;
    await tx.delete(parentEmailChange).where(and(eq(parentEmailChange.parentId, r.person.id), isNull(parentEmailChange.usedAt)));
    const [row] = await tx.insert(parentEmailChange).values({ parentId: r.person.id, askedByStaff: staffId, newEmail: email,
      tokenHash: hashEmailLinkToken(token), expiresAt: new Date(Date.now() + EMAIL_CHANGE_TTL_MS) }).returning({ id: parentEmailChange.id });
    await writeAudit({ actor: o.actor, action: "parent.email.staff_request", permission: o.permission, targetType: "parent", targetId: r.person.id,
      before: { email: r.person.email }, after: { email, reason, calledBack: true }, ip: o.ip }, tx);
    return { ok: true as const, person: r.person, requestId: row!.id };
  });
  if (!asked.ok) return asked;

  const by = { actor: o.actor, ip: o.ip };
  // Whatever fails around the send counts as unsent: a link that may have gone out is dead before the old address, not
  // yet told, would need to know of it.
  const sent = await (async () => sendMail(staffEmailConfirmMessage(await currentBrand(), email, { link: emailLinkAddress(token) }), { purpose: "email_change_staff_confirm", ...by }))()
    .catch(() => ({ ok: false as const, error: "The email couldn't be written." }));
  if (!sent.ok) {
    await db.transaction(async (tx) => {
      await tx.select({ id: parent.id }).from(parent).where(eq(parent.id, asked.person.id)).for("update");
      await tx.delete(parentEmailChange).where(and(eq(parentEmailChange.id, asked.requestId), isNull(parentEmailChange.usedAt)));
      await writeAudit({ actor: o.actor, action: "parent.email.staff_unsent", permission: o.permission, targetType: "parent", targetId: asked.person.id,
        after: { email, error: sent.error }, ip: o.ip }, tx);
    });
    return { ok: false, reason: "mail_failed" };
  }
  // The link has gone, so the change stands; a notice that fails shows on Health as any failed mail does.
  await (async () => sendMail(staffEmailNoticeMessage(await currentBrand(), asked.person.email), { purpose: "email_change_staff_notice", ...by }))().catch(() => undefined);
  return { ok: true, email };
}

/** Cancels the change staff asked for that still waits: its link stops working. Open to whoever could ask for it now. */
export async function cancelEmailChange(sentId: string, o: EmailOp): Promise<{ ok: true; name: string; email: string } | { ok: false; reason: "not_found" | "needs_admin" | "stale" }> {
  const parentId = sentId.toLowerCase();
  return db.transaction(async (tx) => {
    await holdParentSettings(tx);
    const [p] = await tx.select({ id: parent.id, name: parent.name, email: parent.email }).from(parent).where(eq(parent.id, parentId)).for("update");
    if (!p) { await refusedRow(o, "not_found", null, tx); return { ok: false as const, reason: "not_found" as const }; }
    if ((await getParentSettings(tx)).level === "strict" && !o.mayReset) { await refusedRow(o, "needs_admin", p.id, tx); return { ok: false as const, reason: "needs_admin" as const }; }
    const [gone] = await tx.delete(parentEmailChange).where(and(eq(parentEmailChange.parentId, p.id), isNotNull(parentEmailChange.askedByStaff), isNull(parentEmailChange.usedAt)))
      .returning({ newEmail: parentEmailChange.newEmail });
    // Confirmed, run out, replaced or canceled meanwhile: nothing to cancel.
    if (!gone) { await refusedRow(o, "stale", p.id, tx); return { ok: false as const, reason: "stale" as const }; }
    await writeAudit({ actor: o.actor, action: "parent.email.staff_canceled", permission: o.permission, targetType: "parent", targetId: p.id,
      before: { waitingFor: gone.newEmail }, ip: o.ip }, tx);
    return { ok: true as const, name: p.name, email: p.email };
  });
}
