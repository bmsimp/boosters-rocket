import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import { staffSessionCookie } from "./staff-session";
import { parentSessionCookie } from "./parent-session";
import { E2E_STORE } from "./store-seed";
import { createSecretBox } from "../../src/lib/crypto/secret-box";

/**
 * Pictures of the Stripe store (slice P2 of docs/superpowers/specs/2026-11-29-store-plugin-design.md) for the owner to
 * look at, not a check of pixels: Settings › Store with Stripe chosen and not yet connected (its step, and the club's
 * own key in its Drawer, the only way since issue #236), connected, the Stripe stock page with a product's Set stock Drawer open, and
 * the checkout hand-off a family sees (the Bag's Pay on Stripe, and its order waiting while Stripe is asked), at each
 * project's width. Saved under test-results/screenshots/, which the focused run uploads as "screenshots". The seed's
 * store is the portal's own: Stripe is turned on and its rows put in for the pictures, and all of it taken away after.
 * Then Stripe Tax (docs/superpowers/specs/2026-12-22-store-sales-tax-design.md, slice T2): each state of the card, its
 * dialog, the bag before tax, and a paid order with the tax added and included. What Stripe says is a stand-in's
 * (./stripe-stand-in.mjs), by the made-up key the row holds: no call ever leaves for Stripe.
 */
const sql = postgres(process.env.DATABASE_URL!);
test.afterAll(async () => { await sql.end(); });
test.beforeEach(async ({ context }) => { await context.addCookies([staffSessionCookie()]); });

const shot = (name: string, project: string) => ({ path: `test-results/screenshots/${name}-${project}.png`, fullPage: true });
const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations()
  .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
  .map((a) => a.finished.catch(() => undefined))));

/** A made-up key, sealed as the portal seals one: the stand-in answers by its two words. */
const sealedKey = (says: string) => createSecretBox({ current: process.env.SETTINGS_ENCRYPTION_KEY! }).seal(`e2e_${says}`, "stripe:key");

/** The card's states: the choice, what the stand-in says, and words that prove the state is drawn. */
const TAX_STATES = [
  { name: "off", on: false, says: "active_some", words: "Not added to orders." },
  { name: "off-pending", on: false, says: "pending_none", words: "Stripe's tax setup isn't finished. Finish it in Stripe, then check again." },
  { name: "denied", on: false, says: "denied_none", words: "This Stripe key can't read the club's tax setup. Connect a key that can." },
  { name: "unreachable", on: false, says: "down_none", words: "Couldn't reach Stripe just now, so its tax setup isn't known." },
  { name: "on", on: true, says: "active_some", words: "Added by Stripe Tax." },
  { name: "on-no-place", on: true, says: "active_none", words: "Stripe has no place where the club collects tax, so it adds none. Add one in Stripe." },
  { name: "on-pending", on: true, says: "pending_some", words: "Stripe's tax setup isn't finished, so families can't check out. Finish it in Stripe, then check again." },
  { name: "on-unreachable", on: true, says: "down_none", words: "Couldn't reach Stripe just now, so its tax setup isn't known." },
  { name: "on-denied", on: true, says: "denied_none", words: "This Stripe key can't read the club's tax setup. Connect a key that can." },
] as const;

const ID = {
  tee: "57a0e000-0000-4000-8000-0000000005a1", pin: "57a0e000-0000-4000-8000-0000000005a2",
  teeYS: "57a0e000-0000-4000-8000-0000000005b1", teeAL: "57a0e000-0000-4000-8000-0000000005b2", pinOne: "57a0e000-0000-4000-8000-0000000005b3",
  order: "57a0e000-0000-4000-8000-0000000005c1",
};

test("the Stripe store, for the owner to look at", async ({ page, context }, info) => {
  const [on] = await sql<{ value: unknown }[]>`SELECT value FROM setting WHERE key = 'plugins.on'`;
  const [where] = await sql<{ value: unknown }[]>`SELECT value FROM setting WHERE key = 'store.where'`;
  // The signed-in family's own (tests/e2e/store-seed.ts): its paid order's family and who placed it.
  const [fam] = await sql<{ family_id: string; parent_id: string }[]>`SELECT family_id, placed_by AS parent_id FROM store_order WHERE id = ${E2E_STORE.ownPaid}`;
  // The family's own bag holds the portal's items, which a Stripe store wouldn't sell: set aside for the pictures, and put back.
  const bag = await sql`SELECT * FROM store_bag_line WHERE family_id = ${fam!.family_id}`;
  try {
    await sql`DELETE FROM store_bag_line WHERE family_id = ${fam!.family_id}`;
    await sql`UPDATE setting SET value = ${sql.json([...((on?.value as string[] | undefined) ?? []).filter((k) => k !== "stripe"), "stripe"])} WHERE key = 'plugins.on'`;
    await sql`UPDATE setting SET value = ${sql.json({ where: "stripe" })} WHERE key = 'store.where'`;

    // 1. Stripe chosen, not connected: the club's own key, its one way, and its Drawer.
    await page.goto("/staff/settings/store");
    await expect(page.getByRole("link", { name: "Use the club's own Stripe key" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Connect Stripe" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Register this portal" })).toHaveCount(0);
    await settle(page);
    await page.screenshot(shot("stripe-connect", info.project.name));
    await page.goto("/staff/settings/store?stripe=own-key");
    await expect(page.getByRole("dialog", { name: "Use the club's own Stripe key" })).toBeVisible();
    await settle(page);
    await page.screenshot({ path: `test-results/screenshots/stripe-own-key-${info.project.name}.png` });

    // 2. Connected, with its products copied in and the family's order waiting on Stripe.
    const first = sealedKey("active_some");
    await sql`INSERT INTO stripe_connection (way, account_id, account_name, livemode, key_ciphertext, key_key_id, webhook_endpoint_id, webhook_secret_ciphertext,
        webhook_secret_key_id, connected_at)
      VALUES ('own', 'acct_1E2eScreenshot', 'Marching Band Boosters', true, ${first.ciphertext}, ${first.keyId}, 'we_e2eScreenshot', 'unused', 'unused', now())`;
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

    // 5. Stripe Tax: every state of the card, light and dark for the two a club sees most, and what turning it on asks.
    // Connected a while ago, so the answer to connecting no longer takes the focus and moves a phone's page.
    await sql`UPDATE stripe_connection SET connected_at = now() - interval '1 day'`;
    for (const s of TAX_STATES) {
      const key = sealedKey(s.says);
      await sql`UPDATE stripe_connection SET sales_tax = ${s.on}, key_ciphertext = ${key.ciphertext}, key_key_id = ${key.keyId}`;
      for (const scheme of s.name === "off" || s.name === "on" ? ["light", "dark"] as const : ["light"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/staff/settings/store");
        await expect(page.getByText(s.words)).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        await settle(page);
        await page.screenshot(shot(`stripe-tax-${s.name}-${scheme}`, info.project.name));
      }
      await page.emulateMedia({ colorScheme: "light" });
      if (s.name === "off") {
        await page.getByRole("button", { name: "Turn on Stripe Tax" }).click();
        await expect(page.getByRole("dialog")).toContainText("Families see the tax before they pay.");
        await settle(page);
        await page.screenshot({ path: `test-results/screenshots/stripe-tax-dialog-${info.project.name}.png` });
        // Pressed for real, against the stand-in: the answer is drawn in the card, takes the focus, and the card follows.
        // First with Stripe no longer ready: the card says so and has the buttons its words name.
        const late = sealedKey("pending_none");
        await sql`UPDATE stripe_connection SET key_ciphertext = ${late.ciphertext}, key_key_id = ${late.keyId}`;
        await page.getByRole("dialog").getByRole("button", { name: "Turn on Stripe Tax" }).click();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(page.getByRole("alert").filter({ hasText: "Stripe's tax setup isn't finished." })).toBeFocused();
        await expect(page.getByRole("link", { name: "Open tax setup in Stripe" })).toBeVisible();
        await settle(page);
        await page.screenshot(shot("stripe-tax-refused", info.project.name));
        await sql`UPDATE stripe_connection SET key_ciphertext = ${key.ciphertext}, key_key_id = ${key.keyId}`;
        await page.getByRole("button", { name: "Check again" }).click();
        // The refusal goes, now that it is old, and the focus is on what the card says.
        await expect(page.getByText("Not added to orders.").locator("..")).toBeFocused();
        await expect(page.getByRole("alert").filter({ hasText: "isn't finished" })).toHaveCount(0);
        await page.getByRole("button", { name: "Turn on Stripe Tax" }).click();
        await page.getByRole("dialog").getByRole("button", { name: "Turn on Stripe Tax" }).click();
        await expect(page.getByText("Stripe Tax is on.").locator("..")).toBeFocused();
        await expect(page.getByRole("button", { name: "Turn off Stripe Tax" })).toBeVisible();
        await settle(page);
        await page.screenshot(shot("stripe-tax-turned-on", info.project.name));
        await page.getByRole("button", { name: "Turn off Stripe Tax" }).click();
        await expect(page.getByText("Stripe Tax is off.").locator("..")).toBeFocused();
      }
    }

    // 6. What the family sees with it on: the bag before tax, then the paid order with the tax added, and included.
    await page.goto("/store/bag");
    await expect(page.getByText("Total before tax")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("stripe-tax-bag", info.project.name));
    await sql`UPDATE store_order SET state = 'paid', paid_at = now(), taken_cents = 3870, tax_cents = 270 WHERE id = ${ID.order}`;
    await page.goto(`/store/orders/${ID.order}`);
    await expect(page.getByText("$38.70")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("stripe-tax-order-added", info.project.name));
    await page.goto("/staff/store/orders");
    await expect(page.getByText("$2.70 sales tax")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("stripe-tax-store-orders", info.project.name));
    await sql`UPDATE store_order SET taken_cents = 3600, tax_cents = 251 WHERE id = ${ID.order}`;
    await page.goto(`/store/orders/${ID.order}`);
    await expect(page.getByText("Includes $2.51 sales tax.")).toBeVisible();
    await settle(page);
    await page.screenshot(shot("stripe-tax-order-included", info.project.name));
  } finally {
    await sql`DELETE FROM store_order_line WHERE order_id = ${ID.order}`;
    await sql`DELETE FROM audit_log WHERE action = 'store.tax.changed'`.catch(() => undefined);
    await sql`DELETE FROM store_order WHERE id = ${ID.order}`;
    await sql`DELETE FROM store_bag_line WHERE option_id IN (${ID.teeYS}, ${ID.teeAL}, ${ID.pinOne})`;
    if (bag.length) await sql`INSERT INTO store_bag_line ${sql(bag as unknown as Record<string, unknown>[])} ON CONFLICT DO NOTHING`;
    await sql`DELETE FROM store_option WHERE id IN (${ID.teeYS}, ${ID.teeAL}, ${ID.pinOne})`;
    await sql`DELETE FROM store_item WHERE id IN (${ID.tee}, ${ID.pin})`;
    await sql`DELETE FROM stripe_connection`;
    await sql`UPDATE setting SET value = ${sql.json((on?.value ?? []) as string[])} WHERE key = 'plugins.on'`;
    await sql`UPDATE setting SET value = ${sql.json((where?.value ?? { where: "portal" }) as { where: string })} WHERE key = 'store.where'`;
  }
});
