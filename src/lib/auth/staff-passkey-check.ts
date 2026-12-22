// The passkey library's verification for the staff door, run in process and never trusted to write or sign in (the staff
// sign-in spec, section 8). The library spends the challenge, checks the answer against the portal's address and, for a
// sign-in, the stored key and counter, then calls the callbacks below, which note what it verified and stop it there: it
// inserts no passkey, writes no counter and asks for no session. The portal then does the write itself, in one
// transaction with its audit row (src/lib/staff/signin/). Its own scopes, never the parents' (passkey-check.ts). Server only.
import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { PASSKEY_ERROR_CODES } from "@better-auth/passkey";

/** A sign-in's verified passkey: its credential id and the counter it has now. */
export type VerifiedAssertion = { credentialId: string; counter: number };
/** A new passkey, verified: the row's columns that come from the library. */
export type VerifiedRegistration = { credentialId: string; publicKey: string; counter: number; deviceType: string; backedUp: boolean; aaguid: string | null };

type Box = { kind: "sign-in"; found: VerifiedAssertion | null } | { kind: "set-up"; link: string; found: VerifiedRegistration | null; refused: "not_verified" | "other_link" | null };
const scope = new AsyncLocalStorage<Box>();

/** Thrown to stop the library once the portal has what it needs. */
class Stop extends Error {}
/** Whether the error the library is logging is the portal's own stop after a verification that went through. */
export const stoppedByPortal = (): boolean => (scope.getStore()?.found ?? null) !== null;

type AssertionCallback = { verification: { authenticationInfo: { credentialID: string; newCounter: number; userVerified: boolean } } };
/** The library's `authentication.afterVerification` (staff-auth.ts). Outside a scope it only stops: no staff sign-in is made any other way. */
export async function onStaffAssertion(o: AssertionCallback): Promise<void> {
  const box = scope.getStore();
  const info = o.verification.authenticationInfo;
  if (box?.kind === "sign-in" && info.userVerified) box.found = { credentialId: info.credentialID, counter: info.newCounter };
  throw new Stop();
}

type RegistrationCallback = { context?: string | null; verification: { registrationInfo?: { userVerified: boolean; aaguid?: string; credentialDeviceType: string; credentialBackedUp: boolean;
  credential: { id: string; publicKey: Uint8Array; counter: number } } } };
/** The library's `registration.afterVerification`: the challenge must have been made for this same link (`context`, its hash). */
export async function onStaffRegistration(o: RegistrationCallback): Promise<never> {
  const box = scope.getStore();
  const info = o.verification.registrationInfo;
  if (box?.kind === "set-up" && info) {
    if (o.context !== box.link) box.refused = "other_link";
    else if (!info.userVerified) box.refused = "not_verified";
    // As the library stores a key: standard base64 of its COSE bytes.
    else box.found = { credentialId: info.credential.id, publicKey: Buffer.from(info.credential.publicKey).toString("base64"), counter: info.credential.counter,
      deviceType: info.credentialDeviceType, backedUp: info.credentialBackedUp, aaguid: info.aaguid ?? null };
  }
  throw new Stop();
}

/**
 * The request's headers with every cookie but the library's own signed challenge cookie taken out. With a session in the
 * request the library acts for that session's person instead: an Admin who opens a link in their own browser, say.
 */
export function challengeCookieOnly(from: Headers): Headers {
  const headers = new Headers(from);
  const kept = (from.get("cookie") ?? "").split(";").map((c) => c.trim()).filter((c) => /^(__Secure-)?br_staff\.better-auth-passkey=/.test(c));
  if (kept.length) headers.set("cookie", kept.join("; ")); else headers.delete("cookie");
  return headers;
}

const challengeGone = (e: unknown) => (e as { body?: { code?: unknown } } | null)?.body?.code === PASSKEY_ERROR_CODES.CHALLENGE_NOT_FOUND.code;

async function run(box: Box, call: (api: Awaited<ReturnType<typeof import("./staff-auth")["getStaffAuth"]>>["api"]) => Promise<unknown>): Promise<"challenge_used" | "passkey_failed" | null> {
  // Imported here, not at the top: staff-auth.ts imports this module for its callbacks.
  const { getStaffAuth } = await import("./staff-auth");
  const { api } = await getStaffAuth();
  try {
    await scope.run(box, () => call(api));
  } catch (e) {
    return box.found ? null : challengeGone(e) ? "challenge_used" : "passkey_failed";
  }
  // The callbacks always stop the library, so an answer means they never ran: refused.
  return "passkey_failed";
}

/** Verifies one sign-in's answer, already read and bounded, with this request's headers. */
export async function verifyStaffAssertion(headers: Headers, response: object): Promise<{ ok: true; passkey: VerifiedAssertion } | { ok: false; reason: "challenge_used" | "passkey_failed" }> {
  const box: Box = { kind: "sign-in", found: null };
  const reason = await run(box, (api) => api.verifyPasskeyAuthentication({ body: { response: response as never }, headers: challengeCookieOnly(headers) }));
  return box.found ? { ok: true, passkey: box.found } : { ok: false, reason: reason ?? "passkey_failed" };
}

/** Verifies a new passkey's answer for one link (its hash), with this request's headers. */
export async function verifyStaffRegistration(headers: Headers, response: object, link: string): Promise<{ ok: true; passkey: VerifiedRegistration }
  | { ok: false; reason: "challenge_used" | "passkey_failed" | "not_verified" | "other_link" }> {
  const box: Box = { kind: "set-up", link, found: null, refused: null };
  const reason = await run(box, (api) => api.verifyPasskeyRegistration({ body: { response: response as never }, headers: challengeCookieOnly(headers) }));
  return box.found ? { ok: true, passkey: box.found } : { ok: false, reason: box.refused ?? reason ?? "passkey_failed" };
}
