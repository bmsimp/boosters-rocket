"use server";
import { headers } from "next/headers";
import { verifyStaffRegistration } from "@/lib/auth/staff-passkey-check";
import { requestIp } from "@/lib/request";
import { setupAction, SETUP_SESSION_ENDED } from "@/lib/setup/guard";
import { setupUnlock } from "@/lib/setup/session";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { firstAdminWay, startFirstAdmin } from "@/lib/staff/signin/first-admin";
import { setUpStaffPasskey, type SetUpResult } from "@/lib/staff/signin/setup";
import { keepSetUp, openSetUp } from "@/lib/staff/signin/setup-cookie";
import { chooseStaffPassword, finishStaffPassword, type PasswordChosen, type PasswordSetUp } from "@/lib/staff/signin/setup-password";

/**
 * A new club's first Admin sets up their sign-in on setup's last step (src/lib/staff/signin/first-admin.ts). Each press
 * is setup's own: only a browser that entered the setup code gets past setupAction(). `context` is what the first press
 * answered, signed for this browser's setup session and the saved name and email, and is checked again by every other.
 * The two that finish set no cookie and revalidate nothing: setup is over by then, so drawing the page again would lose
 * the backup codes.
 */
const ended = () => ({ ok: false as const, errors: [COPY.firstGone] as string[] });
const sessionEnded = () => ({ ok: false as const, errors: [SETUP_SESSION_ENDED] as string[] });

export const startFirstAdminAction = setupAction(async (name: unknown, email: unknown): Promise<{ ok: true; context: string; email: string } | { ok: false; errors: string[] }> => {
  const u = await setupUnlock();
  return u ? startFirstAdmin(u, name, email, { ip: await requestIp() }) : sessionEnded();
}, { onExpired: sessionEnded });

export const addFirstAdminPasskeyAction = setupAction(async (context: unknown, response: unknown): Promise<SetUpResult> => {
  const u = await setupUnlock();
  if (!u) return ended();
  const h = new Headers(await headers());
  return setUpStaffPasskey(context, response, (answer, made) => verifyStaffRegistration(h, answer, made), { ip: await requestIp() }, firstAdminWay(u));
}, { onExpired: ended });

export const chooseFirstAdminPasswordAction = setupAction(async (context: unknown, password: unknown, again: unknown): Promise<PasswordChosen> => {
  const u = await setupUnlock();
  if (!u) return ended();
  const r = await chooseStaffPassword(context, password, again, { ip: await requestIp() }, firstAdminWay(u));
  if ("waiting" in r) await keepSetUp(r.link, r.waiting, "first-admin");
  return r.answer;
}, { onExpired: ended });

export const finishFirstAdminPasswordAction = setupAction(async (context: unknown, code: unknown): Promise<PasswordSetUp> => {
  const u = await setupUnlock();
  return u ? finishStaffPassword(context, code, (made) => openSetUp(made, "first-admin"), { ip: await requestIp() }, firstAdminWay(u)) : ended();
}, { onExpired: ended });
