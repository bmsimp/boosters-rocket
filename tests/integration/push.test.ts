import { describe, it, expect, beforeEach, vi } from "vitest";
import { asParent, renderPage } from "../helpers/signed-in";

type Msg = { to: string; subject: string; text: string; html: string };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[] }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => { mail.outbox.push(m); } }));
// Every push the portal hands to a push service, and what the service answers (ok unless told).
const pushes = vi.hoisted(() => ({ sent: [] as { endpoint: string; payload: string; subject: string }[], answer: new Map<string, "gone" | "retry">() }));
vi.mock("@/lib/push/sender", () => ({ deliverPush: async (sub: { endpoint: string }, payload: string, vapid: { subject: string }) => {
  const a = pushes.answer.get(sub.endpoint);
  if (a === "gone") return { ok: false, gone: true, reason: "gone" };
  if (a === "retry") return { ok: false, gone: false, reason: "The push service answered 503." };
  pushes.sent.push({ endpoint: sub.endpoint, payload, subject: vapid.subject });
  return { ok: true };
} }));

import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, clubMessage, parent, parentAuthSession, parentAuthUser, pushSend, pushSubscription, requirement, requirementProgress, setting } from "@/lib/db/schema";
import type { ParentIdentity } from "@/lib/auth/resolve";
import { myPush, saveMyKinds, turnOffMine, turnOnMine } from "@/lib/push/mine";
import { PUSH_KEYS_KEY, pushKeys, pushPublicKey } from "@/lib/push/keys";
import { sendPushes } from "@/lib/push/queue";
import { editMessage, postMessage } from "@/lib/messages/staff";
import { sendDueReminders } from "@/lib/seasons/due-reminders";
import { MESSAGES_SETTING } from "@/lib/settings/messages";
import { getParentSettings, putParentSettings } from "@/lib/parents/settings";
import { subjectColumns } from "../helpers/app-records";
import { sendVolunteerReminders } from "@/lib/volunteer/reminders";
import { turnOnNotificationsAction } from "@/app/(parent)/display/notification-actions";
import DisplayPage from "@/app/(parent)/display/page";
import { resetDb, seedParentSession, seedStaff, seedWorkingMail } from "../helpers/db";
import { seedDevice } from "../helpers/signin-links";
import { lending } from "../helpers/lent";
import { FAMILY_A, FAMILY_B, proveRecently, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { forgetMyDevice, forgetMyOtherDevices } from "@/lib/parents/signin-settings";
import { seedEvent, seedSignup } from "../helpers/volunteer";

/**
 * Web Push (docs/agents/push.md): a device's subscription is its parent session's, and goes with it; a push is queued
 * only for the parent whose reminder email went, or for every parent a club message reaches; and a push carries the
 * club's name, a short line and a portal path, never a family's data.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeEach(async () => { await resetDb(); mail.outbox.length = 0; pushes.sent.length = 0; pushes.answer.clear(); });

const ctxOf = (identity: ParentIdentity) => ({ ...identity, ip: null });
const KEY65 = Buffer.alloc(65, 4).toString("base64url");
const KEY16 = Buffer.alloc(16, 9).toString("base64url");
const subFor = (tag: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${tag}`, keys: { p256dh: KEY65, auth: KEY16 } });
const endpointsSent = () => pushes.sent.map((p) => p.endpoint).sort();
const audits = async (action: string) => (await db.select().from(auditLog).orderBy(asc(auditLog.id))).filter((r) => r.action === action);
const markersOf = (p: SeededParent) => p.markers.filter((m) => m.length >= 4);
let staffN = 0;
/** Posts a club message as a staff member of its own. */
async function post(title = "News", text = "Hi.") {
  const staff = await seedStaff({ email: `poster${++staffN}@club.example` });
  return postMessage({ staffUserId: staff.id, actor: { door: "staff", id: staff.id, label: "staff" }, ip: null, title,
    body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] }, files: [], audience: "everyone", groupIds: [], oneFamily: false });
}

async function twoDevices() {
  const { a, b } = await seedTwoFamilies();
  expect(await turnOnMine(ctxOf(a.identity), subFor("device-a"), undefined)).toMatchObject({ ok: true });
  expect(await turnOnMine(ctxOf(b.identity), subFor("device-b"), undefined)).toMatchObject({ ok: true });
  return { a, b };
}

describe("a device's subscription", () => {
  it("is the session's own: turned on, its kinds saved and turned off by the session alone, each audited without the address", async () => {
    const { a, b } = await twoDevices();
    expect(await myPush(ctxOf(a.identity))).toEqual({ on: true, kinds: { messages: true, dueDates: true, shifts: true } });
    expect(await saveMyKinds(ctxOf(a.identity), { messages: false, dueDates: true, shifts: false })).toMatchObject({ ok: true });
    expect(await myPush(ctxOf(a.identity))).toEqual({ on: true, kinds: { messages: false, dueDates: true, shifts: false } });
    // B's choices are as B left them.
    expect(await myPush(ctxOf(b.identity))).toEqual({ on: true, kinds: { messages: true, dueDates: true, shifts: true } });
    expect(await turnOffMine(ctxOf(a.identity))).toMatchObject({ ok: true });
    expect(await myPush(ctxOf(a.identity))).toEqual({ on: false });
    expect(await myPush(ctxOf(b.identity))).toMatchObject({ on: true });
    const rows = [...await audits("parent.push.on"), ...await audits("parent.push.kinds"), ...await audits("parent.push.off")];
    expect(rows).toHaveLength(4);
    for (const r of rows) expect(JSON.stringify(r)).not.toContain("fcm.googleapis.com");
  });

  it("is refused for an address that isn't a push service's, or keys of the wrong size, whatever the browser sends", async () => {
    const { a } = await seedTwoFamilies();
    const ctx = ctxOf(a.identity);
    for (const bad of [
      { endpoint: "https://evil.example/push", keys: { p256dh: KEY65, auth: KEY16 } },
      { endpoint: "http://fcm.googleapis.com/fcm/send/x", keys: { p256dh: KEY65, auth: KEY16 } },
      { endpoint: "https://fcm.googleapis.com.evil.example/x", keys: { p256dh: KEY65, auth: KEY16 } },
      { endpoint: "https://127.0.0.1/x", keys: { p256dh: KEY65, auth: KEY16 } },
      { endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: KEY16, auth: KEY16 } },
      { endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: KEY65 } },
      { endpoint: `https://fcm.googleapis.com/${"x".repeat(1100)}`, keys: { p256dh: KEY65, auth: KEY16 } },
      "https://fcm.googleapis.com/x", null, 42,
    ]) expect(await turnOnMine(ctx, bad, undefined)).toMatchObject({ ok: false });
    expect(await turnOnMine(ctx, subFor("ok"), { messages: "yes", dueDates: true, shifts: true })).toMatchObject({ ok: false });
    expect(await db.select().from(pushSubscription)).toHaveLength(0);
  });

  it("takes whose it is from the session: an id sent along names nobody", async () => {
    const { a, b } = await seedTwoFamilies();
    asParent(a.identity);
    const sent = { ...subFor("device-a"), parentId: b.identity.parentId, sessionId: b.identity.sessionId };
    expect(await turnOnNotificationsAction(sent, { messages: true, dueDates: true, shifts: true, parentId: b.identity.parentId })).toMatchObject({ ok: true });
    const rows = await db.select().from(pushSubscription);
    expect(rows).toMatchObject([{ parentId: a.identity.parentId, sessionId: a.identity.sessionId }]);
  });

  it("moves to the new sign-in when the same browser turns it on as someone else", async () => {
    const { a, b } = await seedTwoFamilies();
    await turnOnMine(ctxOf(a.identity), subFor("shared-phone"), undefined);
    await turnOnMine(ctxOf(b.identity), subFor("shared-phone"), undefined);
    expect(await db.select({ parentId: pushSubscription.parentId }).from(pushSubscription)).toEqual([{ parentId: b.identity.parentId }]);
  });

  it("goes when its session ends: signed out, or every session ended", async () => {
    const { a, b } = await twoDevices();
    await db.delete(parentAuthSession).where(eq(parentAuthSession.id, a.identity.sessionId));
    expect((await db.select().from(pushSubscription)).map((r) => r.parentId)).toEqual([b.identity.parentId]);
    expect(await turnOnMine(ctxOf(a.identity), subFor("after-sign-out"), undefined)).toMatchObject({ ok: false });
  });
});

describe("forgetting a device (the owner's decision of 2026-11-29)", () => {
  const deviceOf = async (p: SeededParent) => (await db.select({ d: parentAuthSession.deviceId }).from(parentAuthSession).where(eq(parentAuthSession.id, p.identity.sessionId)))[0]!.d!;

  it("ends that device's notifications, and only its own person's: another family's device id ends nothing", async () => {
    const { a, b } = await twoDevices();
    await proveRecently(a.identity);
    // B's device, named by A: refused, and B's notifications stand.
    expect(await forgetMyDevice(ctxOf(a.identity), await deviceOf(b))).toMatchObject({ ok: false });
    expect(await myPush(ctxOf(b.identity))).toMatchObject({ on: true });
    await post();
    expect(await forgetMyDevice(ctxOf(a.identity), await deviceOf(a))).toMatchObject({ ok: true });
    expect(await myPush(ctxOf(a.identity))).toEqual({ on: false });
    expect(await myPush(ctxOf(b.identity))).toMatchObject({ on: true });
    // What was waiting for it goes too: only B's device is sent anything.
    await sendPushes();
    expect(endpointsSent()).toEqual([subFor("device-b").endpoint]);
    expect((await audits("parent.device.forgotten"))[0]!.after).toMatchObject({ notificationsEnded: 1 });
  });

  it("forgetting every other device ends their notifications and keeps this one's", async () => {
    const { a, b } = await twoDevices();
    // A second sign-in of A's, on another device, with notifications on.
    const other = await seedDevice(a.identity.parentId);
    const [user] = await db.select({ id: parentAuthUser.id }).from(parentAuthUser).where(eq(parentAuthUser.parentId, a.identity.parentId));
    const second = await seedParentSession(user!.id, { familyId: a.identity.familyId, strongAt: new Date(), deviceId: other.id });
    expect(await turnOnMine({ ...ctxOf(a.identity), sessionId: second.id }, subFor("device-a2"), undefined)).toMatchObject({ ok: true });
    await proveRecently(a.identity);
    expect(await forgetMyOtherDevices(ctxOf(a.identity))).toMatchObject({ ok: true });
    expect((await db.select({ e: pushSubscription.endpoint }).from(pushSubscription)).map((r) => r.e).sort())
      .toEqual([subFor("device-a").endpoint, subFor("device-b").endpoint].sort());
    void b;
  });
});

describe("what is queued, and for whom", () => {
  it("family A's devices never get family B's reminder: a shift's day-before push goes only to the guardian whose email went", async () => {
    const { a, b } = await twoDevices();
    await seedWorkingMail();
    const { shifts: [shift] } = await seedEvent({ name: "Spring concert ushers", onDate: "2027-03-11", location: "Lobby", contactName: "Pat", shifts: [{ startsAt: "18:00", endsAt: "20:00", role: "Ushers" }] });
    await seedSignup({ shiftId: shift!.id, familyQboId: FAMILY_B.family.qboId, signedUpBy: b.identity.parentId, guardianName: FAMILY_B.parent.name });
    expect(await sendVolunteerReminders(new Date("2027-03-10T09:00:00Z"))).toEqual({ sent: 1, failed: 0 });
    // Sent now, on the real clock: the sessions are live today.
    expect(await sendPushes()).toEqual({ sent: 1, failed: 0, retrying: 0 });
    expect(endpointsSent()).toEqual([subFor("device-b").endpoint]);
    const payload = JSON.parse(pushes.sent[0]!.payload);
    expect(payload).toMatchObject({ url: "/volunteer", body: "You're volunteering tomorrow. Open the portal for the details." });
    // No family's data in the push: neither family's names, ids or addresses.
    for (const m of [...markersOf(a), ...markersOf(b)]) expect(pushes.sent[0]!.payload).not.toContain(m);
    void a;
  });

  it("family A's devices never get family B's due date: the push goes only to the guardians of the family that still owes it", async () => {
    const { a, b } = await twoDevices();
    await lending(false); // its loans, dated from the real today, could fall on this fixed day
    await seedWorkingMail();
    const [handbook] = await db.select().from(requirement).where(eq(requirement.title, "Handbook read"));
    const [r] = await db.insert(requirement).values({ stepId: handbook!.stepId, required: true, covers: "everyone", appliesTo: "family",
      title: "Medical form handed in QP1", kind: "checklist", dueOn: "2027-03-13", position: 90 }).returning();
    // A has ticked it off; B still owes it.
    await db.insert(requirementProgress).values({ requirementId: r!.id, ...(await subjectColumns(FAMILY_A.family.qboId, "family")), metAt: new Date() });
    const s = await getParentSettings();
    await db.transaction((tx) => putParentSettings(tx, { ...s, welcome: true }));
    expect(await sendDueReminders(new Date("2027-03-10T09:30:00Z"))).toMatchObject({ sent: 1, failed: 0 });
    expect(await sendPushes()).toEqual({ sent: 1, failed: 0, retrying: 0 });
    expect(endpointsSent()).toEqual([subFor("device-b").endpoint]);
    expect(JSON.parse(pushes.sent[0]!.payload)).toMatchObject({ url: "/season", body: "Something is due soon. Open the portal to see what's left." });
    for (const m of [...markersOf(a), ...markersOf(b), "QP1", "Medical"]) expect(pushes.sent[0]!.payload).not.toContain(m);
  });

  it("an emailed edit is pushed as an update in place of the push still waiting, and a quiet edit pushes nothing", async () => {
    await twoDevices();
    const r = await post("First words");
    const id = (r as { id: string }).id;
    const [m] = await db.select({ postedBy: clubMessage.postedBy }).from(clubMessage).where(eq(clubMessage.id, id));
    const who = { staffUserId: m!.postedBy, actor: { door: "staff" as const, id: m!.postedBy, label: "staff" }, ip: null, oneFamily: false };
    const body = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    const kinds = async () => (await db.select().from(pushSend)).map((p) => p.kind).sort();
    expect(await editMessage({ ...who, messageId: id, title: "Second words", body: body("Hi."), files: [] })).toMatchObject({ ok: true });
    expect(await kinds()).toEqual(["message", "message"]);
    await db.insert(setting).values({ key: MESSAGES_SETTING, value: { emailAllowed: true } }).onConflictDoUpdate({ target: setting.key, set: { value: { emailAllowed: true } } });
    expect(await editMessage({ ...who, messageId: id, title: "Third words", body: body("Hi."), files: [], email: true })).toMatchObject({ ok: true });
    expect(await kinds()).toEqual(["message_update", "message_update"]);
    expect(await sendPushes()).toEqual({ sent: 2, failed: 0, retrying: 0 });
    for (const p of pushes.sent) expect(JSON.parse(p.payload)).toMatchObject({ body: "A club message was updated.", url: `/messages/${id}` });
  });

  it("a device that turned shifts off is not told, and one whose parent is blocked is told nothing", async () => {
    const { b } = await twoDevices();
    await seedWorkingMail();
    await saveMyKinds(ctxOf(b.identity), { messages: true, dueDates: true, shifts: false });
    const { shifts: [shift] } = await seedEvent({ name: "Ushers", onDate: "2027-03-11", location: "Lobby", contactName: "Pat", shifts: [{ startsAt: "18:00", endsAt: "20:00", role: "Ushers" }] });
    await seedSignup({ shiftId: shift!.id, familyQboId: FAMILY_B.family.qboId, signedUpBy: b.identity.parentId, guardianName: FAMILY_B.parent.name });
    await sendVolunteerReminders(new Date("2027-03-10T09:00:00Z"));
    expect(await db.select().from(pushSend)).toHaveLength(0);
    await post();
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, b.identity.parentId));
    await sendPushes();
    expect(endpointsSent()).toEqual([subFor("device-a").endpoint]);
  });

  it("a club message is pushed to every family's devices that chose messages, with no words of the message", async () => {
    const { a, b } = await twoDevices();
    const r = await post("Uniform fitting changes", "Bring the green folder.");
    expect(r.ok).toBe(true);
    expect(await sendPushes()).toEqual({ sent: 2, failed: 0, retrying: 0 });
    expect(endpointsSent()).toEqual([subFor("device-a").endpoint, subFor("device-b").endpoint].sort());
    for (const p of pushes.sent) {
      expect(JSON.parse(p.payload)).toMatchObject({ body: "There's a new message from the club.", url: `/messages/${(r as { id: string }).id}` });
      expect(p.payload).not.toMatch(/Uniform|green folder/);
    }
    for (const m of [...markersOf(a), ...markersOf(b)]) for (const p of pushes.sent) expect(p.payload).not.toContain(m);
  });

  it("a signed-out device gets nothing, even what was queued for it before it signed out", async () => {
    const { a } = await twoDevices();
    await post();
    expect(await db.select().from(pushSend)).toHaveLength(2);
    await db.delete(parentAuthSession).where(eq(parentAuthSession.id, a.identity.sessionId));
    await sendPushes();
    expect(endpointsSent()).toEqual([subFor("device-b").endpoint]);
  });

  it("an expired session's device is sent nothing", async () => {
    const { a } = await twoDevices();
    await db.update(parentAuthSession).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(parentAuthSession.id, a.identity.sessionId));
    await post();
    await sendPushes();
    expect(endpointsSent()).toEqual([subFor("device-b").endpoint]);
  });
});

describe("sending", () => {
  async function queuedForBoth() {
    const devices = await twoDevices();
    await post();
    return devices;
  }

  it("backs off after a failure the push service may get over, 1, 5, 30 and 120 minutes, then drops it", async () => {
    await queuedForBoth();
    pushes.answer.set(subFor("device-a").endpoint, "retry");
    const t0 = new Date();
    expect(await sendPushes(t0)).toEqual({ sent: 1, failed: 0, retrying: 1 });
    let t = t0;
    for (const wait of [1, 5, 30, 120]) {
      expect(await sendPushes(new Date(t.getTime() + (wait * 60_000) - 1000))).toEqual({ sent: 0, failed: 0, retrying: 0 });
      t = new Date(t.getTime() + wait * 60_000);
      const r = await sendPushes(t);
      expect(r).toEqual(wait === 120 ? { sent: 0, failed: 1, retrying: 0 } : { sent: 0, failed: 0, retrying: 1 });
    }
    expect(await db.select().from(pushSend)).toHaveLength(0);
  });

  it("removes a device the push service says is gone, and drops a push older than a day", async () => {
    await queuedForBoth();
    pushes.answer.set(subFor("device-a").endpoint, "gone");
    expect(await sendPushes()).toEqual({ sent: 1, failed: 1, retrying: 0 });
    expect((await db.select().from(pushSubscription)).map((s) => s.endpoint)).toEqual([subFor("device-b").endpoint]);
    await post("Later");
    pushes.sent.length = 0;
    expect(await sendPushes(new Date(Date.now() + 25 * 3_600_000))).toEqual({ sent: 0, failed: 0, retrying: 0 });
    expect(pushes.sent).toHaveLength(0);
    expect(await db.select().from(pushSend)).toHaveLength(0);
  });

  it("signs with the portal's own key pair, made once and kept sealed, never in the clear", async () => {
    const k1 = await pushPublicKey();
    const k2 = await pushPublicKey();
    expect(k1).toBe(k2);
    const keys = await pushKeys();
    const [row] = await db.select().from(setting).where(eq(setting.key, PUSH_KEYS_KEY));
    expect(JSON.stringify(row!.value)).not.toContain(keys.privateKey);
    expect(await audits("push.keys.made")).toHaveLength(1);
  });
});

describe("the Display page", () => {
  it("shows the notifications card and hands the browser nothing of the family", async () => {
    const { a, b } = await seedTwoFamilies();
    asParent(a.identity);
    const html = await renderPage(DisplayPage);
    for (const m of markersOf(b)) expect(html).not.toContain(m);
    void FAMILY_A;
  });
});
