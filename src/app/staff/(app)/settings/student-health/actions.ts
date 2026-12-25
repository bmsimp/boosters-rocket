"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { changeHealthDate, changeHealthReaders, turnOffHealth, turnOnHealth, type Done } from "@/lib/student-health/setting";

const op = (ctx: StaffCtx) => ({ staffUserId: ctx.staffUserId, name: ctx.name, actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
// Refused because the page is older than the list: it is drawn again too, with the list as it is now.
const done = (r: Done): Done => { if (r.ok || r.changed) { revalidatePath("/staff", "layout"); revalidatePath("/", "layout"); } return r; };

// Admin only. Every argument is checked in src/lib/student-health/setting.ts.
export const turnOnHealthAction = staffAction("Settings.StudentHealth.ReadWrite", async (ctx, lawyer: unknown, deletesOn: unknown, readers: unknown, seen: unknown) =>
  done(await turnOnHealth({ lawyer, deletesOn, readers, seen }, op(ctx))));
export const changeHealthReadersAction = staffAction("Settings.StudentHealth.ReadWrite", async (ctx, ticked: unknown, seen: unknown) => done(await changeHealthReaders({ ticked, seen }, op(ctx))));
export const changeHealthDateAction = staffAction("Settings.StudentHealth.ReadWrite", async (ctx, day: unknown) => done(await changeHealthDate(day, op(ctx))));
export const turnOffHealthAction = staffAction("Settings.StudentHealth.ReadWrite", async (ctx) => done(await turnOffHealth(op(ctx))));
