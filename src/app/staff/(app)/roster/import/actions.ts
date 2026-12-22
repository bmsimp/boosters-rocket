"use server";
import { revalidatePath } from "next/cache";
import { requireStaffActionAlso, staffAction, type StaffCtx } from "@/lib/guards";
import { FILE_COPY, FILE_MAX, GROUP_MAX } from "@/lib/families/import-file";
import { familiesByHand } from "@/plugins";
import { checkImport, saveImportGroup, type GroupAnswer, type Review } from "@/lib/families/import-review";

// Add families from a spreadsheet (issue #259): the check, which saves nothing, and the save of one group of the ticked
// families. Both take the file itself, which the browser keeps, and both need Roster.Read beside the permission that
// changes families, as the Families pages' own actions do. Everything sent is untrusted: its type and size are checked
// here, and what the file says is worked out again by the library.
const P = "Roster.Family.ReadWrite" as const;
const NOT_FROM_PAGE = { ok: false as const, errors: ["That didn't go through. Reload the page and try again."] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: P });

export const checkFileAction = staffAction(P, async (ctx, file: Blob): Promise<{ ok: true; review: Review } | { ok: false; errors: string[] }> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!(file instanceof Blob)) return NOT_FROM_PAGE;
  if (file.size > FILE_MAX) return { ok: false, errors: [FILE_COPY.tooBig] };
  return checkImport(new Uint8Array(await file.arrayBuffer()), op(ctx));
});

export const saveFamiliesAction = staffAction(P, async (ctx, file: Blob, pressId: string, seal: string, ids: string[]): Promise<GroupAnswer> => {
  await requireStaffActionAlso(ctx, "Roster.Read");
  if (!(file instanceof Blob) || file.size > FILE_MAX || typeof pressId !== "string" || !UUID.test(pressId) || typeof seal !== "string" || seal.length > 64
    || !Array.isArray(ids) || ids.length < 1 || ids.length > GROUP_MAX || !ids.every((id) => typeof id === "string" && /^\d{1,7}$/.test(id)) || new Set(ids).size !== ids.length) {
    return { ...NOT_FROM_PAGE, added: { families: 0, students: 0, guardians: 0 }, notAdded: [] };
  }
  const r = await saveImportGroup(new Uint8Array(await file.arrayBuffer()), { pressId, seal, ids }, op(ctx));
  // Books turned on part way: this page is Not found by now, and drawing it again would take the answer's place.
  if (r.added.families > 0 && (await familiesByHand())) revalidatePath("/", "layout");
  return r;
});
