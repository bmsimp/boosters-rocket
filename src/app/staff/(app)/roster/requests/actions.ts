"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { addFromRequest, declineRequest, type Told } from "@/lib/parents/guardian-request-answers";
import { signinHoldOf } from "@/lib/parents/guardians";
import { isUuid } from "@/lib/seasons/ids";
import { ADD_REFUSED, HELD_STILL_ON_FAMILY, listed, NOT_FROM_PAGE_WORDS, withQuickBooks } from "../../parents/guardian-words";

// The answer to a parent's request for another guardian: under the permission that gives an address a family's sign-in.
const R = "Roster.Family.ReadWrite" as const;
type Done = { ok: true; message: string; status?: "attention" } | { ok: false; errors: string[] };
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: R });
const refresh = () => revalidatePath("/staff", "layout");
const NOTE_FIELD_MAX = 2000;

const NOT_ANSWERED = {
  not_there: NOT_FROM_PAGE_WORDS,
  answered: "This request has been answered or taken back already, so nothing was changed.",
  being_answered: "Someone else is answering this request at this moment. Reload the page to see how it stands.",
  asker_gone: "The person who asked is blocked or no longer a guardian of this family, so this request can only be declined.",
  holder_changed: "The person shown here doesn't have this address any more, so nothing was changed. Look at the request again.",
} as const;
/** What became of the email to the parent who asked. */
const told = (t: Told, asker: string) => (t === "sent" ? `${asker} was emailed.` : t === "none" ? `${asker} wasn't emailed.`
  : `The email to ${asker} couldn't be sent. Check outgoing mail under Settings, Outgoing mail.`);

/** `samePerson`: the id of whoever the page showed as having the address, or null when it showed nobody. */
export const addRequestedGuardianAction = staffAction(R, async (ctx, id: string, samePerson: string | null): Promise<Done> => {
  if (!isUuid(id) || (samePerson !== null && !isUuid(samePerson))) return { ok: false, errors: [NOT_FROM_PAGE_WORDS] };
  const r = await addFromRequest(id, samePerson, ctx.staffUserId, op(ctx));
  refresh(); // a refusal too: the page may show someone who no longer has the address, or an answer someone else gave
  if (!r.ok) {
    if (r.reason === "same_person") {
      const where = r.person.families.length === 0 ? "who isn't a guardian of any family now" : `a guardian of ${listed(r.person.families)}`;
      return { ok: false, errors: [`This address now belongs to ${r.person.name}, ${where}. Nothing has been changed. Look at the request again before you add them.`] };
    }
    return { ok: false, errors: [r.reason in NOT_ANSWERED ? NOT_ANSWERED[r.reason as keyof typeof NOT_ANSWERED] : ADD_REFUSED[r.reason as keyof typeof ADD_REFUSED]] };
  }
  const held = (await signinHoldOf(r.familyId)) !== null ? ` ${HELD_STILL_ON_FAMILY}` : "";
  return { ok: true, message: withQuickBooks(`Added ${r.name}. ${told(r.told, r.askerName)}${held}`, r.quickbooks), ...(r.told === "failed" || held ? { status: "attention" as const } : {}) };
});

export const declineRequestAction = staffAction(R, async (ctx, id: string, note: string): Promise<Done> => {
  if (!isUuid(id) || typeof note !== "string" || note.length > NOTE_FIELD_MAX) return { ok: false, errors: [NOT_FROM_PAGE_WORDS] };
  const r = await declineRequest(id, note, ctx.staffUserId, op(ctx));
  if (r.ok || r.reason !== "invalid_note") refresh();
  if (!r.ok) return { ok: false, errors: [r.reason === "invalid_note" ? "Keep the note to 500 characters." : NOT_ANSWERED[r.reason]] };
  return { ok: true, message: `Declined. ${told(r.told, r.askerName)}`, ...(r.told === "failed" ? { status: "attention" as const } : {}) };
});
