"use server";
import { revalidatePath } from "next/cache";
import { staffAction } from "@/lib/guards";
import { CREDIT_SETTINGS, type CreditSetting } from "@/lib/fundraising/rules";
import { saveCreditSetting } from "@/lib/fundraising/setting";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };

/** Saves whether the club gives fundraising credit (Admin only). `asked`: the tax line was ticked, which the library needs for a change to By family. */
export const saveFundraisingAction = staffAction("Settings.Fundraising.ReadWrite", async (ctx, way: unknown, asked?: unknown): Promise<Done> => {
  if (!(CREDIT_SETTINGS as readonly unknown[]).includes(way)) return NOT_FROM_PAGE;
  const r = await saveCreditSetting(way as CreditSetting, asked === true, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  if (!r.ok) return r;
  revalidatePath("/staff", "layout"); // the menu's entry comes and goes with it
  return { ok: true, message: way === "off" ? "Saved. Nothing new can be given." : "Saved. Fundraising is in the menu, under Money." };
});
