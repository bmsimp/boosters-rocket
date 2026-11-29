import { describe, it, expect, vi, beforeEach } from "vitest";

// The push service's answer: an error with the status it sent, or none at all.
const service = vi.hoisted(() => ({ fail: null as null | { statusCode?: number } }));
vi.mock("web-push", () => {
  const sendNotification = async () => {
    if (service.fail) throw Object.assign(new Error("push service"), service.fail);
    return { statusCode: 201, body: "", headers: {} };
  };
  return { default: { sendNotification, generateVAPIDKeys: () => ({ publicKey: "", privateKey: "" }) }, sendNotification };
});

import { deliverPush } from "@/lib/push/sender";

const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/x", p256dh: "k", auth: "a" };
const vapid = { subject: "https://club.example", publicKey: "pub", privateKey: "priv" };

/** A subscription that answers 404 or 410 is gone (its row is then removed: tests/integration/push-health.test.ts); any other failure may pass. */
describe("deliverPush", () => {
  beforeEach(() => { service.fail = null; });

  it("is ok when the push service takes it", async () => {
    expect(await deliverPush(sub, "{}", vapid)).toEqual({ ok: true });
  });

  it.each([404, 410])("says the device is gone when the service answers %i", async (statusCode) => {
    service.fail = { statusCode };
    expect(await deliverPush(sub, "{}", vapid)).toMatchObject({ ok: false, gone: true });
  });

  it.each([400, 403, 413, 429, 500, 503])("may try again after %i, and says nothing of the keys", async (statusCode) => {
    service.fail = { statusCode };
    const out = await deliverPush(sub, "{}", vapid);
    expect(out).toEqual({ ok: false, gone: false, reason: `The push service answered ${statusCode}.` });
    expect(JSON.stringify(out)).not.toContain("priv");
  });

  it("may try again when the service can't be reached", async () => {
    service.fail = {};
    expect(await deliverPush(sub, "{}", vapid)).toEqual({ ok: false, gone: false, reason: "The push service couldn't be reached." });
  });
});
