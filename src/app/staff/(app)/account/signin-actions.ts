"use server";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { staffSelfAction } from "@/lib/guards";
import { stampClientIp } from "@/lib/request";
import { verifyStaffAssertion, verifyStaffRegistration } from "@/lib/auth/staff-passkey-check";
import { addMyPasskey, changeMyPassword, newMyBackupCodes, removeMyPasskey, renameMyPasskey, signOutEverywhere } from "@/lib/staff/signin/account";
import { finishMyNewApp, startMyNewApp } from "@/lib/staff/signin/account-app";
import { proveWithPasskey, proveWithPassword } from "@/lib/staff/signin/proof";

/**
 * How the signed-in staff member signs in (the card on Your account): each press is theirs alone (staffSelfAction), and
 * the person and the session come from the session. The one id a press gives, a passkey's row, is looked up among their
 * own. Every argument is checked where it is used (src/lib/staff/signin/account.ts, account-app.ts, proof.ts).
 */
const redrawn = <R extends { ok: boolean }>(r: R): R => { if (r.ok) revalidatePath("/staff/account"); return r; };

/** Shows it's them with one of their passkeys: the browser's answer to a sign-in's challenge. */
export const proveWithPasskeyAction = staffSelfAction(async (ctx, response: unknown) => {
  const h = stampClientIp(await headers());
  return redrawn(await proveWithPasskey(ctx, response, (assertion) => verifyStaffAssertion(h, assertion)));
});
/** Shows it's them with their password and a code. */
export const proveWithPasswordAction = staffSelfAction(async (ctx, password: unknown, code: unknown) => redrawn(await proveWithPassword(ctx, password, code)));

export const addMyPasskeyAction = staffSelfAction(async (ctx, name: unknown, response: unknown) => {
  const h = stampClientIp(await headers());
  return redrawn(await addMyPasskey(ctx, name, response, (answer, context) => verifyStaffRegistration(h, answer, context)));
});
export const renameMyPasskeyAction = staffSelfAction(async (ctx, id: unknown, name: unknown) => redrawn(await renameMyPasskey(ctx, id, name)));
export const removeMyPasskeyAction = staffSelfAction(async (ctx, id: unknown) => redrawn(await removeMyPasskey(ctx, id)));
export const newMyBackupCodesAction = staffSelfAction(async (ctx) => redrawn(await newMyBackupCodes(ctx)));
export const startMyNewAppAction = staffSelfAction(async (ctx) => startMyNewApp(ctx));
export const finishMyNewAppAction = staffSelfAction(async (ctx, code: unknown) => redrawn(await finishMyNewApp(ctx, code)));
// These two end this session, so the page isn't drawn again: it would leave for the sign-in page, and the answer with it.
export const changeMyPasswordAction = staffSelfAction(async (ctx, password: unknown, again: unknown) => changeMyPassword(ctx, password, again));
export const signOutEverywhereAction = staffSelfAction(async (ctx) => signOutEverywhere(ctx));
