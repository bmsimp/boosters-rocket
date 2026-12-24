"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { DELETE_PERMISSION, deleteMessage, editMessage, pinMessage, postMessage, removeHeldFile, seesOneFamily, unpinMessage } from "@/lib/messages/staff";
import { deleteScheduled, saveScheduled, scheduleMessage } from "@/lib/messages/scheduled";
import { can } from "@/lib/permissions/effective";
import { isUuid } from "@/lib/seasons/ids";

type Fail = { ok: false; errors: string[] };
const NOT_FROM_PAGE: Fail = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The form's save: a title, the editor's document, the ids of the files the form lists, in order, and whether to email
 * families (only `true` asks, and only while the club allows it); a new message's also who it is for, which an edit can't
 * change. Whose message comes from the session alone; staff.ts
 * checks every value again, whatever the browser sent.
 */
type Draft = { title: unknown; body: unknown; files: unknown; email: boolean };
const whoFor = (v: unknown) => (isObject(v) ? { audience: v.audience, groupIds: v.groupIds, familyId: v.familyId } : { audience: null, groupIds: null });
/** Who presses, from the session alone, and whether a message to one family is there for them. */
const whoOf = (ctx: StaffCtx) => ({ staffUserId: ctx.staffUserId, actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, oneFamily: seesOneFamily(ctx.effective) });
const draftOf = (v: unknown): Draft | null => (isObject(v) ? { title: v.title, body: v.body, files: v.files, email: v.email === true } : null);

/** Posts a message to everyone, to chosen groups, or to one family for staff who may message one (postMessage() asks). */
export const postMessageAction = staffAction("Messages.Post.ReadWrite", async (ctx, input: unknown): Promise<{ ok: true; message: string; id: string } | Fail> => {
  const draft = draftOf(input);
  if (!draft) return NOT_FROM_PAGE;
  const r = await postMessage({ ...whoOf(ctx), ...draft, ...whoFor(input) });
  if (r.ok) revalidatePath("/staff/messages");
  return r;
});

/** The day and time a form chose, checked by checkWhen() on the club's clock. */
const whenOf = (v: unknown) => (isObject(v) ? { day: v.day, time: v.time } : { day: null, time: null });

/** Keeps a new message to post at a day and time, with every check a post makes. */
export const scheduleMessageAction = staffAction("Messages.Post.ReadWrite", async (ctx, input: unknown): Promise<{ ok: true; message: string; id: string } | Fail> => {
  const draft = draftOf(input);
  if (!draft) return NOT_FROM_PAGE;
  const r = await scheduleMessage({ ...whoOf(ctx), ...draft, ...whoFor(input), ...whenOf(input) });
  if (r.ok) revalidatePath("/staff/messages");
  return r;
});

/** Saves an edit of the session's own scheduled message, or posts it now; `email` is absent while the form shows no box. */
export const saveScheduledAction = staffAction("Messages.Post.ReadWrite", async (ctx, scheduledId: unknown, input: unknown): Promise<{ ok: true; message: string; id: string; posted: boolean } | Fail> => {
  const draft = draftOf(input);
  if (!draft || !isObject(input) || !isUuid(scheduledId)) return NOT_FROM_PAGE;
  const r = await saveScheduled({ ...whoOf(ctx), scheduledId, ...draft, ...whoFor(input), ...whenOf(input),
    email: typeof input.email === "boolean" ? input.email : null, postNow: input.postNow === true });
  if (!r.ok) return r;
  revalidatePath("/staff/messages");
  revalidatePath(`/staff/messages/scheduled/${scheduledId}`);
  return r;
});

/** Deletes a scheduled message before it posts: the session's own, or anyone's for an Admin. */
export const deleteScheduledAction = staffAction("Messages.Post.ReadWrite", async (ctx, scheduledId: unknown): Promise<{ ok: true; message: string } | Fail> => {
  if (!isUuid(scheduledId)) return NOT_FROM_PAGE;
  const r = await deleteScheduled({ ...whoOf(ctx), scheduledId, mayDelete: can(ctx.effective, DELETE_PERMISSION) });
  if (r.ok) revalidatePath("/staff/messages");
  return r;
});

/** Saves an edit of the session's own message as its next version; anyone else's is refused. */
export const editMessageAction = staffAction("Messages.Post.ReadWrite", async (ctx, messageId: unknown, input: unknown): Promise<{ ok: true; message: string } | Fail> => {
  const draft = draftOf(input);
  if (!draft || !isUuid(messageId)) return NOT_FROM_PAGE;
  const r = await editMessage({ ...whoOf(ctx), messageId, ...draft });
  if (!r.ok) return r;
  revalidatePath("/staff/messages");
  revalidatePath(`/staff/messages/${messageId}`);
  return { ok: true, message: r.message };
});

/** Removes a file the form holds and hasn't saved: the session's own, never one a version lists. */
export const removeHeldFileAction = staffAction("Messages.Post.ReadWrite", async (ctx, fileId: unknown): Promise<{ ok: true; message: string } | Fail> =>
  removeHeldFile({ ...whoOf(ctx), fileId }));

/** Pins a message to the top of everyone's list. A refusal draws the page again too: another may have been pinned meanwhile, which the dialog then names. */
export const pinMessageAction = staffAction("Messages.Post.ReadWrite", async (ctx, messageId: unknown, replaces: unknown): Promise<{ ok: true; message: string } | Fail> => {
  if (!isUuid(messageId)) return NOT_FROM_PAGE;
  const r = await pinMessage({ ...whoOf(ctx), messageId, replaces });
  revalidatePath("/staff/messages");
  revalidatePath(`/staff/messages/${messageId}`);
  return r;
});

/** Takes a pinned message down from the top. */
export const unpinMessageAction = staffAction("Messages.Post.ReadWrite", async (ctx, messageId: unknown): Promise<{ ok: true; message: string } | Fail> => {
  if (!isUuid(messageId)) return NOT_FROM_PAGE;
  const r = await unpinMessage({ ...whoOf(ctx), messageId });
  revalidatePath("/staff/messages");
  revalidatePath(`/staff/messages/${messageId}`);
  return r;
});

/** An Admin's delete of a message: every version's content and files erased, its email not yet sent dropped, no mail sent. */
export const deleteMessageAction = staffAction("Messages.Delete.ReadWrite", async (ctx, messageId: unknown): Promise<{ ok: true; message: string } | Fail> => {
  if (!isUuid(messageId)) return NOT_FROM_PAGE;
  const r = await deleteMessage({ ...whoOf(ctx), messageId });
  if (!r.ok) return r;
  revalidatePath("/staff/messages");
  revalidatePath(`/staff/messages/${messageId}`);
  return r;
});
