"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { NAME_MAX } from "@/lib/families/names";
import { addRegistration, closeRegistration, declineRegistration, type NotAnswered } from "@/lib/registration/staff";
import { MAX_STUDENTS } from "@/lib/registration/rules";
import { isUuid } from "@/lib/seasons/ids";
import { booksNouns } from "@/plugins";
import { addRefused, BLOCKED_WORDS, listed, NOT_FROM_PAGE_WORDS, withBooks } from "../../../parents/guardian-words";
import { waitWords, type AddAnswer, type AddForm, type Done } from "./answers";

// The answers to a new family's registration: under the permission that makes a family and gives an address its sign-in.
const R = "Roster.Family.ReadWrite" as const;
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: R });
const refresh = () => revalidatePath("/", "layout");
const NOTE_FIELD_MAX = 2000;

const NOT_ANSWERED: Record<NotAnswered["reason"], string> = {
  not_there: NOT_FROM_PAGE_WORDS,
  answered: "This registration has been answered already, so nothing was changed.",
  being_answered: "Someone else is answering this registration at this moment. Reload the page to see how it stands.",
};
const mailFailed = (...who: string[]) => `The email${who.length > 1 ? "s" : ""} to ${listed(who)} couldn't be sent. Check outgoing mail under Settings, Outgoing mail.`;
const notAnswered = (r: NotAnswered) => ({ ok: false as const, errors: [NOT_ANSWERED[r.reason]], ...(r.reason === "answered" ? { settled: true as const } : {}) });

const name = (v: unknown): v is string => typeof v === "string" && v.length <= NAME_MAX * 4;
const person = (v: unknown): v is string | null => v === null || isUuid(v);
/** The page's form, or null for anything it couldn't have sent. */
function readAsk(f: AddForm): AddForm | null {
  if (typeof f !== "object" || f === null || !name(f.familyName) || typeof f.same !== "object" || f.same === null || !person(f.same.own) || !person(f.same.other)) return null;
  if (typeof f.names !== "object" || f.names === null) return null;
  const names = Object.entries(f.names);
  if (names.length > MAX_STUDENTS || !names.every(([at, n]) => /^[1-8]$/.test(at) && name(n))) return null;
  return { familyName: f.familyName, same: { own: f.same.own, other: f.same.other }, names: Object.fromEntries(names) };
}

/**
 * Add this family, and Add the students and guardians: one action, which makes only what an earlier press didn't. The
 * family goes to the books only for staff who may link families there, as an add on Families does.
 */
export const addRegistrationAction = staffAction(R, async (ctx, id: string, form: AddForm): Promise<AddAnswer> => {
  const ask = isUuid(id) ? readAsk(form) : null;
  if (!ask) return { ok: false, errors: [NOT_FROM_PAGE_WORDS] };
  const r = await addRegistration(id, ask, ctx.staffUserId, { ...op(ctx), staffUserId: ctx.staffUserId, mayLink: can(ctx.effective, "Accounting.Link.ReadWrite"), showAmounts: can(ctx.effective, "Finance.Balance.Read") });
  refresh(); // a refusal too: part of the add may be made
  if (r.ok) {
    if (r.done) {
      const names = (mailed: boolean) => r.told.filter((t) => t.mailed === mailed).map((t) => t.name);
      const sent = names(true), failed = names(false);
      const told = [...(sent.length ? [`${listed(sent)} ${sent.length > 1 ? "were" : "was"} emailed.`] : []), ...(failed.length ? [mailFailed(...failed)] : [])];
      return { ok: true, message: withBooks(`Added ${r.familyName}.`, [...told, ...r.notes]), ...(r.attention || failed.length > 0 ? { status: "attention" as const } : {}) };
    }
    const { books } = await booksNouns();
    const said = r.said ? `${r.said} Then come back here to add the students and guardians.` : waitWords(r.waits, r.familyName, books);
    return { ok: true, status: r.waits === "not_there" ? "attention" : "waiting", message: r.waits === "not_there" ? said : waitWords(r.waits, r.familyName, books) };
  }
  switch (r.reason) {
    case "holder_changed": return { ok: false, errors: [`Who has ${r.name}'s address changed since this page was opened, so nothing was added. Look at the registration again.`] };
    case "not_ticked": return { ok: false, errors: [`${r.name} is in the portal already. Tick the box to let them see this family too.`] };
    case "blocked": return { ok: false, errors: [BLOCKED_WORDS] };
    case "family": return { ok: false, errors: r.refused.errors, ...(r.refused.offer ? { offer: r.refused.offer } : {}) };
    case "student": return { ok: false, errors: r.refused.errors, student: { position: r.position, ...(r.refused.offer ? { offer: r.refused.offer } : {}) } };
    case "guardian": return { ok: false, errors: [`${r.name} wasn't added. ${r.why === "same_person" ? "Someone in the portal has their address now. Look at the registration again." : (await addRefused())[r.why]}`] };
    default: return notAnswered(r);
  }
});

export const declineRegistrationAction = staffAction(R, async (ctx, id: string, note: string): Promise<Done> => {
  if (!isUuid(id) || typeof note !== "string" || note.length > NOTE_FIELD_MAX) return { ok: false, errors: [NOT_FROM_PAGE_WORDS] };
  const r = await declineRegistration(id, note, ctx.staffUserId, op(ctx));
  if (r.ok) {
    refresh();
    return { ok: true, message: r.mailed ? `Declined. ${r.name} was emailed.` : `Declined. ${mailFailed(r.name)}`, ...(r.mailed ? {} : { status: "attention" as const }) };
  }
  if (r.reason === "invalid_note") return { ok: false, errors: ["Keep the note to 500 characters."] };
  refresh();
  return r.reason === "part_added" ? { ok: false, errors: ["This family has been added in part, so it can't be declined. Reload the page to finish adding it."] } : notAnswered(r);
});

export const closeRegistrationAction = staffAction(R, async (ctx, id: string): Promise<Done> => {
  if (!isUuid(id)) return { ok: false, errors: [NOT_FROM_PAGE_WORDS] };
  const r = await closeRegistration(id, ctx.staffUserId, op(ctx));
  refresh();
  return r.ok ? { ok: true, message: "Closed. Nobody was emailed." } : notAnswered(r);
});
