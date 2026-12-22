"use server";
import { revalidatePath } from "next/cache";
import { parentAction, type ParentCtx } from "@/lib/guards";
import { askForGuardian, takeBackRequest, type AskResult, type TakeBackResult } from "@/lib/parents/guardian-requests";
import { EMAIL_MAX } from "@/lib/parents/guardian-input";

/** `refusal`: nothing went wrong, but this can't be sent (drawn as something to put right, not as a failure). */
type Done = { ok: true; message: string } | { ok: false; errors: string[]; refusal?: true };

const NAME_FIELD_MAX = 200;
const FAILED = "That didn't go through. Please try again. If it keeps happening, sign out and back in.";
const REFUSED: Record<Extract<AskResult, { ok: false }>["reason"], string> = {
  invalid_name: "Give their name, up to 100 characters.",
  invalid_email: "That isn't an email address the club can use. Check it and try again.",
  own_email: "That's your own email. Use theirs.",
  already_asked: "You've already asked for this person.",
  two_waiting: "You have two requests waiting. Take one back, or wait for the club to answer.",
  five_today: "You've asked five times today. Try again tomorrow.",
  gone: FAILED,
};
const NOT_TAKEN_BACK: Record<Extract<TakeBackResult, { ok: false }>["reason"], string> = {
  not_there: "That request isn't here any more. Reload the page.",
  answered: "The club has answered this request already.",
  being_answered: "The club is answering this request right now. Reload the page in a minute.",
};
const op = (ctx: ParentCtx) => ({ familyId: ctx.familyId, parentId: ctx.parentId, sessionId: ctx.sessionId, actor: { door: "parent" as const, id: ctx.parentId, label: ctx.email }, ip: ctx.ip });

/**
 * A parent asks the club to add another guardian. The family and who asks are the session's; the two arguments are
 * only a name and an address, checked here for type and size and then by the library. The answer never depends on
 * whether the portal knows the address: nothing looks it up.
 */
export const askForGuardianAction = parentAction(async (ctx, name: string, email: string): Promise<Done> => {
  if (typeof name !== "string" || typeof email !== "string") return { ok: false, errors: [FAILED] };
  if (name.length > NAME_FIELD_MAX) return { ok: false, errors: [REFUSED.invalid_name], refusal: true };
  if (email.length > EMAIL_MAX) return { ok: false, errors: [REFUSED.invalid_email], refusal: true };
  const r = await askForGuardian(op(ctx), { name, email });
  if (!r.ok) return { ok: false, errors: [REFUSED[r.reason]], ...(r.reason === "gone" ? {} : { refusal: true as const }) };
  revalidatePath("/family");
  return { ok: true, message: "Sent. The club will look at it." };
});

/** Takes one of the parent's own requests back: the id is looked up among their own, in the session's family. */
export const takeBackRequestAction = parentAction(async (ctx, id: string): Promise<Done> => {
  const r = await takeBackRequest(op(ctx), id);
  revalidatePath("/family"); // a refusal's row stands otherwise than the page showed
  return r.ok ? { ok: true, message: "Your request is taken back." } : { ok: false, errors: [NOT_TAKEN_BACK[r.reason]], refusal: true };
});
