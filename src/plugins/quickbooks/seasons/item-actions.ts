"use server";
import { revalidatePath } from "next/cache";
import { pluginAction, type StaffCtx } from "@/lib/guards";
import { chooseItem, readItems, type PaidByChange } from "../money/items";
import { isUuid } from "@/lib/seasons/ids";
import { accountingOn } from "@/plugins";

// The payment part of the requirement pages: the list of QuickBooks products and services, and the one a payment
// requirement is met by. Setting a season up is Season.Steps.ReadWrite, as for the rest of a requirement.
const SETUP = "Season.Steps.ReadWrite" as const;
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: SETUP });
const isRow = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const short = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** Reads the products and services from QuickBooks again. It takes no argument. */
export const readItemsAction = pluginAction("quickbooks", SETUP, async (ctx): Promise<Done> => {
  if (!(await accountingOn())) return NOT_FROM_PAGE; // no books to read them from (stage 5's slice P5)
  const r = await readItems({ ...op(ctx), reason: "staff" });
  if (!r.ok) return r;
  revalidatePath("/staff/seasons", "layout");
  return { ok: true, message: r.count === 1 ? "Read 1 product or service." : `Read ${r.count ?? 0} products and services.` };
});

/** Chooses (or, with null, clears) what a payment requirement is met by, and the day its invoices count from (null: all of them); a part the page leaves out isn't changed. The id is checked against the stored list there. */
export const chooseItemAction = pluginAction("quickbooks", SETUP, async (ctx, requirementId: string, rosterTag: string, change: PaidByChange): Promise<Done> => {
  if (!isUuid(requirementId) || !short(rosterTag, 64) || !isRow(change)) return NOT_FROM_PAGE;
  const { itemQboId, countFrom } = change;
  if ((countFrom !== undefined && countFrom !== null && !short(countFrom, 10)) || (itemQboId !== undefined && itemQboId !== null && (!short(itemQboId, 32) || !/^\d+$/.test(itemQboId)))) return NOT_FROM_PAGE;
  if (!(await accountingOn())) return NOT_FROM_PAGE;
  const r = await chooseItem(requirementId, rosterTag, { itemQboId, countFrom }, op(ctx));
  if (!r.ok) return r;
  // Parents see whether it is paid on Home and on the Season page.
  revalidatePath("/", "layout");
  return { ok: true, message: itemQboId === null ? "Saved. No product or service is chosen, so it reads \"No invoice yet\" for everyone." : "Saved." };
});
