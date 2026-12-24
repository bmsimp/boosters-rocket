import { betterAuth } from "better-auth";
import { passkey } from "@better-auth/passkey";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { db } from "@/lib/db/client";
import { recordSignin, recordSignout } from "./signin-audit";
import { staffAuthUser, staffAuthSession, staffAuthAccount, staffAuthVerification, staffAuthPasskey } from "@/lib/db/schema";
import { env } from "@/env";
import { loadProviders, type LoadedProviders } from "./providers";
import { createEntraAssertionGetter } from "./client-assertion";
import { clientAddress, stampingHandler } from "./client-address";
import { passkeyOrigin, portal } from "./passkey-origin";
import { onStaffAssertion, onStaffRegistration, stoppedByPortal } from "./staff-passkey-check";
import { STAFF_CHALLENGE_PATH, STAFF_CHECK_PATH, STAFF_CODE_PATH, STAFF_PASSWORD_PATH, STAFF_REGISTER_PATH, staffPasskeyPlugin } from "./staff-passkey-plugin";
import { isStaffFinishing, mayMakeStaffSession } from "./staff-signin-finish";
import { adminOfBackIn } from "@/lib/staff/signin/back-in";
import { firstAdminOf } from "@/lib/staff/signin/first-admin";
import { staffLinkVerdict } from "@/lib/staff/signin/links";
import { accountOfContext } from "@/lib/staff/signin/proof";
import { RATE_LIMITS } from "@/lib/parents/rate-limit";

/**
 * Where a staff sign-in that didn't finish goes: the staff sign-in page, with Better Auth's `error` in the address, which
 * is all that page looks for (issue #200; docs/agents/sign-in.md, "Staff: a sign-in that didn't finish").
 */
const STAFF_SIGN_IN = "/staff/sign-in";

/**
 * The same instance, with a state failure that Better Auth sends to the sign-in's own error address (/refused: its row was
 * there, but its cookie was missing or another's, or its time was over) sent to the staff sign-in page too. No account was
 * judged, so "We can't sign you in with that account" would be wrong. Every other answer is untouched.
 */
function stateFailuresToSignIn<A extends { handler: (req: Request) => Promise<Response> }>(auth: A): A {
  const handler = auth.handler;
  auth.handler = async (req: Request) => {
    const res = await handler(req);
    const location = res.headers.get("location");
    if (!location) return res;
    const to = URL.parse(location, env.APP_URL);
    if (!to || to.origin !== new URL(env.APP_URL).origin || to.pathname !== "/refused" || to.searchParams.get("error") !== "state_mismatch") return res;
    const headers = new Headers(res.headers);
    headers.set("location", `${STAFF_SIGN_IN}?error=state_mismatch`);
    return new Response(null, { status: res.status, headers });
  };
  return auth;
}

/**
 * Better Auth's routes staff don't need, which answer 404: several write and none is audited, linking or unlinking an
 * account would give a person two kinds of sign-in or none, and the passkey library's own verifying, listing and
 * changing are the portal's to do (staff-passkey-plugin.ts, src/lib/staff/signin/). Left: /sign-in/social and its
 * return, /get-session, /sign-out, /ok, /error, /reset-password/:token (a redirect that writes nothing; no such token is made), the two passkey challenges and the portal's own checks (a passkey, a password, its second step).
 */
export const STAFF_DISABLED_PATHS = [
  "/sign-up/email", "/sign-in/email", "/reset-password", "/request-password-reset", "/verify-password",
  "/verify-email", "/send-verification-email", "/change-email", "/change-password", "/update-session", "/update-user",
  "/delete-user", "/delete-user/callback", "/list-sessions", "/revoke-session", "/revoke-sessions", "/revoke-other-sessions",
  "/link-social", "/list-accounts", "/unlink-account", "/refresh-token", "/get-access-token", "/account-info",
  "/passkey/verify-authentication", "/passkey/verify-registration",
  "/passkey/list-user-passkeys", "/passkey/delete-passkey", "/passkey/update-passkey",
];

/**
 * The passkey library for staff (the staff sign-in spec, section 8), at the portal's own address as the parents' is, and
 * always asking for the person's face, fingerprint or PIN. A new one is made for a set-up link, with no session, whose
 * person is the link's; or on Your account, for the session the plugin named (`accountOfContext()`), whose person is given
 * by their sign-in account's id, so the library tells the browser which passkeys they have already. Either is saved as
 * "{Name} (staff)", so someone who is a parent too can tell theirs apart.
 */
const staffPasskeys = () => passkey({
  rpID: portal().hostname,
  rpName: "Boosters Rocket",
  origin: passkeyOrigin(),
  authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
  authentication: { afterVerification: onStaffAssertion },
  registration: {
    requireSession: false,
    resolveUser: async ({ context }) => {
      const mine = await accountOfContext(context);
      if (mine) return { id: mine.authUserId, name: `${mine.name} (staff)`, displayName: `${mine.name} (staff)` };
      const back = await adminOfBackIn(context);
      if (back) return { id: back.id, name: `${back.name} (staff)`, displayName: `${back.name} (staff)` };
      const first = await firstAdminOf(context);
      if (first) return { id: first.id, name: `${first.name} (staff)`, displayName: `${first.name} (staff)` };
      const verdict = await staffLinkVerdict(context);
      if (!verdict.ok) throw new Error("no such link");
      const name = `${verdict.link.name} (staff)`;
      return { id: verdict.link.staffUserId, name, displayName: name };
    },
    afterVerification: onStaffRegistration,
  },
});

/** Better Auth's log, without what a failed passkey check would quote (a challenge, an origin), and without the portal's own stop. */
function staffLog(level: "debug" | "info" | "warn" | "error", message: string, ...args: unknown[]) {
  const verifying = message.startsWith("Failed to verify");
  if (verifying && stoppedByPortal()) return;
  const line = `${new Date().toISOString()} ${level.toUpperCase()} [Better Auth]: ${message}`;
  (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(line, ...(verifying ? [] : args));
}

function buildStaffAuth(p: LoadedProviders) {
  return betterAuth({
    appName: "Boosters Rocket staff",
    baseURL: env.APP_URL,
    basePath: "/api/auth/staff",
    secret: env.BETTER_AUTH_SECRET,
    logger: { log: staffLog },
    disabledPaths: STAFF_DISABLED_PATHS,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user: staffAuthUser, session: staffAuthSession, account: staffAuthAccount, verification: staffAuthVerification, passkey: staffAuthPasskey },
    }),
    // Better Auth's own cap in memory, in production alone, before anything reaches Postgres: what the database allows in 15 minutes.
    rateLimit: { customRules: {
      [STAFF_CHALLENGE_PATH]: { window: 60, max: RATE_LIMITS.staff_passkey_ip.max },
      [STAFF_CHECK_PATH]: { window: 60, max: RATE_LIMITS.staff_passkey_ip.max },
      [STAFF_REGISTER_PATH]: { window: 60, max: RATE_LIMITS.staff_link_ip.max },
      [STAFF_PASSWORD_PATH]: { window: 60, max: RATE_LIMITS.staff_password_ip.max },
      [STAFF_CODE_PATH]: { window: 60, max: RATE_LIMITS.staff_code_ip.max },
    } },
    emailAndPassword: { enabled: false },
    // For a failure with no known sign-in behind it: a state already used, unknown or missing, above all (a return address
    // loaded twice). Better Auth also uses it for a malformed return and a database error during one, and for its own
    // /error page. Without it, they land on the parent side ("/?error=...").
    onAPIError: { errorURL: STAFF_SIGN_IN },
    account: { accountLinking: { enabled: false } },
    // The visitor's address comes from the portal's one reading of it (client-address.ts), not from a header named here.
    advanced: { cookiePrefix: "br_staff", ipAddress: clientAddress() },
    databaseHooks: { session: {
      create: {
        before: async (session, ctx) => ((await mayMakeStaffSession(session.userId, ctx)) ? undefined : false),
        // A portal sign-in's row is written by its last check, with what it proved read again (staffSigninStands()).
        after: async (session, ctx) => { if (!isStaffFinishing()) await recordSignin("staff", session, ctx); },
      },
      delete: { after: (session, ctx) => recordSignout("staff", session, ctx) },
    } },
    session: { expiresIn: 60 * 60 * 12, updateAge: 60 * 60 },
    plugins: [staffPasskeyPlugin(), staffPasskeys()],
    socialProviders: {
      ...(p.staffMicrosoft ? { microsoft: {
        clientId: p.staffMicrosoft.config.clientId,
        tenantId: p.staffMicrosoft.config.tenantId, // single-tenant: only the club's own directory
        // Certificate credential (private_key_jwt); there is no client secret. Better Auth calls this for the code
        // exchange and for refreshes, passing the real token endpoint, which becomes the assertion's audience.
        clientAssertion: createEntraAssertionGetter({ ...p.staffMicrosoft.assertion, clientId: p.staffMicrosoft.config.clientId }),
      } } : {}),
      ...(p.staffGoogle ? { google: { clientId: p.staffGoogle.config.clientId, clientSecret: p.staffGoogle.secret } } : {}),
    },
  });
}

export type StaffAuth = ReturnType<typeof buildStaffAuth>;
let built: { version: number; auth: StaffAuth } | null = null;

/** The staff Better Auth instance for the current stored providers; rebuilt after a provider is saved. */
export async function getStaffAuth(): Promise<StaffAuth> {
  const p = await loadProviders();
  if (!built || built.version !== p.version) built = { version: p.version, auth: stateFailuresToSignIn(stampingHandler(buildStaffAuth(p))) };
  return built.auth;
}
