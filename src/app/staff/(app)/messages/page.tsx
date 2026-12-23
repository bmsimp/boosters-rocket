import Link from "next/link";
import { requireStaffPage } from "@/lib/guards";
import { groupsWords } from "@/lib/groups/words";
import { listMessages } from "@/lib/messages/staff";
import { latestMailCounts, mailWords } from "@/lib/messages/mail";
import { Card, DataTable, EmptyState, LinkButton, LocalTime, PageHeader } from "@/app/components/ui";

export const metadata = { title: "Messages" };
export const dynamic = "force-dynamic";

/**
 * Every message staff have posted to families, newest first (spec section 4): its title, who it's for, who posted it and when, and
 * whether it was edited, emailed or deleted. A deleted message keeps its row with who deleted it, and nothing of its content.
 * Not audited: it shows no one family's data.
 */
export default async function MessagesPage() {
  await requireStaffPage("Messages.Post.ReadWrite");
  const [rows, mail] = await Promise.all([listMessages(), latestMailCounts()]);
  const newButton = <LinkButton href="/staff/messages/new">New message</LinkButton>;
  return (
    <main className="wrap single">
      <PageHeader title="Messages" lede="News for every family, or for the groups you choose. Parents read it in the portal." actions={rows.length ? newButton : undefined} />
      <Card>
        {rows.length === 0
          ? <EmptyState title="No messages yet" action={newButton}>Post news for every family, or for the groups you choose. Parents read it in the portal.</EmptyState>
          : (
            <DataTable caption="Messages, the newest first" captionHidden rows={rows} rowKey={(r) => r.id} columns={[
              { key: "title", header: "Message", rowHeader: true, cell: (r) => (r.deleted ? <span className="hint">Deleted message</span> : <Link href={`/staff/messages/${r.id}`}>{r.title}</Link>) },
              { key: "for", header: "For", cell: (r) => (r.forGroups ? groupsWords(r.forGroups) : "Everyone") },
              { key: "poster", header: "Posted by", cell: (r) => r.poster },
              { key: "posted", header: "Posted", sorted: "descending", cell: (r) => <LocalTime iso={r.postedAt.toISOString()} dateOnly /> },
              { key: "state", header: "Changes", cell: (r) => (r.deleted
                ? <>Deleted by {r.deleted.by ?? "an Admin"} on <LocalTime iso={r.deleted.at.toISOString()} dateOnly /></>
                : r.editedAt ? <>Edited <LocalTime iso={r.editedAt.toISOString()} dateOnly /></> : "None") },
              { key: "email", header: "Email", cell: (r) => { const c = !r.deleted && mail.get(r.id); return c ? mailWords(c) : "Not emailed"; } },
            ]} />
          )}
      </Card>
    </main>
  );
}
