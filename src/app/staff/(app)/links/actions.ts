"use server";
import { revalidatePath } from "next/cache";
import { requireStaffActionAlso, pluginAction, type StaffCtx } from "@/lib/guards";
import { customerAimedAt, leaveUnlinked, LINK_COPY, linkFamilyToCustomer, linkSuggestedEach, reviewCarriedOver, sendAllDifferences, undoLeaveUnlinked, unlinkFamily, type LinkDone } from "@/plugins/quickbooks/links/link-writes";
import { familiesFromCustomers, familyFromCustomer, NO_FAMILY_COPY } from "@/plugins/quickbooks/books/no-family";
import { ASK_MAX, bulkWords, idsFrom, type BulkDone } from "@/lib/bulk";
import { IMPORT_MAX } from "@/plugins/quickbooks/links/mapping";
import { IMPORT_COPY, saveImport } from "@/plugins/quickbooks/links/import-writes";
import { isStatusKey, SEARCH_MAX } from "@/plugins/quickbooks/links/status";
import { isChosen, isGuardianChosen } from "@/plugins/quickbooks/links/stamp";
import { linkGuardian, unlinkGuardian, type GuardianLinkDone } from "@/plugins/quickbooks/links/guardian-links";
import { DETAILS_GONE, loadLinkDetails, type LinkDetails } from "@/plugins/quickbooks/links/link-details";
import { can } from "@/lib/permissions/effective";
import { MOST_EMAIL_REASON } from "@/lib/parents/staff-email-change";
import { isUuid } from "@/lib/seasons/ids";
import { familyPage } from "@/app/staff/(app)/family-pages";
import { sendToBooks, takeFromBooks, type SendAsk } from "@/plugins/quickbooks/writes/writes";
import { isContactField, sendContact, takeContact, takeContactEmail } from "@/plugins/quickbooks/links/contact-writes";
import { getShape } from "@/plugins/quickbooks/books/shape";
import { whoseDetails } from "@/lib/parents/my-family";

// The accounting links screen's presses (stage 4's slice M3a; src/plugins/quickbooks/links/link-writes.ts): Confirm (a Suggested
// row's customer, a Several possible row's candidate, or one picked from the customers no family is linked to), Leave
// unlinked and Undo; since slice M3a2, Confirm this link (a carried-over link
// confirmed as reviewed); since slice M3b, Unlink from the books; since slice M3c, Link this guardian and Unlink this
// guardian (src/plugins/quickbooks/links/guardian-links.ts); since slice M4a, Take QuickBooks' into the app; since slice M6,
// "Create a family from this" (moved here from Reconciliation) and Make these families, the reviewed import. Each needs the
// linking permission, Accounting.Link.ReadWrite (not Admin-only), and also
// Roster.Read, the page's own, checked here first and refused as the guard refuses (requireStaffActionAlso()). A server
// action can be called with any values, not only the ones its page sends: each argument is checked here for its type
// and size, and everything about the family, the customer and the students is checked again in the library, under the
// roster lock. Every answer shows the screen again as it is now.
const P = "Accounting.Link.ReadWrite" as const;
const NOT_FROM_PAGE: LinkDone = { ok: false, errors: [LINK_COPY.notFromPage] };
const NO_FAMILY_NOT_FROM_PAGE: LinkDone = { ok: false, errors: [NO_FAMILY_COPY.notFromPage] };
const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const ID_MAX = 64, TAG_MAX = 64, STAMP_MAX = 64;
// A reason staff give for a change by link: at most what the person's page takes (issue #192's MOST_EMAIL_REASON).
const TEXT_MAX = MOST_EMAIL_REASON;
// A customer id of the books as a page sends one: digits (the library checks isQboId() again).
const digits = (v: unknown): v is string => typeof v === "string" && /^\d{1,19}$/.test(v);
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: P, staffUserId: ctx.staffUserId });
const again = () => revalidatePath("/staff/links");

export const confirmLinkAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, familyId: string, customerId: string, chosen: string, rosterTag: string, stamp: string): Promise<LinkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!str(familyId, ID_MAX) || !str(customerId, ID_MAX) || !isChosen(chosen) || !str(rosterTag, TAG_MAX) || !str(stamp, STAMP_MAX)) return NOT_FROM_PAGE;
  const r = await linkFamilyToCustomer({ familyId, customerId, chosen, stamp }, rosterTag, op(ctx));
  // A link changes the family's page, the Families pages, Balances and every staff page that lists families.
  if (r.ok) revalidatePath("/", "layout");
  else again();
  return r;
});

/** What Show details answers: the one family's comparison, or one sentence for an id the screen doesn't list now. */
export type DetailsDone = { ok: true; message: string; details: LinkDetails } | { ok: false; errors: string[] };

/**
 * Show details (the links redesign of 2026-11-27): the family's app id, and nothing else. A read of one family's
 * contact details, so the library audits it before answering; an id that isn't a family the screen lists gets the one
 * refusal, with nothing read of it.
 */
export const linkDetailsAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, familyId: string): Promise<DetailsDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!str(familyId, ID_MAX)) return { ok: false, errors: [DETAILS_GONE] };
  // Issue #191: the contact presses drawn only for someone who may press them (each press checks again).
  const may = { details: can(ctx.effective, await detailsPermission()), emailTake: can(ctx.effective, "Roster.Family.ReadWrite") && can(ctx.effective, "Parents.ReadWrite") };
  const details = await loadLinkDetails(familyId, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: P, may });
  return details === null ? { ok: false, errors: [DETAILS_GONE] } : { ok: true, message: "", details };
});

/**
 * The permission that changes a phone and a mailing address on their own page (issue #191's "Who may press"): a
 * person's (Parents.ReadWrite) in books with a parent type, a family's (Roster.Family.ReadWrite) in books with none.
 */
const detailsPermission = async () => (whoseDetails(await getShape()) === "person" ? "Parents.ReadWrite" as const : "Roster.Family.ReadWrite" as const);
const guardianArg = (v: unknown): v is string => v === "" || isUuid(v);

/**
 * Send the app's to QuickBooks for a contact difference in Show details (issue #191): the family's app id, the guardian
 * row's id ("" for the family's own phone or address), the field and the stamp Show details sealed it with. It needs the
 * linking permission and Roster.Read, and the permission that changes those details on their own page, checked first
 * and refused as the guard refuses. The library works the difference out again and queues the one record's change.
 */
export const sendContactAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, familyId: string, guardianId: string, field: string, stamp: string): Promise<LinkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  const permission = await detailsPermission();
  await requireStaffActionAlso(ctx, permission);
  if (!isUuid(familyId) || !guardianArg(guardianId) || !isContactField(field) || !str(stamp, STAMP_MAX)) return NOT_FROM_PAGE;
  const r = await sendContact({ familyId, guardianId: guardianId === "" ? null : guardianId, field, stamp }, { actor: op(ctx).actor, ip: ctx.ip, permission: P, staffUserId: ctx.staffUserId });
  // A change queued shows on Reconciliation and the family's pages.
  if (r.ok) revalidatePath("/", "layout");
  else again();
  return r;
});

/**
 * Take QuickBooks' into the app for a phone or a mailing address in Show details (issue #191): the same arguments and
 * permissions as Send. The books' value is saved into the portal's own details by the one save, audited there, under
 * the permission that changes those details; the parent is not told.
 */
export const takeContactAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, familyId: string, guardianId: string, field: string, stamp: string): Promise<LinkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  const permission = await detailsPermission();
  await requireStaffActionAlso(ctx, permission);
  if (!isUuid(familyId) || !guardianArg(guardianId) || !(field === "phone" || field === "address") || !str(stamp, STAMP_MAX)) return NOT_FROM_PAGE;
  const r = await takeContact({ familyId, guardianId: guardianId === "" ? null : guardianId, field, stamp }, { actor: op(ctx).actor, ip: ctx.ip, permission, staffUserId: ctx.staffUserId });
  if (r.ok) revalidatePath("/", "layout");
  else again();
  return r;
});

/**
 * Take QuickBooks' into the app for an email in Show details (issue #191): issue #192's staff change of a sign-in email,
 * filled in with the one address the books hold. The family's app id, the guardian row's id, the stamp, the way the
 * page showed (`at_once` or `by_link`), and by link the reason and the call-back tick. It needs what that change needs
 * on the person's page (Roster.Family.ReadWrite and Parents.ReadWrite; at Strict, for someone who has set up, the
 * Admin-only reset's, which the change decides under its locks), with the linking permission and Roster.Read.
 */
export const takeContactEmailAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, familyId: string, guardianId: string, stamp: string, mode: string,
  reason: string, calledBack: boolean): Promise<LinkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  await requireStaffActionAlso(ctx, "Roster.Family.ReadWrite");
  await requireStaffActionAlso(ctx, "Parents.ReadWrite");
  if (!isUuid(familyId) || !isUuid(guardianId) || !str(stamp, STAMP_MAX) || !(mode === "at_once" || mode === "by_link") || typeof reason !== "string" || reason.length > TEXT_MAX
    || typeof calledBack !== "boolean") return NOT_FROM_PAGE;
  const r = await takeContactEmail({ familyId, guardianId, field: "email", stamp, mode, reason, calledBack },
    { actor: op(ctx).actor, ip: ctx.ip, permission: "Roster.Family.ReadWrite", mayReset: can(ctx.effective, "Parents.SignInReset.ReadWrite") });
  if (r.ok) revalidatePath("/", "layout");
  else again();
  return r;
});

export const leaveUnlinkedAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, familyId: string, rosterTag: string): Promise<LinkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!str(familyId, ID_MAX) || !str(rosterTag, TAG_MAX)) return NOT_FROM_PAGE;
  const r = await leaveUnlinked(familyId, rosterTag, op(ctx));
  again();
  return r;
});

export const undoLeaveUnlinkedAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, familyId: string, rosterTag: string): Promise<LinkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!str(familyId, ID_MAX) || !str(rosterTag, TAG_MAX)) return NOT_FROM_PAGE;
  const r = await undoLeaveUnlinked(familyId, rosterTag, op(ctx));
  again();
  return r;
});

/** Confirm this link (slice M3a2): the family's app id, its carried-over family link's id, the roster tag and the stamp. */
export const reviewLinkAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, familyId: string, linkId: string, rosterTag: string, stamp: string): Promise<LinkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!str(familyId, ID_MAX) || !str(linkId, ID_MAX) || !str(rosterTag, TAG_MAX) || !str(stamp, STAMP_MAX)) return NOT_FROM_PAGE;
  const r = await reviewCarriedOver({ familyId, linkId, stamp }, rosterTag, op(ctx));
  again();
  return r;
});

/**
 * Unlink from the books (slice M3b): the family's app id, its family link's id, the roster tag and the stamp. No
 * customer or student comes from the browser: the library reads the links again under the roster lock.
 */
export const unlinkAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, familyId: string, linkId: string, rosterTag: string, stamp: string): Promise<LinkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!str(familyId, ID_MAX) || !str(linkId, ID_MAX) || !str(rosterTag, TAG_MAX) || !str(stamp, STAMP_MAX)) return NOT_FROM_PAGE;
  const r = await unlinkFamily({ familyId, linkId, stamp }, rosterTag, op(ctx));
  // An unlink changes the family's page, the Families pages, Balances and every staff page that lists families.
  if (r.ok) revalidatePath("/", "layout");
  else again();
  return r;
});

/** A guardian press's answer, its family's page shown again on success: the family's id stays on the server. */
const shownAgain = (r: GuardianLinkDone): LinkDone => {
  again();
  if (!r.ok) return r;
  if ("familyId" in r) revalidatePath(familyPage(r.familyId));
  return { ok: true, message: r.message };
};

/**
 * Link this guardian (slice M3c): the guardian row's id, the Parent customer chosen from its row's candidates, how it was
 * chosen (`suggested` or `picked`), the roster tag and the stamp. The library works the row's candidates out again
 * under the roster lock.
 */
export const linkGuardianAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, guardianId: string, customerId: string, chosen: string, rosterTag: string, stamp: string): Promise<LinkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!isUuid(guardianId) || !str(customerId, ID_MAX) || !/^\d{1,19}$/.test(customerId) || !isGuardianChosen(chosen) || !str(rosterTag, TAG_MAX) || !str(stamp, STAMP_MAX)) return NOT_FROM_PAGE;
  return shownAgain(await linkGuardian({ guardianId, customerId, chosen, stamp }, rosterTag, op(ctx)));
});

/** Unlink this guardian (slice M3c): the guardian row's id, its link's id, the roster tag and the stamp. */
export const unlinkGuardianAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, guardianId: string, linkId: string, rosterTag: string, stamp: string): Promise<LinkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!isUuid(guardianId) || !isUuid(linkId) || !str(rosterTag, TAG_MAX) || !str(stamp, STAMP_MAX)) return NOT_FROM_PAGE;
  return shownAgain(await unlinkGuardian({ guardianId, linkId, stamp }, rosterTag, op(ctx)));
});

/**
 * Take QuickBooks' into the app (slice M4a): what the row's difference takes (`name`, `inactive` or `place`, and since
 * slice M4b `active`), the kind of record (`family` or `student`; a place is always a student's), the record's app id,
 * the roster tag and the stamp sealing the value the row showed. The linking permission and the page's Roster.Read
 * settle it (the owner's choice 6, as recommended): nothing is sent to the books but the buy-out void a student's move
 * brings, as any move's, and the library works the value out again under the roster lock. A record made active again
 * holds its family's sign-ins, which only Roster.Family.ReadWrite releases (releaseSigninHoldAction(), ../parents/actions.ts).
 */
export const takeDifferenceAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, field: string, kind: string, recordId: string, rosterTag: string, stamp: string): Promise<LinkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!(field === "name" || field === "inactive" || field === "active" || field === "place") || !(kind === "family" || kind === "student") || (field === "place" && kind !== "student")
    || !str(recordId, ID_MAX) || !str(rosterTag, TAG_MAX) || !str(stamp, STAMP_MAX)) return NOT_FROM_PAGE;
  const r = await takeFromBooks(field === "place" ? { field, studentId: recordId, stamp } : { field, kind, recordId, stamp }, rosterTag, op(ctx));
  // A name, a record made inactive or active again, or a student moved changes the Families pages, Balances and the family's pages.
  if (r.ok) revalidatePath("/", "layout");
  else again();
  return r;
});

/**
 * Send the app's to QuickBooks (slice M5a): what the row's difference sends (`name`, `inactive` or `place`), the kind
 * of record (`family` or `student`; a place is always a student's), the record's app id, the roster tag and the stamp
 * sealing the value the row showed. It sends the portal's value over the books', so it needs Roster.Family.ReadWrite
 * too, the permission that changes families (the owner's choice 6, which he confirmed on 2026-11-21, as
 * "Create in QuickBooks and link" needs both), checked here first with the page's Roster.Read and refused as the guard
 * refuses. A balance that stops a make-inactive is said with its amount only for a holder of Finance.Balance.Read, as on
 * a family's page. The library works the value out again under the roster lock, and sends through today's writes alone.
 * Since slice M3c4 a guardian's (`guardian_name` or `guardian_inactive`, only with the kind `guardian`, the record a
 * guardian row's id), under the same three permissions: nothing of the person changes, so not Parents.ReadWrite.
 */
export const sendDifferenceAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, field: string, kind: string, recordId: string, rosterTag: string, stamp: string): Promise<LinkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  await requireStaffActionAlso(ctx, "Roster.Family.ReadWrite");
  if (!str(recordId, ID_MAX) || !str(rosterTag, TAG_MAX) || !str(stamp, STAMP_MAX)) return NOT_FROM_PAGE;
  let ask: SendAsk;
  if (field === "guardian_name" || field === "guardian_inactive") {
    if (kind !== "guardian") return NOT_FROM_PAGE;
    ask = { field, guardianId: recordId, stamp };
  } else {
    if (!(field === "name" || field === "inactive" || field === "place") || !(kind === "family" || kind === "student") || (field === "place" && kind !== "student")) return NOT_FROM_PAGE;
    ask = field === "place" ? { field, studentId: recordId, stamp } : { field, kind, recordId, stamp };
  }
  const { changed, ...r } = await sendToBooks(ask, rosterTag, { ...op(ctx), showAmounts: can(ctx.effective, "Finance.Balance.Read") });
  // A name, a student's family or an inactive record sent changes the Families pages, Reconciliation and the family's
  // pages; since slice M5b a layered family's make-inactive stopped part way may have changed them too (`changed`, as
  // the family page's own action revalidates on it), and `changed` itself stays on the server.
  if (r.ok || changed === true) revalidatePath("/", "layout");
  else again();
  return r;
});

/**
 * "Create a family from this", in the screen's part for the customers no family is linked to (since slice M6; stage 3's
 * slice 10 put it on Reconciliation): src/plugins/quickbooks/books/no-family.ts. It needs the linking permission and also Roster.Read,
 * the page's own, and takes one value, the customer's QuickBooks id, checked here for its type and size and in the
 * library for its digits; everything about the customer is checked again there, under the roster lock. It refuses a
 * customer this screen aims at a family the portal has (customerAimedAt(), passed in: no-family.ts may not import this
 * screen's modules).
 */
export const familyFromCustomerAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, customerQboId: string): Promise<LinkDone> => {
  if (!can(ctx.effective, "Roster.Read") || typeof customerQboId !== "string" || customerQboId.length === 0 || customerQboId.length > ID_MAX) return NO_FAMILY_NOT_FROM_PAGE;
  const r = await familyFromCustomer(customerQboId, { ...op(ctx), mayChangeFamilies: can(ctx.effective, "Roster.Family.ReadWrite") }, customerAimedAt);
  // The new family shows on the Families pages and every staff page that lists families; a refusal shows the screen again
  // as it is now, the row of a customer meant for a family the portal has with its words and link.
  if (r.ok) revalidatePath("/", "layout");
  else again();
  return r;
});

/**
 * Make these families, the reviewed import's press (slice M6; src/plugins/quickbooks/links/import-writes.ts): the roster tag and the
 * stamp sealing the whole list the review showed (bound by the page), then the customer ids the review left ticked and
 * how many (sent by its form). It gives each
 * guardian a family's sign-in, so it needs the permission that changes families too (the lead's decision 3), with the
 * page's Roster.Read, checked first and refused as the guard refuses. Every argument is checked again in the library,
 * which works the proposal out again under the roster lock.
 */
export const saveImportAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, rosterTag: string, stamp: string, customerIds: string[], count: number): Promise<LinkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  await requireStaffActionAlso(ctx, "Roster.Family.ReadWrite");
  if (!Array.isArray(customerIds) || customerIds.length > IMPORT_MAX || !customerIds.every((id) => str(id, ID_MAX)) || typeof count !== "number"
    || !str(rosterTag, TAG_MAX) || !str(stamp, STAMP_MAX)) return { ok: false, errors: [IMPORT_COPY.notFromPage] };
  const r = await saveImport({ customerIds, count, stamp }, rosterTag, op(ctx));
  // New families show on the Families pages and every staff page that lists families.
  if (r.ok) revalidatePath("/", "layout");
  else again();
  return r.ok ? { ok: true, message: r.message } : r;
});

/**
 * Send the app's for all (slice M5b): the filter as the page parsed it (its status key, "" for none, and its search),
 * how many sends it showed, the roster tag and the stamp sealing them. It needs what a single send needs (the linking
 * permission, Roster.Read and Roster.Family.ReadWrite: the owner's choice 6, which he confirmed on 2026-11-21),
 * checked first and refused as the guard refuses. No record, customer or value comes from the browser: the
 * library works the sends out again under the roster lock, queues them all or none, and sends nothing at the press.
 */
export const sendAllAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, status: string, q: string, count: number, rosterTag: string, stamp: string): Promise<LinkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  await requireStaffActionAlso(ctx, "Roster.Family.ReadWrite");
  if (typeof status !== "string" || !(status === "" || isStatusKey(status)) || typeof q !== "string" || q.length > SEARCH_MAX || typeof count !== "number" || !Number.isInteger(count)
    || count < 1 || !str(rosterTag, TAG_MAX) || !str(stamp, STAMP_MAX)) return NOT_FROM_PAGE;
  // More than SEND_ALL_MAX is refused by the library, in words that say to narrow the list.
  const r = await sendAllDifferences({ status, q, count, stamp }, rosterTag, op(ctx));
  // Names and students' families queued change Reconciliation and the family's pages (each item is listed there).
  if (r.ok) revalidatePath("/", "layout");
  else again();
  return r;
});

/**
 * Link to their suggested families, the bulk press on the Families list's selection (src/lib/bulk.ts): the roster tag,
 * then for each row ticked its family's app id, its suggested customer and the row's own stamp, as the row's Confirm
 * binds them. The same permissions as Confirm, checked first; every argument checked here for its type and size, and
 * every row again in the library by Confirm's own write (linkSuggestedEach()), each in its own transaction.
 */
export const linkSuggestedManyAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, rosterTag: string, asks: { familyId: string; customerId: string; stamp: string }[]): Promise<BulkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!str(rosterTag, TAG_MAX) || !Array.isArray(asks) || asks.length === 0 || asks.length > ASK_MAX
    || !asks.every((a) => typeof a === "object" && a !== null && isUuid(a.familyId) && digits(a.customerId) && str(a.stamp, STAMP_MAX))) return NOT_FROM_PAGE;
  // Each family once, as it was first sent.
  const ids = idsFrom(asks.map((a) => a.familyId), () => true)!;
  const once = ids.map((id) => asks.find((a) => a.familyId === id)!).map((a) => ({ familyId: a.familyId, customerId: a.customerId, stamp: a.stamp }));
  const r = await linkSuggestedEach(once, rosterTag, op(ctx));
  // A link changes the family's page, the Families pages, Balances and every staff page that lists families.
  if (r.rows.some((x) => x.outcome === "done")) revalidatePath("/", "layout");
  else again();
  return { ok: true, message: bulkWords(r, "linked"), ...r };
});

/**
 * Create families, the bulk "Create a family from this" on the selection of the customers no family is linked to: the
 * customer ids ticked, checked here for their type, count and digits, each made a family by the single press's own
 * function (familiesFromCustomers()), in its own transaction. The same permissions as the single press.
 */
export const familiesFromCustomersAction = pluginAction("quickbooks", P, async (ctx: StaffCtx, customerIds: string[]): Promise<BulkDone> => {
  if (!can(ctx.effective, "Roster.Read")) return NO_FAMILY_NOT_FROM_PAGE;
  const ids = idsFrom(customerIds, digits);
  if (ids === null) return NO_FAMILY_NOT_FROM_PAGE;
  const r = await familiesFromCustomers(ids, { ...op(ctx), mayChangeFamilies: can(ctx.effective, "Roster.Family.ReadWrite") }, customerAimedAt);
  if (r.rows.some((x) => x.outcome === "done")) revalidatePath("/", "layout");
  else again();
  return { ok: true, message: bulkWords(r, r.rows.filter((x) => x.outcome === "done").length === 1 ? "family made" : "families made"), ...r };
});
