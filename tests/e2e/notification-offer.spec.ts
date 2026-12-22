import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import postgres from "postgres";
import { E2E_PUSH, IPHONE_IN_APP, IPHONE_SAFARI, canNotify, cantNotify } from "./notification-browser";
import { PARENT_SESSION_TOKEN, parentSessionCookie } from "./parent-session";
import { resetPasskeyOffer } from "./signin-links";

/**
 * Home's offer of notifications in the browser (issue #244; docs/agents/push.md): which form each device gets, that
 * nothing asks for permission before a press, and that each answer stays on screen, focused, with the way to Display.
 * When the server makes the offer at all is tests/integration/notification-offer.test.ts.
 */
const sql = postgres(process.env.DATABASE_URL!);
const forget = () => sql`DELETE FROM push_subscription WHERE endpoint = ${E2E_PUSH.endpoint}`;
test.beforeEach(forget);
test.afterAll(async () => { await forget(); await sql.end(); });

const TITLE = "Want notifications on this device?";
const offer = (page: Page) => page.getByRole("region", { name: TITLE });
const OWN_TOKEN = "e2e-notification-offer-token";

async function openHome(browser: Browser, setUp: (c: BrowserContext) => Promise<void>, userAgent?: string) {
  const size = test.info().project.use.viewport!;
  const context = await browser.newContext({ viewport: size, ...(userAgent ? { userAgent } : {}) });
  await setUp(context);
  await context.addCookies([parentSessionCookie()]);
  const page = await context.newPage();
  await page.goto("/");
  await browserRead(page);
  return { context, page };
}
/** The offer has read the browser, or was never made: what is drawn now is what stays. */
async function browserRead(page: Page) {
  await expect(page.getByRole("heading", { name: "To do" })).toBeVisible();
  await expect(page.locator('[data-notification-offer="pending"]')).toHaveCount(0);
}
/** Presses a button of the offer whose action saves, and waits for the whole of its answer, the page drawn again included. */
async function press(page: Page, name: string) {
  const answer = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/");
  await offer(page).getByRole("button", { name }).click();
  await (await answer).finished();
}
async function answered(page: Page, words: string) {
  const said = page.locator(".home-lists .notice").filter({ hasText: words });
  await expect(said).toBeFocused();
  await expect(offer(page)).toHaveCount(0);
  // press() has waited for the action's whole answer, Home drawn again in it: two frames on, that is on screen too.
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 250)))));
  await expect(said).toBeFocused();
  const display = page.locator(".home-lists").getByRole("link", { name: "Display", exact: true });
  await expect(display).toHaveAttribute("href", "/display");
  expect((await display.boundingBox())!.height).toBeGreaterThanOrEqual(48);
}

test("one press turns every kind on, and nothing is asked before it", async ({ browser }) => {
  const { context, page } = await openHome(browser, (c) => canNotify(c));
  await expect(offer(page)).toContainText("Get a notice when the club posts a message, something is due, or you're volunteering tomorrow. Your email still gets everything.");
  // Right below To do, never above it.
  const todo = (await page.locator(".home-todo").boundingBox())!, box = (await offer(page).boundingBox())!, next = (await page.locator(".home-coming-up").boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(todo.y + todo.height);
  expect(next.y).toBeGreaterThanOrEqual(box.y + box.height);
  for (const name of ["Turn on notifications", "Not now"]) expect((await offer(page).getByRole("button", { name }).boundingBox())!.height).toBeGreaterThanOrEqual(48);
  const opened = () => page.evaluate(() => (window as unknown as { promptsOpened: number }).promptsOpened);
  expect(await opened()).toBe(0);

  const [last] = await sql<{ id: string }[]>`SELECT coalesce(max(id), 0) AS id FROM audit_log`;
  await press(page, "Turn on notifications");
  await answered(page, "Notifications are on for this device. You can choose which ones on the Display page.");
  expect(await opened()).toBe(1);
  expect(await sql`SELECT p.messages, p.due_dates, p.shifts FROM push_subscription p JOIN parent_auth_session s ON s.id = p.session_id
    WHERE s.token = ${PARENT_SESSION_TOKEN}`).toEqual([{ messages: true, due_dates: true, shifts: true }]);
  expect(await sql`SELECT action FROM audit_log WHERE id > ${last!.id} AND action = 'parent.push.on'`).toHaveLength(1);
  await page.reload();
  await browserRead(page);
  await expect(offer(page)).toHaveCount(0);
  await context.close();
});

test("while volunteering is coming soon its words and the shifts kind are left out", async ({ browser }) => {
  const [parts] = await sql<{ value: postgres.JSONValue }[]>`SELECT value FROM setting WHERE key = 'parts.in_use'`;
  await sql`UPDATE setting SET value = ${sql.json({ forms: true, volunteering: false })} WHERE key = 'parts.in_use'`;
  try {
    const { context, page } = await openHome(browser, (c) => canNotify(c));
    await expect(offer(page)).toContainText("Get a notice when the club posts a message or something is due. Your email still gets everything.");
    await press(page, "Turn on notifications");
    await answered(page, "Notifications are on for this device.");
    expect(await sql`SELECT messages, due_dates, shifts FROM push_subscription WHERE endpoint = ${E2E_PUSH.endpoint}`).toEqual([{ messages: true, due_dates: true, shifts: false }]);
    await context.close();
  } finally {
    await sql`UPDATE setting SET value = ${sql.json(parts!.value)} WHERE key = 'parts.in_use'`;
  }
});

test("Not now stays away on reload and after signing out and in again there, and another browser still gets the offer", async ({ browser }) => {
  // A session of its own to sign out of: the seeded one is every other spec's.
  await sql`DELETE FROM parent_auth_session WHERE token = ${OWN_TOKEN}`;
  await sql`INSERT INTO parent_auth_session (id, token, user_id, family_id, expires_at, created_at)
    SELECT 'e2e-notification-offer', ${OWN_TOKEN}, user_id, family_id, now() + interval '1 day', now() - interval '1 day' FROM parent_auth_session WHERE token = ${PARENT_SESSION_TOKEN}`;
  try {
    const { context, page } = await openHome(browser, async (c) => { await canNotify(c); });
    await context.addCookies([parentSessionCookie(OWN_TOKEN)]);
    await page.reload();
    await browserRead(page);
    await press(page, "Not now");
    await answered(page, "No problem. You can turn them on any time on the Display page.");
    const kept = (await context.cookies()).find((c) => c.name === "br_notifications_offer")!;
    expect(kept).toMatchObject({ value: "not-now", httpOnly: true, sameSite: "Lax" });
    expect(kept.expires).toBeGreaterThan(Date.now() / 1000 + 390 * 24 * 3600);
    await page.reload();
    await browserRead(page);
    await expect(offer(page)).toHaveCount(0);

    await page.goto("/display");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in/);
    await context.addCookies([parentSessionCookie()]);
    await page.goto("/");
    await browserRead(page);
    await expect(offer(page)).toHaveCount(0);
    await context.close();

    const other = await openHome(browser, (c) => canNotify(c));
    await expect(offer(other.page)).toBeVisible();
    await other.context.close();
  } finally {
    await sql`DELETE FROM parent_auth_session WHERE token = ${OWN_TOKEN}`;
  }
});

test("a phone that says no is told how to allow them, and Home offers nothing after", async ({ browser }) => {
  const { context, page } = await openHome(browser, (c) => canNotify(c, "denied"));
  await offer(page).getByRole("button", { name: "Turn on notifications" }).click();
  await answered(page, "Notifications are blocked for this site. Allow them in your browser or phone settings, then turn them on from the Display page.");
  await context.close();
  const later = await openHome(browser, (c) => canNotify(c, "denied", "denied"));
  await expect(offer(later.page)).toHaveCount(0);
  await later.context.close();
});

test("a prompt closed without choosing leaves the offer as it was, saying nothing", async ({ browser }) => {
  const { context, page } = await openHome(browser, (c) => canNotify(c, "default"));
  const turnOn = offer(page).getByRole("button", { name: "Turn on notifications" });
  await turnOn.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { promptsOpened: number }).promptsOpened)).toBe(1);
  await expect(turnOn).not.toHaveAttribute("aria-disabled", "true");
  await expect(turnOn).toBeFocused();
  await expect(page.locator(".home-lists .notice")).toHaveCount(0);
  await context.close();
});

test("a prompt left unanswered holds nothing: Not now still works, and an answer after it changes nothing", async ({ browser }) => {
  const { context, page } = await openHome(browser, async (c) => {
    await canNotify(c);
    await c.addInitScript(() => {
      Object.defineProperty(Notification, "requestPermission", { configurable: true,
        value: () => new Promise((yes) => { (window as unknown as { allow: () => void }).allow = () => yes("granted"); }) });
    });
  });
  await offer(page).getByRole("button", { name: "Turn on notifications" }).click();
  await page.waitForFunction(() => "allow" in window);
  await press(page, "Not now");
  await page.evaluate(() => (window as unknown as { allow: () => void }).allow());
  await answered(page, "No problem. You can turn them on any time on the Display page.");
  expect(await sql`SELECT id FROM push_subscription WHERE endpoint = ${E2E_PUSH.endpoint}`).toHaveLength(0);
  await context.close();
});

test("beside the passkey offer Home makes no notifications offer", async ({ browser }) => {
  await resetPasskeyOffer(sql);
  await sql`DELETE FROM parent_auth_session WHERE token = ${OWN_TOKEN}`;
  const [device] = await sql`INSERT INTO parent_device (parent_id, token_hash, expires_at)
    SELECT id, ${`notification-offer-${Date.now()}`}, now() + interval '90 days' FROM parent WHERE email = 'zelda@example.com' RETURNING id`;
  await sql`INSERT INTO parent_auth_session (id, token, user_id, family_id, device_id, expires_at, created_at, strong_at)
    SELECT 'e2e-notification-offer', ${OWN_TOKEN}, user_id, family_id, ${device!.id as string}, now() + interval '1 day', now() - interval '5 seconds', now() - interval '5 seconds'
    FROM parent_auth_session WHERE token = ${PARENT_SESSION_TOKEN}`;
  try {
    const { context, page } = await openHome(browser, (c) => canNotify(c));
    await expect(offer(page)).toBeVisible(); // the seeded session, long signed in, gets this one
    await context.addCookies([parentSessionCookie(OWN_TOKEN)]);
    await page.reload();
    await expect(page.locator('[data-passkey-offer="shown"]')).toBeVisible();
    await browserRead(page);
    await expect(offer(page)).toHaveCount(0);
    await context.close();
  } finally {
    await sql`DELETE FROM parent_auth_session WHERE token = ${OWN_TOKEN}`;
    await sql`DELETE FROM parent_device WHERE id = ${device!.id as string}`;
    await resetPasskeyOffer(sql);
  }
});

test("busy, its buttons are aria-disabled and keep the focus; a failure keeps the offer, in Display's words", async ({ browser }) => {
  const { context, page } = await openHome(browser, async (c) => {
    await canNotify(c);
    await c.addInitScript(() => {
      PushManager.prototype.subscribe = () => new Promise((_, no) => { (window as unknown as { refuse: () => void }).refuse = () => no(new Error("no push service")); });
    });
  });
  const buttons = offer(page).getByRole("button");
  await buttons.first().click();
  for (const b of await buttons.all()) { await expect(b).toHaveAttribute("aria-disabled", "true"); await expect(b).not.toHaveAttribute("disabled"); }
  await expect(buttons.first()).toBeFocused();
  await page.waitForFunction(() => "refuse" in window);
  await page.evaluate(() => (window as unknown as { refuse: () => void }).refuse());
  await expect(offer(page).locator(".notice")).toBeFocused();
  await expect(offer(page)).toContainText("Notifications couldn't be turned on here. Try again, or check that notifications are allowed for this site.");
  await expect(buttons.first()).not.toHaveAttribute("aria-disabled", "true");
  await context.close();
});

test("an iPhone outside the Home Screen app gets the steps Display gives, and Not now", async ({ browser }) => {
  for (const [userAgent, inApp] of [[IPHONE_SAFARI, false], [IPHONE_IN_APP, true]] as const) {
    const { context, page } = await openHome(browser, cantNotify, userAgent);
    await expect(offer(page)).toContainText("First, add the portal to your Home Screen.");
    await expect(offer(page)).toContainText("Then open the portal from your Home Screen and sign in. You can turn on notifications there.");
    await expect(offer(page).getByRole("button")).toHaveText(["Not now"]);
    if (inApp) await expect(offer(page)).toContainText("First open this page in Safari");
    else await expect(offer(page)).toContainText("No Add to Home Screen in the list?");
    const steps = await offer(page).locator("ol li").allTextContents();
    expect(steps).toHaveLength(3);
    await press(page, "Not now");
    await answered(page, "No problem. You can turn them on any time on the Display page.");
    await page.goto("/display");
    await expect(page.locator(".install-hint ol li")).toHaveText(steps);
    await context.close();
  }
});

test("a browser that can't show them gets nothing, and Home leaves no gap for it", async ({ browser }) => {
  const { context, page } = await openHome(browser, cantNotify);
  await expect(offer(page)).toHaveCount(0);
  expect(await page.evaluate(() => document.querySelector(".home-todo")!.nextElementSibling!.matches(".notification-offer, [data-notification-offer]"))).toBe(false);
  await context.close();
});
