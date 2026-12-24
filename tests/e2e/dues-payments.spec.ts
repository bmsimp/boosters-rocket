import { test, expect, type Page } from "@playwright/test";
import postgres from "postgres";
import AxeBuilder from "@axe-core/playwright";
import { E2E_DUES } from "./dues-seed";
import { staffSessionCookie } from "./staff-session";

/**
 * Dues payments (issue #441) as a treasurer uses it, at each project's width: nothing to look at, then each kind of
 * Needs a look, an extra kept, a refund placed, the download, and the progress page. QuickBooks is off while it runs, so
 * payments are tracked by hand, and the band fee asks $150.00. The rules are tests/integration/dues-staff.test.ts's; this
 * is what only a browser can show. It takes the design review's pictures, light and dark, and on the desktop at 2560
 * too, and puts back everything it changed. The payments are written as Stripe would have left them; nothing asks Stripe.
 */
const sql = postgres(process.env.DATABASE_URL!);
const SEEDED = [E2E_DUES.own, E2E_DUES.other];
let feeId: string, otherId: string, own: { family: string; parent: string }, rivera: { family: string; parent: string };
const whose = async (id: string) => { const [p] = await sql`SELECT family_id, started_by FROM dues_payment WHERE id = ${id}`; return { family: p!.family_id as string, parent: p!.started_by as string }; };
test.beforeAll(async () => {
  feeId = (await sql`SELECT id FROM requirement WHERE title = 'Band fee'`)[0]!.id as string;
  otherId = (await sql`SELECT r.id FROM requirement r WHERE r.step_id = (SELECT step_id FROM requirement WHERE id = ${feeId}) AND r.id <> ${feeId} ORDER BY r.position LIMIT 1`)[0]?.id as string ?? feeId;
  [own, rivera] = [await whose(E2E_DUES.own), await whose(E2E_DUES.other)];
});
const clear = async () => {
  await sql`DELETE FROM dues_payment_line WHERE payment_id <> ALL(${SEEDED})`;
  await sql`DELETE FROM dues_payment WHERE id <> ALL(${SEEDED})`;
  await sql`DELETE FROM requirement_progress WHERE requirement_id = ${feeId} AND family_id = ${own.family} AND paid_note = 'e2e dues'`;
};
test.beforeEach(async ({ context }) => {
  await context.addCookies([staffSessionCookie()]);
  await clear();
  await sql`UPDATE setting SET value = ${sql.json(["documenso"])} WHERE key = 'plugins.on'`;
  await sql`UPDATE requirement SET owed_cents = 15000 WHERE id = ${feeId}`;
});
test.afterEach(async () => {
  await clear();
  await sql`UPDATE requirement SET owed_cents = NULL WHERE id = ${feeId}`;
  await sql`UPDATE setting SET value = ${sql.json(["quickbooks", "documenso"])} WHERE key = 'plugins.on'`;
});
test.afterAll(async () => { await sql.end(); });

async function payment(o: { who: { family: string; parent: string }; state: "open" | "paid"; taken: number; refunded?: number; lines: { requirement: string; title: string; forName?: string; cents: number }[] }) {
  const total = o.lines.reduce((n, l) => n + l.cents, 0);
  const [p] = await sql`INSERT INTO dues_payment (family_id, started_by, dues_cents, total_cents, plugin, provider_ref, state, taken_cents, refunded_cents, paid_at)
    VALUES (${o.who.family}, ${o.who.parent}, ${total}, ${total}, 'stripe', ${`e2e-look-${crypto.randomUUID()}`}, ${o.state}, ${o.taken}, ${o.refunded ?? 0}, ${o.state === "paid" ? new Date() : null}) RETURNING id`;
  for (const [position, l] of o.lines.entries()) await sql`INSERT INTO dues_payment_line (payment_id, requirement_id, family_id, title, for_name, cents, underway, position)
    VALUES (${p!.id}, ${l.requirement}, ${o.who.family}, ${l.title}, ${l.forName ?? null}, ${l.cents}, ${o.state === "open"}, ${position})`;
}

const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
async function pictures(page: Page, name: string, project: string, fullPage = true) {
  const at = page.viewportSize()!;
  for (const wide of project === "phone" ? [false] : [false, true]) {
    if (wide) await page.setViewportSize({ width: 2560, height: 1300 });
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot({ path: `test-results/screenshots/dues-payments-${name}-${scheme}-${wide ? "2560" : project}.png`, fullPage });
    }
  }
  await page.setViewportSize(at);
  await page.emulateMedia({ colorScheme: "light" });
}
const plain = async (page: Page) => expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(["color-contrast"]).analyze()).violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

test("the treasurer reads what families paid, and settles what needs a look", async ({ page }, info) => {
  test.setTimeout(240_000);
  const project = info.project.name, dialog = page.getByRole("dialog"), look = page.getByRole("region", { name: "Needs a look" });
  await page.goto("/staff/payments");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dues payments");
  await expect(look).toHaveCount(0);
  await pictures(page, "nothing", project);
  await plain(page);

  await sql`INSERT INTO requirement_progress (requirement_id, family_id, met_at, paid_cents, paid_on, paid_note) VALUES (${feeId}, ${own.family}, now(), 10000, '2026-12-18', 'e2e dues')`;
  await payment({ who: own, state: "paid", taken: 6000, lines: [{ requirement: feeId, title: "Band fee", cents: 6000 }] });
  await payment({ who: rivera, state: "paid", taken: 24000, refunded: 10000, lines: [{ requirement: otherId, title: "Band camp fee", forName: "Ana", cents: 15000 }, { requirement: otherId, title: "Show shirt", cents: 9000 }] });
  await payment({ who: rivera, state: "open", taken: 5000, lines: [{ requirement: feeId, title: "Band fee", cents: 10000 }] });

  await page.goto("/staff");
  await expect(page.getByText("3 dues payments need a look")).toBeVisible();
  await pictures(page, "home", project);
  await page.getByRole("link", { name: "Open Dues payments" }).click();
  await expect(look.getByRole("listitem")).toHaveCount(3);
  for (const words of ["Paid more than was owed", "Refunded in part", "Came in short"]) await expect(look.getByText(words)).toBeVisible();
  await pictures(page, "look", project);
  await plain(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  await look.getByRole("button", { name: /^Keep the extra/ }).click();
  await expect(dialog.getByRole("heading", { name: "Keep the extra $10.00?" })).toBeVisible();
  await pictures(page, "keep-ask", project, false);
  await dialog.getByRole("button", { name: "Keep the extra" }).click();
  await expect(page.getByText("Kept: $10.00 extra.")).toBeVisible();
  await expect(look.getByRole("listitem")).toHaveCount(2);

  await look.getByRole("link", { name: /^Choose what it was for/ }).or(look.getByRole("button", { name: /^Choose what it was for/ })).first().click();
  await expect(dialog.getByText("$100.00 still to place.")).toBeVisible();
  await dialog.getByLabel("Band camp fee, for Ana").fill("90");
  await dialog.getByRole("button", { name: "Save the refund" }).click();
  await expect(dialog.getByText("These come to $90.00. They need to add up to $100.00.")).toBeVisible();
  await pictures(page, "refund", project, false);
  await dialog.getByLabel("Show shirt").fill("10");
  await expect(dialog.getByText("Adds up to $100.00.")).toBeVisible();
  await dialog.getByRole("button", { name: "Save the refund" }).click();
  await expect(page.getByText("Saved what the refund was for.")).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(look.getByRole("listitem")).toHaveCount(1);
  await pictures(page, "settled", project);

  // Chosen wrong: the same payment's row changes it, and its Drawer closes once it is saved. Saved as it was, it says so in place.
  const change = page.getByRole("link", { name: /^Change what it was for/ });
  await change.click();
  await expect(dialog.getByLabel("Band camp fee, for Ana")).toHaveValue("90.00");
  await dialog.getByRole("button", { name: "Save the refund" }).click();
  await expect(dialog.getByText("Saved what the refund was for.")).toBeVisible();
  await dialog.getByLabel("Band camp fee, for Ana").fill("80");
  await dialog.getByLabel("Show shirt").fill("20");
  await dialog.getByRole("button", { name: "Save the refund" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Saved what the refund was for.")).toBeVisible();

  const file = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download payments" }).click();
  expect((await file).suggestedFilename()).toMatch(/^dues-payments-\d{4}-\d\d-\d\d\.csv$/);

  await page.goto(`/staff/seasons/progress/${feeId}`);
  await expect(page.getByText(/^Paid \$60\.00 on Stripe, /)).toBeVisible();
  await expect(page.getByText("Only $50.00 of $100.00 came in on Stripe")).toBeVisible();
  await pictures(page, "progress", project);
  await plain(page);
});
