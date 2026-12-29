"use server";
import { revalidatePath } from "next/cache";
import { pluginAction, type StaffCtx } from "@/lib/guards";
import { isUuid } from "@/lib/seasons/ids";
import { syncCatalog } from "@/lib/store/sync";
import { installedPlugin } from "@/plugins";
import { connectOwnKey, disconnectStripe, setSalesTax } from "@/plugins/stripe/connection";
import { stripeUse } from "@/plugins/stripe/use";
import { setStripeStock, STOCK_MAX } from "@/plugins/stripe/stock";

// The Stripe store's presses (docs/superpowers/specs/2026-11-29-store-plugin-design.md, slice P2): connecting and
// disconnecting the club's Stripe account and turning Stripe Tax on and off, an Admin's alone (Settings.Store.ReadWrite), and the stock of each size and
// reading products again (Store.Items.ReadWrite). Refused while Stripe is neither the club's store nor where
// families pay their dues (pluginAction()). Every
// argument comes from the browser and is checked here, whatever its type says, and again by the library.
const SETTINGS = "Settings.Store.ReadWrite" as const;
const ITEMS = "Store.Items.ReadWrite" as const;
/** The two pages the Connect step is drawn on. */
const stepChanged = () => { for (const p of ["/staff/settings/store", "/staff/settings/integrations"]) revalidatePath(p); };
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const op = (ctx: StaffCtx, permission: string) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission, staffUserId: ctx.staffUserId });

/** Products read from Stripe now, so a new connection's items show at once (new ones hidden, as the worker's are). */
async function readNow(ctx: StaffCtx): Promise<boolean> {
  const plugin = installedPlugin("stripe");
  if (!plugin) return false;
  const r = await syncCatalog(plugin, { door: "staff", id: ctx.staffUserId, label: ctx.email });
  revalidatePath("/staff/store", "layout");
  return r.ok;
}

async function changeTax(ctx: StaffCtx, on: boolean): Promise<Done> {
  const r = await setSalesTax(on, op(ctx, SETTINGS));
  if (r.ok) { stepChanged(); revalidatePath("/store", "layout"); }
  return r;
}

/** The only way (issue #236): a key pasted from the club's own Stripe account, checked with Stripe and kept sealed. Its products are read only for a store that is there. */
export const connectOwnKeyAction = pluginAction("stripe", SETTINGS, async (ctx, key: unknown): Promise<Done> => {
  if (typeof key !== "string" || key.length > 300) return NOT_FROM_PAGE;
  const r = await connectOwnKey(key, op(ctx, SETTINGS));
  if (!r.ok) return r;
  stepChanged();
  const use = await stripeUse(), said = [r.message];
  if (use.store) said.push((await readNow(ctx)) ? "Its products are in Store items, hidden until you show them." : "Its products show in Store items within 15 minutes.");
  // Not of a test key: the step says to connect the live account first.
  if (use.dues && /^[sr]k_live_/.test(key.trim())) said.push("Families can pay their dues now.");
  return { ok: true, message: said.join(" ") };
});

/** Disconnect Stripe, refused while an order waits for payment there or a dues payment there isn't finished. */
export const disconnectStripeAction = pluginAction("stripe", SETTINGS, async (ctx): Promise<Done> => {
  const r = await disconnectStripe(op(ctx, SETTINGS));
  if (r.ok) stepChanged();
  return r;
});

/** Stripe adds sales tax to orders from now on: refused unless Stripe says its tax setup is finished. */
export const turnOnStripeTaxAction = pluginAction("stripe", SETTINGS, async (ctx): Promise<Done> => changeTax(ctx, true));

/** Orders ask Stripe for no sales tax from now on; a payment page already made stays as it is. */
export const turnOffStripeTaxAction = pluginAction("stripe", SETTINGS, async (ctx): Promise<Done> => changeTax(ctx, false));

/** Reads Stripe's products and prices now, instead of within 15 minutes. */
export const readStripeNowAction = pluginAction("stripe", ITEMS, async (ctx): Promise<Done> => {
  return (await readNow(ctx)) ? { ok: true, message: "Products read from Stripe." } : { ok: false, errors: ["Couldn't read Stripe just now. The portal tries again within 15 minutes."] };
});

/**
 * Sets the stock of each size of one product: `counts`, the size's id to its count as typed (blank: not counted). Each
 * a whole number from 0 to STOCK_MAX.
 */
export const setStripeStockAction = pluginAction("stripe", ITEMS, async (ctx, itemId: unknown, counts: unknown): Promise<Done> => {
  if (!isUuid(itemId) || typeof counts !== "object" || counts === null || Array.isArray(counts)) return NOT_FROM_PAGE;
  const entries = Object.entries(counts as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 100) return NOT_FROM_PAGE;
  const parsed = new Map<string, number | null>();
  for (const [id, raw] of entries) {
    if (!isUuid(id) || typeof raw !== "string" || raw.length > 10) return NOT_FROM_PAGE;
    const t = raw.trim();
    if (t === "") { parsed.set(id, null); continue; }
    if (!/^\d+$/.test(t) || Number(t) > STOCK_MAX) return { ok: false, errors: [`Each count is a whole number from 0 to ${STOCK_MAX.toLocaleString("en-US")}, or blank for not counted.`] };
    parsed.set(id, Number(t));
  }
  const r = await setStripeStock(itemId, parsed, op(ctx, ITEMS));
  if (r.ok) { revalidatePath("/staff/store", "layout"); revalidatePath("/store", "layout"); }
  return r;
});
