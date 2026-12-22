import { describe, it, expect } from "vitest";
import { checkKinds, checkSubscription, pushHostAllowed, pushWords, PUSH_PATH, type PushKind } from "@/lib/push/rules";
import { keyBytes, notificationView, offerForm, type NotificationFacts } from "@/app/(parent)/display/notification-view";

const KEY65 = Buffer.alloc(65, 1).toString("base64url");
const KEY16 = Buffer.alloc(16, 2).toString("base64url");

describe("the push services the portal posts to", () => {
  it.each(["https://fcm.googleapis.com/fcm/send/abc", "https://updates.push.services.mozilla.com/wpush/v2/abc", "https://web.push.apple.com/QW",
    "https://db5p.notify.windows.com/w/?token=x", "https://api.push.apple.com/x"])("%s is one", (u) => expect(pushHostAllowed(u)).toBe(true));
  it.each(["http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x", "https://evilfcm.googleapis.com/x", "https://localhost/x",
    "https://127.0.0.1/x", "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://push.apple.com/x", "https://notify.windows.com/x",
    "javascript:alert(1)", "not a url"])("%s is not", (u) => expect(pushHostAllowed(u)).toBe(false));
});

describe("a browser's subscription", () => {
  it("is kept as its address and its two keys", () => {
    expect(checkSubscription({ endpoint: "https://fcm.googleapis.com/x", expirationTime: null, keys: { p256dh: KEY65, auth: KEY16 } }))
      .toEqual({ endpoint: "https://fcm.googleapis.com/x", p256dh: KEY65, auth: KEY16 });
  });
  it("is refused with keys of the wrong size or kind", () => {
    for (const keys of [{ p256dh: KEY16, auth: KEY16 }, { p256dh: KEY65, auth: KEY65 }, { p256dh: KEY65 }, { p256dh: "not base64!", auth: KEY16 }, null])
      expect(checkSubscription({ endpoint: "https://fcm.googleapis.com/x", keys })).toBeNull();
  });
  it("kinds are three booleans, nothing else", () => {
    expect(checkKinds({ messages: true, dueDates: false, shifts: true, extra: 1 })).toEqual({ messages: true, dueDates: false, shifts: true });
    expect(checkKinds({ messages: "true", dueDates: false, shifts: true })).toBeNull();
    expect(checkKinds(null)).toBeNull();
  });
});

describe("a push's words", () => {
  it("are the club's name and a fixed line for each kind, nothing else", () => {
    for (const k of ["message", "message_update", "due", "shift", "waitlist_place", "waitlist_opened"] as PushKind[]) {
      const w = pushWords(k, "  FZN Band Boosters ");
      expect(w.title).toBe("FZN Band Boosters");
      expect(w.body).not.toMatch(/\$|\d/);
    }
    expect(pushWords("message", "").title).toBe("Your club");
  });
  it("open only a path on the portal", () => {
    for (const ok of ["/", "/messages/0f3c1c5e-7f0a-4d43-a3f1-0d6f7b2a1c11", "/season", "/volunteer"]) expect(PUSH_PATH.test(ok)).toBe(true);
    for (const bad of ["//evil.example", "//intranet", "///x", "https://evil.example", "/a?b=c", "/a#b", "/../x.", "javascript:x"]) expect(PUSH_PATH.test(bad)).toBe(false);
  });
});

describe("the notifications card's state", () => {
  const base = { supported: true, iosNotInstalled: false, permission: "default" as const, on: false };
  it("follows what the browser can do and what the server keeps", () => {
    expect(notificationView(null)).toBe("unknown");
    expect(notificationView({ ...base, supported: false, iosNotInstalled: true })).toBe("ios-install");
    expect(notificationView({ ...base, supported: false })).toBe("unsupported");
    expect(notificationView({ ...base, permission: "denied", on: true })).toBe("blocked");
    expect(notificationView(base)).toBe("off");
    expect(notificationView({ ...base, on: true })).toBe("off"); // kept on the server, but this browser hasn't said yes
    expect(notificationView({ ...base, on: true, permission: "granted" })).toBe("on");
  });
  it("Home offers the button where one press can turn them on, the steps on an iPhone that needs them, and nothing else", () => {
    const form = (f: Partial<NotificationFacts>) => offerForm(notificationView({ ...base, ...f }));
    expect(form({})).toBe("turn-on");
    expect(form({ permission: "granted" })).toBe("turn-on"); // allowed before, on another sign-in: still one press
    expect(form({ supported: false, iosNotInstalled: true })).toBe("steps");
    expect(form({ on: true, permission: "granted" })).toBeNull();
    expect(form({ permission: "denied" })).toBeNull();
    expect(form({ supported: false })).toBeNull();
    expect(offerForm(notificationView(null))).toBeNull();
  });
  it("turns the public key into the bytes subscribe takes", () => {
    expect([...keyBytes(KEY65)]).toEqual([...Buffer.alloc(65, 1)]);
  });
});
