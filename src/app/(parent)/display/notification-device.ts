import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { stayForPress } from "@/app/components/page-on-its-way";
import { installDevice, type InstallDevice } from "@/app/components/pwa/install-platform";
import { keyBytes, type NotificationFacts } from "./notification-view";
import { turnOnNotificationsAction } from "./notification-actions";

/**
 * This device's side of turning notifications on, run in the browser: what it can do, and the one way of turning them
 * on. The Display page's card and Home's offer (../notification-offer.tsx) both use it, so the permission, the
 * subscription and the save are never two copies.
 */
export type Kinds = { messages: boolean; dueDates: boolean; shifts: boolean };
export type Result = { ok: true; message: string } | { ok: false; errors: string[] };

export const FAILED: Extract<Result, { ok: false }> = { ok: false, errors: [ACTION_FAILED] };
const NOT_HERE: Result = { ok: false, errors: ["Notifications couldn't be turned on here. Try again, or check that notifications are allowed for this site."] };

export function readDevice(): InstallDevice {
  return installDevice({
    userAgent: navigator.userAgent, platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints,
    iosStandalone: (navigator as Navigator & { standalone?: boolean }).standalone,
    displayStandalone: window.matchMedia("(display-mode: standalone)").matches,
  });
}

/** What the browser can do, beside whether the server keeps notifications on for this session. */
export function readFacts(on: boolean): NotificationFacts {
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const device = readDevice();
  return { supported, iosNotInstalled: device === "ios" || device === "ios-in-app", permission: supported ? Notification.permission : "default", on };
}

/** The service worker, if it is running within a few seconds (it isn't in development). */
export async function worker(): Promise<ServiceWorkerRegistration | null> {
  return Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 8000))]);
}

/**
 * Turns notifications on for this device with these kinds: the browser's permission, its subscription, and the save for
 * this session. Called only from a press, since it opens the browser's permission prompt. "not-allowed" when the
 * person said no or closed the prompt without choosing: `Notification.permission` then tells which. A browser may leave
 * an ignored prompt unanswered for good; `allowed` is told once it is answered yes, and answers whether to go on
 * ("dropped" when not: the person has pressed something else meanwhile). A link's page still loading is dropped at the
 * press, never when the save goes later, which could take the person back from a link pressed since.
 */
export async function turnOnHere(publicKey: string, kinds: Kinds, allowed: () => boolean = () => true): Promise<Result | "not-allowed" | "dropped"> {
  try {
    stayForPress();
    if ((await Notification.requestPermission()) !== "granted") return "not-allowed";
    if (!allowed()) return "dropped";
    const reg = await worker();
    if (!reg) return NOT_HERE;
    const sub = (await reg.pushManager.getSubscription()) ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    return await safely(() => turnOnNotificationsAction(sub.toJSON(), kinds), FAILED, { press: false });
  } catch {
    return NOT_HERE;
  }
}
