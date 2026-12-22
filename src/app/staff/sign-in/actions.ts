"use server";
import { headers } from "next/headers";
import { beforeSignInAction } from "@/lib/guards";
import { verifyStaffRegistration } from "@/lib/auth/staff-passkey-check";
import { setUpStaffPasskey, type SetUpResult } from "@/lib/staff/signin/setup";

/**
 * The one press of a staff set-up link's page (./set-up/[token]): an action taken with no session, whose guard is the
 * link. setUpStaffPasskey() (src/lib/staff/signin/setup.ts) checks the token and the browser's answer, limits the tries
 * per IP address and per link, and answers every refusal of the link the same way. The request's own headers carry the
 * passkey library's signed challenge cookie. It signs nobody in.
 */
export const addStaffPasskeyAction = beforeSignInAction(async (ctx, token: unknown, response: unknown): Promise<SetUpResult> => {
  const h = new Headers(await headers());
  return setUpStaffPasskey(token, response, (answer, link) => verifyStaffRegistration(h, answer, link), { ip: ctx.ip });
});
