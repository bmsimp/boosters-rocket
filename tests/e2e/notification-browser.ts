import { expect, type BrowserContext } from "@playwright/test";
import { parentSessionCookie } from "./parent-session";

/**
 * A browser that can (or can't) have notifications, for Home's offer (docs/agents/push.md). Headless Chromium answers
 * "denied" whatever it is granted and reaches no push service, so its permission and its subscription stand in here;
 * the service worker, the page and the save are the portal's own.
 */
export const E2E_PUSH = { endpoint: "https://fcm.googleapis.com/fcm/send/e2e-home-offer",
  keys: { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 9).toString("base64url") } };

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
export const IPHONE_SAFARI = `${IPHONE} Version/18.5 Mobile/15E148 Safari/604.1`;
export const IPHONE_IN_APP = `${IPHONE} Mobile/15E148 [FBAN/FBIOS;FBAV/520.0.0.38.101]`;

/** Home offers only once the portal's push key is made: by the worker, which doesn't run here, or by the first Display page. */
async function pushKeyMade(context: BrowserContext) {
  await context.addCookies([parentSessionCookie()]);
  expect((await context.request.get("/display")).ok()).toBe(true);
}

/**
 * Not asked yet; the prompt, opened by a press, answers `answer` ("default": closed without choosing). How many times
 * it was opened on the page is `promptsOpened()`. `now` is the permission as the page loads.
 */
export async function canNotify(context: BrowserContext, answer: "granted" | "denied" | "default" = "granted", now: "default" | "granted" | "denied" = "default") {
  await pushKeyMade(context);
  await context.addInitScript(({ answer, now, sub }) => {
    let permission = now;
    const w = window as unknown as { promptsOpened: number };
    w.promptsOpened = 0;
    Object.defineProperty(Notification, "permission", { get: () => permission, configurable: true });
    Object.defineProperty(Notification, "requestPermission", { value: async () => { w.promptsOpened++; permission = answer; return answer; }, configurable: true });
    PushManager.prototype.getSubscription = async () => null;
    PushManager.prototype.subscribe = async () => ({ toJSON: () => sub }) as unknown as PushSubscription;
  }, { answer, now, sub: E2E_PUSH });
}

/** A browser with no notifications at all: any old one, and an iPhone's outside the Home Screen app. */
export async function cantNotify(context: BrowserContext) {
  await pushKeyMade(context);
  await context.addInitScript(() => {
    delete (window as unknown as Record<string, unknown>).PushManager;
    delete (window as unknown as Record<string, unknown>).Notification;
  });
}
