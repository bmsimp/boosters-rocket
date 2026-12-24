import { notFound, redirect } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { writeAudit } from "@/lib/audit/log";
import { groupsWords } from "@/lib/groups/words";
import { oneFamily } from "@/lib/messages/family-words";
import { seesOneFamily, staffMessage } from "@/lib/messages/staff";
import { asAppFamilyId } from "@/lib/families/ids";
import { emailReach, familyReach } from "@/lib/messages/mail";
import { Card, PageHeader } from "@/app/components/ui";
import { recordFamilyRead } from "../../family-read";
import { MessageForm } from "../../message-form";

export const metadata = { title: "Edit message" };
export const dynamic = "force-dynamic";

/**
 * An edit of a message, opened on its current version (spec section 4): for its poster alone, whatever anyone else's
 * permissions; someone else is refused as any guard refuses, with an `access.refused` row. Saving adds a version. Who it
 * is for is said and can't be changed: its email has gone. One to a single family is Not found for staff who may not
 * message one family, and its poster's opening it is recorded as its page's is.
 */
export default async function EditMessagePage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireStaffPage("Messages.Post.ReadWrite");
  const { id } = await params;
  const m = await staffMessage(id, seesOneFamily(ctx.effective));
  if (!m || m.deleted) notFound();
  if (m.postedBy.id !== ctx.staffUserId) {
    await writeAudit({ actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, action: "access.refused", permission: "Messages.Post.ReadWrite",
      targetType: "message", targetId: m.id, after: { reason: "not_poster" }, ip: ctx.ip });
    redirect("/refused");
  }
  await recordFamilyRead(ctx, m);
  const current = m.versions[0]!;
  const reach = await emailReach(m.id);
  const emailTo = m.forFamily && reach === 0 ? null : reach; // nobody in the family to email: no box
  const noneGet = m.forFamily?.id ? (await familyReach(asAppFamilyId(m.forFamily.id))).allStopped : false;
  return (
    <main className="wrap single">
      <PageHeader title="Edit message" back={{ href: `/staff/messages/${m.id}`, label: "Back to the message" }}
        lede={`Saving adds a new version. ${m.forFamily ? "This family sees" : "Families see"} it, marked Edited, and can still open the earlier ones.`} />
      <Card>
        <MessageForm emailTo={emailTo} noneGet={noneGet} edit={{ messageId: m.id, title: current.title, body: current.body, files: current.files, toFamily: m.forFamily !== null, isFor: m.forFamily ? oneFamily(m.forFamily.name) : m.forGroups ? groupsWords(m.forGroups) : "everyone" }} />
      </Card>
    </main>
  );
}
