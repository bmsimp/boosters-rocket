// Google and Microsoft for a parent's own account (the spec of 2026-12-21, section 6): the address a press goes out to, and
// who the provider says came back. Better Auth's provider objects do the work, in process; its own /sign-in/social and
// /link-social stay off (parent-auth.ts). Only `openid email profile` is asked for, the account chooser is always shown, no
// photo is fetched, and the tokens are read here and dropped. Server only; parent code.
import "server-only";
import { google, microsoft } from "better-auth/social-providers";
import { verifyProviderIdToken } from "better-auth/oauth2";
import { decodeJwt } from "jose";
import { normalizeEmail } from "@/lib/email";
import type { AccountProvider } from "@/lib/parents/account-providers";
import { createEntraAssertionGetter } from "./client-assertion";
import { parentReturnAddress } from "./parent-provider-address";
import type { ParentProviderKey } from "./provider-fields";
import { loadParentProvider, type LoadedParentProvider } from "./providers";

export const PROVIDER_KEY: Record<AccountProvider, ParentProviderKey> = { google: "parent-google", microsoft: "parent-microsoft" };

const ASKED = { disableDefaultScope: true, scope: ["openid", "email", "profile"], prompt: "select_account" as const };

/** Microsoft with no tenant: any work, school or personal account, each token's issuer held to its own tenant by the library. */
const providerOf = (p: LoadedParentProvider) => p.key === "parent-google"
  ? google({ clientId: p.clientId, clientSecret: p.secret, includeGrantedScopes: false, ...ASKED })
  : microsoft({ clientId: p.clientId, clientAssertion: createEntraAssertionGetter({ ...p.assertion, clientId: p.clientId }), disableProfilePhoto: true, ...ASKED });

/** Whether the club's app for this provider is saved and this server can read what it proves itself with. */
export const providerReadable = async (provider: AccountProvider): Promise<boolean> => (await loadParentProvider(PROVIDER_KEY[provider])) !== null;

/** Where a press sends the browser, or null when the club's app isn't there to use. */
export async function accountAddress(provider: AccountProvider, t: { state: string; nonce: string; verifier: string }): Promise<string | null> {
  const p = await loadParentProvider(PROVIDER_KEY[provider]);
  if (!p) return null;
  const url = await providerOf(p).createAuthorizationURL({ state: t.state, codeVerifier: t.verifier, redirectURI: parentReturnAddress(p.key) });
  // The library's address carries no nonce; the token's is checked against it at the return.
  url.searchParams.set("nonce", t.nonce);
  return url.href;
}

/**
 * The account that came back: the provider's fixed id for it, the address it shows, which is only ever a label, and
 * `vouched`, the address Google itself answers for (vouchedAddress()), the one address that may name a person.
 */
export type CameBack = { accountId: string; shownEmail: string | null; vouched: string | null };

/** A claim as text, or null: empty, too long, or holding a control character (Postgres refuses a NUL). */
const text = (v: unknown, most: number): string | null => (typeof v === "string" && v.trim() !== "" && v.length <= most && !/\p{Cc}/u.test(v) ? v.trim() : null);

/** The provider's fixed id for the account: Google's `sub`; Microsoft's `tid` and `oid` together, since an `oid` alone is one directory's. */
function idOf(provider: AccountProvider, claims: Record<string, unknown>): string | null {
  if (provider === "google") return text(claims.sub, 255);
  const tid = text(claims.tid, 64), oid = text(claims.oid, 64);
  return tid && oid ? `${tid}:${oid}`.toLowerCase() : null;
}

/**
 * The address Google answers for, as the portal keeps addresses, or null: the token says it is verified, and it is Gmail's
 * own or in a Google Workspace (`hd`). Any other address was only ever confirmed once, and may be someone else's by now.
 * Plain ASCII only, so no letter that lower-cases into another makes a match. Microsoft answers for none.
 */
function vouchedAddress(provider: AccountProvider, claims: Record<string, unknown>): string | null {
  const raw = provider === "google" && claims.email_verified === true ? text(claims.email, 320) : null;
  const address = raw && /^[\x21-\x7e]+$/.test(raw) ? normalizeEmail(raw) : null;
  if (!address) return null;
  return ["gmail.com", "googlemail.com"].includes(address.slice(address.lastIndexOf("@") + 1)) || text(claims.hd, 255) !== null ? address : null;
}

/**
 * Exchanges the code and checks the ID token (its signature, issuer, audience, age and nonce). Null for anything that
 * doesn't hold, and for a provider that can't be reached: why is never logged, since a failed exchange's error may quote
 * what was sent.
 */
export async function accountThatCameBack(provider: AccountProvider, t: { code: string; nonce: string; verifier: string }): Promise<CameBack | null> {
  try {
    const p = await loadParentProvider(PROVIDER_KEY[provider]);
    if (!p) return null;
    const with_ = providerOf(p);
    const tokens = await with_.validateAuthorizationCode({ code: t.code, codeVerifier: t.verifier, redirectURI: parentReturnAddress(p.key) });
    const idToken = tokens?.idToken;
    if (!idToken || !(await verifyProviderIdToken(with_, idToken, t.nonce))) return null;
    const claims = decodeJwt(idToken) as Record<string, unknown>;
    const accountId = idOf(provider, claims);
    return accountId ? { accountId, shownEmail: text(claims.email, 320) ?? text(claims.preferred_username, 320), vouched: vouchedAddress(provider, claims) } : null;
  } catch {
    return null;
  }
}
