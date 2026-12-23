import Link from "next/link";
import { requireStaffPage } from "@/lib/guards";
import { groupsWords } from "@/lib/groups/words";
import { oneFamilyFirst } from "@/lib/messages/family-words";
import { listMessages, seesOneFamily } from "@/lib/messages/staff";
import { latestMailCounts, mailWords } from "@/lib/messages/mail";
import { Card, DataTable, EmptyState, LinkButton, LocalTime, PageHeader } from "@/app/components/ui";

export const metadata = { title: "Messages" };
export const dynamic = "force-dynamic";

/**
 * Every message staff have posted to families, newest first (spec section 4): its title, who it's for, who posted it and when, and
 * whether it was edited, emailed or deleted. A deleted message keeps its row with who deleted it, and nothing of its content.
 * One to a single family is listed only for staff who may message one family. Not audited, like the roster: it shows
 * nothing of such a message but its title and its family's name.
 */
export default async function MessagesPage() {
  const ctx = await requireStaffPage("Messages.Post.ReadWrite");
  const oneFamily = seesOneFamily(ctx.effective);
  const [rows, mail] = await Promise.all([listMessages(oneFamily), latestMailCounts()]);
  const newButton = <LinkButton href="/staff/messages/new">New message</LinkButton>;
  return (
    <main className="wrap single">
      <PageHeader title="Messages" lede={`News for your families.${oneFamily ? " To message one family, open the family's page." : ""}`} actions={rows.length ? newButton : undefined} />
      <Card>
        {rows.length === 0
          ? <EmptyState title="No messages yet" action={newButton}>Post news for every family, or for the groups you choose. Parents read it in the portal.</EmptyState>
          : (
            <DataTable caption="Messages, the newest first" captionHidden rows={rows} rowKey={(r) => r.id} columns={[
              { key: "title", header: "Message", rowHeader: true, cell: (r) => (r.deleted ? <span className="hint">Deleted message</span> : <Link href={`/staff/messages/${r.id}`}>{r.title}</Link>) },
              { key: "for", header: "For", cell: (r) => (r.forFamily ? oneFamilyFirst(r.forFamily.name) : r.forGroups ? groupsWords(r.forGroups) : "Everyone") },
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
