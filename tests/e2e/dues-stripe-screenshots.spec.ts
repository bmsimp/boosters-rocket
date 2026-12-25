import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import { staffSessionCookie } from "./staff-session";
import { parentSessionCookie } from "./parent-session";
import { E2E_STORE } from "./store-seed";

const sql = postgres(process.env.DATABASE_URL!);
test.afterAll(async () => { await sql.end(); });
test.beforeEach(async ({ context }) => { await context.addCookies([staffSessionCookie()]); });

const SCHEMES = ["light", "dark"] as const;
const shot = (name: string, project: string) => ({ path: `test-results/screenshots/${name}-${project}.png`, fullPage: true });
const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations()
  .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
  .map((a) => a.finished.catch(() => undefined))));

/**
 * Dues paid on Stripe (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, slice D2), for the owner to look
 * at: Integrations' question at No, with Stripe chosen and a new fee asking for its tick, saved and not connected, and
 * connected; Store settings' Stripe step while both use it; Pay your dues with the fee; a payment's page in each state;
 * and the email in Settings. QuickBooks is off for the pictures, the band fee asks $150 and a fee for each student is
 * put in for them, and nothing is asked of Stripe. Everything is put back after. In a file of its own, so a focused run
 * for it is short.
 */
test("dues on Stripe, for the owner to look at", async ({ page, context }, info) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(10_000);
  const [own] = await sql`SELECT family_id, placed_by FROM store_order WHERE id = ${E2E_STORE.ownPaid}`;
  const [fee] = await sql`SELECT id, step_id FROM requirement WHERE title = 'Band fee'`;
  const [where] = await sql`SELECT value FROM setting WHERE key = 'store.where'`;
  const camp = "d0e50000-0000-4000-8000-0000000000c1", payment = "d0e50000-0000-4000-8000-0000000000b1";
  const picture = async (name: string) => { await settle(page); await page.screenshot(shot(name, info.project.name)); };
  const both = async (name: string) => { for (const scheme of SCHEMES) { await page.emulateMedia({ colorScheme: scheme }); await picture(`${name}-${scheme}`); } await page.emulateMedia({ colorScheme: "light" }); };
  const put = (k: string, value: unknown) => sql`INSERT INTO setting (key, value) VALUES (${k}, ${sql.json(value as never)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  const noSideways = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const wide = async (path: string, name: string) => {
    if (info.project.name !== "desktop") return;
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 2560, height: 1440 });
    await page.goto(path);
    await picture(`${name}-2560`);
    await page.setViewportSize(size);
  };
  await put("plugins.on", ["documenso"]);
  try {
    await sql`UPDATE requirement SET owed_cents = 15000 WHERE id = ${fee!.id}`;
    await sql`INSERT INTO requirement (id, step_id, kind, title, required, applies_to, owed_cents, position) VALUES (${camp}, ${fee!.step_id}, 'payment', 'Band camp fee', true, 'student', 9000, 90)`;

    await page.goto("/staff/settings/integrations");
    const online = page.getByRole("group", { name: "Can families pay online?" });
    await expect(online.getByRole("radio", { name: /^No/ })).toBeChecked();
    await both("dues-stripe-question-no");
    await online.getByRole("radio", { name: /^Stripe/ }).check();
    await page.getByLabel("Online payment fee").fill("4");
    await expect(page.getByRole("group", { name: "Before you charge a fee" })).toBeVisible();
    await both("dues-stripe-question-fee");
    await page.getByRole("button", { name: "Save how families pay" }).click();
    await expect(page.getByText("Tick the box before you charge a fee.")).toBeVisible();
    await picture("dues-stripe-question-untick");
    await page.getByRole("group", { name: "Before you charge a fee" }).getByRole("checkbox").check();
    await page.getByRole("button", { name: "Save how families pay" }).click();
    await expect(page.getByText("Saved. Connect Stripe below, and families can pay their dues there.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Use the club's own Stripe key" })).toBeVisible();
    await both("dues-stripe-not-connected");
    await page.getByRole("link", { name: "Use the club's own Stripe key" }).click();
    await expect(page.getByRole("dialog")).toContainText("open payment pages and check payments");
    await picture("dues-stripe-key");

    await sql`INSERT INTO stripe_connection (way, account_id, account_name, livemode, key_ciphertext, key_key_id, webhook_endpoint_id, webhook_secret_ciphertext, webhook_secret_key_id, connected_at)
      VALUES ('own', 'acct_1E2eScreenshot', 'Marching Band Boosters', true, 'unused', 'unused', 'we_e2eScreenshot', 'unused', 'unused', now() - interval '1 day')`;
    await page.goto("/staff/settings/integrations");
    await expect(page.getByText("Connected. Families pay on Stripe's own page.")).toBeVisible();
    await both("dues-stripe-connected");
    await noSideways();
    await wide("/staff/settings/integrations", "dues-stripe-connected");
    await page.goto("/staff/settings/integrations");
    await page.getByRole("button", { name: "Disconnect Stripe" }).click();
    await expect(page.getByRole("dialog")).toContainText("Families can't pay their dues online until Stripe is connected again.");
    await picture("dues-stripe-disconnect");
    await put("store.where", { where: "stripe" });
    await page.goto("/staff/settings/store");
    await expect(page.getByText("If you disconnect Stripe, families can't pay for new orders or pay their dues online until it's connected again.")).toBeVisible();
    await picture("dues-stripe-store-settings");
    await put("store.where", where!.value);
    await page.goto("/staff/settings/emails/dues_payment_paid");
    await expect(page.getByRole("main")).toContainText("Payment received");
    await picture("dues-stripe-email");

    await context.addCookies([parentSessionCookie()]);
    await page.goto("/season/pay");
    await expect(page.getByText("The $4.00 fee is for paying online.")).toBeVisible();
    await both("dues-stripe-pay");
    await noSideways();
    await wide("/season/pay", "dues-stripe-pay");
    await sql`INSERT INTO dues_payment (id, family_id, started_by, dues_cents, fee_cents, total_cents, plugin, provider_ref, pay_url, state)
      VALUES (${payment}, ${own!.family_id}, ${own!.placed_by}, 5000, 400, 5400, 'stripe', 'cs_test_e2epicture', 'https://checkout.stripe.com/c/pay/cs_test_e2epicture', 'open')`;
    await sql`INSERT INTO dues_payment_line (payment_id, requirement_id, family_id, title, cents, underway, position) VALUES (${payment}, ${fee!.id}, ${own!.family_id}, 'Band fee', 5000, true, 0)`;
    for (const [state, words] of [["open", "We're checking with Stripe."], ["clearing", "Your bank payment is on its way."], ["paid", "Your payment of $54.00 is in."], ["refunded", "The club refunded this payment."], ["closed", "so nothing was charged"]] as const) {
      const over = state !== "open" && state !== "clearing", money = state === "paid" || state === "refunded";
      await sql`UPDATE dues_payment SET state = ${state}, taken_cents = ${money ? 5400 : null}, refunded_cents = ${state === "refunded" ? 5400 : 0}, paid_at = ${money ? new Date() : null},
        closed_at = ${state === "refunded" || state === "closed" ? new Date() : null} WHERE id = ${payment}`;
      await sql`UPDATE dues_payment_line SET underway = ${!over}, refunded_cents = ${state === "refunded" ? 5000 : 0} WHERE payment_id = ${payment}`;
      await page.goto(`/season/pay/${payment}`);
      await expect(page.getByText(words)).toBeVisible();
      await expect(page.getByText("Online payment fee")).toBeVisible();
      await both(`dues-stripe-payment-${state}`);
      await noSideways();
    }
  } finally {
    await sql`DELETE FROM dues_payment_line WHERE payment_id = ${payment}`;
    await sql`DELETE FROM dues_payment WHERE id = ${payment}`;
    await sql`DELETE FROM requirement WHERE id = ${camp}`;
    await sql`UPDATE requirement SET owed_cents = null WHERE id = ${fee!.id}`;
    await sql`DELETE FROM stripe_connection`;
    await sql`DELETE FROM setting WHERE key IN ('dues.service', 'dues.fee_cents', 'payments.byHand')`;
    await put("store.where", where!.value);
    await put("plugins.on", ["quickbooks", "documenso"]);
  }
});
