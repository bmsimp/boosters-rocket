"use server";
import { revalidatePath } from "next/cache";
import { staffAction, staffSelfAction } from "@/lib/guards";
import { inviteStaff, setStaffStatus, setStaffRoles } from "@/lib/staff/roles";
import { mailWorking } from "@/lib/mail/settings";
import { workingWays } from "@/lib/auth/providers";
import { emailStaffSetupLink, NO_MAIL, type LinkOutcome } from "@/lib/staff/signin/links";
import { resetStaffSignin, type StaffResetOutcome } from "@/lib/staff/signin/admin-reset";
import { portalSigninOn } from "@/lib/staff/signin/state";
import { renameStaff } from "@/lib/staff/names";

const actor = (c: { staffUserId: string; email: string }) => ({ door: "staff" as const, id: c.staffUserId, label: c.email });
const roleIds = (form: FormData) => form.getAll("roleIds").map(String);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FROM_PAGE = { ok: false as const, errors: ["That didn't go through. Reload the page and try again."] };

type Added = { ok: true; id: string; message: string } | { ok: false; errors: string[] };
/** Adds someone. With portal sign-in on, the club's ways in and the form's choice (`way`) say whether they are emailed a set-up link too. */
export const inviteStaffAction = staffAction("Staff.Users.ReadWrite", async (ctx, form: FormData): Promise<Added> => {
  const [portal, outside] = await Promise.all([portalSigninOn(), workingWays()]);
  const way = !portal ? "outside" : outside.length === 0 ? "portal" : form.get("way");
  if (way !== "outside" && way !== "portal") return NOT_FROM_PAGE;
  if (way === "portal" && !(await mailWorking())) return { ok: false, errors: [NO_MAIL] };
  const r = await inviteStaff({ name: String(form.get("name") ?? ""), email: String(form.get("email") ?? "") }, roleIds(form),
    { actor: actor(ctx), ip: ctx.ip });
  const link = r.ok && way === "portal" ? await emailStaffSetupLink(r.id, { actor: actor(ctx), ip: ctx.ip }) : null;
  revalidatePath("/staff/settings/staff");
  if (!r.ok) return r;
  if (link && !link.ok) return { ok: false, errors: ["They're on the staff list now, but the set-up link wasn't emailed.", ...link.errors, "Use Email a set-up link on their row to try again."] };
  return { ok: true, id: r.id, message: link ? `Added. ${link.message}` : "Added. They can sign in now." };
});

/** Emails someone who has no sign-in yet a set-up link, in place of the last one. */
export const emailSetupLinkAction = staffAction("Staff.Users.ReadWrite", async (ctx, id: unknown): Promise<LinkOutcome> => {
  if (typeof id !== "string" || !UUID.test(id)) return NOT_FROM_PAGE;
  const r = await emailStaffSetupLink(id, { actor: actor(ctx), ip: ctx.ip });
  revalidatePath("/staff/settings/staff");
  return r;
});

/** Resets how someone else signs in, with why, and that they were called back: both are checked again on the server. */
export const resetStaffSigninAction = staffAction("Staff.Users.ReadWrite", async (ctx, id: unknown, reason: unknown, calledBack: unknown): Promise<StaffResetOutcome> => {
  if (typeof id !== "string" || !UUID.test(id)) return NOT_FROM_PAGE;
  const r = await resetStaffSignin(id, { reason, calledBack }, { actor: actor(ctx), ip: ctx.ip });
  revalidatePath("/staff/settings/staff");
  return r;
});

export const setStaffRolesAction = staffAction("Staff.Users.ReadWrite", async (ctx, staffUserId: string, form: FormData) => {
  const r = await setStaffRoles(staffUserId, roleIds(form),
    { actor: actor(ctx), actorStaffUserId: ctx.staffUserId, ip: ctx.ip });
  revalidatePath("/staff/settings/staff");
  return r;
});

export const setStaffStatusAction = staffAction("Staff.Users.ReadWrite", async (ctx, id: string, status: "active" | "disabled") => {
  const r = await setStaffStatus(id, status, actor(ctx), ctx.ip); revalidatePath("/staff/settings/staff"); return r;
});

/** Anyone's name, for someone who manages staff. */
export const renameStaffAction = staffAction("Staff.Users.ReadWrite", async (ctx, id: unknown, name: unknown) => {
  if (typeof id !== "string" || !UUID.test(id)) return NOT_FROM_PAGE;
  const r = await renameStaff(id, name, { actor: actor(ctx), ip: ctx.ip, permission: "Staff.Users.ReadWrite" });
  revalidatePath("/staff", "layout"); // the bar's initials and the staff home's greeting use the name
  return r;
});

/** A staff member's own name, whatever they may do otherwise. It takes no id: the record is the session's own. */
export const renameMyselfAction = staffSelfAction(async (ctx, name: unknown) => {
  const r = await renameStaff(ctx.staffUserId, name, { actor: actor(ctx), ip: ctx.ip, permission: null });
  revalidatePath("/staff", "layout");
  return r;
});
