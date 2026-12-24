// What a person can sign in with now (the spec of 2026-12-21, slice 4; docs/agents/sign-in.md, "Ways in"): a password, a
// passkey made at the portal's address of today, or a connected account of a provider the club has on. The one definition,
// for everything that must not take the last way in away (disconnecting an account, removing a passkey), that counts who a
// switch would leave with none, that says who still has their sign-in to set up, or that mails them about it. An
// authenticator app is no way in: it is only ever asked for after one. Server only; parent code.
import "server-only";
import { and, eq, exists, inArray, ne, not, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { parent, parentAuthAccount, parentAuthPasskey, parentAuthUser, parentConnectedAccount } from "@/lib/db/schema";
import { passkeyOrigin } from "@/lib/auth/passkey-origin";
import { ACCOUNT_PROVIDERS, type AccountProvider } from "./account-providers";
import { accountsOn } from "./accounts-on";
import { madeElsewhere } from "./passkeys";

type Reader = Pick<typeof db, "select">;

/** A password, as a condition on a query of `parent`. */
export const holdsPassword = (): SQL => exists(db.select({ id: parentAuthAccount.id }).from(parentAuthAccount).innerJoin(parentAuthUser, eq(parentAuthUser.id, parentAuthAccount.userId))
  .where(and(eq(parentAuthUser.parentId, parent.id), eq(parentAuthAccount.providerId, "credential"))));
/** A passkey that works at the portal's present address (but `without`, one about to go), as a condition on a query of `parent`. */
export const holdsWorkingPasskey = (without?: string): SQL => exists(db.select({ id: parentAuthPasskey.id }).from(parentAuthPasskey)
  .innerJoin(parentAuthUser, eq(parentAuthUser.id, parentAuthPasskey.userId))
  .where(and(eq(parentAuthUser.parentId, parent.id), not(madeElsewhere(passkeyOrigin())), without === undefined ? undefined : ne(parentAuthPasskey.id, without))));
/** A connected account of one of these providers, as a condition on a query of `parent`. */
export const holdsAccountOf = (providers: readonly AccountProvider[]): SQL => providers.length === 0 ? sql`false` : exists(db.select({ id: parentConnectedAccount.id }).from(parentConnectedAccount)
  .where(and(eq(parentConnectedAccount.parentId, parent.id), inArray(parentConnectedAccount.provider, [...providers]))));

/** The providers whose accounts are a way in: the ones the club has on. */
export async function providersIn(q: Reader = db): Promise<AccountProvider[]> {
  const on = await accountsOn(q);
  return ACCOUNT_PROVIDERS.filter((p) => on[p]);
}
/** Any way in at all, as a condition on a query of `parent`, for the providers providersIn() answered. */
export const holdsWayIn = (providers: readonly AccountProvider[]): SQL => or(holdsPassword(), holdsWorkingPasskey(), holdsAccountOf(providers))!;

/** One person's ways in now, but for what is about to go (`without`). */
export type WaysIn = { password: boolean; passkey: boolean; accounts: AccountProvider[] };
export const anyWayIn = (w: WaysIn): boolean => w.password || w.passkey || w.accounts.length > 0;
export async function waysIn(parentId: string, q: Reader = db, without: { account?: AccountProvider; passkeyId?: string } = {}): Promise<WaysIn> {
  const on = (await providersIn(q)).filter((p) => p !== without.account);
  const [row] = await q.select({ password: sql<boolean>`${holdsPassword()}`, passkey: sql<boolean>`${holdsWorkingPasskey(without.passkeyId)}`,
    google: sql<boolean>`${holdsAccountOf(on.filter((p) => p === "google"))}`, microsoft: sql<boolean>`${holdsAccountOf(on.filter((p) => p === "microsoft"))}` })
    .from(parent).where(eq(parent.id, parentId));
  return { password: row?.password === true, passkey: row?.passkey === true, accounts: ACCOUNT_PROVIDERS.filter((p) => row?.[p] === true) };
}

/** Which of these people have a way in now. */
export async function withWayIn(parentIds: string[]): Promise<Set<string>> {
  if (parentIds.length === 0) return new Set();
  const rows = await db.select({ id: parent.id }).from(parent).where(and(inArray(parent.id, parentIds), holdsWayIn(await providersIn())));
  return new Set(rows.map((r) => r.id));
}
