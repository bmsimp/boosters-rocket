"use server";
import { revalidatePath } from "next/cache";
import { parentAction } from "@/lib/guards";
import { makeFeed, removeFeed, type FeedPress } from "@/lib/calendar/feed";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };

const REFUSED: Record<Extract<FeedPress, { ok: false }>["reason"], string> = {
  rate_limited: "That's a lot of changes to your link in a short time. Try again in an hour.",
  feeds_off: "Your club has turned calendar links off for now.",
  gone: "That didn't go through. Please try again. If it keeps happening, sign out and back in.",
};

/**
 * The guardian's calendar link (the calendar spec, section 4: the Add to my calendar Drawer). Both presses take no
 * argument at all: whose link it is, and for which family, comes from the session (ctx.parentId, ctx.familyId) and
 * nothing else, so nothing the browser sends can name another family's link. A server action refuses an argument it
 * doesn't take.
 */
export const makeCalendarLinkAction = parentAction(async (ctx): Promise<Done> => {
  const r = await makeFeed({ familyId: ctx.familyId, parentId: ctx.parentId, sessionId: ctx.sessionId, actor: { door: "parent", id: ctx.parentId, label: ctx.email }, ip: ctx.ip });
  if (!r.ok) return { ok: false, errors: [REFUSED[r.reason]] };
  revalidatePath("/calendar");
  return { ok: true, message: r.made === "replaced" ? "Your new link is ready. Add it to your calendar again." : "Your link is ready." };
});

export const removeCalendarLinkAction = parentAction(async (ctx): Promise<Done> => {
  const r = await removeFeed({ familyId: ctx.familyId, parentId: ctx.parentId, sessionId: ctx.sessionId, actor: { door: "parent", id: ctx.parentId, label: ctx.email }, ip: ctx.ip });
  if (!r.ok) return { ok: false, errors: [REFUSED[r.reason]] };
  revalidatePath("/calendar");
  return { ok: true, message: "Your link is off. Calendars using it stop updating." };
});
