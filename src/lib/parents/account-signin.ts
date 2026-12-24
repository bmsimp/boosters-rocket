// Signing in with a connected Google or Microsoft account (the spec of 2026-12-21, slice 3; docs/agents/sign-in.md,
// "Signing in with an account"): the account a round trip came back with takes the password's place, never a passkey's or
// an authenticator app's. It is reached only through the parent code plugin's return (src/lib/auth/parent-code-plugin.ts),
// after the provider's ID token was checked. The person is found by the provider's fixed id, which always comes first; only
// when nobody has it, at Standard, may an address Google vouched for connect it (connectMatchingAddress(),
// account-first-time.ts). Server only; parent code.
import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { parent, parentAuthUser, parentConnectedAccount } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import type { CameBack } from "@/lib/auth/parent-account-provider";
import { connectMatchingAddress, type MatchRefusal } from "./account-first-time";
import type { AccountProvider } from "./account-providers";
import { accountsOn } from "./accounts-on";
import { hasAuthenticator, unspentBackupCodes } from "./authenticator";
import { rememberedDevice } from "./devices";
import { hasPasskey } from "./passkeys";
import { stepAfterAccount } from "./second-step-rule";
import { enterableGuardianRows, lockedPerson, parentActor } from "./sessions";
import { getParentSettings, parentDoorClosed } from "./settings";
import { newestSignOutEverywhere, type AccountProof } from "./signin-codes";

const NOBODY = "00000000-0000-0000-0000-000000000000";
const ANON: Actor = { door: "parent", id: null, label: null };

/** Why an account signed nobody in, for its `signin.refused` row only. */
export type AccountSigninRefusal = "provider_off" | "signins_off" | "not_connected" | "no_sign_in_account" | "blocked" | "no_enabled_guardian" | "signed_out_everywhere" | "not_finished" | MatchRefusal;

/**
 * An account that goes on. `device`: a remembered device of the person's, at Standard, which stands in for their second
 * step. `step`, with no device: `second_factor` (their passkey or app), `enrol` (Strict, with neither), or `none`
 * (Standard, with neither: the account alone, with no emailed code).
 */
export type AccountCheck = { ok: true; person: { id: string; email: string }; account: AccountProof; device: { deviceId: string } | null;
  step: "second_factor" | "enrol" | "none"; factors: { app: boolean; passkey: boolean; backup: boolean } } | { ok: false };

/** One `signin.refused` row for a sign-in with an account, naming a person only when the account is theirs. */
export const refusedAccount = (who: { id: string; email: string } | null, provider: AccountProvider, reason: string, ip: string | null) =>
  writeAudit({ actor: who ? parentActor(who) : ANON, action: "signin.refused", targetType: who ? "parent" : undefined, targetId: who?.id,
    after: { reason, account: provider }, ip });

/** What the club decided, before the provider is asked anything: null while parents may sign in with it. */
export async function accountDoorStops(provider: AccountProvider): Promise<"provider_off" | "signins_off" | null> {
  const [on, settings] = await Promise.all([accountsOn(), getParentSettings()]);
  return !on[provider] ? "provider_off" : parentDoorClosed(settings) ? "signins_off" : null;
}

const holderOf = async (provider: AccountProvider, accountId: string) =>
  (await db.select({ connectionId: parentConnectedAccount.id, id: parent.id, email: parent.email, blocked: parent.blocked, authUserId: parentAuthUser.id })
    .from(parentConnectedAccount).innerJoin(parent, eq(parent.id, parentConnectedAccount.parentId)).leftJoin(parentAuthUser, eq(parentAuthUser.parentId, parent.id))
    .where(and(eq(parentConnectedAccount.provider, provider), eq(parentConnectedAccount.accountId, accountId))))[0];

/**
 * Whose account this is, and what they must still show. The reads are the same whether or not anyone has it connected (for
 * a fixed nobody when no one has), and every refusal is one answer with its reason in its row alone. For one that goes on,
 * under the person's lock: the connection still there, its `last_used_at` set with one `signin.account` row, and their
 * newest "Sign out everywhere" read for the proof. A Google account nobody has, whose address Google vouches for, may be
 * connected first (at Standard), with the same reads whether or not that address is anyone's, and then goes on as any other:
 * only for a trip that was signing in, which gives `resetBefore`, the newest reset of anyone's as the return read it before it
 * asked Google (newestSigninReset(q, null)), so a reset of theirs since then refuses it. `signedOutBefore` is the newest anyone pressed as the return read it
 * before it asked the provider (newestSignOutEverywhere(q, null)): one of theirs since then refuses, so a press made while
 * the provider was answering counts. At Strict no device is read: none stands in for a step there.
 */
export async function checkAccountSignin(provider: AccountProvider, account: CameBack, deviceToken: string | null, ip: string | null, signedOutBefore: number, resetBefore: number | null = null, now = new Date()): Promise<AccountCheck> {
  const [settings, on, found] = await Promise.all([getParentSettings(), accountsOn(), holderOf(provider, account.accountId)]);
  let held = found, unmatched: MatchRefusal = "not_connected";
  if (!held && resetBefore !== null && provider === "google" && account.vouched !== null && on.google && settings.level === "standard" && !parentDoorClosed(settings)) {
    const match = await connectMatchingAddress(account.vouched, account, ip, resetBefore);
    if (match.ok) held = await holderOf(provider, account.accountId);
    else unmatched = match.reason;
  }
  const id = held?.id ?? NOBODY;
  const [rows, app, passkey, backupLeft, known] = await Promise.all([enterableGuardianRows(id), hasAuthenticator(id), hasPasskey(id), unspentBackupCodes(id),
    rememberedDevice(id, deviceToken, now)]);
  const reason: AccountSigninRefusal | null = !on[provider] ? "provider_off" : parentDoorClosed(settings) ? "signins_off" : !held ? unmatched
    : held.authUserId === null ? "no_sign_in_account" : held.blocked ? "blocked" : rows.length === 0 ? "no_enabled_guardian" : null;
  if (reason || !held) {
    await refusedAccount(held ?? null, provider, reason ?? unmatched, ip);
    return { ok: false };
  }

  const step = stepAfterAccount({ level: settings.level, hasSecondFactor: app || passkey });
  const device = settings.level === "strict" ? null : known;
  const accepted = await db.transaction(async (tx) => {
    const live = await lockedPerson(tx, held.id);
    if (!live || live.blocked) return "blocked" as const;
    const signedOutSeen = await newestSignOutEverywhere(tx, held.id);
    if (signedOutSeen > signedOutBefore) return "signed_out_everywhere" as const;
    const used = await tx.update(parentConnectedAccount).set({ lastUsedAt: now })
      .where(and(eq(parentConnectedAccount.id, held.connectionId), eq(parentConnectedAccount.parentId, held.id))).returning({ id: parentConnectedAccount.id });
    if (used.length === 0) return "not_connected" as const;
    const row = { actor: parentActor({ id: held.id, email: live.email }), targetType: "parent", targetId: held.id, ip };
    await writeAudit({ ...row, action: "signin.account", after: { provider } }, tx);
    if (!device && step !== "none") await writeAudit({ ...row, action: "signin.second_step_asked", after: { step, account: provider } }, tx);
    return { email: live.email, signedOutSeen };
  });
  if (typeof accepted === "string") {
    await refusedAccount(accepted === "not_connected" ? null : held, provider, accepted, ip);
    return { ok: false };
  }
  return { ok: true, person: { id: held.id, email: accepted.email }, account: { connectionId: held.connectionId, signedOutSeen: accepted.signedOutSeen },
    device, step, factors: { app, passkey, backup: backupLeft > 0 } };
}
