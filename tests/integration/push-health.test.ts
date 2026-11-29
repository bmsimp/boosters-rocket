import { describe, it, expect, beforeEach, vi } from "vitest";

// Every push the portal hands to a push service, and what the service answers (ok unless told).
const pushes = vi.hoisted(() => ({ answer: new Map<string, "gone" | "retry">() }));
vi.mock("@/lib/push/sender", () => ({ deliverPush: async (sub: { endpoint: string }) => {
  const a = pushes.answer.get(sub.endpoint);
  if (a === "gone") return { ok: false, gone: true, reason: "gone" };
  if (a === "retry") return { ok: false, gone: false, reason: "The push service answered 503." };
  return { ok: true };
} }));

import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, parentAuthSession, pushSend, pushSubscription, setting } from "@/lib/db/schema";
import type { ParentIdentity } from "@/lib/auth/resolve";
import { turnOnMine } from "@/lib/push/mine";
import { PUSH_KEYS_KEY, preparePushKeys, pushKeysState, pushPublicKey } from "@/lib/push/keys";
import { sendPushes } from "@/lib/push/queue";
import { postMessage } from "@/lib/messages/staff";
import { runDueJobs } from "@/lib/jobs/runner";
import { healthReport } from "@/lib/health/report";
import { PUSH_LOOKBACK_MS, pushLine, readPushHealth } from "@/lib/health/push-line";
import { resetDb, seedStaff } from "../helpers/db";
import { asParent, renderPage } from "../helpers/signed-in";
import DisplayPage from "@/app/(parent)/display/page";
import { seedTwoFamilies } from "../helpers/parent";

/**
 * The Web Push follow-ups to PR #142 (docs/agents/push.md): the keys are made at setup's finish and the worker's wakes,
 * not at the first push; a device a push service says is gone is removed and counted; and the Health page's
 * Notifications line says what is kept, waiting, sent and failing, in counts only.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeEach(async () => { await resetDb(); pushes.answer.clear(); });

const ctxOf = (identity: ParentIdentity) => ({ ...identity, ip: null });
const KEY65 = Buffer.alloc(65, 4).toString("base64url");
const KEY16 = Buffer.alloc(16, 9).toString("base64url");
const subFor = (tag: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${tag}`, keys: { p256dh: KEY65, auth: KEY16 } });
const made = async () => (await db.select().from(auditLog)).filter((r) => r.action === "push.keys.made");

async function twoDevicesAndAPost() {
  const { a, b } = await seedTwoFamilies();
  expect(await turnOnMine(ctxOf(a.identity), subFor("device-a"), undefined)).toMatchObject({ ok: true });
  expect(await turnOnMine(ctxOf(b.identity), subFor("device-b"), undefined)).toMatchObject({ ok: true });
  const staff = await seedStaff({ email: "poster@club.example" });
  await postMessage({ staffUserId: staff.id, actor: { door: "staff", id: staff.id, label: "staff" }, ip: null, title: "News",
    body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi." }] }] }, files: [] });
  return { a, b };
}

describe("the push keys", () => {
  it("are made at the worker's first wake, once: later wakes and the first page that needs them make nothing", async () => {
    expect(await pushKeysState()).toBe("missing");
    await runDueJobs();
    expect(await pushKeysState()).toBe("ready");
    const [row] = await db.select().from(setting).where(eq(setting.key, PUSH_KEYS_KEY));
    await runDueJobs();
    expect(await preparePushKeys()).toBe("kept");
    await pushPublicKey();
    expect(await made()).toHaveLength(1);
    const [again] = await db.select().from(setting).where(eq(setting.key, PUSH_KEYS_KEY));
    expect(again!.value).toEqual(row!.value);
  });

  it("are made once when setup's finish and a wake make them at the same moment", async () => {
    expect((await Promise.all([preparePushKeys(), preparePushKeys(), preparePushKeys()])).sort()).toEqual(["kept", "kept", "made"]);
    expect(await made()).toHaveLength(1);
    expect(await db.select().from(setting).where(eq(setting.key, PUSH_KEYS_KEY))).toHaveLength(1);
  });

  it("are said to no longer open when the settings key they were sealed with is gone", async () => {
    await db.insert(setting).values({ key: PUSH_KEYS_KEY, value: { publicKey: "p".repeat(87), privateCiphertext: "c2VhbGVk", privateKeyId: "deadbeef" } });
    expect(await pushKeysState()).toBe("unreadable");
    // A wake neither makes new ones over them nor throws.
    expect(await preparePushKeys()).toBe("failed");
    expect(await made()).toHaveLength(0);
    // Nor does the Display page offer to subscribe a browser to keys the worker can't sign with: the public key it
    // gives the card refuses, so the card is left out (the page's `publicKey &&`), and the page still renders.
    await expect(pushPublicKey()).rejects.toThrow();
    const { a } = await seedTwoFamilies();
    asParent(a.identity);
    expect(await renderPage(DisplayPage)).toContain("Signing out");
    // With keys that open, it gives the public half.
    await db.delete(setting).where(eq(setting.key, PUSH_KEYS_KEY));
    await preparePushKeys();
    expect(await pushPublicKey()).toMatch(/^[A-Za-z0-9_-]{80,}$/);
  });
});

describe("a device the push service says is gone", () => {
  it("is removed with what waits for it, and counted in the wake's audit row apart from the other failures", async () => {
    await twoDevicesAndAPost();
    pushes.answer.set(subFor("device-a").endpoint, "gone");
    expect(await sendPushes()).toEqual({ sent: 1, failed: 1, retrying: 0 });
    expect((await db.select().from(pushSubscription)).map((s) => s.endpoint)).toEqual([subFor("device-b").endpoint]);
    expect(await db.select().from(pushSend)).toHaveLength(0);
    const [row] = (await db.select().from(auditLog)).filter((r) => r.action === "push.sent");
    expect(row!.after).toEqual({ sent: 1, failed: 1, retrying: 0, dropped: 0, gone: 1 });
  });
});

describe("the Health page's Notifications line", () => {
  const pushOf = async (now = new Date()) => (await healthReport(now)).find((l) => l.key === "push")!;

  it("comes after the payment and checklist reminders, and says Not ready until the keys are made", async () => {
    const lines = await healthReport();
    const keys = lines.map((l) => l.key);
    expect(keys.indexOf("push")).toBe(keys.indexOf("due_reminders") + 1);
    expect(await pushOf()).toMatchObject({ title: "Notifications", state: "off", word: "Not ready", times: [{ label: "Last sent", at: null }], notes: [] });
  });

  it("counts the devices, what waits, and the last day's sends, failed tries and gone devices, never a device", async () => {
    await preparePushKeys();
    const { a, b } = await twoDevicesAndAPost();
    expect(await pushOf()).toMatchObject({ state: "ok", word: "Ready",
      notes: ["2 devices have notifications on. 2 notifications are waiting to go.", "In the last day: 0 sent, 0 tries failed, 0 devices that no longer exist removed."] });
    pushes.answer.set(subFor("device-a").endpoint, "gone");
    await sendPushes();
    const line = await pushOf();
    expect(line).toMatchObject({ state: "ok", word: "Ready",
      notes: ["1 device has notifications on. 0 notifications are waiting to go.", "In the last day: 1 sent, 0 tries failed, 1 device that no longer exists removed."] });
    expect(Date.parse(line.times[0]!.at!)).toBeGreaterThan(Date.now() - 60_000);
    const words = JSON.stringify(line);
    for (const p of [a, b]) for (const m of p.markers.filter((x) => x.length >= 4)) expect(words).not.toContain(m);
    expect(words).not.toContain("fcm.googleapis.com");
    // A day later, the day's counts are empty again; the last send is still said.
    expect((await readPushHealth(new Date(Date.now() + PUSH_LOOKBACK_MS + 60_000))).day).toEqual({ sent: 0, failed: 0, retrying: 0, gone: 0 });
  });

  it("asks for attention when at least 5 tries failed in the last day and more failed than went, not for one flaky try", async () => {
    await preparePushKeys();
    await twoDevicesAndAPost();
    pushes.answer.set(subFor("device-a").endpoint, "retry");
    pushes.answer.set(subFor("device-b").endpoint, "retry");
    const t0 = new Date();
    await sendPushes(t0);
    // 2 failed tries, none sent: a quiet day's flake is no cause for alarm.
    expect(await pushOf()).toMatchObject({ state: "ok", notes: [expect.any(String), "In the last day: 0 sent, 2 tries failed, 0 devices that no longer exist removed."] });
    await sendPushes(new Date(t0.getTime() + 60_000));
    await sendPushes(new Date(t0.getTime() + 6 * 60_000));
    expect(await pushOf()).toMatchObject({ state: "attention", word: "Needs attention",
      notes: ["2 devices have notifications on. 2 notifications are waiting to go.", "In the last day: 0 sent, 6 tries failed, 0 devices that no longer exist removed."] });
    expect((await pushOf()).says).toMatch(/^More notifications failed in the last day than went through\./);
  });

  it("leaves out a wake's row from before gone devices were counted apart, and expired sessions' devices", async () => {
    await preparePushKeys();
    const { a } = await twoDevicesAndAPost();
    // An older row: its failures may be removed devices, so it says nothing either way.
    await db.insert(auditLog).values({ door: "system", actorLabel: "web push", action: "push.sent", targetType: "push_send", after: { sent: 0, failed: 9, retrying: 0, dropped: 0 } });
    await db.update(parentAuthSession).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(parentAuthSession.id, a.identity.sessionId));
    expect(await pushOf()).toMatchObject({ state: "ok",
      notes: ["1 device has notifications on. 1 notification is waiting to go.", "In the last day: 0 sent, 0 tries failed, 0 devices that no longer exist removed."] });
  });

  it("asks for attention when the keys no longer open", async () => {
    await db.insert(setting).values({ key: PUSH_KEYS_KEY, value: { publicKey: "p".repeat(87), privateCiphertext: "c2VhbGVk", privateKeyId: "deadbeef" } });
    expect(await pushOf()).toMatchObject({ state: "attention", word: "Needs attention" });
    expect((await pushOf()).says).toMatch(/sealed with a settings key it no longer has/);
  });

  it("gone devices alone are no failure", () => {
    const day = { sent: 0, failed: 3, retrying: 0, gone: 3 };
    expect(pushLine({ keys: "ready", devices: 0, waiting: 0, day, lastSentAt: null })).toMatchObject({ state: "ok",
      notes: ["0 devices have notifications on. 0 notifications are waiting to go.", "In the last day: 0 sent, 0 tries failed, 3 devices that no longer exist removed."] });
  });
});
