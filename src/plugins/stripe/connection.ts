// The Stripe plugin's connection (the store spec's slice P2): connecting the club's Stripe account with a key the club
// pastes from its own account, the webhook endpoint the portal makes on that account, and Disconnect. The club's
// choice of Stripe Tax for its orders (setSalesTax()) is kept with it. One row, stripe_connection. Since issue #236 that key is the only way: the connect through Boosters Rocket Connect (Stripe
// Connect OAuth, whose access token Stripe now calls deprecated) was removed, and no call goes to the relay. The key
// and the webhook's secret are sealed at once (secretBox(), under their own labels) and are never shown, returned by a
// view, logged or audited: an audit row names the account id, the way and the mode. Stripe's words about the account
// (its name) are kept as text only.
//
// Staff and worker code only (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts): it opens the account's key.
import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { env } from "@/env";
import { db, type Tx } from "@/lib/db/client";
import { setting, storeOrder, stripeConnection } from "@/lib/db/schema";
import { secretBox } from "@/lib/crypto/secret-box";
import { STRIPE_AAD, stripeKey } from "./keys";
import { SETUP_WORDS } from "./tax-words";
import { taxPlaces, taxSettings } from "./tax-setup";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { duesUnderWay, holdNewDues, underWayWords } from "@/lib/dues/under-way";
import { sourceText, STORE_WHERE_KEY } from "@/lib/store/rules";
import { holdStoreWhere, storedWhere } from "@/lib/store/where";
import { field, str, stripeCall, StripeError, STRIPE_ID, STRIPE_VERSION } from "./api";

/** A Stripe key the account answers to, of the mode it is in: a secret key or a restricted key. */
export const STRIPE_KEY = /^(?:sk|rk)_(live|test)_[A-Za-z0-9]{10,247}$/;
/** The events the portal's webhook endpoint asks for: a Checkout Session finished, paid later or given up, and a refund. */
export const WEBHOOK_EVENTS = ["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed",
  "checkout.session.expired", "charge.refunded"] as const;
/** Where Stripe sends them: the core's store webhook, under this plugin's key. */
export const webhookUrl = (): string => new URL("/api/store/webhook/stripe", env.APP_URL).toString();

export type StripeOp = { actor: Actor; ip: string | null; permission: string; staffUserId: string };
type Done = { ok: true; message: string } | { ok: false; errors: string[] };

/** Why a connect was refused, as the step and the Drawer say it. */
export const REFUSAL_WORDS = {
  unreachable: "Couldn't reach Stripe just now. Try again in a few minutes.",
  connected: "Stripe is already connected. Disconnect it first to connect another account.",
} as const;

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
  connected: boolean; accountId: string | null; accountName: string | null; livemode: boolean | null; webhook: boolean;
  /** Orders ask Stripe Tax for sales tax: an Admin's choice. */
  salesTax: boolean;
  /** Connected in the last two minutes: the step says so, taking the focus. */
  justConnected: boolean;
};

export async function stripeView(now = Date.now()): Promise<StripeView> {
  const c = await readConnection();
  return {
    connected: Boolean(c?.way), accountId: c?.accountId ?? null, accountName: c?.accountName ?? null,
    livemode: c?.livemode ?? null, webhook: Boolean(c?.webhookEndpointId), salesTax: Boolean(c?.way && c.salesTax),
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
      form: { url: webhookUrl(), enabled_events: [...WEBHOOK_EVENTS], description: "Boosters Rocket portal: store orders and dues", api_version: STRIPE_VERSION },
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

type Connecting = { way: "own"; accountId: string; name: string | null; livemode: boolean; key: string; webhook: { id: string; secret: string } | null };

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
    webhookEndpointId: c.webhook?.id ?? null, webhookSecretCiphertext: hook?.ciphertext ?? null, webhookSecretKeyId: hook?.keyId ?? null, salesTax: false,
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
 * The one way (the store spec's section 3, as issue #236 left it): a key the club pastes from its own Stripe account, a
 * secret key or a restricted key. It is checked with Stripe (the account it opens), the webhook endpoint is made with it, then both are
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

/**
 * Disconnect Stripe: refused while an order waits for payment there, or a dues payment there isn't finished (it could still be paid, and only the key reads
 * it back), counted under the store's own setting taken FOR UPDATE, as moving the store does, so no checkout makes an
 * order meanwhile. Otherwise the row is cleared with `store.disconnected`; after that commits, the webhook endpoint is
 * taken off the account (best effort, with the key as it was). Items copied from Stripe stay in the store's tables, as every source's do.
 */
export async function disconnectStripe(op: StripeOp): Promise<Done> {
  let key: string | null = null;
  try { key = (await stripeKey()).key; } catch { key = null; }
  const r = await db.transaction(async (tx) => {
    await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, STORE_WHERE_KEY)).for("update");
    await holdNewDues(tx);
    const [c] = await tx.select().from(stripeConnection).for("update");
    if (!c?.way) return { ok: true as const, message: "Stripe isn't connected.", was: null };
    const waiting = await waitingOnStripe(tx);
    if (waiting > 0) {
      return { ok: false as const, errors: [`${waiting} ${waiting === 1 ? "order is" : "orders are"} waiting for payment on Stripe. Disconnect once ${waiting === 1 ? "it is" : "they are"} paid or closed, within a day.`] };
    }
    const dues = underWayWords(await duesUnderWay("stripe", tx), "Stripe", "You can disconnect");
    if (dues) return { ok: false as const, errors: [dues] };
    await tx.update(stripeConnection).set({
      way: null, accountId: null, accountName: null, livemode: null, keyCiphertext: null, keyKeyId: null, webhookEndpointId: null, webhookSecretCiphertext: null,
      webhookSecretKeyId: null, salesTax: false, connectedAt: null, connectedBy: null, stateHash: null, stateStaffUserId: null, stateExpiresAt: null, refusal: null, refusalAt: null,
      updatedAt: new Date(),
    });
    await writeAudit({ actor: op.actor, action: "store.disconnected", permission: op.permission, ip: op.ip, targetType: "stripe_connection", targetId: "singleton",
      before: { plugin: "stripe", way: c.way, account: c.accountId, livemode: c.livemode } }, tx);
    return { ok: true as const, message: "Stripe is disconnected.", was: c };
  });
  if (!r.ok) return r;
  if (r.was && key) await dropWebhook(key, r.was.webhookEndpointId);
  return { ok: true, message: r.message };
}

const NOT_THERE = "Stripe isn't connected as the club's store. Reload the page and try again.";

/**
 * Turns Stripe Tax on or off for the club's orders (the store sales tax spec, sections 3 and 4). Turning on asks Stripe
 * first, outside any transaction, and is refused in the card's words unless its tax settings are ready; having no place
 * where the club collects tax doesn't stop it. Turning off asks nothing. The write holds where the store is and the
 * connection's row, and is refused when Stripe isn't the store or anything was connected meanwhile, the same account's other mode included; a second
 * press at once finds it done and writes nothing.
 */
export async function setSalesTax(on: boolean, op: StripeOp): Promise<Done> {
  let asked: { accountId: string; connectedAt: Date | null } | null = null, noPlace = false;
  if (on) {
    let c: Awaited<ReturnType<typeof stripeKey>>;
    try { c = await stripeKey(); } catch { return { ok: false, errors: [NOT_THERE] }; }
    const [settings, places] = await Promise.all([taxSettings(c.key), taxPlaces(c.key)]);
    if (settings !== "active") return { ok: false, errors: [SETUP_WORDS[settings]] };
    asked = c;
    noPlace = places === "none";
  }
  return db.transaction(async (tx) => {
    await holdStoreWhere(tx);
    if ((await storedWhere(tx)) !== "stripe") return { ok: false as const, errors: [NOT_THERE] };
    const [c] = await tx.select().from(stripeConnection).for("update");
    if (!c?.way || (asked !== null && (c.accountId !== asked.accountId || c.connectedAt?.getTime() !== asked.connectedAt?.getTime()))) return { ok: false as const, errors: [NOT_THERE] };
    if (c.salesTax !== on) {
      await tx.update(stripeConnection).set({ salesTax: on, updatedAt: new Date() });
      await writeAudit({ actor: op.actor, action: "store.tax.changed", permission: op.permission, ip: op.ip, targetType: "stripe_connection", targetId: "singleton",
        before: { plugin: "stripe", account: c.accountId, salesTax: c.salesTax }, after: { plugin: "stripe", account: c.accountId, salesTax: on } }, tx);
    }
    return { ok: true as const, message: !on ? "Stripe Tax is off." : noPlace ? "Stripe Tax is on. It adds no tax until Stripe has a place where the club collects it." : "Stripe Tax is on." };
  });
}
