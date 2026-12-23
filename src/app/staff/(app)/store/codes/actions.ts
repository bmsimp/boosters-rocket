"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { isUuid } from "@/lib/seasons/ids";
import { changeCode, endCode, makeCode, type CodeInput } from "@/lib/store/staff-codes";

// Discount codes' presses (docs/superpowers/specs/2026-12-22-store-discount-codes-design.md, section 3). Each argument is
// checked here, whatever its type says; what a code may be, and which items it may be for, is checked by the library.
const CODES = "Store.Codes.ReadWrite" as const;
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: CODES });
const refresh = () => { revalidatePath("/staff/store/codes"); revalidatePath("/store", "layout"); };

/** The form's fields and no others, copied out; null for anything the page doesn't send. */
function fields(v: unknown): CodeInput | null {
  if (typeof v !== "object" || v === null) return null;
  const { words, kind, off, itemIds, endsOn, usesMax, onceEach } = v as Record<string, unknown>;
  const text = (t: unknown): t is string => typeof t === "string" && t.length <= 100;
  if (!text(words) || !text(off) || !text(endsOn) || !text(usesMax) || (kind !== "amount" && kind !== "percent") || typeof onceEach !== "boolean") return null;
  if (itemIds !== null && !(Array.isArray(itemIds) && itemIds.length <= 1000 && itemIds.every(isUuid))) return null;
  return { words, kind, off, itemIds: itemIds as string[] | null, endsOn, usesMax, onceEach };
}

/** Makes a code. */
export const makeCodeAction = staffAction(CODES, async (ctx, raw: unknown): Promise<Done> => {
  const input = fields(raw);
  if (!input) return NOT_FROM_PAGE;
  const r = await makeCode(input, ctx.staffUserId, op(ctx));
  if (r.ok) refresh();
  return r;
});

/** Changes a running code. */
export const changeCodeAction = staffAction(CODES, async (ctx, id: unknown, raw: unknown): Promise<Done> => {
  const input = fields(raw);
  if (!isUuid(id) || !input) return NOT_FROM_PAGE;
  const r = await changeCode(id, input, op(ctx));
  if (r.ok) refresh();
  return r;
});

/** Ends a running code now. */
export const endCodeAction = staffAction(CODES, async (ctx, id: unknown): Promise<Done> => {
  if (!isUuid(id)) return NOT_FROM_PAGE;
  const r = await endCode(id, op(ctx));
  if (r.ok) refresh();
  return r;
});
