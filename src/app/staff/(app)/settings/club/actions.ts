"use server";
import { revalidatePath } from "next/cache";
import { staffAction } from "@/lib/guards";
import { saveClubSettings } from "@/lib/settings/club";
import { removeLogo, saveLogoBehind } from "@/lib/settings/club-logo";
import { isLogoBehind } from "@/lib/settings/club-logo-rules";

const NOT_FROM_PAGE = { ok: false as const, errors: ["That didn't go through. Reload the page and try again."] };

/** The club's name, short name, color, treasurer's email and time zone, by saveClubSettings' rules. Every value is checked for type and size first. */
export const saveClubAction = staffAction("Settings.Club.ReadWrite", async (ctx, values: unknown) => {
  const v = (values ?? {}) as Record<string, unknown>;
  const text = (k: string) => (typeof v[k] === "string" && (v[k] as string).length <= 320 ? (v[k] as string) : null);
  const fields = { name: text("name"), shortName: text("shortName"), color: text("color"), treasurerEmail: text("treasurerEmail") ?? "", timeZone: text("timeZone") };
  if (fields.name === null || fields.shortName === null || fields.color === null || fields.timeZone === null) return NOT_FROM_PAGE;
  const r = await saveClubSettings(fields, { door: "staff", id: ctx.staffUserId, label: ctx.email }, ctx.ip);
  if (!r.ok) return r;
  revalidatePath("/", "layout");
  return { ok: true as const, message: "Saved. Every page now uses these." };
});

/** Only what is behind the saved logo. A new picture goes to the route beside this one (logo/route.ts), as an action's body is kept small. */
export const saveLogoBehindAction = staffAction("Settings.Club.ReadWrite", async (ctx, behind: unknown) => {
  if (!isLogoBehind(behind)) return NOT_FROM_PAGE;
  const r = await saveLogoBehind(behind, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  if (r.ok) revalidatePath("/", "layout");
  return r;
});

/** Removes the club's logo, so every page and the app icon show the short name again. */
export const removeLogoAction = staffAction("Settings.Club.ReadWrite", async (ctx) => {
  const r = await removeLogo({ actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  revalidatePath("/", "layout");
  return r;
});
