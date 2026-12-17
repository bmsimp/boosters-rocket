import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { db } from "@/lib/db/client";
import { recordSignin, recordSignout } from "./signin-audit";
import { staffAuthUser, staffAuthSession, staffAuthAccount, staffAuthVerification } from "@/lib/db/schema";
import { env } from "@/env";
import { loadProviders, type LoadedProviders } from "./providers";
import { createEntraAssertionGetter } from "./client-assertion";
import { clientAddress, stampingHandler } from "./client-address";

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

function buildStaffAuth(p: LoadedProviders) {
  return betterAuth({
    appName: "Boosters Rocket staff",
    baseURL: env.APP_URL,
    basePath: "/api/auth/staff",
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user: staffAuthUser, session: staffAuthSession, account: staffAuthAccount, verification: staffAuthVerification },
    }),
    emailAndPassword: { enabled: false },
    // For a failure with no known sign-in behind it: a state already used, unknown or missing, above all (a return address
    // loaded twice). Better Auth also uses it for a malformed return and a database error during one, and for its own
    // /error page. Without it, they land on the parent side ("/?error=...").
    onAPIError: { errorURL: STAFF_SIGN_IN },
    account: { accountLinking: { enabled: false } },
    // The visitor's address comes from the portal's one reading of it (client-address.ts), not from a header named here.
    advanced: { cookiePrefix: "br_staff", ipAddress: clientAddress() },
    databaseHooks: { session: {
      create: { after: (session, ctx) => recordSignin("staff", session, ctx) },
      delete: { after: (session, ctx) => recordSignout("staff", session, ctx) },
    } },
    session: { expiresIn: 60 * 60 * 12, updateAge: 60 * 60 },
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
