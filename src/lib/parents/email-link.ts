// Parent-facing (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts): the link a new address is mailed when
// staff change the sign-in email of a parent who has set up their sign-in (issue #192; open questions 8 and 36 of the
// app-owned families spec). It works with no session: the link is the guard, as a set-up link's is, so a parent who lost
// their old mailbox can still say yes. Staff make the request (./staff-email-change.ts); nothing here asks for one.
// Nobody is signed in by it. Server only. It names no staff-only module and never says why a link was refused.
import "server-only";
import { createHmac } from "node:crypto";
import { and, eq, isNotNull } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { parent, parentAuthUser, parentEmailChange } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { env } from "@/env";
import { tellAccountsDisconnected } from "./connected-accounts";
import { heldByAnother, moveSigninEmail, worthAnotherTry, type EmailMoved } from "./email-address";
import { EMAIL_LINK_COPY } from "./email-link-copy";
import { takeRateLimit, type RateLimitTake } from "./rate-limit";
import { enterableGuardianRows, lockEmail, parentActor } from "./sessions";
import { getParentSettings, holdParentSettings, parentDoorClosed } from "./settings";
import { isLinkToken } from "./signin-links";

/** What is stored for a token, and the key its limit counts under: keyed and under a name of its own, so neither a parent's own request nor a set-up link is ever found by it. */
export const hashEmailLinkToken = (token: string): string => createHmac("sha256", env.BETTER_AUTH_SECRET).update(`email-link:${token}`).digest("hex");

/** The address of the link mailed to the new address: the portal's own address, then the token. */
export const emailLinkAddress = (token: string): string => `${env.APP_URL.replace(/\/+$/, "")}/sign-in/email/${token}`;

/** Why a link can't be used, for its audit row alone: the visitor gets one answer. A canceled request is deleted, so it reads as `unknown`. */
export type EmailLinkRefusal = "unknown" | "used" | "expired" | "blocked" | "no_enabled_guardian" | "signins_off" | "address_taken";
type Who = { id: string; email: string };
type Verdict = { ok: true; requestId: string; who: Who; newEmail: string; askedByStaff: string } | { ok: false; reason: EmailLinkRefusal; who: Who | null };

/**
 * Whether a link may be used: read by the page, which writes nothing, and again by the confirm under its locks (`tx`,
 * the request's row FOR UPDATE). Only a request staff asked for is found. The person must be there, not blocked, and
 * still able to sign in to a family, parent sign-ins on, and the new address nobody else's. Every read is made whatever
 * the others found, so each refusal takes the same ones.
 */
export async function emailLinkVerdict(token: unknown, o: { tx?: Tx } = {}): Promise<Verdict> {
  if (!isLinkToken(token)) return { ok: false, reason: "unknown", who: null };
  const q = o.tx ?? db;
  const asked = q.select().from(parentEmailChange)
    .where(and(eq(parentEmailChange.tokenHash, hashEmailLinkToken(token)), isNotNull(parentEmailChange.askedByStaff)));
  const [row] = o.tx ? await asked.for("update") : await asked;
  const now = new Date();
  const parentId = row?.parentId ?? NOBODY;
  const [person] = await q.select({ id: parent.id, email: parent.email, blocked: parent.blocked }).from(parent).where(eq(parent.id, parentId));
  const [account] = await q.select({ id: parentAuthUser.id }).from(parentAuthUser).where(eq(parentAuthUser.parentId, parentId));
  const counts = (await enterableGuardianRows(parentId, o.tx)).length > 0;
  const closed = parentDoorClosed(await getParentSettings(o.tx));
  const taken = await heldByAnother(q, row?.newEmail ?? "", parentId);
  if (!row || !person) return { ok: false, reason: "unknown", who: null };
  const who = { id: person.id, email: person.email };
  const reason: EmailLinkRefusal | null = row.usedAt !== null ? "used" : row.expiresAt.getTime() <= now.getTime() ? "expired" : person.blocked ? "blocked"
    : !account || !counts ? "no_enabled_guardian" : closed ? "signins_off" : taken ? "address_taken" : null;
  return reason ? { ok: false, reason, who } : { ok: true, requestId: row.id, who, newEmail: row.newEmail, askedByStaff: row.askedByStaff! };
}
/** Nobody's id: the reads for a link that names no one are made for it. */
const NOBODY = "00000000-0000-0000-0000-000000000000";

export type EmailLinkResult = { ok: true; message: string } | { ok: false; errors: string[] };
const REFUSED: EmailLinkResult = { ok: false, errors: [EMAIL_LINK_COPY.linkNoGood] };
const anon: Actor = { door: "parent", id: null, label: null };

/**
 * The page's one press, "Yes, use this address". The token comes from the browser, whatever its type says: anything
 * without a token's shape is refused uncounted and unrecorded. Then the limits, per IP address first (skipped when it is
 * unknown) and then per link, under its keyed hash; over either, the link is still read and the answer thrown away, and a
 * full window is audited once, naming nobody.
 *
 * Then one transaction, in the order above lockedPerson() (./sessions.ts): the parents' settings lock shared (the door is
 * read), both address locks, the person's row FOR UPDATE, the request's; the verdict again under them; the request spent,
 * and the address changed as the parent's own confirm changes it (moveSigninEmail(), ./email-address.ts), audited
 * `parent.email.save` with who on staff asked. A refusal changes nothing. Every refusal of the link is one sentence, its
 * reason only in its `parent.email.link_refused` row. Nobody is signed in: the person signs in with the new address.
 */
export async function confirmEmailFromLink(token: unknown, o: { ip: string | null }): Promise<EmailLinkResult> {
  if (!isLinkToken(token)) return REFUSED;
  const refuse = (reason: EmailLinkRefusal | "rate_limited", who: Who | null, extra: Record<string, unknown> = {}) =>
    writeAudit({ actor: who ? parentActor(who) : anon, action: "parent.email.link_refused", targetType: who ? "parent" : undefined, targetId: who?.id,
      after: { reason, ...extra }, ip: o.ip });

  const byIp: RateLimitTake = o.ip === null ? "taken" : await takeRateLimit("email_link_ip", o.ip);
  const byLink: RateLimitTake = byIp === "taken" ? await takeRateLimit("email_link_token", hashEmailLinkToken(token)) : "refused";
  const first = await emailLinkVerdict(token);
  for (const [take, limit] of [[byIp, "ip"], [byLink, "token"]] as const) {
    if (take === "taken") continue;
    if (take === "first_refusal") await refuse("rate_limited", null, { limit });
    return REFUSED;
  }
  if (!first.ok) { await refuse(first.reason, first.who); return REFUSED; }

  let disconnected: EmailMoved["accountsDisconnected"];
  const finish = () => db.transaction(async (tx): Promise<Extract<Verdict, { ok: false }> | null> => {
    await holdParentSettings(tx);
    for (const address of [...new Set([first.who.email, first.newEmail])].sort()) await lockEmail(tx, address);
    await tx.select({ id: parent.id }).from(parent).where(eq(parent.id, first.who.id)).for("update");
    const now = await emailLinkVerdict(token, { tx });
    if (!now.ok) return now;
    await tx.update(parentEmailChange).set({ usedAt: new Date() }).where(eq(parentEmailChange.id, now.requestId));
    const actor = parentActor(now.who);
    const moved = await moveSigninEmail(tx, { parentId: now.who.id, from: now.who.email, to: now.newEmail }, { actor, ip: o.ip });
    disconnected = moved.accountsDisconnected;
    await writeAudit({ actor, action: "parent.email.save", targetType: "parent", targetId: now.who.id, before: { email: now.who.email },
      after: { email: now.newEmail, askedByStaff: now.askedByStaff, sessionsEnded: moved.sessionsEnded, linksDeleted: moved.linksDeleted,
        devicesForgotten: moved.devicesForgotten, queueIds: moved.queueIds, ...(moved.accountsDisconnected ? { accountsDisconnected: moved.accountsDisconnected } : {}) }, ip: o.ip }, tx);
    return null;
  });
  const refused = await finish().catch((e: unknown) => { if (worthAnotherTry(e)) return finish(); throw e; });
  if (refused) { await refuse(refused.reason, refused.who); return REFUSED; }
  tellAccountsDisconnected(first.who.id, first.newEmail, disconnected, o.ip);
  return { ok: true, message: EMAIL_LINK_COPY.done };
}
