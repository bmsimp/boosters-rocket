"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { askFamilyInactive, askRosterWrite, contactSavedWords, createInQuickBooksAndLink, deactivateLinked, linkStudentMadeAfterGivingUp, renameLinked, SAVED_LEASE_MS, sendContactSaved, sendPortalValue, STAFF_DETAILS_COPY,
  type WriteAsk, type WriteResult } from "@/plugins/quickbooks/writes/writes";
import { giveUp, giveUpEach, tryAgainEach, tryAgainNow, NOTE_MAX } from "@/plugins/quickbooks/writes/queue";
import { bulkWords, idsFrom, type BulkDone } from "@/lib/bulk";
import { NAME_MAX } from "@/plugins/quickbooks/books/names";
import { getShape } from "@/plugins/quickbooks/books/shape";
import { familyRecordAt } from "@/lib/families/address";
import { parseContactForm, type ContactForm } from "@/lib/parents/contact-fields";
import { saveDetails } from "@/lib/parents/contact-edits";
import { whoseDetails } from "@/lib/parents/my-family";
import { accountingOn } from "@/plugins";
import { changeByHand, type ByHandChange } from "@/lib/families/by-hand";

// QuickBooks' changes from the Families pages (stage 5's slice P7 moved them here): a linked record's rename, move
// and make-inactive, a Parent customer's changes, "Create in QuickBooks and link", a family's details, and the
// queue's try again and give up. The portal's own adds, renames and moves are the core's
// (src/app/staff/(app)/roster/write-actions.ts).
// Staff changes to the roster in QuickBooks (v1 spec §6.1). Each action needs Roster.Family.ReadWrite, and also
// Roster.Read, the pages' own permission: the forms show only to staff who hold both. A server action can be called
// with any values, not only the ones its page sends, so each argument is checked here, and every id again in the write
// module, against the roster cache under the roster lock.
const P = "Roster.Family.ReadWrite" as const;
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE = { ok: false as const, errors: ["That didn't go through. Reload the page and try again."] };
const ID_MAX = 64, TAG_MAX = 64, TOKEN_MAX = 20;
const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const id = (v: unknown): v is string => str(v, ID_MAX) && v.length > 0;
const tag = (v: unknown): v is string => str(v, TAG_MAX) && v.length > 0;
const version = (v: unknown): v is string => str(v, TOKEN_MAX) && /^\d+$/.test(v);
// A name is checked for its rules in the library; here only that it is text of a size a page could send.
const name = (v: unknown): v is string => str(v, NAME_MAX * 4);
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
// A balance that stops a change is said with its amount only to staff who may see money (Finance.Balance.Read).
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: P, staffUserId: ctx.staffUserId,
  showAmounts: can(ctx.effective, "Finance.Balance.Read") });
// The pages are Roster.Read's: someone who can change the roster but not see it is refused like anyone without the permission.
const canRead = (ctx: StaffCtx) => can(ctx.effective, "Roster.Read");

async function run(ctx: StaffCtx, ask: WriteAsk, rosterTag: string): Promise<WriteResult> {
  if (!canRead(ctx) || !(await accountingOn())) return NOT_FROM_PAGE;
  const r = await askRosterWrite(ask, rosterTag, op(ctx));
  // A refusal changed nothing; a change, or a change read again from QuickBooks, shows on every staff page and on the
  // parents' pages, which read the same cache.
  if (r.ok || r.current) revalidatePath("/", "layout");
  return r;
}

/**
 * With no books (no accounting plugin on: docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 2),
 * every change below is the portal's own, saved by hand and sent nowhere (src/lib/families/by-hand.ts), whatever
 * links a record kept: the records stand alone. Null while the club keeps books, and the action goes on as today.
 */
async function byHand(ctx: StaffCtx, change: ByHandChange): Promise<WriteResult | null> {
  if (await accountingOn()) return null;
  const r = await changeByHand(change, { actor: op(ctx).actor, ip: ctx.ip, permission: P });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

/** Who may send a family's create to QuickBooks and link it: the linking permission (the owner's decision of 2026-11-18). */
const mayLink = (ctx: StaffCtx) => can(ctx.effective, "Accounting.Link.ReadWrite");

/**
 * "Create in QuickBooks and link", on the page of a family with no link, or with students who have none
 * (createInQuickBooksAndLink()): for staff who may change families and link them to accounting, both checked here, with
 * the pages' Roster.Read. `typeQboId`, in flat books with several member types, the one staff chose.
 */
export const createAndLinkAction = staffAction(P, async (ctx, rosterTag: string, familyId: string, typeQboId?: string | null): Promise<WriteResult> => {
  const type = typeQboId ?? null;
  if (!canRead(ctx) || !mayLink(ctx) || !tag(rosterTag) || !uuid(familyId) || (type !== null && !id(type))) return NOT_FROM_PAGE;
  if (!(await accountingOn())) return NOT_FROM_PAGE; // no books to make it in
  const { result, changed } = await createInQuickBooksAndLink(familyId, type, rosterTag, op(ctx));
  if (changed) revalidatePath("/", "layout");
  return result;
});

/**
 * A linked family, member or student renamed (stage 3's slice 9e): saved in the portal first, then sent to QuickBooks
 * with the link's own version (renameLinked()). The page sends the record's kind and app id, a uuid, and no version.
 */
export const renameLinkedAction = staffAction(P, async (ctx, rosterTag: string, kind: "family" | "student", recordId: string, newName: string): Promise<WriteResult> => {
  if (!canRead(ctx) || !tag(rosterTag) || (kind !== "family" && kind !== "student") || !uuid(recordId) || !name(newName)) return NOT_FROM_PAGE;
  const here = await byHand(ctx, kind === "family" ? { op: "rename_family", familyId: recordId, name: newName } : { op: "rename_student", studentId: recordId, name: newName });
  if (here) return here;
  const r = await renameLinked({ kind, recordId, name: newName }, rosterTag, op(ctx));
  if (r.ok) revalidatePath("/", "layout");
  return r;
});

/** A Parent customer renamed: it has no record in the portal, so QuickBooks first, with the version its page was shown. */
export const renameParentAction = staffAction(P, async (ctx, rosterTag: string, qboId: string, syncToken: string, newName: string): Promise<WriteResult> => {
  if (!tag(rosterTag) || !id(qboId) || !version(syncToken) || !name(newName)) return NOT_FROM_PAGE;
  return run(ctx, { op: "rename", qboId, syncToken, name: newName, parentOnly: true }, rosterTag);
});

/**
 * A Parent customer made inactive: it has no record in the portal, so QuickBooks first, with the version its page was
 * shown, under the balance rule (askRosterWrite(); a linked student's or member's is deactivateLinkedAction's, and the
 * write module refuses one here).
 */
export const deactivateAction = staffAction(P, async (ctx, rosterTag: string, qboId: string, syncToken: string): Promise<WriteResult> => {
  if (!tag(rosterTag) || !id(qboId) || !version(syncToken)) return NOT_FROM_PAGE;
  return run(ctx, { op: "deactivate", qboId, syncToken }, rosterTag);
});

/**
 * A linked student (layered) or member (flat) made inactive (stage 3's slice 9g): QuickBooks first, under the balance
 * rule, with the link's own version (deactivateLinked()). The page sends the record's kind and app id, a uuid, and no
 * version and no QuickBooks id.
 */
export const deactivateLinkedAction = staffAction(P, async (ctx, rosterTag: string, kind: "family" | "student", recordId: string): Promise<WriteResult> => {
  if (!canRead(ctx) || !tag(rosterTag) || (kind !== "family" && kind !== "student") || !uuid(recordId)) return NOT_FROM_PAGE;
  const here = await byHand(ctx, kind === "family" ? { op: "deactivate_family", familyId: recordId } : { op: "deactivate_student", studentId: recordId });
  if (here) return here;
  const r = await deactivateLinked({ kind, recordId }, rosterTag, op(ctx));
  if (r.ok) revalidatePath("/", "layout");
  return r;
});

/** The stamp of whom the page covered (coverStamp()): base64url of a fixed length. */
const stampOk = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{22}$/.test(v);

/**
 * A family made inactive with everyone under it, as staff confirmed the list on its page (src/plugins/quickbooks/writes/writes.ts,
 * askFamilyInactive): the family record's app id, a uuid, and the stamp of whom the page covered, never an id or a
 * version to trust. The pages are made again whenever anything may have changed, a stop part way included, so the
 * list shown next is who is still active.
 */
export const familyInactiveAction = staffAction(P, async (ctx, rosterTag: string, familyId: string, stamp: string): Promise<WriteResult> => {
  if (!canRead(ctx) || !tag(rosterTag) || !uuid(familyId) || !stampOk(stamp)) return NOT_FROM_PAGE;
  const here = await byHand(ctx, { op: "deactivate_family", familyId });
  if (here) return here;
  const { result, changed } = await askFamilyInactive(familyId, stamp, rosterTag, op(ctx));
  if (changed) revalidatePath("/", "layout");
  return result;
});

/**
 * A family's phone and mailing address, changed by staff on the family's page (stage 3's slice 11c), in books where they
 * are each family's (whoseDetails(): no parent type, flat books included): `familyId`, the family record's app id the
 * page bound, a uuid of a family record (NOT_FROM_PAGE otherwise; saveDetails() answers none for one that isn't
 * active); `sent`, the seven fields and the version the form was shown (`f:<n>`), read whole by parseContactForm(). The
 * one save (saveDetails()), its items held for the at-once try (QueueAs), then, after its commit, that try
 * (sendContactSaved()). `compare`: the kept items whose compare view the reader may open (it takes Parents.ReadWrite).
 */
type DetailsDone = { ok: true; message: string; status?: "waiting" | "attention"; current: ContactForm; compare: string[] } | { ok: false; errors: string[]; current?: ContactForm };
export const saveFamilyDetailsAction = staffAction(P, async (ctx, familyId: string, sent: unknown): Promise<DetailsDone> => {
  if (!canRead(ctx) || !uuid(familyId) || !(await accountingOn())) return NOT_FROM_PAGE;
  const parsed = parseContactForm(sent);
  if (!parsed.ok) return NOT_FROM_PAGE;
  const record = await familyRecordAt(familyId);
  if (!record) return NOT_FROM_PAGE;
  // Whose details these are, read before the save: a form drawn for the family's details that comes back after a shape
  // save made them each person's is answered as changed, and nothing is saved on either row.
  if (whoseDetails(await getShape()) !== "family") return { ok: false, errors: [STAFF_DETAILS_COPY.whoseChanged] };
  const of = { kind: "family" as const, familyId: record };
  const r = await saveDetails(of, parsed.form, { actor: op(ctx).actor, ip: ctx.ip, permission: P, queueAs: { askedBy: ctx.staffUserId, nextTryAt: new Date(Date.now() + SAVED_LEASE_MS) } });
  if (r.is === "none") return { ok: false, errors: ["This family is inactive in the portal, so its details can't be changed. Nothing was saved."] };
  if (r.is === "invalid") return { ok: false, errors: r.errors };
  if (r.is === "stale") return r.current ? { ok: false, errors: [STAFF_DETAILS_COPY.changed], current: r.current } : NOT_FROM_PAGE;
  if (r.is === "unchanged") return { ok: true, message: STAFF_DETAILS_COPY.unchanged, current: r.current, compare: [] };
  revalidatePath("/", "layout");
  const said = contactSavedWords(await sendContactSaved(of, r.queueIds, { actor: op(ctx).actor, ip: ctx.ip, permission: P, staffUserId: ctx.staffUserId }), "family",
    { mayCompare: can(ctx.effective, "Parents.ReadWrite"), whoCompares: "someone who may see parents' details can compare the two there." });
  return { ok: true, message: [STAFF_DETAILS_COPY.savedFamily, ...said.sentences].join(" "), ...(said.status ? { status: said.status } : {}), current: r.current, compare: said.compare };
});

/* ---- The write queue, from the Reconciliation page ---- */

/** "Try again now": a family's or member's create, which makes its customer and links it, also takes the linking permission (tryAgainNow()). */
export const tryAgainAction = staffAction(P, async (ctx, itemId: string): Promise<Done> => {
  if (!canRead(ctx) || !uuid(itemId) || !(await accountingOn())) return NOT_FROM_PAGE;
  const r = await tryAgainNow(itemId, { ...op(ctx), mayLink: mayLink(ctx) });
  if (r.ok) revalidatePath("/staff", "layout");
  return r;
});

/**
 * Try again for many, Reconciliation's bulk press on its selection (src/lib/bulk.ts): the change ids ticked, checked here
 * for their type, count and format, each asked for by "Try again now"'s own function (tryAgainEach()), in its own
 * transaction. The same permissions as "Try again now".
 */
export const tryAgainManyAction = staffAction(P, async (ctx, itemIds: string[]): Promise<BulkDone> => {
  const ids = canRead(ctx) && (await accountingOn()) ? idsFrom(itemIds, uuid) : null;
  if (ids === null) return NOT_FROM_PAGE;
  const r = await tryAgainEach(ids, { ...op(ctx), mayLink: mayLink(ctx) });
  if (r.rows.some((x) => x.outcome === "done")) revalidatePath("/staff", "layout");
  return { ok: true, message: bulkWords(r, "asked to be tried again"), ...r };
});

/**
 * "Link the student to it": a student's given-up create that QuickBooks made all the same, linked to that customer
 * (linkStudentMadeAfterGivingUp()). Linking takes the linking permission as well, checked here with the page's Roster.Read.
 */
export const linkMadeStudentAction = staffAction(P, async (ctx, rosterTag: string, itemId: string): Promise<WriteResult> => {
  if (!canRead(ctx) || !mayLink(ctx) || !tag(rosterTag) || !uuid(itemId) || !(await accountingOn())) return NOT_FROM_PAGE;
  const r = await linkStudentMadeAfterGivingUp(itemId, rosterTag, op(ctx));
  if (r.ok) revalidatePath("/", "layout");
  return r;
});

/**
 * "Send the portal's value", for a change QuickBooks refused that the portal kept (sendPortalValue()): `shown` is what the
 * row showed of QuickBooks and `stamp` seals it to the item, so a value the form sends that isn't what the row showed is
 * refused.
 */
export const sendPortalValueAction = staffAction(P, async (ctx, itemId: string, shown: string, stamp: string): Promise<WriteResult> => {
  if (!canRead(ctx) || !uuid(itemId) || !str(shown, NAME_MAX * 4) || !str(stamp, TAG_MAX) || !(await accountingOn())) return NOT_FROM_PAGE;
  const r = await sendPortalValue(itemId, shown, stamp, op(ctx));
  revalidatePath("/", "layout");
  return r;
});

export const giveUpAction = staffAction(P, async (ctx, itemId: string, note: string): Promise<Done> => {
  if (!canRead(ctx) || !uuid(itemId) || !str(note, NOTE_MAX * 4) || !(await accountingOn())) return NOT_FROM_PAGE;
  const r = await giveUp(itemId, note, op(ctx));
  if (r.ok) revalidatePath("/staff", "layout");
  return r;
});

/**
 * Give up on many, Reconciliation's bulk press on its selection, with one note for them all: the change ids ticked,
 * checked here for their type, count and format, and the note, each given up by "Give up"'s own function
 * (giveUpEach()), in its own transaction with the same note. The same permissions as "Give up".
 */
export const giveUpManyAction = staffAction(P, async (ctx, itemIds: string[], note: string): Promise<BulkDone> => {
  const ids = canRead(ctx) && str(note, NOTE_MAX * 4) && (await accountingOn()) ? idsFrom(itemIds, uuid) : null;
  if (ids === null) return NOT_FROM_PAGE;
  const r = await giveUpEach(ids, note, op(ctx));
  if (!r.ok) return r;
  if (r.rows.some((x) => x.outcome === "done")) revalidatePath("/staff", "layout");
  return { ok: true, message: bulkWords(r, "given up"), rows: r.rows, left: r.left };
});
