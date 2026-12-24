// The first use of a Google or Microsoft account by a parent with no password (the spec of 2026-12-21, slice 4;
// docs/agents/sign-in.md, "Setting up with an account"). Two ways, and no other: a set-up link, whose person the link alone
// names; and Google vouching for exactly one person's sign-in address, at Standard. Each only connects the account; signing
// in with it is account-signin.ts, as for any connected account. No audit row or log line holds an address the account
// showed or its id. Server only; parent code.
import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { parent, parentAuthUser, parentConnectedAccount, parentSigninToken } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import type { CameBack } from "@/lib/auth/parent-account-provider";
import type { AccountProvider } from "./account-providers";
import { accountsOn } from "./accounts-on";
import { recordConnection, tellAccountConnected, type ConnectionRefusal } from "./connected-accounts";
import { enterableGuardianRows, parentActor } from "./sessions";
import { getParentSettings, holdParentSettings, parentDoorClosed } from "./settings";
import { newestSigninReset } from "./signin-codes";
import { hashLinkToken, linkVerdict, type LinkRefusal } from "./signin-links";

const NOBODY = "00000000-0000-0000-0000-000000000000";
type Who = { id: string; email: string };

/**
 * Connects the account a round trip came back with to the person a set-up link is for, and spends the link, in one
 * transaction in the order above lockedPerson() (sessions.ts): the parents' settings lock shared, the person's row FOR
 * UPDATE, then the link's row, checked again as a password's set checks it (linkVerdict()), then the connection. So two
 * returns at once, or a return beside a password saved from the same link, leave one winner. Any refusal leaves the link
 * unspent. The account's address is compared with nothing. A person who has this account connected already only spends the link.
 */
export async function connectFromLink(provider: AccountProvider, token: string, account: CameBack, ip: string | null, at?: Date):
  Promise<{ ok: true } | { ok: false; reason: LinkRefusal | ConnectionRefusal | "provider_off"; who: Who | null }> {
  const done = await db.transaction(async (tx) => {
    await holdParentSettings(tx);
    const [named] = await tx.select({ parentId: parentSigninToken.parentId }).from(parentSigninToken)
      .where(and(eq(parentSigninToken.tokenHash, hashLinkToken("setup", token)), eq(parentSigninToken.purpose, "setup")));
    if (!named) return { ok: false as const, reason: "unknown" as const, who: null };
    await tx.select({ id: parent.id }).from(parent).where(eq(parent.id, named.parentId)).for("update");
    const now = at ?? new Date(); // read once the person's row is held
    const verdict = await linkVerdict("setup", token, { now, tx, lock: true });
    if (!verdict.ok) return { ok: false as const, reason: verdict.reason, who: verdict.who };
    const who = { id: verdict.link.parentId, email: verdict.link.email };
    if (!(await accountsOn(tx))[provider]) return { ok: false as const, reason: "provider_off" as const, who };
    const made = await recordConnection(tx, { parentId: who.id, email: who.email, provider, account, how: "set_up_link", ip });
    if (made !== "made" && made !== "same") return { ok: false as const, reason: made, who };
    // The connection's own row says how it was made; with nothing to connect, the spent link has one of its own.
    if (made === "same") await writeAudit({ actor: parentActor(who), action: "parent.account.setup_link_used", targetType: "parent", targetId: who.id, after: { provider }, ip }, tx);
    await tx.update(parentSigninToken).set({ usedAt: now }).where(eq(parentSigninToken.id, verdict.link.tokenId));
    return { ok: true as const, who, made: made === "made" };
  });
  if (!done.ok) return done;
  if (done.made) tellAccountConnected(done.who.id, done.who.email, provider, ip);
  return { ok: true };
}

/** Why a Google account whose address matches wasn't connected, for its audit row only. */
export type MatchRefusal = ConnectionRefusal | "not_connected" | "reset_since" | "provider_off" | "signins_off" | "no_sign_in_account" | "blocked" | "no_enabled_guardian";

/** The one person whose sign-in address this is, with what decides for them; the same reads when it is nobody's. */
async function matchedBy(address: string): Promise<{ id: string } | MatchRefusal> {
  const found = await db.select({ id: parent.id, blocked: parent.blocked, authUserId: parentAuthUser.id }).from(parent)
    .leftJoin(parentAuthUser, eq(parentAuthUser.parentId, parent.id)).where(eq(parent.email, address)).limit(2);
  const one = found.length === 1 ? found[0]! : null, id = one?.id ?? NOBODY;
  const [rows, [other]] = await Promise.all([enterableGuardianRows(id),
    db.select({ id: parentConnectedAccount.id }).from(parentConnectedAccount).where(and(eq(parentConnectedAccount.parentId, id), eq(parentConnectedAccount.provider, "google")))]);
  return !one ? "not_connected" : one.authUserId === null ? "no_sign_in_account" : one.blocked ? "blocked" : rows.length === 0 ? "no_enabled_guardian"
    : other ? "another_connected" : { id: one.id };
}

/**
 * Connects a Google account nobody has, on a trip that was signing in, to the one person whose sign-in address Google
 * vouched for (`vouched`, parent-account-provider.ts). The caller has found nobody by the account's fixed id, which always
 * comes first, and asks this only at Standard and never for Microsoft. Everything, the level included, is read again under
 * the parents' settings lock and the person's row before the write, with any reset of theirs since `resetBefore` (an Admin who
 * reset them while Google was answering isn't undone by that answer). The person's passkey or app is still asked for after it.
 */
export async function connectMatchingAddress(vouched: string, account: CameBack, ip: string | null, resetBefore: number): Promise<{ ok: true } | { ok: false; reason: MatchRefusal }> {
  const match = await matchedBy(vouched);
  if (typeof match === "string") return { ok: false, reason: match };
  const done = await db.transaction(async (tx): Promise<{ to: string | null } | MatchRefusal> => {
    await holdParentSettings(tx);
    const [live] = await tx.select({ email: parent.email, blocked: parent.blocked }).from(parent).where(eq(parent.id, match.id)).for("update");
    const settings = await getParentSettings(tx);
    if (!(await accountsOn(tx)).google) return "provider_off";
    if (parentDoorClosed(settings)) return "signins_off";
    if (settings.level !== "standard" || !live || live.email !== vouched) return "not_connected";
    if (live.blocked) return "blocked";
    if ((await newestSigninReset(tx, match.id)) > resetBefore) return "reset_since";
    if ((await enterableGuardianRows(match.id, tx)).length === 0) return "no_enabled_guardian";
    const made = await recordConnection(tx, { parentId: match.id, email: live.email, provider: "google", account, how: "matching_address", ip });
    return made === "made" ? { to: live.email } : made === "same" ? { to: null } : made;
  });
  if (typeof done === "string") return { ok: false, reason: done };
  if (done.to !== null) tellAccountConnected(match.id, done.to, "google", ip);
  return { ok: true };
}
