import Link from "next/link";
import { requireStaffPage } from "@/lib/guards";
import { groupsWords } from "@/lib/groups/words";
import { oneFamily as familyWords, oneFamilyFirst } from "@/lib/messages/family-words";
import { SEARCH_AFTER, typedSearch } from "@/lib/messages/search";
import { FindMessage } from "@/app/components/find-message";
import { PinnedBadge } from "@/app/components/pinned-badge";
import { listMessages, seesOneFamily } from "@/lib/messages/staff";
import { listScheduled } from "@/lib/messages/scheduled";
import { latestMailCounts, mailWords } from "@/lib/messages/mail";
import { Card, DataTable, EmptyState, LinkButton, List, ListRow, LocalTime, PageHeader } from "@/app/components/ui";

export const metadata = { title: "Messages" };
export const dynamic = "force-dynamic";

/**
 * Every message staff have posted to families, the pinned one first and the rest newest first (spec section 4): its title, who it's for, who posted it and when, and
 * whether it was edited, emailed or deleted. A deleted message keeps its row with who deleted it, and nothing of its content.
 * Those still to post, or that didn't when it was time, are in the Scheduled card above, left out when there are none.
 * One to a single family is listed only for staff who may message one family. Not audited, like the roster: it shows
 * nothing of such a message but its title and its family's name. With `?q=`, those of them that have the words typed
 * (Find a message, there once this person may see more than ten); the Scheduled card is then left out.
 */
export default async function MessagesPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireStaffPage("Messages.Post.ReadWrite");
  const oneFamily = seesOneFamily(ctx.effective);
  const q = ((await searchParams) ?? {}).q, typed = typedSearch(q);
  const [rows, mail, scheduled] = await Promise.all([listMessages(oneFamily, typed), latestMailCounts(), typed ? [] : listScheduled(oneFamily)]);
  const find = q !== undefined || rows.filter((r) => !r.deleted).length > SEARCH_AFTER;
  const pinned = rows.some((r) => r.pinned);
  const newButton = <LinkButton href="/staff/messages/new">New message</LinkButton>;
  return (
    <main className="wrap single">
      <PageHeader title="Messages" lede={`News for your families.${oneFamily ? " To message one family, open the family's page." : ""}`} actions={rows.length || scheduled.length || typed ? newButton : undefined} />
      {scheduled.length > 0 && (
        <Card title="Scheduled" titleId="scheduled-h">
          <List label="Scheduled messages">
            {scheduled.map((s) => (
              <ListRow key={s.id} href={`/staff/messages/scheduled/${s.id}`} title={s.title}
                status={s.stopped ? { tone: "late", words: s.stopped } : { tone: "neutral", words: `Posts ${s.when}` }}
                meta={[`For ${s.forFamily ? familyWords(s.forFamily.name) : s.forGroups ? groupsWords(s.forGroups) : "everyone"}`, `Written by ${s.writer.name}`]} />
            ))}
          </List>
        </Card>
      )}
      <Card>
        {find && <FindMessage here="/staff/messages" typed={typed} found={rows.length > 0} />}
        {rows.length === 0 ? (typed ? null
          : <EmptyState title="No messages yet" action={scheduled.length ? undefined : newButton}>Post news for every family, or for the groups you choose. Parents read it in the portal.</EmptyState>)
          : (
            <DataTable caption={pinned ? "Messages, the pinned one first, then the newest" : "Messages, the newest first"} captionHidden rows={rows} rowKey={(r) => r.id} columns={[
              { key: "title", header: "Message", rowHeader: true, cell: (r) => (r.deleted ? <span className="hint">Deleted message</span> : <><Link href={`/staff/messages/${r.id}`}>{r.title}</Link>{r.pinned && <> <PinnedBadge /></>}</>) },
              { key: "for", header: "For", cell: (r) => (r.forFamily ? oneFamilyFirst(r.forFamily.name) : r.forGroups ? groupsWords(r.forGroups) : "Everyone") },
              { key: "poster", header: "Posted by", cell: (r) => r.poster },
              { key: "posted", header: "Posted", sorted: pinned ? undefined : "descending", cell: (r) => <LocalTime iso={r.postedAt.toISOString()} dateOnly /> },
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
