// Parent-facing (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts): the one place a person's sign-in
// address is changed. Three callers, each with its own checks, its own locks and its own audit row: a parent's confirmed
// change (./email-change.ts), a change staff asked for, confirmed by its link (./email-link.ts), and a staff member's
// change at once for someone who never set up their sign-in (./staff-email-change.ts, staff only; issue #192). It
// imports nothing staff-only and nothing of the QuickBooks client.
import "server-only";
import { and, eq, isNull, ne } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { parent, parentAuthUser, parentEmailChange } from "@/lib/db/schema";
import { detailsSaved, type EmailEventOp } from "@/lib/families/events";
import type { AccountProvider } from "./account-providers";
import { dropConnectedAccounts } from "./connected-accounts";
import { deleteUnusedSigninCodes, deleteUnusedSigninLinks, endParentSessions, forgetDevices } from "./sessions";

type Reader = Pick<typeof db, "select">;

/**
 * The person other than `parentId` who signs in with `email`, as the person or as their sign-in account: their name, for
 * a staff page only (a parent is never told that an address is held, nor by whom). Null when nobody else does.
 */
export async function holderOf(q: Reader, email: string, parentId: string): Promise<{ name: string } | null> {
  // Both are always read, so a link's refusal makes the same reads whoever holds the address.
  const [person] = await q.select({ name: parent.name }).from(parent).where(and(eq(parent.email, email), ne(parent.id, parentId))).limit(1);
  const [account] = await q.select({ name: parentAuthUser.name }).from(parentAuthUser).where(and(eq(parentAuthUser.email, email), ne(parentAuthUser.parentId, parentId))).limit(1);
  return person ?? account ?? null;
}

/** Whether a person other than `parentId` signs in with `email` (holderOf()). */
export const heldByAnother = async (q: Reader, email: string, parentId: string): Promise<boolean> => (await holderOf(q, email, parentId)) !== null;

/** What went with the old address, counted, and the ids of what was queued for the books; the accounts disconnected, when there were any. */
export type EmailMoved = { requestsDeleted: number; linksDeleted: number; devicesForgotten: number; sessionsEnded: number; queueIds: string[]; accountsDisconnected?: AccountProvider[] };

/**
 * Changes the person's sign-in address from `from` to `to`, in the caller's transaction. The caller holds, in the order
 * above lockedPerson() (./sessions.ts), both address locks and the person's row FOR UPDATE, has spent the request it
 * confirms, if any, and has checked under them that nobody else holds `to` (heldByAnother()); it writes the audit row.
 *
 * Their own address changes (`parent.email` and their sign-in account's); then what the old address was sent goes: their
 * unused requests, sign-in codes, set-up and reset links, a held one included; then their connected Google and Microsoft
 * accounts (the spec of 2026-12-21, section 5: the old address may no longer be theirs), each audited; then every device remembered for the old
 * address is forgotten (open question 36 of the app-owned families spec), and every session, each proved with the old
 * address, ends. The password, the authenticator app, the backup codes and the passkeys stay, and so does every guardian
 * row. Last, the new address is sent on to each record of the person's in the books, queued by the change's event
 * (`records.events`) in this transaction; with no books on, nothing is.
 */
export async function moveSigninEmail(tx: Tx, o: { parentId: string; from: string; to: string }, by: EmailEventOp): Promise<EmailMoved> {
  await tx.update(parent).set({ email: o.to, updatedAt: new Date() }).where(eq(parent.id, o.parentId));
  await tx.update(parentAuthUser).set({ email: o.to, updatedAt: new Date() }).where(eq(parentAuthUser.parentId, o.parentId));
  const requestsDeleted = (await tx.delete(parentEmailChange).where(and(eq(parentEmailChange.parentId, o.parentId), isNull(parentEmailChange.usedAt)))
    .returning({ id: parentEmailChange.id })).length;
  await deleteUnusedSigninCodes(o.parentId, tx);
  const linksDeleted = await deleteUnusedSigninLinks(o.parentId, tx);
  const accountsDisconnected = await dropConnectedAccounts(tx, o.parentId, by, "email_changed");
  const devicesForgotten = await forgetDevices(o.parentId, tx);
  const sessionsEnded = await endParentSessions(o.parentId, tx);
  const queueIds = await detailsSaved(tx, { record: "email", parentId: o.parentId, from: o.from, to: o.to }, by);
  return { requestsDeleted, linksDeleted, devicesForgotten, sessionsEnded, queueIds, ...(accountsDisconnected.length > 0 ? { accountsDisconnected } : {}) };
}

/** The Postgres error code of a failure, if it has one. Drizzle wraps the driver's error, so its cause is read too. */
export const pgCode = (e: unknown): unknown => {
  const code = (v: unknown) => (typeof v === "object" && v !== null ? (v as { code?: unknown }).code : undefined);
  return code(e) ?? code((e as { cause?: unknown } | null)?.cause);
};
/** Postgres ended the transaction to break a deadlock (40P01), or for a serialization failure (40001): worth one more try. */
export const worthAnotherTry = (e: unknown): boolean => pgCode(e) === "40P01" || pgCode(e) === "40001";
