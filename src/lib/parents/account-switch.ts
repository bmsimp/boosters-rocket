// The club's switch for parents' Google and Microsoft sign-in (the spec of 2026-12-21, slice 3; docs/agents/sign-in.md,
// "Signing in with an account"): an Admin turns each provider on or off on its own settings page. The one writer of
// ACCOUNTS_ON_KEY (accounts-on.ts). Staff only: its count is of every parent.
import "server-only";
import { and, count, eq, exists, inArray, not, sql, type SQL } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { authProvider, parent, parentAuthAccount, parentAuthUser, parentConnectedAccount, setting } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { PROVIDER_KEY, providerReadable } from "@/lib/auth/parent-account-provider";
import { ACCOUNT_NAMES, ACCOUNT_PROVIDERS, type AccountProvider } from "./account-providers";
import { ACCOUNTS_ON_KEY, accountsOn, storedAccountsOn, type AccountsOn } from "./accounts-on";
import type { StaffOp } from "./people";
import { studentsRuleInForce } from "./sessions";
import { PARENTS_KEY } from "./settings";
import { canSignIn, holdsPasskey } from "./switches";

/** A connected account of one of these providers, on a query of `parent`. */
const connectedTo = (providers: AccountProvider[]): SQL => exists(db.select({ id: parentConnectedAccount.id }).from(parentConnectedAccount)
  .where(and(eq(parentConnectedAccount.parentId, parent.id), inArray(parentConnectedAccount.provider, providers))));
const hasPassword = (): SQL => exists(db.select({ id: parentAuthAccount.id }).from(parentAuthAccount).innerJoin(parentAuthUser, eq(parentAuthUser.id, parentAuthAccount.userId))
  .where(and(eq(parentAuthUser.parentId, parent.id), eq(parentAuthAccount.providerId, "credential"))));

/**
 * How many people turning this provider off would leave with no way in: they can sign in now (the gate's rule), have it
 * connected, and have no password, no passkey and no account of another provider that is on.
 */
export async function usingOnly(provider: AccountProvider, tx?: Tx): Promise<number> {
  const [on, studentsRule] = [await accountsOn(tx ?? db), await studentsRuleInForce(tx)];
  const others = ACCOUNT_PROVIDERS.filter((p) => p !== provider && on[p]);
  const [row] = await (tx ?? db).select({ n: count() }).from(parent)
    .where(and(canSignIn(studentsRule), connectedTo([provider]), not(hasPassword()), not(holdsPasskey()), others.length ? not(connectedTo(others)) : undefined));
  return row?.n ?? 0;
}

/** Why turning on is refused: no app saved, or one this server can't read. */
export const accountUnreadable = (name: string) => `Check and save the ${name} app first.`;
/** Why turning off is refused when the count the Admin was shown is no longer the count. */
export const accountCountChanged = (name: string) =>
  `Since this page was drawn, the number of parents who use only ${name} has changed. Nothing was turned off. Please reload the page and look again.`;

/**
 * Turns one provider on or off, in one transaction with its audit row. It holds the saved apps' lock (an app can't be
 * removed while it is being turned on: removeProvider()) and then the parents' settings lock, so two switches at once go
 * one after the other and each keeps the other provider's value. A press for what is stored already changes and records
 * nothing. Off keeps every connection and session, and is refused when `shown`, the count its confirm said, has changed.
 */
export async function switchAccounts(provider: AccountProvider, on: boolean, shown: number | null, o: StaffOp): Promise<{ ok: true } | { ok: false; errors: string[] }> {
  const name = ACCOUNT_NAMES[provider];
  if (on && !(await providerReadable(provider))) return { ok: false, errors: [accountUnreadable(name)] };
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('booster.auth_provider'))`);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${PARENTS_KEY}))`);
    const before = await accountsOn(tx);
    if (before[provider] === on) return { ok: true as const };
    let usedOnlyThis: number | undefined;
    if (on) {
      const saved = await tx.select({ key: authProvider.key }).from(authProvider).where(eq(authProvider.key, PROVIDER_KEY[provider]));
      if (saved.length === 0) return { ok: false as const, errors: [accountUnreadable(name)] };
    } else {
      usedOnlyThis = await usingOnly(provider, tx);
      if (usedOnlyThis !== shown) return { ok: false as const, errors: [accountCountChanged(name)] };
    }
    const value: AccountsOn = storedAccountsOn.parse({ ...before, [provider]: on });
    await tx.insert(setting).values({ key: ACCOUNTS_ON_KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
    await writeAudit({ actor: o.actor, action: "settings.parent_accounts.change", permission: o.permission, targetType: "setting", targetId: ACCOUNTS_ON_KEY, ip: o.ip,
      before, after: { ...value, ...(usedOnlyThis === undefined ? {} : { usedOnlyThis }) } }, tx);
    return { ok: true as const };
  });
}
