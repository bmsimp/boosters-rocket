"use server";
import { revalidatePath } from "next/cache";
import { staffAction } from "@/lib/guards";
import { PAYMENTS_PERMISSION, setPaymentsByHand } from "@/lib/settings/payments";
import { accountingOn } from "@/plugins";
import { TURN_ON_PERMISSION, turnOnAccounting } from "@/lib/settings/turn-on";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };

/**
 * The payments choice while no accounting system is on (stage 5's slice P5b): "byHand" or "none". The page sends one of
 * the two words; anything else, or a press while an accounting system is on (its books meet payments then), is refused.
 */
export const setPaymentsAction = staffAction(PAYMENTS_PERMISSION, async (ctx, choice: unknown): Promise<Done> => {
  if (choice !== "byHand" && choice !== "none") return NOT_FROM_PAGE;
  if (await accountingOn()) return NOT_FROM_PAGE;
  await setPaymentsByHand(choice === "byHand", { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  // Parents' season pages and the staff season pages read it.
  revalidatePath("/", "layout");
  return { ok: true, message: choice === "byHand" ? "Saved. Staff mark payments paid on each payment's progress page." : "Saved. Payment requirements are hidden from parents and count toward no step." };
});

/**
 * Turns an accounting system on (QuickBooks Online, the one installed), Admin only. The page sends its key; anything
 * else is refused. The person is then sent to its setup to connect (the button does, with `next`).
 */
export const turnOnAccountingAction = staffAction(TURN_ON_PERMISSION, async (ctx, key: unknown): Promise<Done & { next?: string }> => {
  if (key !== "quickbooks") return NOT_FROM_PAGE;
  const r = await turnOnAccounting(key, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  if (!r.ok) return r;
  revalidatePath("/", "layout");
  return { ok: true, message: "QuickBooks Online is on. Connect it next.", next: "/staff/settings/quickbooks/setup" };
});
