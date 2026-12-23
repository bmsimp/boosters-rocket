/**
 * A parent's connected Google and Microsoft accounts, and a stand-in for the two providers.
 *
 *   await providersOn("google");                      // what the club's switch will write (slice 3); nothing in src/ does yet
 *   const idp = standInProviders();                   // answers fetch for both token endpoints and key sets, and nothing else
 *   const code = idp.approve(url, { sub: "g-1" });    // the person presses Allow at the address a press answered
 *
 * The ID tokens are signed by a real key the stand-in publishes, and a code is exchanged only with the PKCE verifier its
 * address's challenge was made from, the registered return address, and what the portal proves itself with.
 */
import { createHash } from "node:crypto";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { vi } from "vitest";
import { db } from "@/lib/db/client";
import { parentConnectedAccount, setting } from "@/lib/db/schema";
import { parentReturnAddress } from "@/lib/auth/parent-provider-address";
import type { AccountProvider } from "@/lib/parents/account-providers";
import { ACCOUNTS_ON_KEY } from "@/lib/parents/connected-accounts";
import { seedProvider } from "./db";

export const GOOGLE_APP = "22222222-3333-4444-5555-666666666666.apps.googleusercontent.com";
export const MICROSOFT_APP = "0f8fad5b-d9cb-469f-a165-70867728950e";
export const MICROSOFT_TENANT = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

export async function seedConnectedAccount(parentId: string, o: { provider?: AccountProvider; accountId?: string; shownEmail?: string } = {}) {
  const row = { provider: o.provider ?? "google" as const, accountId: o.accountId ?? `sub-${parentId}`, shownEmail: o.shownEmail ?? "outside@example.net" };
  await db.insert(parentConnectedAccount).values({ parentId, how: "settings", ...row });
  return row;
}

/** The club's apps saved, and the providers named switched on. */
export async function providersOn(...on: AccountProvider[]): Promise<void> {
  if (on.includes("google")) await seedProvider("parent-google", { clientId: GOOGLE_APP });
  if (on.includes("microsoft")) await seedProvider("parent-microsoft", { clientId: MICROSOFT_APP, tenantId: MICROSOFT_TENANT });
  await switchProviders(...on);
}
export async function switchProviders(...on: AccountProvider[]): Promise<void> {
  const value = { google: on.includes("google"), microsoft: on.includes("microsoft") };
  await db.insert(setting).values({ key: ACCOUNTS_ON_KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value } });
}

type Approved = { challenge: string; claims: Record<string, unknown>; provider: AccountProvider };
/** `forged`: signed by a key the provider never published, under the published key's name. */
export type Claims = Record<string, unknown> & { sub?: string; tid?: string; oid?: string; email?: string };

export function standInProviders() {
  const keys = generateKeyPair("RS256", { extractable: true }), others = generateKeyPair("RS256");
  const codes = new Map<string, Approved & { forged: boolean }>();
  const asked: string[] = [];
  let next = 1;
  const KEYS = ["https://www.googleapis.com/oauth2/v3/certs", "https://login.microsoftonline.com/common/discovery/v2.0/keys"];
  const TOKENS: Record<string, AccountProvider> = { "https://oauth2.googleapis.com/token": "google", "https://login.microsoftonline.com/common/oauth2/v2.0/token": "microsoft" };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    asked.push(req.url);
    if (KEYS.includes(req.url)) return Response.json({ keys: [{ ...(await exportJWK((await keys).publicKey)), kid: "k1", alg: "RS256", use: "sig" }] });
    const provider = TOKENS[req.url];
    if (!provider) throw new Error(`unexpected request to ${req.url}`);
    const form = new URLSearchParams(await req.text());
    const code = codes.get(form.get("code") ?? "");
    const proved = provider === "google" ? form.get("client_secret") === "seeded-secret" || req.headers.has("authorization") : Boolean(form.get("client_assertion"));
    const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
    if (!code || code.provider !== provider || code.challenge !== challenge || !proved
      || form.get("redirect_uri") !== parentReturnAddress(`parent-${provider}`)) return Response.json({ error: "invalid_grant" }, { status: 400 });
    codes.delete(form.get("code")!);
    const id_token = await new SignJWT(code.claims).setProtectedHeader({ alg: "RS256", kid: "k1" }).sign((await (code.forged ? others : keys)).privateKey);
    return Response.json({ access_token: "an-access-token", token_type: "Bearer", expires_in: 3600, id_token });
  });
  return {
    /** Every address the portal asked, in order. */
    asked,
    /** Allow, at the address a press answered, by the account these claims are of: the code the provider sends back. */
    approve(url: string, claims: Claims, o: { forged?: boolean } = {}): string {
      const u = new URL(url), provider: AccountProvider = u.hostname === "accounts.google.com" ? "google" : "microsoft";
      const now = Math.floor(Date.now() / 1000), code = `code-${next++}`;
      const iss = provider === "google" ? "https://accounts.google.com" : `https://login.microsoftonline.com/${claims.tid}/v2.0`;
      codes.set(code, { provider, challenge: u.searchParams.get("code_challenge") ?? "", forged: o.forged === true,
        claims: { iss, aud: u.searchParams.get("client_id"), iat: now, exp: now + 3600, nonce: u.searchParams.get("nonce"), sub: "sub", ...claims } });
      return code;
    },
  };
}
