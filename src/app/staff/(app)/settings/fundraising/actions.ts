"use server";
import { revalidatePath } from "next/cache";
import { staffAction } from "@/lib/guards";
import { CREDIT_SETTINGS, type CreditSetting } from "@/lib/fundraising/rules";
import { saveCreditSetting } from "@/lib/fundraising/setting";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };

/** Saves whether the club gives fundraising credit (Admin only). The library refuses By family, which isn't built. */
export const saveFundraisingAction = staffAction("Settings.Fundraising.ReadWrite", async (ctx, way: unknown): Promise<Done> => {
  if (!(CREDIT_SETTINGS as readonly unknown[]).includes(way)) return NOT_FROM_PAGE;
  const r = await saveCreditSetting(way as CreditSetting, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  if (!r.ok) return r;
  revalidatePath("/staff", "layout"); // the menu's entry comes and goes with it
  return { ok: true, message: way === "off" ? "Saved. Nothing new can be given." : "Saved. Fundraising is in the menu, under Money." };
});
