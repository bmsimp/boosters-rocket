"use server";
import { revalidatePath } from "next/cache";
import { formatMoney } from "@/lib/cents";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { setRequirementOwed } from "@/lib/seasons/setup";
import { isUuid } from "@/lib/seasons/ids";

// The payment part of the requirement pages the core keeps: the amount owed while payments are tracked by hand. The
// books' part, the list of products and services and the one a payment requirement is met by, is the accounting
// plugin's (src/plugins/quickbooks/seasons/item-actions.ts). Setting a season up is Season.Steps.ReadWrite, as for the rest
// of a requirement.
const SETUP = "Season.Steps.ReadWrite" as const;
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: SETUP });

/**
 * The amount a payment requirement asks of each family or student while payments are tracked by hand ("$150 owed"), or
 * none (an empty field). The amount is checked as typed there.
 */
export const setOwedAction = staffAction(SETUP, async (ctx, requirementId: string, amount: string): Promise<Done> => {
  if (!isUuid(requirementId) || typeof amount !== "string" || amount.length > 20) return NOT_FROM_PAGE;
  const r = await setRequirementOwed(requirementId, amount, op(ctx));
  if (!r.ok) return r;
  // Parents read what is owed on Home and on the Season page.
  revalidatePath("/", "layout");
  const back = r.returnedCents > 0 ? ` ${formatMoney(r.returnedCents)} of fundraising credit went back to families' balances.` : "";
  return { ok: true, message: `${amount.trim() === "" ? "Saved. Families read \"Not paid yet\" until it is marked paid." : "Saved."}${back}` };
});
