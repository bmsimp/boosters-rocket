"use server";
import { revalidatePath } from "next/cache";
import { staffAction } from "@/lib/guards";
import { PARTS, setPartInUse, type Part } from "@/lib/settings/parts";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };

const SAVED: Record<Part, Record<"inUse" | "soon", string>> = {
  forms: { inUse: "Saved. Families can see and sign their forms.", soon: "Saved. Families see that forms are coming soon." },
  volunteering: { inUse: "Saved. Families can see shifts and sign up.", soon: "Saved. Families see that volunteer sign-ups are coming soon." },
  lending: { inUse: "Lending is on. Lent items is in the menu, under Season.", soon: "Lending is off." },
};

/**
 * Put forms or volunteering in use, or set it to coming soon; turn lending on, or off (Admin only). The page sends the part's name and a
 * boolean; anything else is refused.
 */
export const setPartInUseAction = staffAction("Settings.Parts.ReadWrite", async (ctx, part: unknown, inUse: unknown): Promise<Done> => {
  if (typeof part !== "string" || !(PARTS as readonly string[]).includes(part) || typeof inUse !== "boolean") return NOT_FROM_PAGE;
  const p = part as Part;
  const r = await setPartInUse(p, inUse, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  if (!r.ok) return r;
  // Every page that reads it: the parent's Forms, Volunteer and Display pages, Seasons, the staff pages' line and the staff menu.
  revalidatePath("/staff", "layout");
  revalidatePath("/", "layout");
  return { ok: true, message: SAVED[p][inUse ? "inUse" : "soon"] };
});
