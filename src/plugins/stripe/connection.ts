// The Stripe plugin's connection (the store spec's slice P2): connecting the club's Stripe account through Boosters
// Rocket's shared Stripe app (Stripe Connect, through the relay: ./relay.ts) or with a key the club pastes from its own
// account, the webhook endpoint the portal makes on that account, and Disconnect. One row, stripe_connection. The key
// and the webhook's secret are sealed at once (secretBox(), under their own labels) and are never shown, returned by a
// view, logged or audited: an audit row names the account id, the way and the mode. Stripe's words about the account
// (its name) are kept as text only.
//
// Staff and worker code only (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it opens the account's key.
import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { env } from "@/env";
import { db, type Tx } from "@/lib/db/client";
import { setting, storeOrder, stripeConnection } from "@/lib/db/schema";
import { secretBox } from "@/lib/crypto/secret-box";
import { STRIPE_AAD, stripeKey } from "./keys";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { sourceText, STORE_WHERE_KEY } from "@/lib/store/rules";
import { field, str, stripeCall, StripeError, STRIPE_ID, STRIPE_VERSION } from "./api";
import { STRIPE_KEY, StripeRelayError, stripeRelayDeauthorize, stripeRelayRedeem, stripeRelayStart, type StripeRedeemed } from "./relay";
import { registrationStands } from "@/lib/connect/relay";
import type { ConnectHeld } from "@/plugins/types";

const STATE_TTL_MS = 10 * 60_000;
/** The events the portal's webhook endpoint asks for: a Checkout Session finished, paid later or given up, and a refund. */
export const WEBHOOK_EVENTS = ["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed",
  "checkout.session.expired", "charge.refunded"] as const;
/** Where Stripe sends them: the core's store webhook, under this plugin's key. */
export const webhookUrl = (): string => new URL("/api/store/webhook/stripe", env.APP_URL).toString();

export type StripeOp = { actor: Actor; ip: string | null; permission: string; staffUserId: string };
type Done = { ok: true; message: string } | { ok: false; errors: string[] };

/** Why the last connect through Boosters Rocket didn't finish, as the step says it. */
export const REFUSAL_WORDS = {
  denied: "Stripe wasn't connected: the sign-in at Stripe was cancelled.",
  state: "That connection took too long or was started by someone else. Press Connect Stripe again.",
  code: "Boosters Rocket couldn't finish connecting Stripe. Press Connect Stripe again.",
  key: "Stripe didn't accept the account's key. Press Connect Stripe again.",
  unreachable: "Couldn't reach Boosters Rocket or Stripe just now. Try again in a few minutes.",
  connected: "Stripe is already connected. Disconnect it first to connect another account.",
  not_registered: "This portal isn't registered with Boosters Rocket yet.",
} as const;
export type StripeRefusal = keyof typeof REFUSAL_WORDS;

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/**
 * What Stripe holds through Boosters Rocket Connect (the slot `connect.holds`): an account connected through the relay
 * (its Disconnect deauthorizes it there, signed by this registration), or a connect through it in progress (only the
 * relay's connect makes a state), not yet expired. Locked in the registration's transaction, as the connect locks it.
 */
export async function relayHold(tx?: Tx, now = Date.now()): Promise<ConnectHeld> {
  const cols = { way: stripeConnection.way, stateHash: stripeConnection.stateHash, stateExpiresAt: stripeConnection.stateExpiresAt };
  const [r] = tx ? await tx.select(cols).from(stripeConnection).for("update") : await db.select(cols).from(stripeConnection);
  if (r?.way === "relay") return "connected";
  const left = r?.stateHash && r.stateExpiresAt ? r.stateExpiresAt.getTime() - now : 0;
  return left > 0 ? { connectingMinutes: Math.ceil(left / 60_000) } : null;
}

export async function readConnection(tx?: Tx) {
  const [row] = await (tx ?? db).select().from(stripeConnection);
  return row ?? null;
}

/**
 * The one row, locked to the end of `tx`: made first, empty, when there is none, so two first connects at once take
 * turns on it instead of one failing on the other's insert.
 */
async function lockedRow(tx: Tx) {
  await tx.insert(stripeConnection).values({}).onConflictDoNothing();
  const [row] = await tx.select().from(stripeConnection).for("update");
  return row!;
}

/** What Store settings shows of the connection: never a key or a secret. */
export type StripeView = {
  connected: boolean; way: "relay" | "own" | null; accountId: string | null; accountName: string | null; livemode: boolean | null;
  webhook: boolean; refusal: string | null;
  /** Connected in the last two minutes: the step says so, taking the focus, whichever way it was connected. */
  justConnected: boolean;
};

export async function stripeView(now = Date.now()): Promise<StripeView> {
  const c = await readConnection();
  const recent = Boolean(c?.refusal && c.refusalAt && now - c.refusalAt.getTime() < 15 * 60_000 && c.refusal in REFUSAL_WORDS);
  return {
    connected: Boolean(c?.way), way: (c?.way as StripeView["way"]) ?? null, accountId: c?.accountId ?? null, accountName: c?.accountName ?? null,
    livemode: c?.livemode ?? null, webhook: Boolean(c?.webhookEndpointId), refusal: recent ? REFUSAL_WORDS[c!.refusal as StripeRefusal] : null,
    justConnected: Boolean(c?.way && c.connectedAt && now - c.connectedAt.getTime() < 2 * 60_000),
  };
}

/** Orders waiting for payment on Stripe: Disconnect waits for them, as moving the store does. */
export async function waitingOnStripe(tx?: Tx): Promise<number> {
  const [r] = await (tx ?? db).select({ n: sql<number>`count(*)::int` }).from(storeOrder).where(and(eq(storeOrder.payPlugin, "stripe"), eq(storeOrder.state, "waiting")));
  return r?.n ?? 0;
}

/** The account's id and the name it goes by, read with its key; throws a StripeError when the key isn't the account's. */
async function accountOf(key: string): Promise<{ id: string; name: string | null }> {
  const a = await stripeCall(key, "GET", "/v1/account");
  const id = str(a, "id");
  if (!id || !STRIPE_ID.account.test(id)) throw new StripeError("unreadable");
  const named = str(field(field(a, "settings"), "dashboard"), "display_name") ?? str(field(a, "business_profile"), "name");
  const name = sourceText(named, 200, { oneLine: true });
  return { id, name: name || null };
}

/**
 * The portal's webhook endpoint on the account, made with its key: its id and signing secret, or null when Stripe won't
 * make one (an address it can't reach, a key not allowed to): payments are then read back every 15 minutes instead.
 */
async function makeWebhook(key: string): Promise<{ id: string; secret: string } | null> {
  try {
    const e = await stripeCall(key, "POST", "/v1/webhook_endpoints", {
      form: { url: webhookUrl(), enabled_events: [...WEBHOOK_EVENTS], description: "Boosters Rocket portal: store orders", api_version: STRIPE_VERSION },
    });
    const id = str(e, "id"), secret = str(e, "secret");
    return id && STRIPE_ID.webhook.test(id) && secret && /^whsec_[A-Za-z0-9+/=_-]{8,200}$/.test(secret) ? { id, secret } : null;
  } catch {
    return null;
  }
}

/** Best effort: the portal's webhook endpoint taken off the account. */
async function dropWebhook(key: string, endpointId: string | null): Promise<void> {
  if (!endpointId || !STRIPE_ID.webhook.test(endpointId)) return;
  await stripeCall(key, "DELETE", `/v1/webhook_endpoints/${endpointId}`).catch(() => {});
}

type Connecting = { way: "relay" | "own"; accountId: string; name: string | null; livemode: boolean; key: string; webhook: { id: string; secret: string } | null };

/**
 * Keeps a connection: the account, its name and mode, its sealed key and the webhook's, in one transaction with
 * `store.connected`. Refused while another account is connected (the row taken FOR UPDATE).
 */
async function keepConnected(tx: Tx, c: Connecting, op: StripeOp): Promise<boolean> {
  const row = await lockedRow(tx);
  if (row.way) return false;
  const box = secretBox();
  const key = box.seal(c.key, STRIPE_AAD.key), hook = c.webhook ? box.seal(c.webhook.secret, STRIPE_AAD.webhook) : null;
  const now = new Date();
  const set = {
    way: c.way, accountId: c.accountId, accountName: c.name, livemode: c.livemode, keyCiphertext: key.ciphertext, keyKeyId: key.keyId,
    webhookEndpointId: c.webhook?.id ?? null, webhookSecretCiphertext: hook?.ciphertext ?? null, webhookSecretKeyId: hook?.keyId ?? null,
    connectedAt: now, connectedBy: op.staffUserId, stateHash: null, stateStaffUserId: null, stateExpiresAt: null, refusal: null, refusalAt: null, updatedAt: now,
  };
  await tx.update(stripeConnection).set(set);
  await writeAudit({ actor: op.actor, action: "store.connected", permission: op.permission, ip: op.ip, targetType: "stripe_connection", targetId: "singleton",
    after: { plugin: "stripe", way: c.way, account: c.accountId, livemode: c.livemode, webhook: Boolean(c.webhook) } }, tx);
  return true;
}

const OWN_KEY_WORDS: Partial<Record<string, string>> = {
  unauthorized: "Stripe didn't accept that key. Copy it again from Stripe's Developers page.",
  permission: "That key isn't allowed to read the account. Use the secret key, or a restricted key that may.",
};

/**
 * The other way (the store spec's section 3): a key the club pastes from its own Stripe account, a secret key or a
 * restricted key. It is checked with Stripe (the account it opens), the webhook endpoint is made with it, then both are
 * kept sealed. Refused while Stripe is connected.
 */
export async function connectOwnKey(raw: string, op: StripeOp): Promise<Done> {
  const key = raw.trim();
  const mode = STRIPE_KEY.exec(key)?.[1];
  if (!mode) return { ok: false, errors: ["That isn't a Stripe secret key. It starts with sk_live_ or rk_live_ (sk_test_ or rk_test_ in test mode)."] };
  if ((await readConnection())?.way) return { ok: false, errors: [REFUSAL_WORDS.connected] };
  let account: { id: string; name: string | null };
  try {
    account = await accountOf(key);
  } catch (e) {
    return { ok: false, errors: [(e instanceof StripeError && OWN_KEY_WORDS[e.code]) || REFUSAL_WORDS.unreachable] };
  }
  const webhook = await makeWebhook(key);
  const kept = await db.transaction((tx) => keepConnected(tx, { way: "own", accountId: account.id, name: account.name, livemode: mode === "live", key, webhook }, op));
  if (!kept) {
    if (webhook) await dropWebhook(key, webhook.id);
    return { ok: false, errors: [REFUSAL_WORDS.connected] };
  }
  return { ok: true, message: `Stripe is connected${account.name ? ` to ${account.name}` : ""}.` };
}

/** A connect's state dropped, with why it didn't finish when there is a reason to say. */
async function dropState(refusal?: StripeRefusal): Promise<void> {
  const now = new Date();
  await db.update(stripeConnection).set({ stateHash: null, stateStaffUserId: null, stateExpiresAt: null, ...(refusal ? { refusal, refusalAt: now } : {}), updatedAt: now });
}

/**
 * Connect through Boosters Rocket, step 1: a new single-use state for this Admin (replacing any earlier one), and the
 * relay's address that sends them on to Stripe. Refused while Stripe is connected, or when the relay can't start it.
 */
export async function beginRelayConnect(op: StripeOp): Promise<{ ok: true; url: string } | { ok: false; reason: StripeRefusal }> {
  const state = randomBytes(32).toString("base64url");
  const now = new Date();
  const set = { stateHash: sha256(state), stateStaffUserId: op.staffUserId, stateExpiresAt: new Date(now.getTime() + STATE_TTL_MS), refusal: null, refusalAt: null, updatedAt: now };
  const begun = await db.transaction(async (tx) => {
    if ((await lockedRow(tx)).way) return false;
    await tx.update(stripeConnection).set(set);
    return true;
  });
  if (!begun) return { ok: false, reason: "connected" };
  try {
    return { ok: true, url: await stripeRelayStart(state) };
  } catch (e) {
    const reason: StripeRefusal = e instanceof StripeRelayError && e.code === "not_registered" ? "not_registered" : "unreachable";
    await dropState(reason);
    return { ok: false, reason };
  }
}

/**
 * Connect through Boosters Rocket, the return (/api/stripe/callback): the state is spent first (only when it matches,
 * for this Admin and not expired, so a stray return can't cancel a connect in progress), then the code is redeemed at
 * the relay, the key checked with Stripe as the account's, the webhook endpoint made, and all of it kept. A refusal is
 * kept in a fixed word for the step to say, and audited.
 */
export async function finishRelayConnect(p: { code: string | null; state: string | null; error: string | null }, op: StripeOp): Promise<{ ok: true } | { ok: false; reason: StripeRefusal }> {
  const spent = await db.transaction(async (tx) => {
    const [c] = await tx.select().from(stripeConnection).for("update");
    if (!c?.stateHash || !p.state || p.state.length > 200) return false;
    const given = Buffer.from(sha256(p.state), "hex"), kept = Buffer.from(c.stateHash, "hex");
    const good = kept.length === given.length && timingSafeEqual(given, kept) && c.stateStaffUserId === op.staffUserId
      && c.stateExpiresAt !== null && c.stateExpiresAt.getTime() > Date.now();
    if (!good) return false;
    await tx.update(stripeConnection).set({ stateHash: null, stateStaffUserId: null, stateExpiresAt: null, updatedAt: new Date() });
    return true;
  });
  const refuse = async (reason: StripeRefusal) => {
    // A state that didn't match leaves any connect in progress as it is, and says nothing on the step: anyone could
    // send an Admin's browser to this address. Every other refusal follows this Admin's own connect, and is said.
    const now = new Date();
    if (reason !== "state") await db.update(stripeConnection).set({ refusal: reason, refusalAt: now, updatedAt: now });
    await writeAudit({ actor: op.actor, action: "store.connect.refused", permission: op.permission, ip: op.ip, targetType: "stripe_connection", targetId: "singleton",
      after: { plugin: "stripe", reason } });
    return { ok: false as const, reason };
  };
  if (!spent) return refuse("state");
  if (p.error || !p.code) return refuse("denied");
  let got: StripeRedeemed;
  try {
    got = await stripeRelayRedeem(p.code, { portalState: p.state! });
  } catch (e) {
    return refuse(e instanceof StripeRelayError && e.code === "unreachable" ? "unreachable" : "code");
  }
  let account: { id: string; name: string | null };
  try {
    account = await accountOf(got.key);
  } catch (e) {
    return refuse(e instanceof StripeError && (e.code === "unreachable" || e.code === "busy") ? "unreachable" : "key");
  }
  if (account.id !== got.accountId) return refuse("key");
  const webhook = await makeWebhook(got.key);
  // The registration the code was redeemed under must still be the portal's (a key replaced or an id changed since would
  // leave an account the relay knows under another): locked first, before the connection's row.
  const kept = await db.transaction(async (tx): Promise<StripeRefusal | null> => {
    if (!(await registrationStands(tx, got.signedAs))) return "code";
    return (await keepConnected(tx, { way: "relay", accountId: got.accountId, name: account.name, livemode: got.livemode, key: got.key, webhook }, op)) ? null : "connected";
  });
  if (kept !== null) {
    if (webhook) await dropWebhook(got.key, webhook.id);
    return refuse(kept);
  }
  return { ok: true };
}

/**
 * Disconnect Stripe: refused while an order waits for payment there (it could still be paid, and only the key reads
 * it back), counted under the store's own setting taken FOR UPDATE, as moving the store does, so no checkout makes an
 * order meanwhile. Otherwise the row is cleared with `store.disconnected`; after that commits, the webhook endpoint is
 * taken off the account and, through Boosters Rocket, the account deauthorized from its app (both best effort, with
 * the key as it was). Items copied from Stripe stay in the store's tables, as every source's do.
 */
export async function disconnectStripe(op: StripeOp): Promise<Done> {
  let key: string | null = null;
  try { key = (await stripeKey()).key; } catch { key = null; }
  const r = await db.transaction(async (tx) => {
    await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, STORE_WHERE_KEY)).for("update");
    const [c] = await tx.select().from(stripeConnection).for("update");
    if (!c?.way) return { ok: true as const, message: "Stripe isn't connected.", was: null };
    const waiting = await waitingOnStripe(tx);
    if (waiting > 0) {
      return { ok: false as const, errors: [`${waiting} ${waiting === 1 ? "order is" : "orders are"} waiting for payment on Stripe. Disconnect once ${waiting === 1 ? "it is" : "they are"} paid or closed, within a day.`] };
    }
    await tx.update(stripeConnection).set({
      way: null, accountId: null, accountName: null, livemode: null, keyCiphertext: null, keyKeyId: null, webhookEndpointId: null, webhookSecretCiphertext: null,
      webhookSecretKeyId: null, connectedAt: null, connectedBy: null, stateHash: null, stateStaffUserId: null, stateExpiresAt: null, refusal: null, refusalAt: null,
      updatedAt: new Date(),
    });
    await writeAudit({ actor: op.actor, action: "store.disconnected", permission: op.permission, ip: op.ip, targetType: "stripe_connection", targetId: "singleton",
      before: { plugin: "stripe", way: c.way, account: c.accountId, livemode: c.livemode } }, tx);
    return { ok: true as const, message: "Stripe is disconnected.", was: c };
  });
  if (!r.ok) return r;
  if (r.was) {
    if (key) await dropWebhook(key, r.was.webhookEndpointId);
    if (r.was.way === "relay" && r.was.accountId) await stripeRelayDeauthorize(r.was.accountId);
  }
  return { ok: true, message: r.message };
}
