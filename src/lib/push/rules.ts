// Web Push's pure rules (docs/agents/push.md): what a browser's subscription must look like before the portal keeps it,
// the kinds a parent chooses, and the words a push carries. No database, no network: tested alone (tests/unit/push-rules.test.ts).

/**
 * The push services a subscription may name, by host: Google's (Chrome, Edge on Android, every Chromium), Mozilla's,
 * Apple's (Safari and an installed web app on an iPhone) and Microsoft's (Edge on Windows). The portal posts only to
 * an address on one of these, over https, so a browser's form can't make the server post anywhere else.
 */
export const PUSH_HOSTS = ["fcm.googleapis.com", "android.googleapis.com", "updates.push.services.mozilla.com", "push.services.mozilla.com", "web.push.apple.com"] as const;
const PUSH_HOST_SUFFIXES = [".push.apple.com", ".notify.windows.com"] as const;

export const ENDPOINT_MAX = 1024;
/** The browser's keys, base64url: p256dh a 65-byte P-256 point, auth 16 bytes. */
const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

export type SubscriptionInput = { endpoint: string; p256dh: string; auth: string };

const decodedLength = (v: string) => Buffer.from(v.replace(/=+$/, ""), "base64url").length;

/** The push service's address, if it is one the portal will post to. */
export function pushHostAllowed(endpoint: string): boolean {
  let u: URL;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || (u.port !== "" && u.port !== "443")) return false;
  const host = u.hostname.toLowerCase();
  return (PUSH_HOSTS as readonly string[]).includes(host) || PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s) && host.length > s.length);
}

/** A subscription as the browser's PushSubscription.toJSON() gives it, checked whatever the type says: it comes from the browser. */
export function checkSubscription(v: unknown): SubscriptionInput | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  const keys = (typeof o.keys === "object" && o.keys !== null ? o.keys : {}) as Record<string, unknown>;
  const { endpoint } = o;
  const { p256dh, auth } = keys;
  if (typeof endpoint !== "string" || endpoint.length > ENDPOINT_MAX || !pushHostAllowed(endpoint)) return null;
  if (typeof p256dh !== "string" || p256dh.length > 128 || !B64URL.test(p256dh) || decodedLength(p256dh) !== 65) return null;
  if (typeof auth !== "string" || auth.length > 64 || !B64URL.test(auth) || decodedLength(auth) !== 16) return null;
  return { endpoint, p256dh, auth };
}

/** What a parent chooses to be told about, one switch each, on the Display page. */
export type PushKinds = { messages: boolean; dueDates: boolean; shifts: boolean };
export const ALL_KINDS: PushKinds = { messages: true, dueDates: true, shifts: true };

export function checkKinds(v: unknown): PushKinds | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.messages !== "boolean" || typeof o.dueDates !== "boolean" || typeof o.shifts !== "boolean") return null;
  return { messages: o.messages, dueDates: o.dueDates, shifts: o.shifts };
}

/** A push's kind, as queued. A message's update is a message to the parent's choice. */
export type PushKind = "message" | "message_update" | "due" | "shift" | "waitlist_place" | "waitlist_opened";
export const KIND_CHOICE: Record<PushKind, keyof PushKinds> = { message: "messages", message_update: "messages", due: "dueDates", shift: "shifts", waitlist_place: "shifts", waitlist_opened: "shifts" };

/**
 * The words of a push, from its kind and the club's name alone: a lock screen is read by anyone, so never a student, an
 * amount, a message's title or its text. The page it opens reads the rest with the session.
 */
export function pushWords(kind: PushKind, clubName: string): { title: string; body: string } {
  const title = clubName.trim().slice(0, 80) || "Your club";
  switch (kind) {
    case "message": return { title, body: "There's a new message from the club." };
    case "message_update": return { title, body: "A club message was updated." };
    case "due": return { title, body: "Something is due soon. Open the portal to see what's left." };
    case "shift": return { title, body: "You're volunteering tomorrow. Open the portal for the details." };
    case "waitlist_place": return { title, body: "You have a volunteer place. Open the portal for the details." };
    case "waitlist_opened": return { title, body: "A volunteer place has opened. Open the portal to see it." };
  }
}

/** The page a press opens: a path on the portal and nothing more (the service worker refuses anything else too). */
export const PUSH_PATH = /^\/([A-Za-z0-9_-][A-Za-z0-9/_-]{0,199})?$/;

/** How long a push waits after a failure the push service may get over, in minutes, by try: then it is dropped. */
export const PUSH_WAITS = [1, 5, 30, 120] as const;
/** A push not sent within a day is dropped: news of a message or a reminder that old is no use on a lock screen. */
export const PUSH_STALE_MS = 24 * 3_600_000;
