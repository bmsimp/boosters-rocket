/**
 * Which state the notifications card is in, from what the browser can do and what the server keeps for this session.
 * Plain functions, so the rules are tested without a browser (tests/unit/push-rules.test.ts).
 */
export type NotificationFacts = {
  /** serviceWorker, PushManager and Notification are all there. */
  supported: boolean;
  /** An iPhone or iPad page not opened from the home screen (installDevice(): "ios" or "ios-in-app"). */
  iosNotInstalled: boolean;
  /** Notification.permission. */
  permission: "default" | "granted" | "denied";
  /** The server keeps a subscription for this session. */
  on: boolean;
};

export type NotificationView =
  | "unknown"       // the server's pass and the first browser pass: nothing is known yet
  | "ios-install"   // an iPhone: add the portal to the Home Screen first
  | "unsupported"   // this browser can't
  | "blocked"       // the person, or the phone, said no
  | "off"           // the choices and Turn on
  | "on";           // the choices, Save and Turn off

export function notificationView(f: NotificationFacts | null): NotificationView {
  if (!f) return "unknown";
  if (f.iosNotInstalled && !f.supported) return "ios-install";
  if (!f.supported) return "unsupported";
  if (f.permission === "denied") return "blocked";
  if (f.on && f.permission === "granted") return "on";
  return "off";
}

/**
 * What Home's offer (../notification-offer.tsx) draws for that state: the button where one press can turn them on, the
 * Home Screen steps on an iPhone or iPad that needs them first, and nothing for every other.
 */
export function offerForm(view: NotificationView): "turn-on" | "steps" | null {
  return view === "off" ? "turn-on" : view === "ios-install" ? "steps" : null;
}

/** The VAPID public key, base64url, as the browser's subscribe takes it. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
