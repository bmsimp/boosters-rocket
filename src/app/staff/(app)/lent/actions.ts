"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { isUuid } from "@/lib/seasons/ids";
import { addItem, addPieces, changeItem, changePiece, isPieceMove, movePiece, removeItem, removePiece, retireItem, type ItemFields, type PieceFields, type PiecesFields } from "@/lib/lent/items";

const WRITE = "Lent.Items.ReadWrite" as const;
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: WRITE });
const refresh = () => revalidatePath("/staff/lent", "layout");

// Each argument is checked here, whatever the type says: it comes from the browser. A value no page sends gets one plain refusal.
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
/** An object holding each of `keys` as text of a size a form could send, and nothing read beyond them; or null. */
function fieldsOf<K extends string>(v: unknown, keys: readonly K[]): Record<K, string> | null {
  if (typeof v !== "object" || v === null) return null;
  const from = v as Record<string, unknown>, out = {} as Record<K, string>;
  for (const k of keys) { const x = from[k]; if (typeof x !== "string" || x.length > 2000 || x.includes("\0")) return null; out[k] = x; }
  return out;
}
const itemFields = (v: unknown): ItemFields | null => fieldsOf(v, ["name", "sort", "belongsTo", "cost"]);
const piecesFields = (v: unknown): PiecesFields | null => fieldsOf(v, ["from", "to", "size", "serialNumber"]);
const pieceFields = (v: unknown): PieceFields | null => fieldsOf(v, ["size", "serialNumber", "note"]);

/** Adds an item. Answers with its id, for its page. */
export const addItemAction = staffAction(WRITE, async (ctx, fields: unknown): Promise<Done & { itemId?: string }> => {
  const f = itemFields(fields);
  if (!f) return NOT_FROM_PAGE;
  const r = await addItem(f, op(ctx));
  if (r.ok) refresh();
  return r;
});

export const changeItemAction = staffAction(WRITE, async (ctx, itemId: unknown, fields: unknown, started: unknown): Promise<Done> => {
  const f = itemFields(fields), was = itemFields(started);
  if (!isUuid(itemId) || !f || !was) return NOT_FROM_PAGE;
  const r = await changeItem(itemId, f, was, op(ctx));
  if (r.ok) refresh();
  return r;
});

export const retireItemAction = staffAction(WRITE, async (ctx, itemId: unknown): Promise<Done> => {
  if (!isUuid(itemId)) return NOT_FROM_PAGE;
  const r = await retireItem(itemId, op(ctx));
  if (r.ok) refresh();
  return r;
});

/** Takes an item never lent off the list. Its page is gone then, so nothing is read again here: the press goes to the list. */
export const removeItemAction = staffAction(WRITE, async (ctx, itemId: unknown): Promise<Done> =>
  (isUuid(itemId) ? removeItem(itemId, op(ctx)) : NOT_FROM_PAGE));

/** Adds one piece, or up to 200 numbered in a row. */
export const addPiecesAction = staffAction(WRITE, async (ctx, itemId: unknown, fields: unknown): Promise<Done> => {
  const f = piecesFields(fields);
  if (!isUuid(itemId) || !f) return NOT_FROM_PAGE;
  const r = await addPieces(itemId, f, op(ctx));
  if (r.ok) refresh();
  return r;
});

export const changePieceAction = staffAction(WRITE, async (ctx, pieceId: unknown, fields: unknown, started: unknown): Promise<Done> => {
  const f = pieceFields(fields), was = pieceFields(started);
  if (!isUuid(pieceId) || !f || !was) return NOT_FROM_PAGE;
  const r = await changePiece(pieceId, f, was, op(ctx));
  if (r.ok) refresh();
  return r;
});

/** Sets a piece aside for repair, puts it back in use, or retires it. */
export const movePieceAction = staffAction(WRITE, async (ctx, pieceId: unknown, move: unknown): Promise<Done> => {
  if (!isUuid(pieceId) || !isPieceMove(move)) return NOT_FROM_PAGE;
  const r = await movePiece(pieceId, move, op(ctx));
  if (r.ok) refresh();
  return r;
});

/** Takes a piece never lent off the list. Its page is gone then, as an item's is. */
export const removePieceAction = staffAction(WRITE, async (ctx, pieceId: unknown): Promise<Done> =>
  (isUuid(pieceId) ? removePiece(pieceId, op(ctx)) : NOT_FROM_PAGE));
