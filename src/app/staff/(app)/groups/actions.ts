"use server";
import { revalidatePath } from "next/cache";
import { requireStaffActionAlso, staffAction, type StaffCtx } from "@/lib/guards";
import { isUuid } from "@/lib/seasons/ids";
import { bulkWords, eachRow, idsFrom, type BulkDone } from "@/lib/bulk";
import { nowAskedWords } from "@/lib/groups/requirements";
import { GROUP_GONE, GROUP_NAME_MAX, addGroupStudent, createGroup, makeGroupActive, makeGroupInactive, removeGroupStudent, renameGroup } from "@/lib/groups/groups";
import { chooseStudentGroups } from "@/lib/groups/student-groups";

// Keeping the club's groups of students needs the one permission, and Roster.Read, the pages' own (they list every
// family's students, and an answer names a student), checked first and refused as the guard refuses.
const WRITE = "Calendar.Groups.ReadWrite" as const;
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: WRITE });
// A group's name shows on its events, and who is in it decides whose calendar and which requirements a family sees, so
// every page is shown again.
const refresh = () => revalidatePath("/", "layout");

// Each argument is checked here, whatever the type says: it comes from the browser. A value no page sends gets one plain refusal.
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const nameOk = (v: unknown): v is string => typeof v === "string" && v.length <= GROUP_NAME_MAX * 4;

/** Makes a group. Answers with its id, for its page. */
export const createGroupAction = staffAction(WRITE, async (ctx, name: unknown): Promise<Done & { groupId?: string }> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!nameOk(name)) return NOT_FROM_PAGE;
  const r = await createGroup(name, op(ctx));
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: r.message, groupId: r.groupId };
});

export const renameGroupAction = staffAction(WRITE, async (ctx, groupId: unknown, name: unknown): Promise<Done> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!isUuid(groupId) || !nameOk(name)) return NOT_FROM_PAGE;
  const r = await renameGroup(groupId, name, op(ctx));
  if (r.ok) refresh();
  return r;
});

/** Makes a group inactive: offered for nothing new, its upcoming events no longer reaching its families, its requirements still asking its students. */
export const makeGroupInactiveAction = staffAction(WRITE, async (ctx, groupId: unknown): Promise<Done> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!isUuid(groupId)) return NOT_FROM_PAGE;
  const r = await makeGroupInactive(groupId, op(ctx));
  if (r.ok) refresh();
  return r;
});

/** Makes an inactive group active again. */
export const makeGroupActiveAction = staffAction(WRITE, async (ctx, groupId: unknown): Promise<Done> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!isUuid(groupId)) return NOT_FROM_PAGE;
  const r = await makeGroupActive(groupId, op(ctx));
  if (r.ok) refresh();
  return r;
});

/** Takes one student out of the group: the row's own press. */
export const removeGroupStudentAction = staffAction(WRITE, async (ctx, groupId: unknown, studentId: unknown): Promise<Done> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!isUuid(groupId) || !isUuid(studentId)) return NOT_FROM_PAGE;
  const r = await removeGroupStudent(groupId, studentId, op(ctx));
  if (r.ok) refresh();
  return r;
});

/**
 * Add students: each student ticked is added by the one row's press (src/lib/bulk.ts), in its own transaction with its
 * own audit row, so one refused (made inactive since) never undoes another. A group gone stops the rest. One student
 * added alone is answered with what they are now asked for.
 */
export const addGroupStudentsAction = staffAction(WRITE, async (ctx, groupId: unknown, studentIds: unknown): Promise<BulkDone> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  const ids = idsFrom(studentIds, isUuid);
  if (!isUuid(groupId) || !ids) return NOT_FROM_PAGE;
  const o = op(ctx);
  let last: string | null = null;
  const add = async (id: string) => {
    const done = await addGroupStudent(groupId, id, o, ids.length === 1);
    if (done.ok && ids.length === 1) last = nowAskedWords(done.asks.name, done.asks);
    return done;
  };
  const r = await eachRow(ids, (id) => id, add, { stop: (errors) => errors.includes(GROUP_GONE) });
  if (r.rows.some((x) => x.outcome === "done")) refresh();
  return { ok: true, message: last ? `${bulkWords(r, "added")} ${last}` : bulkWords(r, "added"), ...r };
});

/** Nothing, or ids as a page sends them; null for anything else. */
const someIds = (v: unknown): string[] | null => (Array.isArray(v) && v.length === 0 ? [] : idsFrom(v, isUuid));

/** Choose groups, on a family's page: the groups one student joins and leaves, all or nothing. */
export const chooseGroupsAction = staffAction(WRITE, async (ctx, studentId: unknown, join: unknown, leave: unknown): Promise<Done> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  const joins = someIds(join), leaves = someIds(leave);
  if (!isUuid(studentId) || !joins || !leaves) return NOT_FROM_PAGE;
  const out = new Set(leaves.map((id) => id.toLowerCase()));
  if (joins.some((id) => out.has(id.toLowerCase()))) return NOT_FROM_PAGE;
  const r = await chooseStudentGroups(studentId, { join: joins, leave: leaves }, op(ctx));
  if (r.ok) refresh();
  return r;
});
