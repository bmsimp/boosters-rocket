// A parent's connected Google and Microsoft accounts (the spec of 2026-12-21, slice 2; docs/agents/sign-in.md, "Connected
// accounts"): connecting one at the end of a round trip, listing and disconnecting them in sign-in settings, and the one
// delete an email change and a staff reset share. Everything is for the session's own person; an account is found by the
// provider's fixed id alone. No row, log line or answer but the parent's own page holds the address an account showed, and
// no audit row holds its id. Nothing here makes a session (signing in with one is account-signin.ts), or opens or extends the
// ten-minute window. Server only; parent code.
import "server-only";
import { and, eq } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { parent, parentConnectedAccount } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import type { ParentCtx } from "@/lib/guards";
import { providerReadable, type CameBack } from "@/lib/auth/parent-account-provider";
import { accountConnectedMessage, accountsDisconnectedMessage } from "@/lib/mail/messages";
import { currentBrand, sendMail } from "@/lib/mail/send";
import { getClubSettings } from "@/lib/settings/club";
import { ACCOUNT_NAMES, ACCOUNT_PROVIDERS, isAccountProvider, type AccountProvider } from "./account-providers";
import { accountsOn } from "./accounts-on";
import { currentPassword, sessionProvedRecently } from "./asking-again";
import { hasPasskey } from "./passkeys";
import { takeRateLimit } from "./rate-limit";
import { enterableGuardianRows, parentActor } from "./sessions";
import { getParentSettings, holdParentSettings, parentDoorClosed } from "./settings";
import { ACCOUNT_COPY, SIGNIN_SETTINGS_COPY as COPY } from "./signin-settings-copy";

type Me = Pick<ParentCtx, "parentId" | "sessionId" | "email" | "ip">;
type Reader = Pick<typeof db, "select">;
export type AccountResult = { ok: true; message: string } | { ok: false; errors: string[] };

/** The providers a parent can sign in with now, in the page's order: on, with an app this server can read. */
export async function accountsInUse(): Promise<AccountProvider[]> {
  const on = await accountsOn();
  const usable = await Promise.all(ACCOUNT_PROVIDERS.map(async (p) => on[p] && (await providerReadable(p))));
  return ACCOUNT_PROVIDERS.filter((_, i) => usable[i]);
}
/** The names of the accounts this person can sign in with now: connected, and in use. For the words of how they sign in. */
export async function myAccountsInUse(parentId: string): Promise<string[]> {
  const mine = await connectedProviders(parentId);
  if (mine.length === 0) return [];
  const inUse = await accountsInUse();
  return mine.filter((p) => inUse.includes(p)).map((p) => ACCOUNT_NAMES[p]);
}

/** Whether words about connected accounts mean anything at this club: a provider is on, or someone has one connected. */
export async function clubUsesAccounts(): Promise<boolean> {
  const on = await accountsOn();
  if (on.google || on.microsoft) return true;
  return (await db.select({ id: parentConnectedAccount.id }).from(parentConnectedAccount).limit(1)).length > 0;
}

/** The providers the person has connected, in the page's order. */
export async function connectedProviders(parentId: string, q: Reader = db): Promise<AccountProvider[]> {
  const rows = await q.select({ provider: parentConnectedAccount.provider }).from(parentConnectedAccount).where(eq(parentConnectedAccount.parentId, parentId));
  return ACCOUNT_PROVIDERS.filter((p) => rows.some((r) => r.provider === p));
}

/** One line of the card: since when it is connected and the address it showed then, or that it can be connected now; whether the club has it on, and whether it works now (on, with an app this server can read). */
export type MyAccount = { provider: AccountProvider; on: boolean; works: boolean; connected: { since: string; shownEmail: string | null } | null };
/** The card's lines: each provider that is connected, or that the club has on and this server can use. None, and there is no card. */
export async function myAccounts(parentId: string): Promise<MyAccount[]> {
  const [on, rows] = await Promise.all([accountsOn(), db.select({ provider: parentConnectedAccount.provider, createdAt: parentConnectedAccount.createdAt,
    shownEmail: parentConnectedAccount.shownEmail }).from(parentConnectedAccount).where(eq(parentConnectedAccount.parentId, parentId))]);
  const out: MyAccount[] = [];
  for (const provider of ACCOUNT_PROVIDERS) {
    const row = rows.find((r) => r.provider === provider), works = on[provider] && (await providerReadable(provider));
    if (row) out.push({ provider, on: on[provider], works, connected: { since: row.createdAt.toISOString(), shownEmail: row.shownEmail } });
    else if (works) out.push({ provider, on: true, works, connected: null });
  }
  return out;
}

/** Why a connection wasn't made, for its audit row only. */
export type AccountRefusal = "provider_off" | "signins_off" | "blocked" | "no_enabled_guardian" | "no_password" | "not_proved"
  | "another_connected" | "held_by_another";

/** The order is the audit row's: what the club decided, then the person, then this session's proof. */
async function whyNot(q: Reader, s: { sessionId: string; parentId: string }, provider: AccountProvider, person: { blocked: boolean } | null, now: Date): Promise<AccountRefusal | null> {
  if (!(await accountsOn(q))[provider]) return "provider_off";
  if (parentDoorClosed(await getParentSettings(q as Tx))) return "signins_off";
  if (!person || person.blocked) return "blocked";
  if ((await enterableGuardianRows(s.parentId, q as Tx)).length === 0) return "no_enabled_guardian";
  if ((await currentPassword(q, s.parentId)) === null) return "no_password";
  return (await sessionProvedRecently(q, s, now)) ? null : "not_proved";
}

/**
 * Why this session may not connect an account of this provider now, or null: as adding a passkey (mayAddPasskey()), but an
 * enrolling session may not, since an account is no second factor.
 */
export async function connectingStops(s: { sessionId: string; parentId: string }, provider: AccountProvider, now = new Date()): Promise<AccountRefusal | null> {
  const [person] = await db.select({ blocked: parent.blocked }).from(parent).where(eq(parent.id, s.parentId));
  return whyNot(db, s, provider, person ?? null, now);
}

/** The person's row FOR UPDATE: a connect and a disconnect each decide by what the person has, so they go one at a time. */
async function heldPerson(tx: Tx, parentId: string): Promise<{ email: string; blocked: boolean } | null> {
  const [p] = await tx.select({ email: parent.email, blocked: parent.blocked }).from(parent).where(eq(parent.id, parentId)).for("update");
  return p ?? null;
}

/**
 * Records the account a round trip came back with as the session's person's, in one transaction in the order above
 * lockedPerson() (sessions.ts): the parents' settings lock shared, the person's row FOR UPDATE, then everything the start
 * checked again under them, the ten-minute proof included. The same account again changes nothing. Another person's account,
 * and a second account of the same provider, are refused; the unique indexes settle two people at once. The email about it
 * goes to the address read under the lock, after the commit and not awaited.
 */
export async function connectMyAccount(ctx: Me, provider: AccountProvider, account: CameBack, now?: Date): Promise<{ ok: true } | { ok: false; reason: AccountRefusal }> {
  const done = await db.transaction(async (tx): Promise<{ to: string | null } | AccountRefusal> => {
    await holdParentSettings(tx);
    const live = await heldPerson(tx, ctx.parentId);
    const stops = await whyNot(tx, ctx, provider, live, now ?? new Date());
    if (stops) return stops;
    const [mine] = await tx.select({ accountId: parentConnectedAccount.accountId }).from(parentConnectedAccount)
      .where(and(eq(parentConnectedAccount.parentId, ctx.parentId), eq(parentConnectedAccount.provider, provider)));
    if (mine) return mine.accountId === account.accountId ? { to: null } : "another_connected";
    const made = await tx.insert(parentConnectedAccount).values({ parentId: ctx.parentId, provider, accountId: account.accountId, shownEmail: account.shownEmail, how: "settings" })
      .onConflictDoNothing().returning({ id: parentConnectedAccount.id });
    if (made.length === 0) return "held_by_another";
    await writeAudit({ actor: parentActor({ id: ctx.parentId, email: live!.email }), action: "parent.account.connected", targetType: "parent", targetId: ctx.parentId,
      after: { provider, how: "settings" }, ip: ctx.ip }, tx);
    return { to: live!.email };
  });
  if (typeof done === "string") return { ok: false, reason: done };
  const to = done.to;
  if (to !== null) {
    void (async () => {
      const [brand, club] = await Promise.all([currentBrand(), getClubSettings()]);
      await sendMail(accountConnectedMessage(brand, to, { provider: ACCOUNT_NAMES[provider], contact: club.treasurerEmail }),
        { purpose: "account_connected", actor: parentActor({ id: ctx.parentId, email: to }), ip: ctx.ip });
    })().catch(() => undefined); // a send that fails is audited by sendMail() (mail.failed)
  }
  return { ok: true };
}

/** Why an account was disconnected: the parent asked, their sign-in email changed, or an Admin reset their sign-in. */
export type DisconnectReason = "asked" | "email_changed" | "reset";
/**
 * Deletes the person's connections (or one provider's) in the caller's transaction, which holds the person's row FOR
 * UPDATE, with one `parent.account.disconnected` row each. The providers that went, in the page's order.
 */
export async function dropConnectedAccounts(tx: Tx, parentId: string, by: { actor: Actor; ip: string | null; permission?: string }, reason: DisconnectReason, only?: AccountProvider): Promise<AccountProvider[]> {
  const mine = eq(parentConnectedAccount.parentId, parentId);
  const gone = await tx.delete(parentConnectedAccount).where(only ? and(mine, eq(parentConnectedAccount.provider, only)) : mine)
    .returning({ provider: parentConnectedAccount.provider });
  const providers = ACCOUNT_PROVIDERS.filter((p) => gone.some((g) => g.provider === p));
  for (const provider of providers) {
    await writeAudit({ actor: by.actor, action: "parent.account.disconnected", permission: by.permission, targetType: "parent", targetId: parentId, after: { provider, reason }, ip: by.ip }, tx);
  }
  return providers;
}

/**
 * After a change of sign-in email that disconnected accounts, once it is committed and not awaited: the new address is told
 * (the owner's answer of 2026-12-23: an email of its own, only to a parent who had one). A staff change at once
 * (changeEmailAtOnce()) sends none: it is for someone who never signed in, so they have connected nothing.
 */
export function tellAccountsDisconnected(parentId: string, to: string, providers: readonly AccountProvider[] | undefined, ip: string | null): void {
  if (!providers?.length) return;
  void (async () => {
    const [brand, club] = await Promise.all([currentBrand(), getClubSettings()]);
    await sendMail(accountsDisconnectedMessage(brand, to, { providers: providers.map((p) => ACCOUNT_NAMES[p]), contact: club.treasurerEmail }),
      { purpose: "accounts_disconnected", actor: parentActor({ id: parentId, email: to }), ip });
  })().catch(() => undefined); // a send that fails is audited by sendMail() (mail.failed)
}

/**
 * "Disconnect Google": the provider is a word from the page, and whose connection it is comes from the session. The same
 * ten-minute proof as connecting, then the settings' limit, then one transaction under the person's row. A person with no
 * password and no passkey would be left with no way in, and is refused.
 */
export async function disconnectMyAccount(ctx: Me, provider: unknown, now?: Date): Promise<AccountResult> {
  if (!isAccountProvider(provider)) return { ok: false, errors: [COPY.failed] };
  if (!(await sessionProvedRecently(db, ctx, now))) return { ok: false, errors: [COPY.proveAgain] };
  if ((await takeRateLimit("signin_settings_parent", ctx.parentId, now)) !== "taken") return { ok: false, errors: [COPY.tooManyPresses] };
  const done = await db.transaction(async (tx) => {
    const live = await heldPerson(tx, ctx.parentId);
    if (!live || live.blocked || !(await sessionProvedRecently(tx, ctx, now ?? new Date()))) return "not_proved" as const;
    if ((await currentPassword(tx, ctx.parentId)) === null && !(await hasPasskey(ctx.parentId, tx))) return "only_way_in" as const;
    const gone = await dropConnectedAccounts(tx, ctx.parentId, { actor: parentActor({ id: ctx.parentId, email: live.email }), ip: ctx.ip }, "asked", provider);
    return gone.length > 0 ? "gone" as const : "none" as const;
  });
  if (done === "not_proved") return { ok: false, errors: [COPY.proveAgain] };
  if (done === "only_way_in") return { ok: false, errors: [ACCOUNT_COPY.onlyWayIn] };
  // Pressed twice, or in two windows: it is disconnected, which is what was asked.
  return { ok: true, message: ACCOUNT_COPY.disconnected(ACCOUNT_NAMES[provider]) };
}
