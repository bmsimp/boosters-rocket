// The Square store plugin's connection (docs/superpowers/specs/2026-11-29-store-plugin-design.md, sections 3 and 4):
// how the portal connects (through Boosters Rocket Connect, the default, or with the club's own Square app), a connect
// started and finished by Square's OAuth, the seller and the location orders are made at, the sealed tokens and their
// refresh, and disconnect. One row, `square_connection`. Every token and key is sealed (secretBox()) under its own
// label and opened only to make a call; none is returned, shown, logged or audited. Square's words (the seller's and
// location's names) are kept as text, cut to size, and drawn as text only.
//
// Staff and worker code only (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it holds the club's tokens.
import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, isNull, notLike, or, sql } from "drizzle-orm";
import { env } from "@/env";
import { db, type Tx } from "@/lib/db/client";
import { squareConnection, storeOrder } from "@/lib/db/schema";
import { secretBox } from "@/lib/crypto/secret-box";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { duesUnderWay, holdNewDues, underWayWords } from "@/lib/dues/under-way";
import { sourceText } from "@/lib/store/rules";
import { field, list, squareCall, SquareError, squareHosts, squareId, squareOauth, SQUARE_SCOPES, type SquareEnvironment } from "./api";
import { relayRedeem, relayRefresh, relayRegistered, relayRevoke, relayStart } from "./relay";
import { registrationStands, type SignedAs } from "@/lib/connect/relay";
import type { ConnectHeld } from "@/plugins/types";
import { tokensFrom, type SquareTokens } from "./tokens";

export const SQUARE_KEY = "square";
/** The labels each secret is sealed under, so one can never be opened as another. */
export const SQUARE_AAD = { secret: "square:app-secret", webhookKey: "square:webhook-key", access: "square:access-token", refresh: "square:refresh-token" } as const;
export type SquareMode = "relay" | "own_app";
export type SquareOp = { actor: Actor; ip: string | null; permission: string; staffUserId: string };
type Row = typeof squareConnection.$inferSelect;

const STATE_MS = 10 * 60_000;
/** An access token is renewed once it has this little left: Square's last 30 days. */
const RENEW_BEFORE_MS = 7 * 86_400_000;
const TARGET = { targetType: "square_connection", targetId: "singleton" } as const;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Where Square sends the Admin back, and where the relay does: the portal's own callback. */
export const callbackUrl = (): string => new URL("/api/square/callback", env.APP_URL).toString();
/** The address Square's notices are sent to: the store's one webhook route, for this plugin. */
export const WEBHOOK_PATH = "/api/store/webhook/square";
export const webhookUrl = (): string => new URL(WEBHOOK_PATH, env.APP_URL).toString();

export async function squareRow(tx?: Tx): Promise<Row | null> {
  const [r] = await (tx ?? db).select().from(squareConnection);
  return r ?? null;
}

/**
 * What Square holds through Boosters Rocket Connect (the slot `connect.holds`): tokens issued through the relay, or a
 * connect through it in progress, its state not yet expired (the minutes until it is). Locked in the registration's
 * transaction, so a connect storing its tokens at the same moment waits for that change, or it for this one.
 */
export async function relayHold(tx?: Tx, now = Date.now()): Promise<ConnectHeld> {
  const cols = { tokenMode: squareConnection.tokenMode, stateMode: squareConnection.stateMode, stateExpiresAt: squareConnection.stateExpiresAt };
  const [r] = tx ? await tx.select(cols).from(squareConnection).for("update") : await db.select(cols).from(squareConnection);
  if (r?.tokenMode === "relay") return "connected";
  const left = r?.stateMode === "relay" && r.stateExpiresAt ? r.stateExpiresAt.getTime() - now : 0;
  return left > 0 ? { connectingMinutes: Math.ceil(left / 60_000) } : null;
}

/** The row, made with its defaults when there is none yet, locked to the end of `tx`. */
async function lockedRow(tx: Tx): Promise<Row> {
  await tx.insert(squareConnection).values({}).onConflictDoNothing();
  const [r] = await tx.select().from(squareConnection).for("update");
  return r!;
}

const seal = (value: string, aad: string) => secretBox().seal(value, aad);
function open(ciphertext: string | null, keyId: string | null, aad: string): string {
  if (!ciphertext || !keyId) throw new SquareError("not_connected");
  try { return secretBox().open({ ciphertext, keyId }, aad); } catch { throw new SquareError("unreadable"); }
}

/** Square orders still waiting for payment: while there are any, the seller can't change or be disconnected. */
export async function waitingSquareOrders(tx?: Tx): Promise<number> {
  const [r] = await (tx ?? db).select({ n: sql<number>`count(*)::int` }).from(storeOrder).where(and(eq(storeOrder.payPlugin, SQUARE_KEY), eq(storeOrder.state, "waiting")));
  return r?.n ?? 0;
}

/** What Store settings and Square settings show of the connection: never a token or a key, and Square's words as text. */
export type SquareView = {
  mode: SquareMode; environment: SquareEnvironment; registered: boolean;
  ownApp: { applicationId: string | null; secretSaved: boolean; webhookKeySaved: boolean };
  connected: null | { mode: SquareMode; environment: SquareEnvironment; merchant: string; location: string; at: Date | null; by: string | null };
  lastError: string | null;
};

export async function squareView(): Promise<SquareView> {
  const [r, registered] = await Promise.all([squareRow(), relayRegistered()]);
  const kept = r !== null && r !== undefined && appIsFor(r.applicationId, r.environment);
  return {
    mode: r?.connectMode ?? "relay", environment: r?.environment ?? "production", registered,
    ownApp: { applicationId: kept ? r.applicationId : null, secretSaved: kept && Boolean(r.applicationSecretCiphertext), webhookKeySaved: kept && Boolean(r.webhookKeyCiphertext) },
    connected: r?.tokenMode && r.merchantId ? {
      mode: r.tokenMode, environment: r.tokenEnvironment ?? r.environment, merchant: r.merchantName || "Your Square account", location: r.locationName || "Your location",
      at: r.connectedAt, by: r.connectedBy,
    } : null,
    lastError: r?.lastError ?? null,
  };
}

/** The `store.connect` slot's status: connected, with the seller's name as Square gives it. */
export async function squareStatus(): Promise<{ connected: boolean; account: string | null }> {
  const r = await squareRow();
  return r?.tokenMode ? { connected: true, account: r.merchantName } : { connected: false, account: null };
}

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const CONNECTED_FIRST = "Square is connected. Disconnect it first, then change how the portal connects.";

/** How the portal connects, and to which Square: refused while connected, since the tokens held are the other way's. */
export async function saveConnectWay(mode: SquareMode, environment: SquareEnvironment, op: SquareOp): Promise<Done> {
  return db.transaction(async (tx) => {
    const r = await lockedRow(tx);
    if (r.connectMode === mode && r.environment === environment) return { ok: true as const, message: "Nothing changed." };
    if (r.tokenMode) return { ok: false as const, errors: [CONNECTED_FIRST] };
    await tx.update(squareConnection).set({ connectMode: mode, environment, stateHash: null, stateMode: null, stateEnvironment: null, stateStaffUserId: null, stateExpiresAt: null, updatedAt: new Date() });
    await writeAudit({ actor: op.actor, action: "square.connect_way.saved", permission: op.permission, ...TARGET, ip: op.ip,
      before: { mode: r.connectMode, environment: r.environment }, after: { mode, environment } }, tx);
    return { ok: true as const, message: mode === "relay" ? "Saved. The portal connects through Boosters Rocket." : "Saved. The portal connects with the club's own Square app." };
  });
}

/** The club's own Square app, as typed: its application id, and its secret and webhook signature key (blank keeps the saved one). */
export type OwnApp = { applicationId: string; applicationSecret: string; webhookKey: string };

/**
 * How Square writes an app's id and secret, which differ by environment (Square's "OAuth Walkthrough: Test Authorization with
 * a Web Server", read 2026-12-28). Its table shows sandbox-sq0idb- and sandbox-sq0csb- values under the words "Prefixed with
 * sandbox-sq0idp" and "sandbox-sq0csp", so the sandbox takes either; staff are told the one its examples have.
 */
const APP_KEYS: Record<SquareEnvironment, { id: RegExp; idStart: string; secret: RegExp; secretStart: string }> = {
  production: { id: /^sq0idp-[A-Za-z0-9_-]{10,64}$/, idStart: "sq0idp-", secret: /^sq0csp-[A-Za-z0-9_-]{10,128}$/, secretStart: "sq0csp-" },
  sandbox: { id: /^sandbox-sq0id[bp]-[A-Za-z0-9_-]{10,64}$/, idStart: "sandbox-sq0idb-", secret: /^sandbox-sq0cs[bp]-[A-Za-z0-9_-]{10,128}$/, secretStart: "sandbox-sq0csb-" },
};
/** Whether the saved keys are for this Square: an app has other keys in the sandbox, so none carries over when that choice changes. */
const appIsFor = (applicationId: string | null, environment: SquareEnvironment): boolean => applicationId !== null && APP_KEYS[environment].id.test(applicationId);

/** Checks the typed keys: an application id and secret as Square writes them in this environment, and a signature key of a sane size. */
export function parseOwnApp(raw: { applicationId: unknown; applicationSecret: unknown; webhookKey: unknown }, environment: SquareEnvironment): { ok: true; app: OwnApp } | { ok: false; errors: string[] } {
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const app = { applicationId: s(raw.applicationId), applicationSecret: s(raw.applicationSecret), webhookKey: s(raw.webhookKey) };
  const errors: string[] = [], as = APP_KEYS[environment];
  if (!as.id.test(app.applicationId)) errors.push(`Enter the Application ID from your app's Credentials page in Square's Developer Console. It starts with ${as.idStart}.`);
  if (app.applicationSecret && !as.secret.test(app.applicationSecret)) errors.push(`Enter the Application secret from the same page. It starts with ${as.secretStart}.`);
  if (app.webhookKey && !/^[A-Za-z0-9_\-+/=]{8,128}$/.test(app.webhookKey)) errors.push("Enter the webhook subscription's Signature key, from your app's Webhooks page.");
  return errors.length ? { ok: false, errors } : { ok: true, app };
}

/** Saves the club's own app's keys, sealed. Refused while connected, since a connect made with them holds their tokens. */
export async function saveOwnApp(typed: { applicationId: unknown; applicationSecret: unknown; webhookKey: unknown }, op: SquareOp): Promise<Done> {
  return db.transaction(async (tx) => {
    const r = await lockedRow(tx), parsed = parseOwnApp(typed, r.environment);
    if (!parsed.ok) return parsed;
    const { app } = parsed, kept = appIsFor(r.applicationId, r.environment);
    const secret = app.applicationSecret ? seal(app.applicationSecret, SQUARE_AAD.secret) : null;
    const hook = app.webhookKey ? seal(app.webhookKey, SQUARE_AAD.webhookKey) : null;
    if (r.tokenMode === "own_app") return { ok: false as const, errors: ["Square is connected with these keys. Disconnect it first, then change them."] };
    if (!secret && !(kept && r.applicationSecretCiphertext)) return { ok: false as const, errors: ["Enter the Application secret."] };
    if (!hook && !(kept && r.webhookKeyCiphertext)) return { ok: false as const, errors: ["Enter the webhook subscription's Signature key."] };
    await tx.update(squareConnection).set({
      applicationId: app.applicationId, updatedAt: new Date(),
      ...(secret ? { applicationSecretCiphertext: secret.ciphertext, applicationSecretKeyId: secret.keyId } : {}),
      ...(hook ? { webhookKeyCiphertext: hook.ciphertext, webhookKeyKeyId: hook.keyId } : {}),
    });
    await writeAudit({ actor: op.actor, action: "square.app.saved", permission: op.permission, ...TARGET, ip: op.ip,
      before: { applicationId: r.applicationId }, after: { applicationId: app.applicationId, secret: secret ? "changed" : "kept", webhookKey: hook ? "changed" : "kept" } }, tx);
    return { ok: true as const, message: "The club's Square app is saved." };
  });
}

export type StartRefusal = "not_registered" | "no_app" | "relay";

/**
 * Starts a connect: a new single-use state for this Admin (its SHA-256 kept, ten minutes), and the address to send them
 * to: the relay's one-time address, which goes on to Square, or Square's own sign-in for the club's own app.
 */
export async function beginSquareConnect(op: SquareOp): Promise<{ ok: true; url: string } | { ok: false; reason: StartRefusal }> {
  const state = randomBytes(32).toString("base64url");
  const begun = await db.transaction(async (tx) => {
    const r = await lockedRow(tx);
    if (r.connectMode === "own_app" && !(appIsFor(r.applicationId, r.environment) && r.applicationSecretCiphertext && r.webhookKeyCiphertext)) return { ok: false as const, reason: "no_app" as const };
    await tx.update(squareConnection).set({ stateHash: sha256(state), stateMode: r.connectMode, stateEnvironment: r.environment, stateStaffUserId: op.staffUserId,
      stateExpiresAt: new Date(Date.now() + STATE_MS), updatedAt: new Date() });
    return { ok: true as const, mode: r.connectMode, environment: r.environment, applicationId: r.applicationId };
  });
  if (!begun.ok) return begun;
  if (begun.mode === "own_app") {
    const u = new URL(squareHosts(begun.environment).authorize);
    u.searchParams.set("client_id", begun.applicationId!);
    u.searchParams.set("scope", SQUARE_SCOPES.join(" "));
    // Always ask who is signing in, but in the sandbox, whose sign-in Square says takes no such choice (the same guide).
    if (begun.environment === "production") u.searchParams.set("session", "false");
    u.searchParams.set("state", state);
    u.searchParams.set("redirect_uri", callbackUrl());
    return { ok: true, url: u.toString() };
  }
  if (!(await relayRegistered())) return { ok: false, reason: "not_registered" };
  try {
    return { ok: true, url: await relayStart(begun.environment, state) };
  } catch {
    return { ok: false, reason: "relay" };
  }
}

export type FinishRefusal = "state" | "denied" | "square" | "no_location" | "currency" | "orders_waiting" | "dues_waiting";

/**
 * The return from Square (the club's own app) or from the relay: spends the state first, whatever follows (it must be
 * this Admin's, unexpired, and made for the way it came back); then the code is exchanged for tokens, server to server,
 * the seller and its location are read, and everything is stored sealed in one transaction with `store.connected`.
 * Through the relay, a registration changed since the redemption refuses the store (`state`): the tokens are dropped.
 * Another seller or location than the one connected before is refused while orders wait for payment there.
 */
export async function completeSquareConnect(q: { code: string | null; state: string | null; error: string | null }, op: SquareOp): Promise<{ ok: true } | { ok: false; reason: FinishRefusal }> {
  const spent = await db.transaction(async (tx) => {
    const r = await lockedRow(tx);
    const fresh = r.stateHash && r.stateExpiresAt && r.stateExpiresAt.getTime() > Date.now() && r.stateStaffUserId === op.staffUserId && r.stateMode && r.stateEnvironment;
    const matches = fresh && typeof q.state === "string" && q.state.length <= 200
      && timingSafeEqual(Buffer.from(sha256(q.state)), Buffer.from(r.stateHash!));
    // Spent only by the return it was made for: a page elsewhere sending the Admin here with another state can't cancel
    // a connect under way (it is refused, and the state stays until it expires).
    if (!matches) return null;
    await tx.update(squareConnection).set({ stateHash: null, stateMode: null, stateEnvironment: null, stateStaffUserId: null, stateExpiresAt: null, updatedAt: new Date() });
    return { mode: r.stateMode!, environment: r.stateEnvironment!, row: r };
  });
  if (!spent) return refuse("state", op);
  if (q.error !== null || !q.code || q.code.length > 500) return refuse("denied", op);
  let got: { tokens: SquareTokens; merchantId: string; forwardKey: string | null; signedAs?: SignedAs };
  try {
    if (spent.mode === "relay") got = await relayRedeem(q.code, { portalState: q.state!, environment: spent.environment });
    else {
      const secret = open(spent.row.applicationSecretCiphertext, spent.row.applicationSecretKeyId, SQUARE_AAD.secret);
      const body = await squareOauth(spent.environment, "/oauth2/token", { client_id: spent.row.applicationId, client_secret: secret, code: q.code, grant_type: "authorization_code", redirect_uri: callbackUrl() });
      const tokens = tokensFrom(body), merchantId = squareId(field(body, "merchant_id"));
      if (!tokens || !merchantId) throw new SquareError("unreadable");
      got = { tokens, merchantId, forwardKey: null };
    }
  } catch {
    return refuse("square", op);
  }
  let seller: { name: string; locationId: string; locationName: string } | FinishRefusal;
  try {
    seller = await readSeller(spent.environment, got.tokens.accessToken, got.merchantId);
  } catch {
    return refuse("square", op);
  }
  if (typeof seller === "string") return refuse(seller, op);
  const access = seal(got.tokens.accessToken, SQUARE_AAD.access), refresh = seal(got.tokens.refreshToken, SQUARE_AAD.refresh);
  const s = seller;
  const stored = await db.transaction(async (tx): Promise<FinishRefusal | null> => {
    // Through the relay, the registration the code was redeemed under must still be the portal's (a key replaced or an
    // id changed since would leave tokens the relay knows under another): locked first, before the connection's row.
    if (spent.mode === "relay" && !(got.signedAs && (await registrationStands(tx, got.signedAs)))) return "state";
    await holdNewDues(tx);
    const r = await lockedRow(tx);
    // Waiting orders are read back at the seller and location they were made at: neither changes under them.
    if (r.merchantId && (r.merchantId !== got.merchantId || r.locationId !== s.locationId) && (await waitingSquareOrders(tx)) > 0) return "orders_waiting";
    if (r.merchantId && (r.merchantId !== got.merchantId || r.locationId !== s.locationId) && (await duesUnderWay(SQUARE_KEY, tx)) > 0) return "dues_waiting";
    const now = new Date();
    await tx.update(squareConnection).set({
      tokenMode: spent.mode, tokenEnvironment: spent.environment, merchantId: got.merchantId, merchantName: s.name, locationId: s.locationId, locationName: s.locationName,
      accessTokenCiphertext: access.ciphertext, accessTokenKeyId: access.keyId, accessExpiresAt: got.tokens.accessExpiresAt,
      refreshTokenCiphertext: refresh.ciphertext, refreshTokenKeyId: refresh.keyId, relayForwardKey: got.forwardKey,
      connectedAt: now, connectedBy: op.staffUserId, lastError: null, lastErrorAt: null, updatedAt: now,
    });
    await writeAudit({ actor: op.actor, action: "store.connected", permission: op.permission, ...TARGET, ip: op.ip,
      before: r.merchantId ? { plugin: SQUARE_KEY, merchantId: r.merchantId, locationId: r.locationId } : null,
      after: { plugin: SQUARE_KEY, mode: spent.mode, environment: spent.environment, merchantId: got.merchantId, locationId: s.locationId } }, tx);
    return null;
  });
  return stored === null ? { ok: true } : refuse(stored, op);
}

async function refuse(reason: FinishRefusal, op: SquareOp): Promise<{ ok: false; reason: FinishRefusal }> {
  await writeAudit({ actor: op.actor, action: "square.connect.refused", permission: op.permission, ...TARGET, ip: op.ip, after: { reason } });
  return { ok: false, reason };
}

/**
 * The seller's name and the location its orders are made at: its main location, or else its first active one, in US
 * dollars. A seller in another currency, or with no active location, can't be the club's store.
 */
async function readSeller(environment: SquareEnvironment, token: string, merchantId: string): Promise<{ name: string; locationId: string; locationName: string } | FinishRefusal> {
  const m = field(await squareCall({ environment, token, verb: "GET", path: "/v2/merchants/me" }), "merchant");
  if (squareId(field(m, "id")) !== merchantId) throw new SquareError("unreadable");
  if (field(m, "currency") !== "USD") return "currency";
  const main = squareId(field(m, "main_location_id"));
  const locations = list(field(await squareCall({ environment, token, verb: "GET", path: "/v2/locations" }), "locations"))
    .filter((l) => field(l, "status") === "ACTIVE" && field(l, "currency") === "USD" && squareId(field(l, "id")));
  const chosen = locations.find((l) => field(l, "id") === main) ?? locations[0];
  if (!chosen) return "no_location";
  return {
    name: sourceText(field(m, "business_name"), 120, { oneLine: true }),
    locationId: squareId(field(chosen, "id"))!,
    locationName: sourceText(field(chosen, "name"), 120, { oneLine: true }),
  };
}

/**
 * Disconnects: refused while a Square order waits for payment, or a dues payment on Square isn't finished (its payment page is still open at Square, and only the
 * tokens can read it back). The tokens are cleared, with `store.disconnected`, and then the access is revoked at
 * Square, best effort, outside the transaction. Store settings still says the store is in Square; families can't
 * check out until it is connected again.
 */
export async function disconnectSquare(op: SquareOp): Promise<{ ok: true; revoked: boolean } | { ok: false; error: string }> {
  const cleared = await db.transaction(async (tx) => {
    await holdNewDues(tx);
    const r = await lockedRow(tx);
    if (!r.tokenMode || !r.merchantId) return { ok: false as const, error: "Square isn't connected." };
    const waiting = await waitingSquareOrders(tx);
    if (waiting > 0) return { ok: false as const, error: `${waiting} ${waiting === 1 ? "order is" : "orders are"} waiting for payment on Square. You can disconnect once ${waiting === 1 ? "it is" : "they are"} paid or closed.` };
    const dues = underWayWords(await duesUnderWay(SQUARE_KEY, tx), "Square", "You can disconnect");
    if (dues) return { ok: false as const, error: dues };
    await tx.update(squareConnection).set({
      tokenMode: null, tokenEnvironment: null, merchantId: null, merchantName: null, locationId: null, locationName: null, accessTokenCiphertext: null, accessTokenKeyId: null,
      accessExpiresAt: null, refreshTokenCiphertext: null, refreshTokenKeyId: null, relayForwardKey: null, connectedAt: null, connectedBy: null, updatedAt: new Date(),
    });
    await writeAudit({ actor: op.actor, action: "store.disconnected", permission: op.permission, ...TARGET, ip: op.ip,
      before: { plugin: SQUARE_KEY, mode: r.tokenMode, merchantId: r.merchantId, locationId: r.locationId }, after: null }, tx);
    return { ok: true as const, row: r };
  });
  if (!cleared.ok) return cleared;
  const r = cleared.row;
  let revoked = false;
  if (r.tokenMode === "relay") revoked = await relayRevoke(r.tokenEnvironment ?? r.environment, r.merchantId!);
  else {
    try {
      const secret = open(r.applicationSecretCiphertext, r.applicationSecretKeyId, SQUARE_AAD.secret);
      const body = await squareOauth(r.tokenEnvironment ?? r.environment, "/oauth2/revoke", { client_id: r.applicationId, merchant_id: r.merchantId }, { authorization: `Client ${secret}` });
      revoked = field(body, "success") === true;
    } catch { revoked = false; }
  }
  return { ok: true, revoked };
}

/** What a call to Square for the club needs: which Square, the seller's access token, the seller and its location. */
export type SquareSession = { environment: SquareEnvironment; token: string; merchantId: string; locationId: string };

/**
 * The connection to call Square with, its access token renewed first when it has under a week left. Throws
 * `not_connected` while nothing is connected. The renewal holds no transaction or lock across its call to Square or the
 * relay (renewOnce()); a refresh refused or not answered is recorded (`last_error`, for Health), and while the token
 * held is still good it is used, the renewal tried again only after RETRY_MS, so a failing refresh never holds up a
 * family's checkout.
 */
export async function squareSession(now = new Date()): Promise<SquareSession> {
  const r = await squareRow();
  if (!r?.tokenMode || !r.merchantId || !r.locationId) throw new SquareError("not_connected");
  const environment = r.tokenEnvironment ?? r.environment;
  const current = (): SquareSession => ({ environment, token: open(r.accessTokenCiphertext, r.accessTokenKeyId, SQUARE_AAD.access), merchantId: r.merchantId!, locationId: r.locationId! });
  const left = (r.accessExpiresAt?.getTime() ?? 0) - now.getTime();
  if (left > RENEW_BEFORE_MS) return current();
  const stillGood = left > 60_000;
  const triedLately = r.lastError?.startsWith("refresh_") && r.lastErrorAt && now.getTime() - r.lastErrorAt.getTime() < RETRY_MS;
  if (stillGood && triedLately) return current();
  try {
    return await renewOnce(r, now);
  } catch (e) {
    if (e instanceof SquareError && e.code === "not_connected") throw e;
    await markSquareFailure(`refresh_${e instanceof SquareError ? e.code : "unreachable"}`, now);
    if (stillGood) return current();
    throw e instanceof SquareError ? e : new SquareError("unreachable");
  }
}

/** How long after a failed renewal the next is tried, while the token held still works. */
const RETRY_MS = 15 * 60_000;

/** One renewal at a time in this server: callers who come while it is under way wait for its answer. */
let renewing: Promise<SquareSession> | null = null;
function renewOnce(r: Row, now: Date): Promise<SquareSession> {
  renewing ??= renew(r, now).finally(() => { renewing = null; });
  return renewing;
}

/**
 * Renews the access token with the refresh token read with the row, outside any transaction, then stores the new pair
 * in a short one, and only while the row still holds the refresh token it renewed with and the same seller: a
 * disconnect, a new connect or another server's renewal in between wins, and this one's answer is used for this call
 * alone.
 */
async function renew(r: Row, now: Date): Promise<SquareSession> {
  const environment = r.tokenEnvironment ?? r.environment;
  const refreshToken = open(r.refreshTokenCiphertext, r.refreshTokenKeyId, SQUARE_AAD.refresh);
  let tokens: SquareTokens | null;
  if (r.tokenMode === "relay") tokens = await relayRefresh(environment, refreshToken);
  else {
    const secret = open(r.applicationSecretCiphertext, r.applicationSecretKeyId, SQUARE_AAD.secret);
    tokens = tokensFrom(await squareOauth(environment, "/oauth2/token", { client_id: r.applicationId, client_secret: secret, grant_type: "refresh_token", refresh_token: refreshToken }));
  }
  if (!tokens) throw new SquareError("unreadable");
  const access = seal(tokens.accessToken, SQUARE_AAD.access), refresh = seal(tokens.refreshToken, SQUARE_AAD.refresh);
  const kept = await db.update(squareConnection).set({ accessTokenCiphertext: access.ciphertext, accessTokenKeyId: access.keyId, accessExpiresAt: tokens.accessExpiresAt,
    refreshTokenCiphertext: refresh.ciphertext, refreshTokenKeyId: refresh.keyId, lastError: null, lastErrorAt: null, updatedAt: now })
    .where(and(eq(squareConnection.refreshTokenCiphertext, r.refreshTokenCiphertext!), eq(squareConnection.merchantId, r.merchantId!))).returning({ id: squareConnection.id });
  if (kept.length === 0) {
    // The connection changed while this renewal was out: what it holds now is the one to use.
    const held = await squareRow();
    if (!held?.tokenMode || held.merchantId !== r.merchantId || !held.locationId) throw new SquareError("not_connected");
    return { environment: held.tokenEnvironment ?? held.environment, token: open(held.accessTokenCiphertext, held.accessTokenKeyId, SQUARE_AAD.access), merchantId: held.merchantId!, locationId: held.locationId };
  }
  return { environment, token: tokens.accessToken, merchantId: r.merchantId!, locationId: r.locationId! };
}

/** Records a failed call's code for Health; cleared by the next connect or refresh. Never throws. */
export async function markSquareFailure(code: string, now = new Date()): Promise<void> {
  await db.update(squareConnection).set({ lastError: code.slice(0, 40), lastErrorAt: now }).catch(() => {});
}

/** The mark for a dues payment whose answer couldn't be read, with the order it was, so reading that one takes it back. */
export const UNREAD_DUES = "unread_dues:";
/**
 * Notes a dues payment Square answered for in a way the portal can't read, and takes the note back once it is read. A
 * failed renewal's code, or a refused access, is never written over: it says what an Admin must do, and the first paces
 * the next try.
 */
export async function markUnreadDues(unread: string | null, read: readonly string[], now = new Date()): Promise<void> {
  if (unread === null && read.length === 0) return;
  await db.update(squareConnection).set(unread ? { lastError: UNREAD_DUES + unread, lastErrorAt: now } : { lastError: null, lastErrorAt: null })
    .where(unread ? or(isNull(squareConnection.lastError), and(...["refresh_%", "%_unauthorized", "%_forbidden"].map((c) => notLike(squareConnection.lastError, c)))) : inArray(squareConnection.lastError, read.map((r) => UNREAD_DUES + r)))
    .catch(() => {});
}

/** The club's own app's webhook signature key, opened to check a notice; null when none is saved. */
export function ownWebhookKey(r: Row): string | null {
  try { return r.webhookKeyCiphertext ? open(r.webhookKeyCiphertext, r.webhookKeyKeyId, SQUARE_AAD.webhookKey) : null; } catch { return null; }
}
