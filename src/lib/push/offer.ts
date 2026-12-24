// Home's offer of notifications (docs/agents/push.md, "The offer on Home"): what the server knows of whether to make it,
// and "Not now". Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts). What the browser can do is
// known only there, so the component decides the rest (src/app/(parent)/notification-offer.tsx).
import "server-only";
import { cookies } from "next/headers";
import { env } from "@/env";
import type { ParentCtx } from "@/lib/guards";
import { partInUse } from "@/lib/settings/parts";
import { getsMessageEmails } from "@/lib/parents/message-emails";
import { keptPushPublicKey } from "./keys";
import { myPush } from "./mine";

/**
 * "Not now", kept on the device: a cookie the server sets, since Safari deletes what a page's own script stores after 7
 * days without a visit. It says only that the offer was put away, never by whom, so it outlives a sign-out. Browsers cap
 * a cookie's life at about 400 days.
 */
export const OFFER_COOKIE = "br_notifications_offer";
const PUT_AWAY = "not-now";
export const OFFER_COOKIE_SECONDS = 400 * 24 * 3600;

/** All the component is given: the portal's public push key, null for no offer, whether volunteering is in use, and whether this parent's email still gets everything (false once they turn club messages' emails off). */
export type NotificationOfferProps = { publicKey: string | null; volunteering: boolean; everythingEmailed: boolean };

/**
 * No offer when it was put away on this device, when notifications are on for this session, or when the portal's push
 * key can't be read (the settings key it was sealed with is gone) or isn't made yet (the worker makes it by its first
 * wake): Home works without it, and never makes it, since a parent's look at Home writes nothing.
 */
export async function notificationOfferFor(ctx: Pick<ParentCtx, "sessionId" | "parentId">): Promise<NotificationOfferProps> {
  if ((await cookies()).get(OFFER_COOKIE)?.value === PUT_AWAY) return NO_OFFER;
  if ((await myPush(ctx)).on) return NO_OFFER;
  const [publicKey, volunteering, everythingEmailed] = await Promise.all([keptPushPublicKey(), partInUse("volunteering"), getsMessageEmails(ctx.parentId)]);
  return publicKey ? { publicKey, volunteering, everythingEmailed } : NO_OFFER;
}
export const NO_OFFER: NotificationOfferProps = { publicKey: null, volunteering: false, everythingEmailed: true };

/** Puts the offer away on this device. */
export async function putOfferAway(): Promise<void> {
  (await cookies()).set(OFFER_COOKIE, PUT_AWAY, {
    httpOnly: true, secure: env.APP_URL.startsWith("https://"), sameSite: "lax", path: "/", maxAge: OFFER_COOKIE_SECONDS,
  });
}
