import { createHmac } from "node:crypto";
import type postgres from "postgres";
import { E2E_STORE } from "./store-seed";

const order = (n: number) => `57a0e000-0000-4000-8000-0000000000e${n}`;
/** The orders strangers placed in the shop while it is open, one in each state, and their buyers. No parent page shows any of it. */
export const E2E_SHOP_ORDERS = { waiting: order(1), paid: order(2), pickedUp: order(3), expired: order(4), refunded: order(5) } as const;
export const E2E_BUYERS = ["Marisol Vandermeer", "Theodore Applewhite", "Ingrid Castellanos"] as const;
/** As src/lib/store/shop-link.ts signs an order's page. */
export const shopOrderAddress = (id: string): string =>
  `/shop/order/${id}.${createHmac("sha256", process.env.BETTER_AUTH_SECRET!).update(`public-shop:order:${id}`).digest("base64url")}`;
/** The bag's key and shape in the browser's tab (src/app/shop/browser-bag.ts): a T-shirt and two hoodies. */
export const SHOP_BAG = JSON.stringify([{ itemId: E2E_STORE.shirt, optionId: E2E_STORE.shirtYouthM, quantity: 1 }, { itemId: E2E_STORE.hoodie, optionId: E2E_STORE.hoodieAdultM, quantity: 2 }]);

/**
 * Opens the public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md) on the seed's store: its items become
 * Stripe's, the T-shirt and the hoodie are sold to the public, the ticket is not, and the hidden scarf is chosen but
 * hidden; and strangers have placed an order in each state. Hands back what puts the seed as it was. Nothing calls Stripe: no page here asks it anything, and the browser
 * run has no worker.
 */
export async function openShop(sql: postgres.Sql): Promise<() => Promise<void>> {
  const shut = async () => { await sql.begin(async (tx) => {
    await tx`DELETE FROM store_receipt_mail`;
    await tx`DELETE FROM store_buyer`;
    await tx`DELETE FROM store_order_line WHERE order_id IN (SELECT id FROM store_order WHERE family_id IS NULL)`;
    await tx`DELETE FROM store_order WHERE family_id IS NULL`;
    await tx`DELETE FROM stripe_connection`;
    await tx`DELETE FROM setting WHERE key = 'store.public'`;
    await tx`UPDATE setting SET value = ${tx.json({ where: "portal" })} WHERE key = 'store.where'`;
    await tx`UPDATE setting SET value = value - 'stripe' WHERE key = 'plugins.on'`;
    await tx`UPDATE store_option SET source_id = NULL WHERE item_id IN (SELECT id FROM store_item WHERE source = 'stripe')`;
    await tx`UPDATE store_item SET source = 'portal', source_id = NULL, public_shop = false WHERE source = 'stripe'`;
  }); };
  await shut(); // what a run cut off left behind
  await sql.begin(async (tx) => {
    await tx`UPDATE setting SET value = ${tx.json({ where: "stripe" })} WHERE key = 'store.where'`;
    await tx`UPDATE setting SET value = value || '["stripe"]'::jsonb WHERE key = 'plugins.on'`;
    await tx`UPDATE store_item SET source = 'stripe', source_id = 'prod_' || substr(md5(id::text), 1, 12),
      public_shop = id IN (${E2E_STORE.shirt}, ${E2E_STORE.hoodie}, ${E2E_STORE.hidden}) WHERE source = 'portal'`;
    await tx`UPDATE store_option SET source_id = 'price_' || substr(md5(id::text), 1, 12) WHERE item_id IN (SELECT id FROM store_item WHERE source = 'stripe')`;
    await tx`INSERT INTO setting (key, value) VALUES ('store.public', ${tx.json({ open: true, pickUp: "At the booster table, any home game" })})`;
    // Connected, so the settings card has nothing to warn of. The key is no key: nothing here asks Stripe.
    await tx`INSERT INTO stripe_connection (way, account_id, account_name, livemode, key_ciphertext, key_key_id, webhook_endpoint_id, webhook_secret_ciphertext, webhook_secret_key_id, connected_at)
      VALUES ('own', 'acct_1E2eShop', 'Marching Band Boosters', true, 'unused', 'unused', 'we_e2eShop', 'unused', 'unused', now() - interval '1 day')`;
    const o = E2E_SHOP_ORDERS, [first, second, third] = E2E_BUYERS;
    const [staff] = await tx`SELECT id FROM staff_user ORDER BY created_at, id LIMIT 1`;
    await tx`INSERT INTO store_order (id, source, state, total_cents, pay_plugin, provider_ref, pay_url, paid_at, taken_cents, closed_at, picked_up_at, picked_up_by, created_at) VALUES
      (${o.waiting}, 'stripe', 'waiting', 1800, 'stripe', 'cs_e2e_1', 'https://checkout.stripe.com/c/pay/cs_e2e_1', null, null, null, null, null, now() - interval '5 minutes'),
      (${o.paid}, 'stripe', 'paid', 5000, 'stripe', 'cs_e2e_2', null, now() - interval '3 hours', 5000, null, null, null, now() - interval '3 hours'),
      (${o.pickedUp}, 'stripe', 'paid', 3200, 'stripe', 'cs_e2e_3', null, now() - interval '2 days', 3200, null, now() - interval '1 day', ${staff!.id}, now() - interval '2 days'),
      (${o.expired}, 'stripe', 'expired', 1800, 'stripe', 'cs_e2e_4', null, null, null, now() - interval '4 hours', null, null, now() - interval '5 hours'),
      (${o.refunded}, 'stripe', 'refunded', 3200, 'stripe', 'cs_e2e_5', null, now() - interval '3 days', 3200, now() - interval '2 days', null, null, now() - interval '3 days')`;
    await tx`INSERT INTO store_order_line (order_id, option_id, item_name, option_name, for_name, quantity, price_cents) VALUES
      (${o.waiting}, ${E2E_STORE.shirtYouthM}, 'Marching band T-shirt', 'Youth M', ${first}, 1, 1800),
      (${o.paid}, ${E2E_STORE.shirtYouthL}, 'Marching band T-shirt', 'Youth L', ${second}, 1, 1800),
      (${o.paid}, ${E2E_STORE.hoodieAdultM}, 'Band hoodie', 'Adult M', ${second}, 1, 3200),
      (${o.pickedUp}, ${E2E_STORE.hoodieAdultM}, 'Band hoodie', 'Adult M', ${third}, 1, 3200),
      (${o.expired}, ${E2E_STORE.shirtYouthM}, 'Marching band T-shirt', 'Youth M', ${first}, 1, 1800),
      (${o.refunded}, ${E2E_STORE.hoodieAdultM}, 'Band hoodie', 'Adult M', ${third}, 1, 3200)`;
    // The paid one's receipt could not be sent, so Store orders has something to say and a press to offer.
    await tx`INSERT INTO store_buyer (order_id, name, email, pickup_name, press_id) VALUES
      (${o.waiting}, ${first}, 'marisol@example.org', null, gen_random_uuid()),
      (${o.paid}, ${second}, 'theodore@example.org', 'Jo Applewhite', gen_random_uuid()),
      (${o.pickedUp}, ${third}, 'ingrid@example.org', null, gen_random_uuid()),
      (${o.expired}, ${first}, 'marisol@example.org', null, gen_random_uuid()),
      (${o.refunded}, ${third}, 'ingrid@example.org', null, gen_random_uuid())`;
    await tx`INSERT INTO store_receipt_mail (order_id, status, tries, reason, created_at, sent_at) VALUES
      (${o.paid}, 'failed', 3, 'The mail service refused it.', now() - interval '3 hours', null),
      (${o.pickedUp}, 'sent', 0, null, now() - interval '2 days', now() - interval '2 days'),
      (${o.refunded}, 'sent', 0, null, now() - interval '3 days', now() - interval '3 days')`;
  });
  return shut;
}
