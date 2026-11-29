import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import { staffSessionCookie } from "./staff-session";
import { parentSessionCookie } from "./parent-session";
import { E2E_STORE } from "./store-seed";

/**
 * Pictures of the Stripe store (slice P2 of docs/superpowers/specs/2026-11-29-store-plugin-design.md) for the owner to
 * look at, not a check of pixels: Settings › Store with Stripe chosen and not yet connected (its Connect Stripe step,
 * and the club's own key in its Drawer), connected, the Stripe stock page with a product's Set stock Drawer open, and
 * the checkout hand-off a family sees (the Bag's Pay on Stripe, and its order waiting while Stripe is asked), at each
 * project's width. Saved under test-results/screenshots/, which the focused run uploads as "screenshots". The seed's
 * store is the portal's own: Stripe is turned on and its rows put in for the pictures, and all of it taken away after.
 * Nothing is pressed: no call ever leaves for Stripe.
 */
const sql = postgres(process.env.DATABASE_URL!);
test.afterAll(async () => { await sql.end(); });
test.beforeEach(async ({ context }) => { await context.addCookies([staffSessionCookie()]); });

const shot = (name: string, project: string) => ({ path: `test-results/screenshots/${name}-${project}.png`, fullPage: true });
const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations()
  .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
  .map((a) => a.finished.catch(() => undefined))));

const ID = {
  tee: "57a0e000-0000-4000-8000-0000000005a1", pin: "57a0e000-0000-4000-8000-0000000005a2",
  teeYS: "57a0e000-0000-4000-8000-0000000005b1", teeAL: "57a0e000-0000-4000-8000-0000000005b2", pinOne: "57a0e000-0000-4000-8000-0000000005b3",
  order: "57a0e000-0000-4000-8000-0000000005c1",
};
/** A public key's shape, for a registration the pictures need only to exist: it signs nothing, since nothing is pressed. */
const FAKE_PUBLIC_KEY = "A".repeat(43);

test("the Stripe store, for the owner to look at", async ({ page, context }, info) => {
  const [on] = await sql<{ value: unknown }[]>`SELECT value FROM setting WHERE key = 'plugins.on'`;
  const [where] = await sql<{ value: unknown }[]>`SELECT value FROM setting WHERE key = 'store.where'`;
  const hadRelay = (await sql`SELECT 1 FROM qbo_relay`).length > 0;
  // The signed-in family's own (tests/e2e/store-seed.ts): its paid order's family and who placed it.
  const [fam] = await sql<{ family_id: string; parent_id: string }[]>`SELECT family_id, placed_by AS parent_id FROM store_order WHERE id = ${E2E_STORE.ownPaid}`;
  // The family's own bag holds the portal's items, which a Stripe store wouldn't sell: set aside for the pictures, and put back.
  const bag = await sql`SELECT * FROM store_bag_line WHERE family_id = ${fam!.family_id}`;
  try {
    await sql`DELETE FROM store_bag_line WHERE family_id = ${fam!.family_id}`;
    await sql`UPDATE setting SET value = ${sql.json([...((on?.value as string[] | undefined) ?? []).filter((k) => k !== "stripe"), "stripe"])} WHERE key = 'plugins.on'`;
    await sql`UPDATE setting SET value = ${sql.json({ where: "stripe" })} WHERE key = 'store.where'`;
    if (!hadRelay) {
      await sql`INSERT INTO qbo_relay (public_key, private_key_ciphertext, private_key_key_id, key_made_at, portal_id, portal_id_saved_at)
        VALUES (${FAKE_PUBLIC_KEY}, 'unused', 'unused', now(), 'brp_e2e0screenshot01', now())`;
    }

    // 1. Stripe chosen, not connected: Connect Stripe, and the club's own key in its Drawer.
    await page.goto("/staff/settings/store");
    await expect(page.getByRole("button", { name: "Connect Stripe" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("stripe-connect", info.project.name));
    await page.goto("/staff/settings/store?stripe=own-key");
    await expect(page.getByRole("dialog", { name: "Use the club's own Stripe key" })).toBeVisible();
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/stripe-own-key-${info.project.name}.png` });

    // 2. Connected, with its products copied in and the family's order waiting on Stripe.
    await sql`INSERT INTO stripe_connection (way, account_id, account_name, livemode, key_ciphertext, key_key_id, webhook_endpoint_id, webhook_secret_ciphertext,
        webhook_secret_key_id, connected_at)
      VALUES ('relay', 'acct_1E2eScreenshot', 'Marching Band Boosters', true, 'unused', 'unused', 'we_e2eScreenshot', 'unused', 'unused', now())`;
    await sql`INSERT INTO store_item (id, source, source_id, name, description, shown, place) VALUES
      (${ID.tee}, 'stripe', 'prod_E2eTee', 'Band T-shirt', 'Soft cotton, this year''s show on the front.', true, 1),
      (${ID.pin}, 'stripe', 'prod_E2ePin', 'Spirit pin', '', false, 2)`;
    await sql`INSERT INTO store_option (id, item_id, source_id, name, price_cents, stock, held, place) VALUES
      (${ID.teeYS}, ${ID.tee}, 'price_E2eTeeYS', 'Youth S', 1800, 12, 2, 1),
      (${ID.teeAL}, ${ID.tee}, 'price_E2eTeeAL', 'Adult L', 2000, null, 0, 2),
      (${ID.pinOne}, ${ID.pin}, 'price_E2ePin', 'One size', 500, null, 0, 1)`;
    await sql`INSERT INTO store_bag_line (family_id, option_id, quantity, added_by) VALUES (${fam!.family_id}, ${ID.teeAL}, 2, ${fam!.parent_id})`;
    await sql`INSERT INTO store_order (id, family_id, placed_by, source, state, total_cents, pay_plugin, provider_ref, created_at)
      VALUES (${ID.order}, ${fam!.family_id}, ${fam!.parent_id}, 'stripe', 'waiting', 3600, 'stripe', 'cs_test_e2eScreenshot', now() - interval '2 minutes')`;
    await sql`INSERT INTO store_order_line (order_id, option_id, item_name, option_name, for_name, quantity, price_cents)
      VALUES (${ID.order}, ${ID.teeYS}, 'Band T-shirt', 'Youth S', 'The family', 2, 1800)`;
    await page.goto("/staff/settings/store");
    await expect(page.getByRole("button", { name: "Disconnect Stripe" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("stripe-connected", info.project.name));

    // 3. The product picker's stock: Stripe stock, and one product's Set stock Drawer.
    await page.goto("/staff/store/stripe");
    await expect(page.getByRole("heading", { level: 1, name: "Stripe stock" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("stripe-stock", info.project.name));
    await page.goto(`/staff/store/stripe?stock=${ID.tee}`);
    await expect(page.getByRole("dialog")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/stripe-stock-drawer-${info.project.name}.png` });
    await page.goto("/staff/store/items");
    await expect(page.getByRole("heading", { level: 1, name: "Store items" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("stripe-store-items", info.project.name));

    // 4. The hand-off, as the family sees it: the Bag's one button, and the order waiting while Stripe is asked.
    await context.addCookies([parentSessionCookie()]);
    await page.goto("/store/bag");
    await expect(page.getByRole("heading", { level: 1, name: "Your bag" })).toBeVisible();
    await expect(page.getByRole("button", { name: /on Stripe$/ })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("stripe-bag", info.project.name));
    await page.goto(`/store/orders/${ID.order}`);
    await expect(page.getByRole("heading", { level: 1, name: "Your order" })).toBeVisible();
    await settle(page);
    await page.screenshot(shot("stripe-order-waiting", info.project.name));
  } finally {
    await sql`DELETE FROM store_order_line WHERE order_id = ${ID.order}`;
    await sql`DELETE FROM store_order WHERE id = ${ID.order}`;
    await sql`DELETE FROM store_bag_line WHERE option_id IN (${ID.teeYS}, ${ID.teeAL}, ${ID.pinOne})`;
    if (bag.length) await sql`INSERT INTO store_bag_line ${sql(bag as unknown as Record<string, unknown>[])} ON CONFLICT DO NOTHING`;
    await sql`DELETE FROM store_option WHERE id IN (${ID.teeYS}, ${ID.teeAL}, ${ID.pinOne})`;
    await sql`DELETE FROM store_item WHERE id IN (${ID.tee}, ${ID.pin})`;
    await sql`DELETE FROM stripe_connection`;
    if (!hadRelay) await sql`DELETE FROM qbo_relay WHERE portal_id = 'brp_e2e0screenshot01'`;
    await sql`UPDATE setting SET value = ${sql.json((on?.value ?? []) as string[])} WHERE key = 'plugins.on'`;
    await sql`UPDATE setting SET value = ${sql.json((where?.value ?? { where: "portal" }) as { where: string })} WHERE key = 'store.where'`;
  }
});
