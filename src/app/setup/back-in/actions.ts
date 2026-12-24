"use server";
import { headers } from "next/headers";
import { verifyStaffRegistration } from "@/lib/auth/staff-passkey-check";
import { requestIp } from "@/lib/request";
import { setupAction } from "@/lib/setup/guard";
import { setupUnlock } from "@/lib/setup/session";
import { backInWay, startBackIn } from "@/lib/staff/signin/back-in";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { setUpStaffPasskey, type SetUpResult } from "@/lib/staff/signin/setup";
import { keepSetUp, openSetUp } from "@/lib/staff/signin/setup-cookie";
import { chooseStaffPassword, finishStaffPassword, type PasswordChosen, type PasswordSetUp } from "@/lib/staff/signin/setup-password";

/**
 * "Get an Admin back in", on a setup reopened from the server (src/lib/staff/signin/back-in.ts). Each press is setup's
 * own: only a browser that entered the setup code gets past setupAction(). `context` is what the first press answered,
 * signed for this browser's setup session and one Admin, and is checked again by every other. The two that finish set
 * no cookie and revalidate nothing: setup is over by then, so drawing the page again would lose the backup codes.
 */
const ended = () => ({ ok: false as const, errors: [COPY.backInGone] as string[] });

export const startBackInAction = setupAction(async (email: unknown): Promise<{ ok: true; context: string } | { ok: false; errors: string[] }> => {
  const u = await setupUnlock();
  return u ? startBackIn(u, email, { ip: await requestIp() }) : ended();
}, { onExpired: ended });

export const addBackInPasskeyAction = setupAction(async (context: unknown, response: unknown): Promise<SetUpResult> => {
  const u = await setupUnlock();
  if (!u) return ended();
  const h = new Headers(await headers());
  return setUpStaffPasskey(context, response, (answer, made) => verifyStaffRegistration(h, answer, made), { ip: await requestIp() }, backInWay(u));
}, { onExpired: ended });

export const chooseBackInPasswordAction = setupAction(async (context: unknown, password: unknown, again: unknown): Promise<PasswordChosen> => {
  const u = await setupUnlock();
  if (!u) return ended();
  const r = await chooseStaffPassword(context, password, again, { ip: await requestIp() }, backInWay(u));
  if ("waiting" in r) await keepSetUp(r.link, r.waiting, "back-in");
  return r.answer;
}, { onExpired: ended });

export const finishBackInPasswordAction = setupAction(async (context: unknown, code: unknown): Promise<PasswordSetUp> => {
  const u = await setupUnlock();
  return u ? finishStaffPassword(context, code, (made) => openSetUp(made, "back-in"), { ip: await requestIp() }, backInWay(u)) : ended();
}, { onExpired: ended });
