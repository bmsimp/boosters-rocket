// The one place the portal hands a push to a push service, through the web-push library (pinned exactly in
// package.json). Tests replace this module from outside (vi.mock), as they do the mail senders.
import "server-only";
import webpush from "web-push";
import type { SubscriptionInput } from "./rules";

export type PushOutcome = { ok: true } | { ok: false; gone: boolean; reason: string };

/**
 * Sends one push. `gone` when the push service says the subscription no longer exists (404, 410): the browser was
 * reset, the app removed, or notifications turned off in the phone's settings; its row is then removed. Any other
 * failure may pass and is tried again later. The reason is short and carries no key.
 */
export async function deliverPush(sub: SubscriptionInput, payload: string, vapid: { subject: string; publicKey: string; privateKey: string }): Promise<PushOutcome> {
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
      vapidDetails: vapid, TTL: 24 * 3600, urgency: "normal", timeout: 10_000,
    });
    return { ok: true };
  } catch (e) {
    const status = typeof (e as { statusCode?: unknown }).statusCode === "number" ? (e as { statusCode: number }).statusCode : null;
    if (status === 404 || status === 410) return { ok: false, gone: true, reason: `The push service no longer knows this device (${status}).` };
    return { ok: false, gone: false, reason: status ? `The push service answered ${status}.` : "The push service couldn't be reached." };
  }
}
