import type { StaffCtx } from "@/lib/guards";
import { writeAudit } from "@/lib/audit/log";
import { FAMILY_PERMISSION, type ForFamily } from "@/lib/messages/staff";

/**
 * Records that a staff member opens a message to one family, before anything of it is shown: the family is the row's
 * target, so the audit log finds it by the family, with the message's id beside it. Any other message writes nothing,
 * nor does a deleted one, which names no family and shows nothing. A scheduled one is recorded the same way (`scheduled`).
 */
export async function recordFamilyRead(ctx: StaffCtx, m: { id: string; forFamily: ForFamily }, scheduled = false): Promise<void> {
  if (!m.forFamily?.id) return;
  await writeAudit({ actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, action: "message.family.read", permission: FAMILY_PERMISSION,
    targetType: "family", targetId: m.forFamily.id, after: scheduled ? { scheduledId: m.id } : { messageId: m.id }, ip: ctx.ip });
}
