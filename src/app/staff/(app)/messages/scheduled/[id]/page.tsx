import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { groupsWords } from "@/lib/groups/words";
import { oneFamily } from "@/lib/messages/family-words";
import { scheduledMessage } from "@/lib/messages/scheduled";
import { DELETE_PERMISSION, seesOneFamily } from "@/lib/messages/staff";
import { can } from "@/lib/permissions/effective";
import { Card, LinkButton, Notice, PageHeader } from "@/app/components/ui";
import { recordFamilyRead } from "../../family-read";
import { VersionView } from "../../message-view";
import { DeleteScheduled } from "./delete-scheduled";

export const metadata = { title: "Scheduled message" };
export const dynamic = "force-dynamic";

/**
 * A message that hasn't posted, as families will see it: who it's for, who wrote it and when it posts, or why it
 * didn't. Edit is for its writer alone, Delete for its writer and an Admin. Not found once it has posted, and for staff
 * who may not message one family when it is to one, its writer included; opening such a one is recorded first.
 */
export default async function ScheduledMessagePage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireStaffPage("Messages.Post.ReadWrite");
  const { id } = await params;
  const m = await scheduledMessage(id, seesOneFamily(ctx.effective));
  if (!m) notFound();
  await recordFamilyRead(ctx, m, true);
  const isWriter = m.writer.id === ctx.staffUserId;
  const whoFor = m.forFamily ? oneFamily(m.forFamily.name) : m.forGroups ? groupsWords(m.forGroups) : "everyone";
  return (
    <main className="wrap single">
      <PageHeader title={m.title} back={{ href: "/staff/messages", label: "Back to Messages" }}
        lede={`For ${whoFor} · Written by ${m.writer.name} · ${m.stopped ? "Was to post" : "Posts"} ${m.when}`}
        actions={isWriter ? <LinkButton variant={m.stopped ? undefined : "outlined"} href={`/staff/messages/scheduled/${m.id}/edit`}>Edit</LinkButton> : undefined} />
      {m.stopped && <Notice tone="problem">{m.stopped}</Notice>}
      <Card>
        <VersionView version={m} filesLabel="Files" />
        {!isWriter && <p className="hint">Only {m.writer.name}, who wrote it, can edit it.</p>}
      </Card>
      {(isWriter || can(ctx.effective, DELETE_PERMISSION)) && (
        <Card title="Delete" titleId="delete-h"><DeleteScheduled id={m.id} /></Card>
      )}
    </main>
  );
}
