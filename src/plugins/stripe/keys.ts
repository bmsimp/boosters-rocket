// The Stripe store's two secrets, opened to be used and never returned anywhere else: the account's key, which every
// call to Stripe is made with, and the webhook endpoint's signing secret, which every notice is checked against. Each is
// sealed under its own label (STRIPE_AAD), so one can never be opened as the other. A family's checkout and its Check
// again call Stripe with the key (./checkout.ts, ./orders.ts, ./dues.ts), so this is parent code (PARENT_CODE_ELSEWHERE in
// tests/integration/page-guards.test.ts): it reads no family's data, and imports nothing staff-only. The connection's
// staff side (connect, view, disconnect) is ./connection.ts.
import "server-only";
import { db, type Tx } from "@/lib/db/client";
import { stripeConnection } from "@/lib/db/schema";
import { secretBox } from "@/lib/crypto/secret-box";
import { StripeError } from "./api";

/** The labels the two secrets are sealed under: one may never be opened as the other. */
export const STRIPE_AAD = { key: "stripe:key", webhook: "stripe:webhook" } as const;

/** Whether an account is connected, and its name as Stripe gives it (text only): never a key. On `tx` when it is given one. */
export async function stripeStatus(tx?: Tx): Promise<{ connected: boolean; account: string | null }> {
  const [c] = await (tx ?? db).select({ way: stripeConnection.way, name: stripeConnection.accountName }).from(stripeConnection);
  return { connected: Boolean(c?.way), account: c?.name ?? null };
}

/** The account's key, opened to call Stripe. Throws `unauthorized` while nothing is connected, or the key can't be opened. */
export async function stripeKey(): Promise<{ key: string; livemode: boolean; accountId: string }> {
  const [c] = await db.select().from(stripeConnection);
  if (!c?.way || !c.keyCiphertext || !c.keyKeyId || !c.accountId || c.livemode === null) throw new StripeError("unauthorized");
  try {
    return { key: secretBox().open({ ciphertext: c.keyCiphertext, keyId: c.keyKeyId }, STRIPE_AAD.key), livemode: c.livemode, accountId: c.accountId };
  } catch {
    throw new StripeError("unauthorized");
  }
}

/** The webhook endpoint's signing secret, and the mode its events must be of; null while there is none. */
export async function webhookSecret(): Promise<{ secret: string; livemode: boolean } | null> {
  const [c] = await db.select().from(stripeConnection);
  if (!c?.way || !c.webhookSecretCiphertext || !c.webhookSecretKeyId || c.livemode === null) return null;
  try {
    return { secret: secretBox().open({ ciphertext: c.webhookSecretCiphertext, keyId: c.webhookSecretKeyId }, STRIPE_AAD.webhook), livemode: c.livemode };
  } catch {
    return null;
  }
}
