// The portal's signed calls to Boosters Rocket Connect, the relay, for every service it connects through it
// (QuickBooks, Square, Stripe; docs/superpowers/specs/2026-11-24-connect-through-boosters-rocket-design.md, and the
// relay's SPEC.md sections 2 and 4): one signed POST, the registration's check, and the relay's go address. Every call
// is signed with the portal's one registration (qbo_relay: its portal id and its sealed Ed25519 key, made on Settings,
// Boosters Rocket Connect, by ./registration.ts), with ./sign.ts, sent to the relay's address only (./address.ts), never
// follows a redirect and gives up after 15 seconds. The relay's answers are untrusted: each service's own calls read
// them (src/plugins/<key>/relay.ts), and nothing here keeps or shows anything it says but the check's name, as text.
// A call may mark its outcome for Health (RELAY_MARK): times and a fixed word, never a token, a code, a body or an id.
//
// Staff and worker code only (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it opens the portal's
// private key to sign.
import { eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { qboRelay, setting } from "@/lib/db/schema";
import { secretBox, SecretBoxError } from "@/lib/crypto/secret-box";
import { connectRelayUrl } from "./address";
import { importRelayKey, signedHeaders } from "./sign";

const TIMEOUT_MS = 15_000;
/**
 * The label the portal's private key is sealed under in qbo_relay. Fixed since the key was first made on QuickBooks
 * settings: a sealed key opens only under the label it was sealed with, so changing it would make every club register
 * again.
 */
export const CONNECT_KEY_AAD = "qbo:relay-key";
export const CHECK_PATH = "/v1/portal/check";
/** A route of the relay's: `/v1/` and lowercase letters, digits, `_`, `-` and `/`, never `//` or `..`. */
const RELAY_PATH = /^\/v1(?:\/[a-z0-9_-]+)+$/;

/**
 * When the relay last answered and last failed, and how, for the Health page's line about it (the QuickBooks plugin's,
 * whose calls mark it). The key is older than the move into the core, and kept so the marks already written still read.
 */
export const RELAY_MARK = "health.mark.quickbooks_relay";
export const RELAY_FAIL_WORDS = ["unauthorized", "busy", "unreachable", "relay_error"] as const;
export type RelayFailWord = (typeof RELAY_FAIL_WORDS)[number];
export type RelayMark = { lastOkAt: string | null; lastFailAt: string | null; lastFailWord: RelayFailWord | null };
const EMPTY_MARK: RelayMark = { lastOkAt: null, lastFailAt: null, lastFailWord: null };

export async function readRelayMark(): Promise<RelayMark | null> {
  const [row] = await db.select().from(setting).where(eq(setting.key, RELAY_MARK));
  return row ? { ...EMPTY_MARK, ...(row.value as Partial<RelayMark>) } : null;
}

/**
 * Records one signed call's outcome. Under a lock of its key, so two calls at once take turns and neither is lost.
 * Never throws: a mark that can't be written must not stop a refresh, and the next call writes it again. It runs
 * outside the caller's transaction, so a refresh that rolls back still leaves its mark.
 */
async function markRelay(outcome: { ok: true } | { ok: false; word: RelayFailWord }, now = new Date()): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`booster.mark:${RELAY_MARK}`}))`);
      const [row] = await tx.select().from(setting).where(eq(setting.key, RELAY_MARK));
      const before: RelayMark = row ? { ...EMPTY_MARK, ...(row.value as Partial<RelayMark>) } : EMPTY_MARK;
      const at = now.toISOString();
      const next: RelayMark = outcome.ok ? { ...before, lastOkAt: at } : { ...before, lastFailAt: at, lastFailWord: outcome.word };
      await tx.insert(setting).values({ key: RELAY_MARK, value: next }).onConflictDoUpdate({ target: setting.key, set: { value: next, updatedAt: now } });
    });
  } catch {
    // Nothing to do: the next call writes it again.
  }
}

/**
 * Why a signed call gave no answer to read, in a fixed word each service puts in its own words: not registered (no
 * portal id, or `as` names a key that isn't held now), the key can't be opened with this server's encryption key, no
 * answer at all, an answer that isn't JSON, a 401, a 429, a 5xx, or any other status.
 */
export type ConnectFailure = "not_registered" | "unreadable" | "unreachable" | "bad_answer" | "unauthorized" | "busy" | "server" | "status";
export class ConnectRelayError extends Error {
  constructor(readonly code: ConnectFailure) { super(`Boosters Rocket Connect: ${code}`); }
}
const MARK_WORD: Record<Exclude<ConnectFailure, "not_registered" | "unreadable">, RelayFailWord> = {
  unreachable: "unreachable", server: "unreachable", bad_answer: "relay_error", status: "relay_error", unauthorized: "unauthorized", busy: "busy",
};

/** The registration a call was signed under: the portal id and the public key (never the private half). */
export type SignedAs = { portalId: string; publicKey: string };
type Signer = SignedAs & { key: CryptoKey };

/**
 * The portal's id and its signing key, opened from qbo_relay. Refused when the portal isn't registered yet. `as` signs
 * under an earlier registration instead: its id, with the key held now, and only while that key is still the one it
 * named (a new key can't sign for the old one).
 */
async function connectSigner(as?: SignedAs): Promise<Signer> {
  const [r] = await db.select().from(qboRelay);
  if (!r?.portalId || (as && as.publicKey !== r.publicKey)) throw new ConnectRelayError("not_registered");
  const portalId = as?.portalId ?? r.portalId;
  try {
    return { portalId, publicKey: r.publicKey, key: await importRelayKey(secretBox().open({ ciphertext: r.privateKeyCiphertext, keyId: r.privateKeyKeyId }, CONNECT_KEY_AAD)) };
  } catch (e) {
    if (e instanceof SecretBoxError) throw new ConnectRelayError("unreadable");
    throw e;
  }
}

/**
 * Whether the registration a call was signed under (a redemption's `signedAs`) is still the portal's, with qbo_relay
 * locked to the end of `tx`. A service storing tokens it redeemed through the relay asks this first, before it locks its
 * own row (the order the registration's own changes take them, src/lib/connect/registration.ts): a key replaced or an
 * id changed since the redemption would leave tokens the relay knows under a registration the portal no longer has.
 */
export async function registrationStands(tx: Tx, as: SignedAs): Promise<boolean> {
  const [r] = await tx.select({ portalId: qboRelay.portalId, publicKey: qboRelay.publicKey }).from(qboRelay).for("update");
  return Boolean(r && r.portalId === as.portalId && r.publicKey === as.publicKey);
}

/**
 * How a call marks Health's line: `all` (QuickBooks' connect, refresh, revoke and forget: every answer and every
 * failure), `answers` (the registration's check, pressed by hand: an answer only, so a check never overwrites how the
 * real calls fare), or `none` (the store services', whose Health lines are their own).
 */
export type MarkAs = "all" | "answers" | "none";

/**
 * One signed POST. Answers the relay's status and JSON body for a 200 or a 400 (the call decides what a 400 means), with
 * the registration it was signed under; throws a ConnectRelayError otherwise, after marking it as `mark` says. The body
 * is signed as the exact bytes sent.
 */
export async function signedRelayPost(path: string, payload: Record<string, unknown>, o: { as?: SignedAs; mark: MarkAs }): Promise<{ status: 200 | 400; body: unknown; signedAs: SignedAs }> {
  // Only one of the relay's own routes: a path is appended to its origin, so anything else could name another host.
  if (!RELAY_PATH.test(path)) throw new Error("Not a Boosters Rocket Connect route.");
  const signer = await connectSigner(o.as);
  const signedAs = { portalId: signer.portalId, publicKey: signer.publicKey };
  const fail = async (code: keyof typeof MARK_WORD): Promise<never> => {
    if (o.mark === "all") await markRelay({ ok: false, word: MARK_WORD[code] });
    throw new ConnectRelayError(code);
  };
  const body = JSON.stringify(payload);
  let res: Response;
  try {
    res = await fetch(`${connectRelayUrl()}${path}`, {
      method: "POST", body, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store",
      headers: { ...(await signedHeaders({ portalId: signer.portalId, privateKey: signer.key, verb: "POST", path, body })), accept: "application/json" },
    });
  } catch {
    return fail("unreachable");
  }
  if (res.status === 200 || res.status === 400) {
    let answer: unknown;
    try { answer = await res.json(); } catch { return fail("bad_answer"); }
    if (o.mark !== "none") await markRelay({ ok: true });
    return { status: res.status, body: answer, signedAs };
  }
  await res.body?.cancel().catch(() => {});
  if (res.status === 401) return fail("unauthorized");
  if (res.status === 429) return fail("busy");
  // A 5xx is the relay down behind its edge, or failing to reach the service behind it.
  return fail(res.status >= 500 ? "server" : "status");
}

/** One field of the relay's answer, or undefined: its answers are untrusted, so nothing is assumed of their shape. */
export const relayField = (body: unknown, key: string): unknown => (typeof body === "object" && body !== null ? (body as Record<string, unknown>)[key] : undefined);

/**
 * The address to send an Admin's browser to, if the relay's answer is one of its own one-time go addresses under
 * `goPath` (each service's, ending in a slash): the relay's origin, that path and a ticket of URL-safe characters,
 * nothing else. Null for anything else.
 */
export function relayGoAddress(url: unknown, goPath: string): string | null {
  if (typeof url !== "string" || url.length > 500) return null;
  const prefix = `${connectRelayUrl()}${goPath}`;
  if (!url.startsWith(prefix) || !/^[A-Za-z0-9_-]{16,200}$/.test(url.slice(prefix.length))) return null;
  try {
    const u = new URL(url);
    return u.origin === connectRelayUrl() && u.search === "" && u.hash === "" && u.username === "" && u.password === "" ? url : null;
  } catch {
    return null;
  }
}

/** This portal's id with Boosters Rocket Connect, or null while it isn't registered. */
export async function connectPortalId(): Promise<string | null> {
  const [r] = await db.select({ portalId: qboRelay.portalId }).from(qboRelay);
  return r?.portalId ?? null;
}

/** Whether this portal is registered with Boosters Rocket Connect (a portal id saved beside its key), so a connect through it can start. */
export const connectRegistered = async (): Promise<boolean> => (await connectPortalId()) !== null;

/** The environments the relay may name for a portal: real accounts, and test ones. */
export type ConnectEnvironment = "production" | "sandbox";

export type RelayCheck =
  | { answer: "registered"; name: string; environments: ConnectEnvironment[] }
  | { answer: "not_matching" }
  | { answer: "unreachable" };

/**
 * The registration's check (the Connect spec's section 5, "Checking the registration"): whether the relay knows this
 * portal by the id saved and the key it signs with. A 200 is "registered", with the name the relay holds (text only, at
 * most 200 characters; shown as text and never kept) and the environments it allows (only the two it may name); a 401 is
 * "not_matching" (the id or the key isn't what was registered, or the portal was revoked); anything else, a 429
 * included, is "unreachable", to try again. It never throws for the relay's answer, and changes nothing but the mark,
 * and that only when the relay answers: its 401, 429 or silence leaves Health's mark to the real calls.
 */
export async function relayCheck(): Promise<RelayCheck> {
  let r: { status: 200 | 400; body: unknown };
  try {
    r = await signedRelayPost(CHECK_PATH, {}, { mark: "answers" });
  } catch (e) {
    if (e instanceof ConnectRelayError) return e.code === "unauthorized" ? { answer: "not_matching" } : { answer: "unreachable" };
    throw e;
  }
  const portal = relayField(r.body, "portal"), name = relayField(portal, "name"), environments = relayField(portal, "environments");
  if (r.status !== 200 || relayField(r.body, "status") !== "ok" || typeof name !== "string") return { answer: "unreachable" };
  const allowed = Array.isArray(environments) ? (["production", "sandbox"] as const).filter((e) => environments.includes(e)) : [];
  return { answer: "registered", name: name.trim().slice(0, 200), environments: allowed };
}
