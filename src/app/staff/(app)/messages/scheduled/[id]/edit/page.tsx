import { notFound, redirect } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { writeAudit } from "@/lib/audit/log";
import { asAppFamilyId } from "@/lib/families/ids";
import { oneFamily } from "@/lib/messages/family-words";
import { familyReach } from "@/lib/messages/mail";
import { scheduledMessage } from "@/lib/messages/scheduled";
import { seesOneFamily } from "@/lib/messages/staff";
import { Card, PageHeader } from "@/app/components/ui";
import { recordFamilyRead } from "../../../family-read";
import { formChoices } from "../../../form-choices";
import { MessageForm } from "../../../message-form";

export const metadata = { title: "Edit scheduled message" };
export const dynamic = "force-dynamic";

/**
 * The New message form filled in with a scheduled message, for its writer alone: anyone else is refused as any guard
 * refuses, with an `access.refused` row. It hasn't posted, so who it's for can still change, but for one to a single
 * family. An inactive group of its own isn't offered. Not found, and recorded, as its page is.
 */
export default async function EditScheduledPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireStaffPage("Messages.Post.ReadWrite");
  const { id } = await params;
  const m = await scheduledMessage(id, seesOneFamily(ctx.effective));
  if (!m) notFound();
  if (m.writer.id !== ctx.staffUserId) {
    await writeAudit({ actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, action: "access.refused", permission: "Messages.Post.ReadWrite",
      targetType: "message_scheduled", targetId: m.id, after: { reason: "not_writer" }, ip: ctx.ip });
    redirect("/refused");
  }
  await recordFamilyRead(ctx, m, true);
  const scheduled = { id: m.id, title: m.title, body: m.body, files: m.files, audience: m.audience, groupIds: m.activeGroupIds, email: m.email, day: m.day, time: m.time };
  const familyId = m.forFamily?.id ?? null;
  const reach = familyId === null ? null : await familyReach(asAppFamilyId(familyId));
  return (
    <main className="wrap single">
      <PageHeader title="Edit scheduled message" back={{ href: `/staff/messages/scheduled/${m.id}`, label: "Back to the message" }} lede="It hasn't posted yet, so no family has seen it." />
      <Card>
        {reach && familyId
          ? <MessageForm emailTo={reach.addresses} noneGet={reach.allStopped} toFamily={{ id: familyId, words: oneFamily(m.forFamily!.name), parents: reach.parents }} scheduled={scheduled} />
          : <MessageForm {...await formChoices(ctx)} scheduled={scheduled} />}
      </Card>
    </main>
  );
}
