"use server";
import { revalidatePath } from "next/cache";
import { healthReaderAction, type StaffCtx } from "@/lib/guards";
import { makeSheet, markSheetDestroyed } from "@/lib/student-health/sheets";

const op = (ctx: StaffCtx) => ({ staffUserId: ctx.staffUserId, actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });

/** Records a trip sheet; its page, which prints, reads the details. Every argument is checked in makeSheet(). */
export const makeSheetAction = healthReaderAction(async (ctx, ask: unknown) => {
  const r = await makeSheet(ask, op(ctx));
  if (r.ok) revalidatePath("/staff/student-health");
  return r;
});

export const destroyedAction = healthReaderAction(async (ctx, sheetId: unknown) => {
  const r = await markSheetDestroyed(sheetId, op(ctx));
  if (r.ok) revalidatePath("/staff", "layout");
  return r;
});
