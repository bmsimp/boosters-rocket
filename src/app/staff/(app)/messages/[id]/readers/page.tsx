import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { messageReaders, openedWords } from "@/lib/messages/readers";
import { seesOneFamily, staffMessage } from "@/lib/messages/staff";
import { can } from "@/lib/permissions/effective";
import { Card, DataTable, LocalTime, PageHeader, StatusBadge } from "@/app/components/ui";
import { recordFamilyRead } from "../../family-read";

export const metadata = { title: "Who has opened it" };
export const dynamic = "force-dynamic";

/**
 * Who has opened a message in the portal: those who haven't first. It names parents and their families, so it takes the
 * roster's permission beside the messages' own, and is Not found without it, as it is for a deleted message and, without
 * the permission to message one family, for one to a single family. Such a message is recorded as opened, as its own page
 * records it; any other isn't, like the roster's list.
 */
export default async function MessageReadersPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireStaffPage("Messages.Post.ReadWrite");
  const { id } = await params;
  const m = can(ctx.effective, "Roster.Read") ? await staffMessage(id, seesOneFamily(ctx.effective)) : null;
  if (!m || m.deleted) notFound();
  await recordFamilyRead(ctx, m);
  const readers = await messageReaders(m.id);
  return (
    <main className="wrap single">
      <PageHeader title="Who has opened it" back={{ href: `/staff/messages/${m.id}`, label: "Back to the message" }} lede={m.versions[0]!.title} />
      <Card>
        <p>{openedWords(readers)}</p>
        {readers.length > 0 && (
          <>
            <p className="hint">A parent who read only the email isn&apos;t counted.</p>
            <DataTable caption="Parents, those who haven't opened it first" captionHidden rows={readers} rowKey={(r) => r.id} columns={[
              { key: "parent", header: "Parent", rowHeader: true, cell: (r) => r.name },
              { key: "family", header: "Family", cell: (r) => r.families.join(", ") || "No name" },
              { key: "opened", header: "Opened", cell: (r) => (r.openedAt
                ? <><StatusBadge tone="done">Opened</StatusBadge> <LocalTime iso={r.openedAt.toISOString()} /></>
                : <StatusBadge tone="neutral">Not opened</StatusBadge>) },
            ]} />
          </>
        )}
      </Card>
    </main>
  );
}
