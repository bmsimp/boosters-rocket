"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { isUuid } from "@/lib/seasons/ids";
import { bulkWords, eachRow, idsFrom, type BulkDone } from "@/lib/bulk";
import { NO_STORE, markPickedUp, moveItem, setItemShown, undoPickedUp } from "@/lib/store/staff";

// The club store's staff presses (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3): which items
// families see and their order (Store.Items.ReadWrite), and picking orders up (Store.Orders.ReadWrite). Each argument
// is checked here, whatever its type says; every id is checked again by the row's own library function, one row at a
// time, each in its own transaction with its audit row (eachRow()).
const ITEMS = "Store.Items.ReadWrite" as const;
const ORDERS = "Store.Orders.ReadWrite" as const;
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE = { ok: false as const, errors: ["That didn't go through. Reload the page and try again."] };
const op = (ctx: StaffCtx, permission: string) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission });
const refreshItems = () => { revalidatePath("/staff/store/items"); revalidatePath("/store", "layout"); };
const refreshOrders = () => { revalidatePath("/staff/store/orders"); revalidatePath("/staff"); revalidatePath("/store", "layout"); };

const showOrHide = (shown: boolean) => staffAction(ITEMS, async (ctx, raw: unknown): Promise<BulkDone> => {
  const ids = idsFrom(raw, isUuid);
  if (!ids) return NOT_FROM_PAGE;
  const o = op(ctx, ITEMS);
  const r = await eachRow(ids, (id) => id, (id) => setItemShown(id, shown, o), { stop: (errors) => errors.includes(NO_STORE) });
  if (r.rows.some((x) => x.outcome === "done")) refreshItems();
  return { ok: true, message: bulkWords(r, shown ? "shown" : "hidden"), ...r };
});

/** Shows the items ticked to families, each going last among the shown. */
export const showItemsAction = showOrHide(true);
/** Hides the items ticked from families. */
export const hideItemsAction = showOrHide(false);

/** Moves one shown item up or down one place. */
export const moveItemAction = staffAction(ITEMS, async (ctx, id: unknown, way: unknown): Promise<Done> => {
  if (!isUuid(id) || (way !== "up" && way !== "down")) return NOT_FROM_PAGE;
  const r = await moveItem(id, way, op(ctx, ITEMS));
  if (r.ok) refreshItems();
  return r;
});

/** Marks the paid orders ticked picked up. */
export const markPickedUpAction = staffAction(ORDERS, async (ctx, raw: unknown): Promise<BulkDone> => {
  const ids = idsFrom(raw, isUuid);
  if (!ids) return NOT_FROM_PAGE;
  const o = op(ctx, ORDERS);
  const r = await eachRow(ids, (id) => id, (id) => markPickedUp(id, ctx.staffUserId, o));
  if (r.rows.some((x) => x.outcome === "done")) refreshOrders();
  return { ok: true, message: bulkWords(r, "marked picked up"), ...r };
});

/** Undoes one order's picked up mark. */
export const undoPickedUpAction = staffAction(ORDERS, async (ctx, id: unknown): Promise<Done> => {
  if (!isUuid(id)) return NOT_FROM_PAGE;
  const r = await undoPickedUp(id, op(ctx, ORDERS));
  if (r.ok) refreshOrders();
  return r;
});
