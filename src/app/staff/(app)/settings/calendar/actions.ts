"use server";
import { revalidatePath } from "next/cache";
import { staffAction } from "@/lib/guards";
import { setCalendarFeedsAllowed } from "@/lib/settings/calendar";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };

/** Turn families' calendar links off, or on again (Admin only). The page sends a boolean; anything else is refused. */
export const setCalendarFeedsAction = staffAction("Settings.Calendar.ReadWrite", async (ctx, on: unknown): Promise<Done> => {
  if (typeof on !== "boolean") return NOT_FROM_PAGE;
  await setCalendarFeedsAllowed(on, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  revalidatePath("/staff", "layout");
  revalidatePath("/calendar");
  return { ok: true, message: on ? "Saved. Families' calendar links work again." : "Saved. Families' calendar links have stopped." };
});
