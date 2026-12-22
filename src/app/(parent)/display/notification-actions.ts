"use server";
import { revalidatePath } from "next/cache";
import { parentAction } from "@/lib/guards";
import { saveMyKinds, turnOffMine, turnOnMine } from "@/lib/push/mine";

/**
 * This device's notifications (docs/agents/push.md). Whose they are comes from the session alone (`ctx.sessionId`,
 * `ctx.parentId`): no argument names a person, family or device. The browser's subscription and the kinds come from
 * the browser and are checked in mine.ts whatever their type says. Home is drawn again too where on or off changes:
 * whether it offers them (../notification-offer.tsx) depends on it.
 */
export const turnOnNotificationsAction = parentAction(async (ctx, subscription: unknown, kinds: unknown) => {
  const r = await turnOnMine(ctx, subscription, kinds);
  if (r.ok) { revalidatePath("/display"); revalidatePath("/"); }
  return r;
});

export const saveNotificationKindsAction = parentAction(async (ctx, kinds: unknown) => {
  const r = await saveMyKinds(ctx, kinds);
  if (r.ok) revalidatePath("/display");
  return r;
});

export const turnOffNotificationsAction = parentAction(async (ctx) => {
  const r = await turnOffMine(ctx);
  revalidatePath("/display"); revalidatePath("/");
  return r;
});
