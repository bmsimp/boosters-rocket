"use server";
import { headers } from "next/headers";
import { beforeSignInAction } from "@/lib/guards";
import { verifyStaffRegistration } from "@/lib/auth/staff-passkey-check";
import { setUpStaffPasskey, type SetUpResult } from "@/lib/staff/signin/setup";
import { forgetSetUp, keepSetUp, openSetUp } from "@/lib/staff/signin/setup-cookie";
import { chooseStaffPassword, finishStaffPassword, type PasswordChosen, type PasswordSetUp } from "@/lib/staff/signin/setup-password";

/**
 * The presses of a staff set-up link's page (./set-up/[token]): actions taken with no session, whose guard is the link.
 * Each goes through takeStaffLink() (src/lib/staff/signin/setup.ts), which limits the tries per IP address and per link
 * and answers every refusal of the link the same way. None signs anybody in.
 *
 * This one adds a passkey. The request's own headers carry the passkey library's signed challenge cookie.
 */
export const addStaffPasskeyAction = beforeSignInAction(async (ctx, token: unknown, response: unknown): Promise<SetUpResult> => {
  const h = new Headers(await headers());
  return setUpStaffPasskey(token, response, (answer, link) => verifyStaffRegistration(h, answer, link), { ip: ctx.ip });
});

/** A password, the first of its way's two presses: nothing is saved, and what it made waits sealed in this browser. */
export const chooseStaffPasswordAction = beforeSignInAction(async (ctx, token: unknown, password: unknown, again: unknown): Promise<PasswordChosen> => {
  const r = await chooseStaffPassword(token, password, again, { ip: ctx.ip });
  if ("waiting" in r) await keepSetUp(r.link, r.waiting);
  return r.answer;
});

/** The app's first code, the second press: everything saved at once, and the backup codes answered, once. */
export const finishStaffPasswordAction = beforeSignInAction(async (ctx, token: unknown, code: unknown): Promise<PasswordSetUp> => {
  const r = await finishStaffPassword(token, code, (link) => openSetUp(link), { ip: ctx.ip });
  if (r.ok) await forgetSetUp();
  return r;
});
