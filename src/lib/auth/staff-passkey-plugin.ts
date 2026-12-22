import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { z } from "zod";
import { clientIpFrom } from "@/lib/request";
import { staffLinkVerdict } from "@/lib/staff/signin/links";
import { checkStaffPasskey } from "@/lib/staff/signin/passkey-signin";
import { portalSigninOn } from "@/lib/staff/signin/state";
import { challengeCookieOnly, verifyStaffAssertion } from "./staff-passkey-check";
import { finishStaffSignin } from "./staff-signin-finish";

/** The library's two challenges, the only paths of its own a browser may reach (STAFF_DISABLED_PATHS), and the portal's check. */
export const STAFF_CHALLENGE_PATH = "/passkey/generate-authenticate-options";
export const STAFF_REGISTER_PATH = "/passkey/generate-register-options";
export const STAFF_CHECK_PATH = "/portal-passkey/check";

/**
 * Portal sign-in's endpoints on the staff instance (the staff sign-in spec). While portal sign-in is off all three
 * answer as a path that isn't there. The registration options are given only for a set-up link that may be used now,
 * named by its hash (`context`, never the link itself, since the library stores what it is given), and nothing else in
 * the query (`name` would become the passkey's name). Both challenges are asked with every other cookie taken out, so
 * the library never acts for a session's person.
 */
export const staffPasskeyPlugin = () => ({
  id: "booster-staff-passkey",
  onRequest: async (request: Request, context: { baseURL: string }) => {
    const url = new URL(request.url);
    const base = new URL(context.baseURL).pathname;
    const path = [STAFF_CHALLENGE_PATH, STAFF_REGISTER_PATH, STAFF_CHECK_PATH].find((p) => url.pathname === `${base}${p}`);
    if (!path) return;
    const query = [...url.searchParams.keys()];
    const allowed = (await portalSigninOn()) && (path === STAFF_REGISTER_PATH
      ? query.length === 1 && query[0] === "context" && (await staffLinkVerdict(url.searchParams.get("context"))).ok
      : query.length === 0);
    if (!allowed) return { response: new Response("Not Found", { status: 404 }) };
    if (path !== STAFF_CHECK_PATH) return { request: new Request(request.url, { method: request.method, headers: challengeCookieOnly(request.headers) }) };
  },
  endpoints: {
    // The answer the library's browser ceremony made, sent here instead of to its own verify path. Always a 200 with
    // `ok`, one refusal whatever the reason.
    staffPortalPasskeyCheck: createAuthEndpoint(STAFF_CHECK_PATH, { method: "POST", body: z.looseObject({}) }, async (ctx) => {
      const headers = ctx.headers ?? ctx.request?.headers ?? new Headers();
      const ip = clientIpFrom(headers);
      const r = await checkStaffPasskey(ctx.body.response, (assertion) => verifyStaffAssertion(headers, assertion), ip);
      if (!r.ok) return ctx.json(r);
      return ctx.json((await finishStaffSignin(ctx, r.proof, ip)) ? { ok: true as const } : { ok: false as const, error: "rejected" as const });
    }),
  },
}) satisfies BetterAuthPlugin;
