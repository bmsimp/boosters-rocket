import { describe, it, expect, vi, beforeEach } from "vitest";
import { asParent, cookiesSet, forgetCookies, renderPage, revalidatedPaths } from "../helpers/signed-in";

// Home shows what the family owes; nothing here is connected to QuickBooks, and nothing may ever reach Intuit.
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: "http://127.0.0.1:9/authorize", token: "http://127.0.0.1:9/token", revoke: "http://127.0.0.1:9/revoke",
    api: { sandbox: "http://127.0.0.1:9", production: "http://127.0.0.1:9" } }) };
});
// Both offers draw nothing until they have read the browser, so what Home gives each (every prop is sent to the
// browser) is read here instead. The browser's half is tests/e2e/notification-offer.spec.ts.
const drawn = vi.hoisted(() => ({ notifications: [] as Record<string, unknown>[], passkey: 0 }));
vi.mock("@/app/(parent)/notification-offer", () => ({
  NotificationOffer: (p: Record<string, unknown>) => { drawn.notifications.push(p); return createElement("div", { id: "the-offer" }); },
}));
vi.mock("@/app/(parent)/passkey-offer", () => ({ PasskeyOffer: () => { drawn.passkey++; return null; } }));

import { createElement } from "react";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, parent, parentAuthSession, parentAuthUser, pushSubscription, setting } from "@/lib/db/schema";
import { env } from "@/env";
import type { ParentIdentity } from "@/lib/auth/resolve";
import { loadMyFamily } from "@/lib/parents/my-family";
import { PUSH_KEYS_KEY, preparePushKeys, pushPublicKey } from "@/lib/push/keys";
import { OFFER_COOKIE } from "@/lib/push/offer";
import { PARTS_SETTING } from "@/lib/settings/parts";
import ParentHome from "@/app/(parent)/page";
import { putNotificationOfferAwayAction } from "@/app/(parent)/notification-offer-actions";
import { turnOffNotificationsAction, turnOnNotificationsAction } from "@/app/(parent)/display/notification-actions";
import { resetDb } from "../helpers/db";
import { PROVEN_PASSWORD, seedTwoFamilies } from "../helpers/parent";
import { seedDevice, seedPassword } from "../helpers/signin-links";

vi.mock("@/lib/parents/my-family", async (original) => {
  const m = await original<typeof import("@/lib/parents/my-family")>();
  return { ...m, loadMyFamily: vi.fn(m.loadMyFamily) };
});

/**
 * Home's offer of notifications (issue #244; docs/agents/push.md, "The offer on Home"): when the server makes it, what
 * the component is given, and "Not now", kept on the device in a cookie that names nobody.
 */
vi.setConfig({ testTimeout: 30_000 });
const NOTHING = { publicKey: null, volunteering: false, everythingEmailed: true };
const SUB = { endpoint: "https://fcm.googleapis.com/fcm/send/home", keys: { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 9).toString("base64url") } };
const KINDS = { messages: true, dueDates: true, shifts: true };

async function home(identity: ParentIdentity) {
  drawn.notifications.length = 0; drawn.passkey = 0;
  asParent(identity);
  const html = await renderPage(ParentHome);
  return { html, given: drawn.notifications[0] };
}
const setVolunteering = (volunteering: boolean) => db.insert(setting).values({ key: PARTS_SETTING, value: { forms: true, volunteering } })
  .onConflictDoUpdate({ target: setting.key, set: { value: { forms: true, volunteering } } });

// The keys as the worker leaves them at its first wake.
beforeEach(async () => { await resetDb(); await preparePushKeys(); });

describe("when Home offers notifications", () => {
  it("offers them below To do and above the rest, given only the public key, whether volunteering is in use and whether their email gets everything", async () => {
    const { a } = await seedTwoFamilies();
    await setVolunteering(true);
    const { html, given } = await home(a.identity);
    expect(drawn.notifications).toHaveLength(1);
    expect(given).toEqual({ publicKey: await pushPublicKey(), volunteering: true, everythingEmailed: true });
    const at = (s: string) => { const i = html.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i; };
    expect(at('id="todo-h"')).toBeLessThan(at('id="the-offer"'));
    expect(at('id="the-offer"')).toBeLessThan(at('id="coming-h"'));
    await setVolunteering(false);
    expect((await home(a.identity)).given).toMatchObject({ volunteering: false });
    // One who turned club messages' emails off isn't told their email still gets everything (issue #281).
    await db.update(parent).set({ messageEmails: false }).where(eq(parent.id, a.identity.parentId));
    expect((await home(a.identity)).given).toMatchObject({ everythingEmailed: false });
  });

  it("offers nothing while they are on for this session, and offers again once off; another parent is still offered", async () => {
    const { a, b } = await seedTwoFamilies();
    asParent(a.identity);
    expect(await turnOnNotificationsAction(SUB, KINDS)).toMatchObject({ ok: true });
    expect(revalidatedPaths()).toContain("/");
    expect((await home(a.identity)).given).toEqual(NOTHING);
    expect((await home(b.identity)).given!.publicKey).toEqual(expect.any(String));
    asParent(a.identity);
    await turnOffNotificationsAction();
    expect((await home(a.identity)).given!.publicKey).toEqual(expect.any(String));
  });

  it("offers the passkey first: on that load there is no notifications offer, and it comes at a later one", async () => {
    const { a } = await seedTwoFamilies();
    const [user] = await db.select({ id: parentAuthUser.id }).from(parentAuthUser).where(eq(parentAuthUser.parentId, a.identity.parentId));
    await seedPassword(user!.id, PROVEN_PASSWORD, new Date(Date.now() - 3_600_000));
    const justNow = new Date(Date.now() - 60_000);
    await db.update(parentAuthSession).set({ createdAt: justNow, strongAt: justNow, deviceId: (await seedDevice(a.identity.parentId)).id })
      .where(eq(parentAuthSession.id, a.identity.sessionId));
    expect((await home(a.identity)).given).toEqual(NOTHING);
    expect(drawn.passkey).toBe(1);
    await db.update(parentAuthSession).set({ createdAt: new Date(Date.now() - 11 * 60_000) }).where(eq(parentAuthSession.id, a.identity.sessionId));
    expect((await home(a.identity)).given!.publicKey).toEqual(expect.any(String));
    expect(drawn.passkey).toBe(0);
  });

  it("isn't there when the portal may not show the family", async () => {
    const { a } = await seedTwoFamilies();
    vi.mocked(loadMyFamily).mockResolvedValueOnce(null);
    const { html } = await home(a.identity);
    expect(drawn.notifications).toEqual([]);
    expect(html).not.toContain('id="todo-h"');
  });

  it("offers nothing when the push key can't be read, and Home still works", async () => {
    const { a } = await seedTwoFamilies();
    const [row] = await db.select().from(setting).where(eq(setting.key, PUSH_KEYS_KEY));
    await db.update(setting).set({ value: { ...(row!.value as object), privateKeyId: "gone" } }).where(eq(setting.key, PUSH_KEYS_KEY));
    const { html, given } = await home(a.identity);
    expect(given).toEqual(NOTHING);
    expect(html).toContain('id="todo-h"');
  });

  it("offers nothing before the worker has made the push key, and looking at Home makes none", async () => {
    const { a } = await seedTwoFamilies();
    await db.delete(setting).where(eq(setting.key, PUSH_KEYS_KEY));
    const audited = (await db.select().from(auditLog)).length;
    expect((await home(a.identity)).given).toEqual(NOTHING);
    expect(await db.select().from(setting).where(eq(setting.key, PUSH_KEYS_KEY))).toEqual([]);
    expect((await db.select().from(auditLog)).length).toBe(audited);
  });
});

describe("Not now", () => {
  it("puts the offer away on that browser, whoever signs in there, and on no other", async () => {
    const { a, b } = await seedTwoFamilies();
    asParent(a.identity);
    expect(await putNotificationOfferAwayAction()).toEqual({ ok: true });
    expect((await home(a.identity)).given).toEqual(NOTHING);
    expect((await home(b.identity)).given).toEqual(NOTHING);
    forgetCookies();
    expect((await home(a.identity)).given!.publicKey).toEqual(expect.any(String));
  });

  it("keeps one long-lived HttpOnly cookie that says nothing of the person or family, and writes nothing else", async () => {
    const { a } = await seedTwoFamilies();
    const audited = (await db.select().from(auditLog)).length;
    asParent(a.identity);
    // An argument sent along is taken by nothing.
    await (putNotificationOfferAwayAction as unknown as (x: unknown) => Promise<unknown>)(a.identity.parentId);
    expect([...cookiesSet()]).toEqual([[OFFER_COOKIE, { value: "not-now",
      options: { httpOnly: true, secure: false, sameSite: "lax", path: "/", maxAge: 34_560_000 } }]]);
    expect((await db.select().from(auditLog)).length).toBe(audited);
    expect(await db.select().from(pushSubscription)).toEqual([]);
  });

  it("is sent over https alone where the portal is on https", async () => {
    const { a } = await seedTwoFamilies();
    asParent(a.identity);
    const at = env.APP_URL;
    try {
      env.APP_URL = "https://portal.example.org";
      await putNotificationOfferAwayAction();
    } finally { env.APP_URL = at; }
    expect(cookiesSet().get(OFFER_COOKIE)!.options).toMatchObject({ secure: true });
  });

  it("is refused for someone who isn't signed in", async () => {
    await expect(putNotificationOfferAwayAction()).rejects.toThrow();
    expect(cookiesSet().size).toBe(0);
  });
});
