import type postgres from "postgres";
import { E2E_STORE } from "./store-seed";

/**
 * Opens the public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md) on the seed's store: its items become
 * Stripe's, the T-shirt and the hoodie are sold to the public, the ticket is not, and the hidden scarf is chosen but
 * hidden. Hands back what puts the seed as it was. Nothing calls Stripe: no page here asks it anything, and the browser
 * run has no worker.
 */
export async function openShop(sql: postgres.Sql): Promise<() => Promise<void>> {
  const shut = async () => { await sql.begin(async (tx) => {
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
  });
  return shut;
}
