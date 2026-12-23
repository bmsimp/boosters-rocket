"use server";
import { revalidatePath } from "next/cache";
import { parentAction, type ParentCtx } from "@/lib/guards";
import { sayAbsence, saveAbsenceReason, undoAbsence, type AbsencePress } from "@/lib/calendar/my-absences";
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

/**
 * Who can't make it, on an event's page (docs/superpowers/specs/2026-12-22-cant-make-it-design.md). The event's id and the
 * student's come from the page, so the write looks both up again within the session's family; who presses comes from the
 * session. Staff read the answer on the event's page.
 */
const presser = (ctx: ParentCtx): AbsencePress => ({ familyId: ctx.familyId, parentId: ctx.parentId, actor: { door: "parent", id: ctx.parentId, label: ctx.email }, ip: ctx.ip });
const told = (r: Done): Done => { if (r.ok) { revalidatePath("/calendar", "layout"); revalidatePath("/staff/calendar", "layout"); } return r; };

export const sayAbsenceAction = parentAction(async (ctx, eventId: unknown, studentId: unknown): Promise<Done> => told(await sayAbsence(presser(ctx), eventId, studentId)));
export const undoAbsenceAction = parentAction(async (ctx, eventId: unknown, studentId: unknown): Promise<Done> => told(await undoAbsence(presser(ctx), eventId, studentId)));
export const saveAbsenceReasonAction = parentAction(async (ctx, eventId: unknown, studentId: unknown, reason: unknown): Promise<Done> => told(await saveAbsenceReason(presser(ctx), eventId, studentId, reason)));
