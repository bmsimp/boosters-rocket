"use server";
import { headers } from "next/headers";
import { beforeSignInAction } from "@/lib/guards";
import { verifyStaffRegistration } from "@/lib/auth/staff-passkey-check";
import { STAFF_SIGNIN_COPY } from "@/lib/staff/signin/copy";
import { askForStaffReset } from "@/lib/staff/signin/reset-request";
import { resetStaffPassword } from "@/lib/staff/signin/reset-password";
import { setUpStaffPasskey, type SetUpResult } from "@/lib/staff/signin/setup";
import { forgetSetUp, keepSetUp, openSetUp } from "@/lib/staff/signin/setup-cookie";
import { chooseStaffPassword, finishStaffPassword, type PasswordChosen, type PasswordSetUp } from "@/lib/staff/signin/setup-password";

/** What a password's first press left in the browser goes once the set-up is done, by either way, or its link can't be used. */
async function forgetWhenOver<R extends { ok: true } | { ok: false; errors: string[] }>(r: R): Promise<R> {
  if (r.ok || r.errors.includes(STAFF_SIGNIN_COPY.linkNoGood)) await forgetSetUp();
  return r;
}

/**
 * The presses of a staff set-up link's page (./set-up/[token]): actions taken with no session, whose guard is the link.
 * Each goes through takeStaffLink() (src/lib/staff/signin/setup.ts), which limits the tries per IP address and per link
 * and answers every refusal of the link the same way. None signs anybody in.
 *
 * This one adds a passkey. The request's own headers carry the passkey library's signed challenge cookie.
 */
export const addStaffPasskeyAction = beforeSignInAction(async (ctx, token: unknown, response: unknown): Promise<SetUpResult> => {
  const h = new Headers(await headers());
  return forgetWhenOver(await setUpStaffPasskey(token, response, (answer, link) => verifyStaffRegistration(h, answer, link), { ip: ctx.ip }));
});

/** A password, the first of its way's two presses: nothing is saved, and what it made waits sealed in this browser. */
export const chooseStaffPasswordAction = beforeSignInAction(async (ctx, token: unknown, password: unknown, again: unknown): Promise<PasswordChosen> => {
  const r = await chooseStaffPassword(token, password, again, { ip: ctx.ip });
  if ("waiting" in r) await keepSetUp(r.link, r.waiting);
  return r.answer;
});

/** The app's first code, the second press: everything saved at once, and the backup codes answered, once. */
export const finishStaffPasswordAction = beforeSignInAction(async (ctx, token: unknown, code: unknown): Promise<PasswordSetUp> => {
  return forgetWhenOver(await finishStaffPassword(token, code, (link) => openSetUp(link), { ip: ctx.ip }));
});

/**
 * "Email me a link" on Reset my password (./password): an action taken with no session, whose guard is its limits and its
 * one answer, given whatever the address and whatever happened, a failure included. The mail is not awaited.
 */
export const askStaffResetAction = beforeSignInAction(async (ctx, email: unknown): Promise<{ ok: true; message: string }> => {
  try { void (await askForStaffReset(email, ctx.ip)).delivery; } catch (e) { console.error("staff reset ask failed", e instanceof Error ? e.name : "unknown"); }
  return { ok: true, message: STAFF_SIGNIN_COPY.asked };
});

/** A new password from its emailed link (./reset/[token]), whose guard is the link. It signs nobody in. */
export const resetStaffPasswordAction = beforeSignInAction(async (ctx, token: unknown, password: unknown, again: unknown): Promise<SetUpResult> =>
  resetStaffPassword(token, password, again, { ip: ctx.ip }));
