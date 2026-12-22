"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { moveClubFile, removeClubFile, renameClubFile, type FilesOp } from "@/lib/files/club-staff";
import { isUuid } from "@/lib/seasons/ids";

// The presses on Files whose words fit an action; a file's bytes go through ./upload/route.ts.
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const by = (ctx: StaffCtx): FilesOp => ({ staffUserId: ctx.staffUserId, actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
const saved = (r: Done): Done => { if (r.ok) revalidatePath("/staff/files"); return r; };

/** Changes the name families see; `revision` is the file's as the page had it. */
export const renameFileAction = staffAction("Files.Club.ReadWrite", async (ctx, id: unknown, revision: unknown, name: unknown): Promise<Done> => {
  if (!isUuid(id) || !Number.isSafeInteger(revision) || typeof name !== "string" || name.length > 1000) return NOT_FROM_PAGE;
  return saved(await renameClubFile({ ...by(ctx), id, revision: revision as number, name }));
});

/** Moves a file one place up or down. */
export const moveFileAction = staffAction("Files.Club.ReadWrite", async (ctx, id: unknown, way: unknown): Promise<Done> => {
  if (!isUuid(id) || (way !== "up" && way !== "down")) return NOT_FROM_PAGE;
  return saved(await moveClubFile({ ...by(ctx), id, way }));
});

/** Removes a file for good. */
export const removeFileAction = staffAction("Files.Club.ReadWrite", async (ctx, id: unknown): Promise<Done> => {
  if (!isUuid(id)) return NOT_FROM_PAGE;
  return saved(await removeClubFile({ ...by(ctx), id }));
});

/**
 * Brings the list back after an upload, which is no action, so its answer can't carry the page. A refresh asked for by
 * the browser is dropped when a Drawer closes (Next.js puts Back ahead of it); an action that revalidated is not.
 */
export const readFilesAgainAction = staffAction("Files.Club.ReadWrite", async (): Promise<void> => { revalidatePath("/staff/files"); });
