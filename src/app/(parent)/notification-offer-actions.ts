"use server";
import { parentAction } from "@/lib/guards";
import { putOfferAway } from "@/lib/push/offer";

/**
 * "Not now" on Home's notifications offer (docs/agents/push.md). It takes no argument: it is the device's answer, kept in
 * a cookie on it that names nobody. Setting a cookie draws Home again without the offer; the box keeps its own answer.
 */
export const putNotificationOfferAwayAction = parentAction(async () => { await putOfferAway(); return { ok: true as const }; });
