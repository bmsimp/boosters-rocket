"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { isUuid } from "@/lib/seasons/ids";
import { bulkWords, eachRow, idsFrom, type BulkDone } from "@/lib/bulk";
import { sendReceiptAgain } from "@/lib/store/receipt-mail";
import { NO_PUBLIC_SHOP } from "@/lib/store/public-shop-staff";
import { NO_STORE, markPickedUp, moveItem, setItemPublic, setItemShown, undoPickedUp } from "@/lib/store/staff";
import { NOT_SHIPPING, setItemShips } from "@/lib/store/shipping-staff";
import { changeAddress, markSent, undoSent } from "@/lib/store/sending";
import { ADDRESS_FIELDS, ITEM_SHIPS, type AddressErrors, type ItemShips, type ShipAddress } from "@/lib/store/shipping-rules";
import { saveDetails, saveItem, type ItemInput, type Saved, type SizeInput } from "@/lib/store/catalog";
import { groupItems, ungroupItem } from "@/lib/store/groups";
import { booksToMoveInto } from "@/lib/store/books-move";
import { readCatalogNow, readCatalogWhenDue } from "@/lib/store/pace";
import { failedWords } from "./items/move-words";
import { MAX_ITEMS } from "@/lib/store/sync";
import { storeWhere } from "@/lib/store/where";
import { cancelAtTable, markPaidAtTable, undoPaidAtTable, type PaidInput } from "@/lib/store/table";
import { MAX_SIZES } from "@/lib/store/rules";

// The club store's staff presses (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 3): which items
// families see and their order, and adding and changing the portal's own items (Store.Items.ReadWrite); picking orders
// up, marking orders paid at the booster table, undoing that, or cancelling them, marking orders sent, undoing that, or
// correcting where one goes, and sending a buyer's receipt again (Store.Orders.ReadWrite). Each argument
// is checked here, whatever its type says; every id is checked again by the row's own library function, one row at a
// time, each in its own transaction with its audit row (eachRow()).
const ITEMS = "Store.Items.ReadWrite" as const;
const ORDERS = "Store.Orders.ReadWrite" as const;
type Done = { ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[] };
const NOT_FROM_PAGE = { ok: false as const, errors: ["That didn't go through. Reload the page and try again."] };
const op = (ctx: StaffCtx, permission: string) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission });
const refreshItems = () => { revalidatePath("/staff/store/items"); revalidatePath("/staff/store/items/move"); revalidatePath("/store", "layout"); revalidatePath("/shop", "layout"); };
const refreshOrders = () => { revalidatePath("/staff/store/orders"); revalidatePath("/staff"); revalidatePath("/staff/roster", "layout"); revalidatePath("/store", "layout"); };

const showOrHide = (shown: boolean) => staffAction(ITEMS, async (ctx, raw: unknown): Promise<BulkDone> => {
  const ids = idsFrom(raw, isUuid);
  if (!ids) return NOT_FROM_PAGE;
  const o = op(ctx, ITEMS);
  // Nothing shown is read once a day: its prices are brought up to date before families see one, when that is due. A
  // read that fails changes nothing, and what was last read is shown.
  if (shown) { const w = await storeWhere(); if (w.kind === "provider") await readCatalogWhenDue(w.plugin, new Date(), { showing: true }); }
  const r = await eachRow(ids, (id) => id, (id) => setItemShown(id, shown, o), { stop: (errors) => errors.includes(NO_STORE) });
  if (r.rows.some((x) => x.outcome === "done")) refreshItems();
  return { ok: true, message: bulkWords(r, shown ? "shown" : "hidden"), ...r };
});

/** Shows the items ticked to families, each going last among the shown. */
export const showItemsAction = showOrHide(true);
/** Hides the items ticked from families. */
export const hideItemsAction = showOrHide(false);

const publicOrNot = (publicShop: boolean) => staffAction(ITEMS, async (ctx, raw: unknown): Promise<BulkDone> => {
  const ids = idsFrom(raw, isUuid);
  if (!ids) return NOT_FROM_PAGE;
  const o = op(ctx, ITEMS);
  const r = await eachRow(ids, (id) => id, (id) => setItemPublic(id, publicShop, o), { stop: (errors) => errors.includes(NO_PUBLIC_SHOP) });
  if (r.rows.some((x) => x.outcome === "done")) refreshItems();
  return { ok: true, message: bulkWords(r, publicShop ? "added to the public shop" : "taken out of the public shop"), ...r };
});

/** Sells the items ticked in the public shop too. */
export const sellInPublicShopAction = publicOrNot(true);
/** Stops selling the items ticked in the public shop. */
export const stopPublicShopAction = publicOrNot(false);

/** Changes whether the items ticked can ship: pickup only, can ship, or heavy, the same for each. */
export const changeShippingAction = staffAction(ITEMS, async (ctx, raw: unknown, values: unknown): Promise<BulkDone> => {
  const ids = idsFrom(raw, isUuid);
  if (ids && only(values, ["ships"]) && values.ships === "") return { ok: false, errors: ["Choose Pickup only, Can ship or Heavy."] };
  if (!ids || !only(values, ["ships"]) || !ITEM_SHIPS.includes(values.ships as ItemShips)) return NOT_FROM_PAGE;
  const ships = values.ships as ItemShips, o = op(ctx, ITEMS);
  const r = await eachRow(ids, (id) => id, (id) => setItemShips(id, ships, o), { stop: (errors) => errors.includes(NO_STORE) || errors.includes(NOT_SHIPPING) });
  if (r.rows.some((x) => x.outcome === "done")) refreshItems();
  return { ok: true, message: bulkWords(r, "changed"), ...r };
});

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

/** Sends the receipt of one order from the public shop again. */
export const sendReceiptAgainAction = staffAction(ORDERS, async (ctx, id: unknown): Promise<Done> => {
  if (!isUuid(id)) return NOT_FROM_PAGE;
  const r = await sendReceiptAgain(id, op(ctx, ORDERS));
  if (r.ok) refreshOrders();
  return r;
});

const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const only = (v: unknown, keys: readonly string[]): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k));
const size = (v: unknown): v is SizeInput => only(v, ["id", "name", "price", "stock", "stockWas"])
  && (v.id === null || isUuid(v.id)) && str(v.name, 400) && str(v.price, 20) && str(v.stock, 20) && (v.stockWas === null || str(v.stockWas, 20));
/** The item form's fields, as the page sends them: anything else is not from the page. */
const item = (v: unknown): v is ItemInput => only(v, ["name", "description", "photo", "sizes", "product"])
  && str(v.name, 1000) && str(v.description, 8000) && (v.photo === null || isUuid(v.photo))
  && (v.product === undefined || v.product === null || (str(v.product, 30) && /^\d{1,19}$/.test(v.product)))
  && Array.isArray(v.sizes) && v.sizes.length <= MAX_SIZES + 5 && v.sizes.every(size);

/**
 * Add an item (`itemId` null) or Change this item, for the portal's own store: its words, photo and sizes. Whose photo
 * it may take is the session's staff member's alone (saveItem()).
 */
export const saveItemAction = staffAction(ITEMS, async (ctx, itemId: unknown, input: unknown): Promise<Saved> => {
  if ((itemId !== null && !isUuid(itemId)) || !item(input)) return NOT_FROM_PAGE;
  const r = await saveItem(itemId, { name: input.name, description: input.description, photo: input.photo,
    sizes: input.sizes.map((s) => ({ id: s.id, name: s.name, price: s.price, stock: s.stock, stockWas: s.stockWas })),
    ...(input.product === undefined ? {} : { product: input.product }) }, ctx.staffUserId, op(ctx, ITEMS));
  if (r.ok) refreshItems();
  return r;
});

/**
 * Change store details, for an item from the club's books (the store spec, section 9.3): the store's own description,
 * its photo and sizes. The form sends its name too, which is the books' and is not read here.
 */
export const saveDetailsAction = staffAction(ITEMS, async (ctx, itemId: unknown, input: unknown): Promise<Saved> => {
  if (!isUuid(itemId) || !item(input)) return NOT_FROM_PAGE;
  const r = await saveDetails(itemId, { description: input.description, photo: input.photo, sizes: input.sizes.map((s) => ({ id: s.id, name: s.name, price: s.price, stock: s.stock, stockWas: s.stockWas })) },
    ctx.staffUserId, op(ctx, ITEMS));
  if (r.ok) refreshItems();
  return r;
});

/** Group as sizes: the items ticked become one item, a size for each, named as the Drawer says, in its order. */
export const groupItemsAction = staffAction(ITEMS, async (ctx, ids: unknown, name: unknown, sizes: unknown): Promise<Done> => {
  if (!Array.isArray(ids) || ids.length > MAX_SIZES + 5 || !ids.every(isUuid) || !str(name, 400) || !Array.isArray(sizes) || sizes.length !== ids.length || !sizes.every((s) => str(s, 400))) return NOT_FROM_PAGE;
  const r = await groupItems(ids, name, sizes as string[], op(ctx, ITEMS));
  if (r.ok) refreshItems();
  return r.ok ? { ok: true, message: r.message } : r;
});

/** Ungroup these sizes: each is its own item again. */
export const ungroupItemAction = staffAction(ITEMS, async (ctx, id: unknown): Promise<Done> => {
  if (!isUuid(id)) return NOT_FROM_PAGE;
  const r = await ungroupItem(id, op(ctx, ITEMS));
  if (r.ok) refreshItems();
  return r;
});

/**
 * Read items from the club's books (QuickBooks) now, rather than at their next read. While staff may move the portal's
 * store into them (section 9.5), it reads their list again for staff to look at, and never moves the store. At most one
 * read at a time, the worker's among them, and one a minute by staff (readCatalogNow()). A store plugin's items (Square,
 * Stripe) have no such press.
 */
export const readItemsAction = staffAction(ITEMS, async (ctx): Promise<Done> => {
  const w = await storeWhere();
  const into = w.kind === "portal" ? await booksToMoveInto() : null;
  const plugin = into ?? (w.kind === "provider" ? w.plugin : null);
  if (!plugin?.slots["store.catalog"]?.pace) return NOT_FROM_PAGE;
  const r = await readCatalogNow(plugin, op(ctx, ITEMS).actor, { review: into !== null });
  const name = plugin.nouns?.books ?? plugin.name;
  if (!r.ok && r.why === "reading") return { ok: true, status: "waiting", message: `${name} is being read already. Reload the page in a minute to see ${into ? "what would move" : "its items"}.` };
  if (!r.ok && r.why === "too_soon" && "seconds" in r) {
    return { ok: true, status: "waiting", message: `The last read of the items began less than a minute ago. You can read them again in ${r.seconds} ${r.seconds === 1 ? "second" : "seconds"}.` };
  }
  refreshItems();
  if (!r.ok) return { ok: false, errors: [`${failedWords(r.why, name)} Try again in a little while, or ask an Admin to check ${name} under Settings.`] };
  if (into) return { ok: true, message: `Read ${r.items} ${r.items === 1 ? "item" : "items"} from ${name} that can be sold. The store hasn't moved.` };
  const problem = await plugin.slots["store.catalog"].problem?.();
  return { ok: true, ...(problem ? { status: "attention" as const } : {}), message: `Read ${r.items} ${r.items === 1 ? "item" : "items"} from ${name}${r.items >= MAX_ITEMS && r.skipped > 0 ? " (the most that can be listed here)" : ""}${r.added ? `, ${r.added} new and hidden until you show ${r.added === 1 ? "it" : "them"}` : ""}.${problem ? ` ${problem}` : ""}` };
});

/** Mark paid's three fields, as the Drawer sends them. */
const paid = (v: unknown): v is PaidInput => only(v, ["amount", "paidOn", "note"]) && str(v.amount, 20) && str(v.paidOn, 10) && str(v.note, 2000);

/** Marks an order waiting at the booster table paid, with the amount received, the date and a note for staff. */
export const markPaidAction = staffAction(ORDERS, async (ctx, id: unknown, input: unknown): Promise<Done> => {
  if (!isUuid(id) || !paid(input)) return NOT_FROM_PAGE;
  const r = await markPaidAtTable(id, { amount: input.amount, paidOn: input.paidOn, note: input.note }, ctx.staffUserId, op(ctx, ORDERS));
  if (r.ok) refreshOrders();
  return r;
});

/** Undoes one order's mark of paid by hand: it is to be paid at the booster table again. */
export const undoPaidAction = staffAction(ORDERS, async (ctx, id: unknown): Promise<Done> => {
  if (!isUuid(id)) return NOT_FROM_PAGE;
  const r = await undoPaidAtTable(id, op(ctx, ORDERS));
  if (r.ok) refreshOrders();
  return r;
});

/** Cancels an order waiting at the booster table: its stock goes back to the store. */
export const cancelOrderAction = staffAction(ORDERS, async (ctx, id: unknown): Promise<Done> => {
  if (!isUuid(id)) return NOT_FROM_PAGE;
  const r = await cancelAtTable(id, ctx.staffUserId, op(ctx, ORDERS));
  if (r.ok) refreshOrders();
  return r;
});

/** Mark as sent's two fields, as the Drawer sends them. */
const sending = (v: unknown): v is { carrier: string; tracking: string } => only(v, ["carrier", "tracking"]) && str(v.carrier, 20) && str(v.tracking, 200);
/** An address, as the Drawer sends it: its six parts, each a text. */
const address = (v: unknown): v is ShipAddress => only(v, ADDRESS_FIELDS) && ADDRESS_FIELDS.every((f) => str(v[f], 400));

/** Marks one paid order sent, with its carrier and tracking number, and queues the one email to the family. */
export const markSentAction = staffAction(ORDERS, async (ctx, id: unknown, input: unknown): Promise<Done & { field?: "carrier" | "tracking" }> => {
  if (!isUuid(id) || !sending(input)) return NOT_FROM_PAGE;
  const r = await markSent(id, { carrier: input.carrier, tracking: input.tracking }, ctx.staffUserId, op(ctx, ORDERS));
  if (r.ok) refreshOrders();
  return r;
});

/** Undoes one order's sent mark: it is to be sent again. */
export const undoSentAction = staffAction(ORDERS, async (ctx, id: unknown): Promise<Done> => {
  if (!isUuid(id)) return NOT_FROM_PAGE;
  const r = await undoSent(id, op(ctx, ORDERS));
  if (r.ok) refreshOrders();
  return r;
});

/** Corrects where one order goes, before it is sent. */
export const changeAddressAction = staffAction(ORDERS, async (ctx, id: unknown, input: unknown): Promise<Done & { fields?: AddressErrors }> => {
  if (!isUuid(id) || !address(input)) return NOT_FROM_PAGE;
  const { name, line1, line2, city, state, zip } = input;
  const r = await changeAddress(id, { name, line1, line2, city, state, zip }, op(ctx, ORDERS));
  if (r.ok) refreshOrders();
  return r;
});
