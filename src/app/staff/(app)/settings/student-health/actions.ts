"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { changeHealthDate, changeHealthReaders, turnOffHealth, turnOnHealth } from "@/lib/student-health/setting";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const op = (ctx: StaffCtx) => ({ staffUserId: ctx.staffUserId, name: ctx.name, actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
const done = (r: Done): Done => { if (r.ok) { revalidatePath("/staff", "layout"); revalidatePath("/", "layout"); } return r; };

// Admin only. Every argument is checked in src/lib/student-health/setting.ts.
export const turnOnHealthAction = staffAction("Settings.StudentHealth.ReadWrite", async (ctx, lawyer: unknown, deletesOn: unknown, readers: unknown) =>
  done(await turnOnHealth({ lawyer, deletesOn, readers }, op(ctx))));
export const changeHealthReadersAction = staffAction("Settings.StudentHealth.ReadWrite", async (ctx, readers: unknown) => done(await changeHealthReaders(readers, op(ctx))));
export const changeHealthDateAction = staffAction("Settings.StudentHealth.ReadWrite", async (ctx, day: unknown) => done(await changeHealthDate(day, op(ctx))));
export const turnOffHealthAction = staffAction("Settings.StudentHealth.ReadWrite", async (ctx) => done(await turnOffHealth(op(ctx))));
