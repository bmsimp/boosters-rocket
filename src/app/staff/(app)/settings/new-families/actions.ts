"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { replaceRegistrationLink, turnRegistrationOff, turnRegistrationOn, type LinkPress } from "@/lib/registration/link-settings";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const REFUSED: Record<Extract<LinkPress, { ok: false }>["reason"], string> = {
  not_ready: "Something registration needs was turned off since this page was opened. Reload the page to see what.",
  day: "Choose a day from today to a year ahead.",
  on_already: "Registration is on already. Reload the page to see its link.",
  off_already: "Registration is off already.",
};
const P = "Settings.Parents.ReadWrite" as const;
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
function answer(r: LinkPress, message: string): Done {
  revalidatePath("/staff", "layout");
  return r.ok ? { ok: true, message } : { ok: false, errors: [REFUSED[r.reason]] };
}

export const turnOnRegistrationAction = staffAction(P, async (ctx, until: string): Promise<Done> =>
  (typeof until !== "string" || until.length > 20 ? NOT_FROM_PAGE : answer(await turnRegistrationOn(until, op(ctx)), "Registration is on.")));
export const replaceLinkAction = staffAction(P, async (ctx): Promise<Done> => answer(await replaceRegistrationLink(op(ctx)), "This is the new link. The old one has stopped."));
export const turnOffRegistrationAction = staffAction(P, async (ctx): Promise<Done> => answer(await turnRegistrationOff(op(ctx)), "Registration is off."));
