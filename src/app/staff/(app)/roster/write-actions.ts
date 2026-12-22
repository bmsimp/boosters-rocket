"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import type { AddResult as WriteResult, PortalChange } from "@/plugins/types";
import { NAME_MAX } from "@/lib/families/names";
import { accountingOn, familiesByHand } from "@/plugins";
import { howToAdd } from "@/lib/families/how-to-add";
import { changeByHand, makeActiveByHand, moveByHand, type ActiveAgainAsk, type ByHandChange } from "@/lib/families/by-hand";
import { RETURNING_MAX } from "@/lib/families/active-again";

// Staff changes to the portal's own families from the Families pages: an add, a rename, a make-inactive or a make-active
// of a record with no link, and a move, each the books' way while an accounting plugin is on (its `families.howToAdd` and
// `families.howToChange`) and the core's by hand otherwise. The changes in QuickBooks are its plugin's
// (src/plugins/quickbooks/families/write-actions.ts).
// Each action needs Roster.Family.ReadWrite, and also Roster.Read, the pages' own permission: the forms show only to
// staff who hold both. A server action can be called with any values, not only the ones its page sends, so each
// argument is checked here, and every id again where the change is made: by hand, or by the books under their lock.
const P = "Roster.Family.ReadWrite" as const;
const NOT_FROM_PAGE = { ok: false as const, errors: ["That didn't go through. Reload the page and try again."] };
const ID_MAX = 64, TAG_MAX = 64;
const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const id = (v: unknown): v is string => str(v, ID_MAX) && v.length > 0;
const tag = (v: unknown): v is string => str(v, TAG_MAX) && v.length > 0;
// A name is checked for its rules in the library; here only that it is text of a size a page could send.
const name = (v: unknown): v is string => str(v, NAME_MAX * 4);
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
// A balance that stops a change is said with its amount only to staff who may see money (Finance.Balance.Read).
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: P, staffUserId: ctx.staffUserId,
  showAmounts: can(ctx.effective, "Finance.Balance.Read") });
// The pages are Roster.Read's: someone who can change the roster but not see it is refused like anyone without the permission.
const canRead = (ctx: StaffCtx) => can(ctx.effective, "Roster.Read");

/**
 * With no books (no accounting plugin on: docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 2),
 * every change below is the portal's own, saved by hand and sent nowhere (src/lib/families/by-hand.ts), whatever
 * links a record kept: the records stand alone. Null while the club keeps books, and the action goes on as today.
 */
async function byHand(ctx: StaffCtx, change: ByHandChange): Promise<WriteResult | null> {
  if (!(await familiesByHand())) return null;
  const r = await changeByHand(change, { actor: op(ctx).actor, ip: ctx.ip, permission: P });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

/** Who may send a family's create to QuickBooks and link it: the linking permission (the owner's decision of 2026-11-18). */
const mayLink = (ctx: StaffCtx) => can(ctx.effective, "Accounting.Link.ReadWrite");

/**
 * A new family, or a new member in a flat club (`typeQboId`: the member type staff chose, when the club has several),
 * made as the club's books make one (howToAdd(): stage 5's slice P2): with QuickBooks, the portal's own record first
 * (stage 3's slice 9d, addFamily()), sent to QuickBooks only for a staff member who may link families to accounting;
 * with no books, the record alone.
 */
export const createAction = staffAction(P, async (ctx, rosterTag: string, role: "family" | "member", newName: string, typeQboId?: string | null): Promise<WriteResult> => {
  const type = typeQboId ?? null; // a form for a family, bound to fewer arguments, leaves it out
  if (!canRead(ctx) || !tag(rosterTag) || (role !== "family" && role !== "member") || !name(newName) || (type !== null && !id(type))) return NOT_FROM_PAGE;
  const r = await (await howToAdd()).family({ role, name: newName, typeQboId: type }, rosterTag, { ...op(ctx), mayLink: mayLink(ctx) });
  if (r.ok) revalidatePath("/", "layout");
  return r;
});

/** A change to a family with no link, or to a student with none, saved in the portal only (changeInPortal()). */
async function inPortal(ctx: StaffCtx, ask: PortalChange, rosterTag: string): Promise<WriteResult> {
  const books = (await accountingOn())?.slots["families.howToChange"];
  if (!books) return NOT_FROM_PAGE;
  const r = await books.inPortal(ask, rosterTag, op(ctx));
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

/**
 * A student added to a family, as the club's books add one (howToAdd(): stage 5's slice P2): with QuickBooks, to a
 * family with no link the portal's own record only, and to a linked family the record first, then made in QuickBooks
 * (addStudentToLinked()), the form pressed deciding which, as before; with no books, the record alone. Both of the
 * family page's forms send it here, the family's app id, a uuid, never its customer's.
 */
async function addStudent(ctx: StaffCtx, rosterTag: string, familyId: string, newName: string, asLinked: boolean): Promise<WriteResult> {
  if (!canRead(ctx) || !tag(rosterTag) || !uuid(familyId) || !name(newName)) return NOT_FROM_PAGE;
  const r = await (await howToAdd()).student(familyId, newName, rosterTag, { ...op(ctx), mayLink: mayLink(ctx), asLinked });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

/** A student added to a family with no link: the portal's own record only. */
export const addStudentHereAction = staffAction(P, async (ctx, rosterTag: string, familyId: string, newName: string): Promise<WriteResult> =>
  addStudent(ctx, rosterTag, familyId, newName, false));

/** A family with no link, or a student with none, renamed in the portal only. */
export const renameHereAction = staffAction(P, async (ctx, rosterTag: string, kind: "family" | "student", recordId: string, newName: string): Promise<WriteResult> => {
  if (!canRead(ctx) || !tag(rosterTag) || (kind !== "family" && kind !== "student") || !uuid(recordId) || !name(newName)) return NOT_FROM_PAGE;
  const here = await byHand(ctx, kind === "family" ? { op: "rename_family", familyId: recordId, name: newName } : { op: "rename_student", studentId: recordId, name: newName });
  if (here) return here;
  return inPortal(ctx, kind === "family" ? { op: "rename_family", familyId: recordId, name: newName } : { op: "rename_student", studentId: recordId, name: newName }, rosterTag);
});

/** A family with no link (with its active students), or a student with none, made inactive in the portal only: no balance to read. */
export const deactivateHereAction = staffAction(P, async (ctx, rosterTag: string, kind: "family" | "student", recordId: string): Promise<WriteResult> => {
  if (!canRead(ctx) || !tag(rosterTag) || (kind !== "family" && kind !== "student") || !uuid(recordId)) return NOT_FROM_PAGE;
  const here = await byHand(ctx, kind === "family" ? { op: "deactivate_family", familyId: recordId } : { op: "deactivate_student", studentId: recordId });
  if (here) return here;
  return inPortal(ctx, kind === "family" ? { op: "deactivate_family", familyId: recordId } : { op: "deactivate_student", studentId: recordId }, rosterTag);
});

/** A record made active again, by hand with no books, and otherwise the books' way for one with no link. */
async function makeActive(ctx: StaffCtx, rosterTag: string, ask: ActiveAgainAsk, inBooks: PortalChange): Promise<WriteResult> {
  if (!(await familiesByHand())) return inPortal(ctx, inBooks, rosterTag);
  const r = await makeActiveByHand(ask, { actor: op(ctx).actor, ip: ctx.ip, permission: P });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

/** An inactive family made active again with the students ticked (issue #254); `newName`, the free name offered when another active family has its own. */
export const activateFamilyAction = staffAction(P, async (ctx, rosterTag: string, familyId: string, studentIds: string[], newName: string | null): Promise<WriteResult> => {
  if (!canRead(ctx) || !tag(rosterTag) || !uuid(familyId) || !Array.isArray(studentIds) || studentIds.length > RETURNING_MAX || !studentIds.every(uuid)
    || (newName !== null && !name(newName))) return NOT_FROM_PAGE;
  return makeActive(ctx, rosterTag, { familyId, studentIds, name: newName }, { op: "activate_family", familyId, studentIds, name: newName });
});

/** An inactive student of an active family made active again, alone (issue #254). */
export const activateStudentAction = staffAction(P, async (ctx, rosterTag: string, studentId: string): Promise<WriteResult> => {
  if (!canRead(ctx) || !tag(rosterTag) || !uuid(studentId)) return NOT_FROM_PAGE;
  return makeActive(ctx, rosterTag, { studentId }, { op: "activate_student", studentId });
});

/**
 * A student added to a linked family (stage 3's slice 9e): the portal's own record first, then made in QuickBooks
 * (addStudentToLinked()). The page sends the family's app id, a uuid, never its customer's.
 */
export const addStudentAction = staffAction(P, async (ctx, rosterTag: string, familyId: string, newName: string): Promise<WriteResult> =>
  addStudent(ctx, rosterTag, familyId, newName, true));

/**
 * A student moved to another of the portal's own families (stage 3's slice 9f): saved in the portal first, with what
 * follows a move, then sent to QuickBooks for a linked student (moveStudent()). The page sends the student's and the
 * family's app ids, uuids, and no version and no QuickBooks id.
 */
export const moveAction = staffAction(P, async (ctx, rosterTag: string, studentId: string, toFamilyId: string): Promise<WriteResult> => {
  if (!canRead(ctx) || !tag(rosterTag) || !uuid(studentId) || !uuid(toFamilyId)) return NOT_FROM_PAGE;
  if (await familiesByHand()) {
    const here = await moveByHand(studentId, toFamilyId, { actor: op(ctx).actor, ip: ctx.ip, permission: P });
    if (here.ok) revalidatePath("/", "layout");
    return here;
  }
  const books = (await accountingOn())?.slots["families.howToChange"];
  if (!books) return NOT_FROM_PAGE;
  const r = await books.move(studentId, toFamilyId, rosterTag, op(ctx));
  if (r.ok) revalidatePath("/", "layout");
  return r;
});
