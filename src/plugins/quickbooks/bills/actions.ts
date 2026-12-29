"use server";
import { revalidatePath } from "next/cache";
import { idsFrom } from "@/lib/bulk";
import { pluginAction, type StaffCtx } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { isUuid } from "@/lib/seasons/ids";
import { giveUp, NOTE_MAX, tryAgainNow } from "../writes/queue";
import { BILL_COPY, checkWho } from "./check";
import { billThem } from "./press";

// Bill families (the billing spec, slice B2): the check, the bill, and what staff do about one that is stuck, from
// Reconciliation. Everything here comes from the browser, so each argument's type and size is checked here, and every id
// again in the library: a bill's terms are the server's own kept check, never what a page sends.
const P = "Finance.Invoices.ReadWrite" as const;
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE = { ok: false as const, errors: [BILL_COPY.notFromPage] };
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, staffUserId: ctx.staffUserId, ip: ctx.ip, permission: P });
const short = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;

/** Check who to bill: reads QuickBooks and keeps what it held for this staff member. A new day to count from is saved only for someone who may change the season. */
export const checkWhoAction = pluginAction("quickbooks", P, async (ctx, requirementId: string, ask: { amount: string; dueOn: string; countFrom: string | null }): Promise<Done> => {
  if (!isUuid(requirementId) || typeof ask !== "object" || ask === null || !short(ask.amount, 20) || !short(ask.dueOn, 10) || (ask.countFrom !== null && !short(ask.countFrom, 10))) return NOT_FROM_PAGE;
  const r = await checkWho(requirementId, { amount: ask.amount, dueOn: ask.dueOn, countFrom: ask.countFrom }, { ...op(ctx), maySetCountFrom: can(ctx.effective, "Season.Steps.ReadWrite") });
  if (!r.ok) return r;
  // The day to count from, or a bill found voided, changes what families read too.
  revalidatePath("/", "layout");
  return { ok: true, message: "Checked with QuickBooks." };
});

/** Make the invoices: the check the page showed, and the ids ticked. All of them, or none. */
export const billThemAction = pluginAction("quickbooks", P, async (ctx, requirementId: string, checkId: string, ids: string[]): Promise<Done> => {
  const them = idsFrom(ids, isUuid);
  if (!isUuid(requirementId) || !isUuid(checkId) || them === null) return NOT_FROM_PAGE;
  const r = await billThem(requirementId, checkId, them.map((id) => id.toLowerCase()), op(ctx));
  revalidatePath("/staff", "layout");
  return r;
});

/** "Try again now" on a bill in Reconciliation's list, for someone who may bill families whether or not they may change them. */
export const tryBillAgainAction = pluginAction("quickbooks", P, async (ctx, itemId: string): Promise<Done> => {
  if (!isUuid(itemId)) return NOT_FROM_PAGE;
  const r = await tryAgainNow(itemId, { ...op(ctx), mayBill: true, onlyBills: true });
  if (r.ok) revalidatePath("/staff", "layout");
  return r;
});

/** "Give up" on a bill there: it can be billed again after the next check. */
export const giveUpBillAction = pluginAction("quickbooks", P, async (ctx, itemId: string, note: string): Promise<Done> => {
  if (!isUuid(itemId) || !short(note, NOTE_MAX * 4)) return NOT_FROM_PAGE;
  const r = await giveUp(itemId, note, { ...op(ctx), mayBill: true, onlyBills: true });
  if (r.ok) revalidatePath("/staff", "layout");
  return r;
});
