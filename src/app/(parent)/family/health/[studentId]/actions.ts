"use server";
import { revalidatePath } from "next/cache";
import { parentAction } from "@/lib/guards";
import { confirmMyHealth, deleteMyHealth, saveMyHealth, type HealthAnswer } from "@/lib/student-health/my-health";

// Each takes a student's id from the page, which is looked up within the session's family before anything is read or
// written (src/lib/student-health/my-health.ts), and checks every other argument there.
const done = (r: HealthAnswer): HealthAnswer => {
  if (r.ok) { revalidatePath("/family", "layout"); revalidatePath("/"); }
  return r;
};

export const saveHealthAction = parentAction(async (ctx, studentId: unknown, version: unknown, details: unknown) => done(await saveMyHealth(ctx, studentId, version, details)));
export const confirmHealthAction = parentAction(async (ctx, studentId: unknown, version: unknown) => done(await confirmMyHealth(ctx, studentId, version)));
export const deleteHealthAction = parentAction(async (ctx, studentId: unknown) => done(await deleteMyHealth(ctx, studentId)));
