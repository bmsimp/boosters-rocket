import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { z } from "zod";
import { clientIpFrom } from "@/lib/request";
import { backInMayAsk } from "@/lib/staff/signin/back-in";
import { firstAdminMayAsk } from "@/lib/staff/signin/first-admin";
import { staffLinkVerdict } from "@/lib/staff/signin/links";
import { checkStaffPasskey } from "@/lib/staff/signin/passkey-signin";
import { checkStaffPassword, checkStaffSecondStep, MOST_STAFF_ADDRESS, MOST_STAFF_CODE, MOST_STAFF_PASSWORD } from "@/lib/staff/signin/password-signin";
import { accountContext } from "@/lib/staff/signin/proof";
import type { StaffProof } from "@/lib/staff/signin/signin-stands";
import { portalSigninOn } from "@/lib/staff/signin/state";
import { challengeCookieOnly, verifyStaffAssertion } from "./staff-passkey-check";
import { finishStaffSignin } from "./staff-signin-finish";
import { clearStaffStep, readStaffStep, setStaffStep } from "./staff-signin-step";

/** The library's two challenges, the only paths of its own a browser may reach (STAFF_DISABLED_PATHS), and the portal's own checks. */
export const STAFF_CHALLENGE_PATH = "/passkey/generate-authenticate-options";
export const STAFF_REGISTER_PATH = "/passkey/generate-register-options";
export const STAFF_CHECK_PATH = "/portal-passkey/check";
export const STAFF_PASSWORD_PATH = "/portal-password/check";
export const STAFF_CODE_PATH = "/portal-code/check";
const CHALLENGES: string[] = [STAFF_CHALLENGE_PATH, STAFF_REGISTER_PATH];

type Said = { ok: true } | { ok: false; error: "rejected" | "rate_limited" };
/** The end of either way in, through the one finish. A password's step is over whichever way it went: what it spent can't be used again. */
async function finishWith(ctx: GenericEndpointContext, proof: StaffProof, ip: string | null): Promise<Said> {
  const done = await finishStaffSignin(ctx, proof, ip);
  clearStaffStep(ctx);
  return done ? { ok: true } : { ok: false, error: "rejected" };
}

/** What Your account asks the registration options for, in place of a link's hash: the person is the session's. */
export const STAFF_ACCOUNT_CONTEXT = "account";
/** The request's own staff session, if it has one: its row's id. */
async function sessionOf(request: Request): Promise<string | null> {
  const { getStaffAuth } = await import("./staff-auth"); // here, not at the top: staff-auth.ts imports this module
  const s = await (await getStaffAuth()).api.getSession({ headers: request.headers });
  return s?.session.id ?? null;
}

/**
 * Portal sign-in's endpoints on the staff instance (the staff sign-in spec). While portal sign-in is off all five
 * answer as a path that isn't there. The registration options are given only for a set-up link that may be used now,
 * named by its hash (`context`, never the link itself, since the library stores what it is given), for an Admin being let
 * back in by the browser that entered the setup code (`context` again, signed for both: back-in.ts), for a new
 * club's first Admin in that browser (the same: first-admin.ts), or for the signed-in
 * person who may add a passkey now (`context=account`, exchanged here for their session's own context, which the browser is
 * never given), and nothing else in the query (`name` would become the passkey's name). Both challenges are asked with every other cookie taken out, so
 * the library never acts for a session's person.
 */
export const staffPasskeyPlugin = () => ({
  id: "booster-staff-passkey",
  onRequest: async (request: Request, context: { baseURL: string }) => {
    const url = new URL(request.url);
    const base = new URL(context.baseURL).pathname;
    const path = [...CHALLENGES, STAFF_CHECK_PATH, STAFF_PASSWORD_PATH, STAFF_CODE_PATH].find((p) => url.pathname === `${base}${p}`);
    if (!path) return;
    const query = [...url.searchParams.keys()];
    const on = await portalSigninOn();
    if (on && path === STAFF_REGISTER_PATH && url.search === `?context=${STAFF_ACCOUNT_CONTEXT}`) {
      const context = await accountContext(await sessionOf(request));
      if (!context) return { response: new Response("Not Found", { status: 404 }) };
      url.searchParams.set("context", context);
      return { request: new Request(url, { method: request.method, headers: challengeCookieOnly(request.headers) }) };
    }
    const allowed = on && (path === STAFF_REGISTER_PATH
      ? query.length === 1 && query[0] === "context" && ((await staffLinkVerdict(url.searchParams.get("context"))).ok || (await backInMayAsk(url.searchParams.get("context"), request.headers.get("cookie")))
        || (await firstAdminMayAsk(url.searchParams.get("context"), request.headers.get("cookie"))))
      : query.length === 0);
    if (!allowed) return { response: new Response("Not Found", { status: 404 }) };
    if (CHALLENGES.includes(path)) return { request: new Request(request.url, { method: request.method, headers: challengeCookieOnly(request.headers) }) };
  },
  endpoints: {
    // The answer the library's browser ceremony made, sent here instead of to its own verify path. Always a 200 with
    // `ok`, one refusal whatever the reason.
    staffPortalPasskeyCheck: createAuthEndpoint(STAFF_CHECK_PATH, { method: "POST", body: z.looseObject({}) }, async (ctx) => {
      const headers = ctx.headers ?? ctx.request?.headers ?? new Headers();
      const ip = clientIpFrom(headers);
      const r = await checkStaffPasskey(ctx.body.response, (assertion) => verifyStaffAssertion(headers, assertion), ip);
      if (!r.ok) return ctx.json(r);
      return ctx.json(await finishWith(ctx, r.proof, ip));
    }),
    // A right password signs nobody in: it answers with the step to wait in, a sealed cookie, for the code's check.
    staffPortalPasswordCheck: createAuthEndpoint(STAFF_PASSWORD_PATH, {
      method: "POST", body: z.object({ email: z.string().max(MOST_STAFF_ADDRESS), password: z.string().max(MOST_STAFF_PASSWORD) }),
    }, async (ctx) => {
      const r = await checkStaffPassword(ctx.body.email, ctx.body.password, clientIpFrom(ctx.headers ?? ctx.request?.headers ?? new Headers()), new Date(), ctx.request?.signal);
      if (!r.ok) return ctx.json(r);
      setStaffStep(ctx, r.step);
      return ctx.json({ ok: true as const });
    }),
    // The app's code or a backup code, for the waiting step's person alone: nothing the browser sends names anyone.
    staffPortalCodeCheck: createAuthEndpoint(STAFF_CODE_PATH, { method: "POST", body: z.object({ code: z.string().max(MOST_STAFF_CODE) }) }, async (ctx) => {
      const ip = clientIpFrom(ctx.headers ?? ctx.request?.headers ?? new Headers());
      const r = await checkStaffSecondStep(readStaffStep(ctx), ctx.body.code, ip);
      if (r.ok) return ctx.json(await finishWith(ctx, r.proof, ip));
      if (r.ended) clearStaffStep(ctx);
      return ctx.json({ ok: false as const, error: r.error });
    }),
  },
}) satisfies BetterAuthPlugin;
