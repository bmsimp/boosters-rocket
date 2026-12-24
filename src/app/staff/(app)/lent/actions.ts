"use server";
import { revalidatePath } from "next/cache";
import { PRESS_MAX, bulkWords, eachRow, idsFrom, type BulkDone } from "@/lib/bulk";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { isUuid } from "@/lib/seasons/ids";
import { isCalendarDate } from "@/lib/seasons/progress";
import { lendPieces, undoLend, type HandOutAnswer, type HandOutBox, type HandOutPress } from "@/lib/lent/hand-out";
import { addItem, addPieces, changeItem, changePiece, isPieceMove, movePiece, removeItem, removePiece, retireItem, type ItemFields, type PieceFields, type PiecesFields } from "@/lib/lent/items";
import { askFamilyToPay, markLost, putBackInUse, type AskFields } from "@/lib/lent/lost";
import { HAND_OUT_MAX } from "@/lib/lent/rules";
import { backByWrong, changeBackBy, isMoment, takeBack, undoTakeBack } from "@/lib/lent/take-back";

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
const askFields = (v: unknown): AskFields | null => fieldsOf(v, ["title", "amount", "stepId"]);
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

/** Marks a lent piece as lost, by its loan. Nothing is charged. */
export const markLostAction = staffAction(WRITE, async (ctx, loanId: unknown): Promise<Done> => {
  if (!isUuid(loanId)) return NOT_FROM_PAGE;
  const r = await markLost(loanId, op(ctx));
  if (r.ok) refresh();
  return r;
});

/** Puts a lost piece back in use, by the loan it was lost on. */
export const putBackInUseAction = staffAction(WRITE, async (ctx, loanId: unknown): Promise<Done> => {
  if (!isUuid(loanId)) return NOT_FROM_PAGE;
  const r = await putBackInUse(loanId, op(ctx));
  if (r.ok) refresh();
  return r;
});

/**
 * Asks the family of the student who lost a piece to pay for it, by the loan. It makes a payment in the season, so its
 * permission is the season's, and the person must be able to see the piece too.
 */
export const askToPayAction = staffAction("Season.Steps.ReadWrite", async (ctx, loanId: unknown, fields: unknown): Promise<Done> => {
  const f = askFields(fields);
  if (!isUuid(loanId) || !f || !isUuid(f.stepId)) return NOT_FROM_PAGE;
  if (!can(ctx.effective, "Lent.Items.Read")) return { ok: false, errors: ["Only staff who may see the lent items can do this."] };
  const r = await askFamilyToPay(loanId, f, { ...op(ctx), permission: "Season.Steps.ReadWrite" });
  if (r.ok) revalidatePath("/", "layout"); // the season's pages show it too
  return r;
});

/** One number box as the form sends it, or null. */
function boxOf(v: unknown): HandOutBox | null {
  if (typeof v !== "object" || v === null) return null;
  const { itemId, number, swap } = v as Record<string, unknown>;
  if (!isUuid(itemId) || typeof number !== "string" || number.length > 200 || number.includes("\0")) return null;
  if (swap === null) return { itemId, number, swap };
  if (typeof swap !== "object") return null;
  const { loanId, take } = swap as Record<string, unknown>;
  return isUuid(loanId) && typeof take === "boolean" ? { itemId, number, swap: { loanId, take } } : null;
}
/** A press of Hand out: up to six items, each once, for everyone or a group, with a real date or none. */
function pressOf(v: unknown): HandOutPress | null {
  if (typeof v !== "object" || v === null) return null;
  const { boxes, groupId, backBy, studentId } = v as Record<string, unknown>;
  if (!Array.isArray(boxes) || boxes.length === 0 || boxes.length > HAND_OUT_MAX) return null;
  const read = boxes.map(boxOf), good = read.filter((b) => b !== null);
  if (good.length !== read.length || new Set(good.map((b) => b.itemId.toLowerCase())).size !== good.length) return null;
  if (!isUuid(studentId) || !(groupId === null || isUuid(groupId)) || !(backBy === null || isCalendarDate(backBy))) return null;
  return { boxes: good, groupId, backBy, studentId };
}

/** Lends a student every piece typed, or nothing, with what to put right or to answer first. */
export const lendAction = staffAction(WRITE, async (ctx, press: unknown): Promise<HandOutAnswer> => {
  const p = pressOf(press);
  if (!p) return NOT_FROM_PAGE;
  const r = await lendPieces(p, op(ctx));
  if (r.ok) refresh();
  return r;
});

/** Undoes one of this person's own presses of Hand out, by any of its loans. */
export const undoLendAction = staffAction(WRITE, async (ctx, loanId: unknown): Promise<Done> => {
  if (!isUuid(loanId)) return NOT_FROM_PAGE;
  const r = await undoLend(loanId, op(ctx));
  refresh(); // refused too: the row shown is then out of date
  return r;
});

/** Takes back one piece, or all a page listed for one student, by the loans. */
export const takeBackAction = staffAction(WRITE, async (ctx, loanIds: unknown): Promise<Done> => {
  const ids = idsFrom(loanIds, isUuid);
  if (ids === null || ids.length > PRESS_MAX) return NOT_FROM_PAGE;
  const r = await takeBack(ids, op(ctx));
  refresh(); // refused too: what the page lists is then out of date
  return r.ok ? { ok: true, message: r.message } : r;
});

/** Undoes one of this person's own presses of Take back, by any of its loans and the press's moment. */
export const undoTakeBackAction = staffAction(WRITE, async (ctx, loanId: unknown, moment: unknown): Promise<Done> => {
  if (!isUuid(loanId) || !isMoment(moment)) return NOT_FROM_PAGE;
  const r = await undoTakeBack(loanId, moment, op(ctx));
  refresh();
  return r;
});

/** Takes back many ticked pieces, each by takeBack() in its own transaction (src/lib/bulk.ts); one that is back already is skipped. */
export const takeBackManyAction = staffAction(WRITE, async (ctx, loanIds: unknown): Promise<BulkDone> => {
  const ids = idsFrom(loanIds, isUuid);
  if (ids === null) return NOT_FROM_PAGE;
  const o = op(ctx);
  const r = await eachRow(ids, (id) => id, async (id): Promise<Done> => {
    const one = await takeBack([id], o);
    return one.ok && one.already ? { ok: false, errors: [one.message] } : one;
  });
  refresh();
  return { ok: true, message: bulkWords(r, "taken back"), ...r };
});

/** Gives many ticked pieces one back-by date, or none when that is what was chosen (`to`; an empty date is refused), each by changeBackBy() in its own transaction. */
export const changeBackByAction = staffAction(WRITE, async (ctx, loanIds: unknown, values: unknown): Promise<BulkDone> => {
  const ids = idsFrom(loanIds, isUuid), f = fieldsOf(values, ["to", "backBy"]);
  if (ids === null || !f || !["date", "none"].includes(f.to) || !(f.backBy === "" || isCalendarDate(f.backBy))) return NOT_FROM_PAGE;
  const backBy = f.to === "none" ? null : f.backBy, wrong = await backByWrong(backBy), o = op(ctx);
  if (wrong) return { ok: false, errors: [wrong] };
  const r = await eachRow(ids, (id) => id, async (id) => {
    const one = await changeBackBy(id, backBy, o);
    return one.ok && one.same ? { ...one, said: "Had that date already" } : one;
  });
  refresh();
  return { ok: true, message: bulkWords(r, "done"), ...r };
});
