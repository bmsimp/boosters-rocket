"use server";
import { revalidatePath } from "next/cache";
import { pluginAction } from "@/lib/guards";
import { isUuid } from "@/lib/seasons/ids";
import { MAX_SIZES } from "@/lib/store/rules";
import { askItemCreate, type NewSize } from "@/plugins/quickbooks/store/item-create";
import { askItemChange, CHANGE_COPY, type ChangeDone, type ItemForm } from "@/plugins/quickbooks/store/item-change";
import { askItemActive } from "@/plugins/quickbooks/store/item-retire";
import { eachRow, idsFrom, type BulkDone } from "@/lib/bulk";
import { RETIRE_MAX, retireWords } from "@/plugins/quickbooks/store/retire-words";

// Create an item in QuickBooks (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 9.4), for staff who
// manage store items (Store.Items.ReadWrite, the owner's words), refused while QuickBooks is off. Every field comes
// from the browser and is checked here for its type and size, and again in askItemCreate() for what it means.
const P = "Store.Items.ReadWrite" as const;
type Done = { ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const KEYS = ["name", "price", "description", "incomeAccount", "tax", "kind", "onHand"] as const;
const LIMITS: Record<(typeof KEYS)[number], number> = { name: 400, price: 20, description: 8000, incomeAccount: 20, tax: 10, kind: 10, onHand: 10 };

/** The sizes as the Drawer sends them: a name, a price and a stock count each, as typed; null for anything else. */
function newSizes(v: unknown): NewSize[] | null {
  if (!Array.isArray(v) || v.length > MAX_SIZES + 5) return null;
  const limits = { name: 400, price: 20, stock: 20 }, keys = Object.keys(limits) as (keyof NewSize)[];
  const sizes = v.map((raw: unknown): NewSize | null => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const s = raw as Record<string, unknown>;
    if (Object.keys(s).length !== keys.length || !keys.every((k) => typeof s[k] === "string" && (s[k] as string).length <= limits[k])) return null;
    return { name: s.name as string, price: s.price as string, stock: s.stock as string };
  });
  return sizes.includes(null) ? null : (sizes as NewSize[]);
}

/** Makes a new QuickBooks item for the store, with the photo (this staff member's held one) and sizes given with it, hidden until it is shown; `fromItemId`, an item from before it is to replace. */
export const createStoreItemAction = pluginAction("quickbooks", P, async (ctx, fromItemId: unknown, input: unknown): Promise<Done> => {
  if (fromItemId !== null && !isUuid(fromItemId)) return NOT_FROM_PAGE;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return NOT_FROM_PAGE;
  const { photo = null, sizes: rawSizes = [], ...v } = input as Record<string, unknown>;
  const sizes = newSizes(rawSizes);
  if ((photo !== null && !isUuid(photo)) || sizes === null) return NOT_FROM_PAGE;
  if (!Object.keys(v).every((k) => (KEYS as readonly string[]).includes(k))) return NOT_FROM_PAGE;
  if (!KEYS.every((k) => typeof v[k] === "string" && (v[k] as string).length <= LIMITS[k])) return NOT_FROM_PAGE;
  const s = v as Record<(typeof KEYS)[number], string>;
  const r = await askItemCreate({ name: s.name, price: s.price, description: s.description, incomeAccount: s.incomeAccount, tax: s.tax, kind: s.kind, onHand: s.onHand,
    photo: photo as string | null, sizes, fromItemId: fromItemId as string | null }, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: P, staffUserId: ctx.staffUserId });
  if (r.ok) revalidatePath("/staff/store/items");
  return r;
});

const FORM_LIMITS: Record<keyof ItemForm, number> = { name: 400, price: 20, description: 8000, tax: 10 };
/** The Drawer's four fields as they came from the browser, each a string of a size it could be; null for anything else. */
function itemForm(v: unknown): ItemForm | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const f = v as Record<string, unknown>, keys = Object.keys(FORM_LIMITS) as (keyof ItemForm)[];
  if (Object.keys(f).length !== keys.length || !keys.every((k) => typeof f[k] === "string" && (f[k] as string).length <= FORM_LIMITS[k])) return null;
  return { name: f.name as string, price: f.price as string, description: f.description as string, tax: f.tax as string };
}

/** Changes a QuickBooks item the store sells (the item changes spec, slice I1): `was` is what the Drawer's fields started from. */
export const changeStoreItemAction = pluginAction("quickbooks", P, async (ctx, itemQboId: unknown, input: unknown, was: unknown): Promise<ChangeDone> => {
  const typed = itemForm(input), before = itemForm(was);
  if (typeof itemQboId !== "string" || itemQboId.length > 32 || !typed || !before || !/^(\d{1,9}\.\d{2})?$/.test(before.price) || !["", "taxable", "exempt"].includes(before.tax)) return NOT_FROM_PAGE;
  const r = await askItemChange(itemQboId, typed, before, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: P, staffUserId: ctx.staffUserId });
  if (r.ok || r.now) revalidatePath("/staff/store/items");
  return r;
});

/**
 * Each ticked item's own press, one after the other (the item changes spec, slice I2): one refused doesn't stop the
 * rest, but a QuickBooks that isn't connected refuses them all. Once one is left on its way, as QuickBooks didn't answer
 * in time, those after it are left for the worker too, so a press never waits on it 25 times.
 */
async function eachActive(ctx: { staffUserId: string; email: string; ip: string | null }, active: boolean, raw: unknown): Promise<BulkDone> {
  const ids = idsFrom(raw, isUuid);
  if (!ids) return { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
  let tryNow = true;
  const r = await eachRow(ids, (id) => id, async (id) => {
    const one = await askItemActive(id, active, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: P, staffUserId: ctx.staffUserId, tryNow });
    if (!one.ok) return one;
    if (one.waiting) tryNow = false;
    return { ok: true, message: one.message, ...(one.waiting ? { said: one.message } : {}) };
  }, { max: RETIRE_MAX, stop: (errors) => errors[0] === CHANGE_COPY.notConnected });
  revalidatePath("/staff/store/items");
  return { ok: true, message: retireWords(active, r), ...r };
}

/** Retires the ticked items: inactive in QuickBooks, and gone from the store. */
export const retireStoreItemsAction = pluginAction("quickbooks", P, async (ctx, ids: unknown): Promise<BulkDone> => eachActive(ctx, false, ids));

/** Brings the ticked retired items back: active in QuickBooks again, and hidden in the store. */
export const bringBackStoreItemsAction = pluginAction("quickbooks", P, async (ctx, ids: unknown): Promise<BulkDone> => eachActive(ctx, true, ids));
