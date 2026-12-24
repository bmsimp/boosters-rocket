import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { groupsWords } from "@/lib/groups/words";
import { oneFamily } from "@/lib/messages/family-words";
import { messageReaders, openedWords } from "@/lib/messages/readers";
import { PageAnswer } from "@/app/components/page-answer";
import { PinnedBadge } from "@/app/components/pinned-badge";
import { pinnedMessage, seesOneFamily, staffMessage } from "@/lib/messages/staff";
import { recordFamilyRead } from "../family-read";
import { mailResults, mailWords } from "@/lib/messages/mail";
import { can } from "@/lib/permissions/effective";
import { Card, DataTable, LinkButton, LocalTime, Notice, PageHeader } from "@/app/components/ui";
import { VersionView } from "../message-view";
import { PinMessage } from "../pin-message";
import { DeleteMessage } from "../delete-message";

export const metadata = { title: "Message" };
export const dynamic = "force-dynamic";

/**
 * One message as families see it (spec section 4): the current version, who it is for, who posted it and when, and each earlier
 * version by its date, and its mail results: delivered, failed and waiting per emailed version, with the failed
 * addresses (staff only: they are other families' addresses). Edit is for its poster alone, Delete for those who may
 * delete (an Admin), behind its confirm step. Pin to the top is for anyone who may post, but never for one to a single
 * family. How many parents have opened it is for all of them too; who, for those who may see the roster. One to a single family is Not found for staff who may not message one
 * family, its poster included, and each opening is recorded before anything of it is shown (recordFamilyRead()). Any
 * other isn't audited: it shows no one family's data, and the failed addresses are a list across families, like the
 * roster's.
 */
export default async function StaffMessagePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireStaffPage("Messages.Post.ReadWrite");
  const { id } = await params;
  const m = await staffMessage(id, seesOneFamily(ctx.effective));
  if (!m) notFound();
  await recordFamilyRead(ctx, m);
  const back = { href: "/staff/messages", label: "Back to Messages" };
  if (m.deleted) {
    return (
      <main className="wrap single">
        <PageHeader title="Deleted message" back={back} />
        <Notice tone="info">Deleted by {m.deleted.by ?? "an Admin"} on <LocalTime iso={m.deleted.at.toISOString()} dateOnly />. Its content can&apos;t be brought back.</Notice>
      </main>
    );
  }
  const [current, ...earlier] = m.versions;
  // ?version=N reads an earlier version, found among this message's own; anything else reads the current one.
  const asked = ((await searchParams) ?? {}).version;
  const shown = earlier.find((v) => typeof asked === "string" && String(v.n) === asked) ?? null;
  const isPoster = m.postedBy.id === ctx.staffUserId;
  const [mail, readers, top] = await Promise.all([mailResults(m.id), messageReaders(m.id), pinnedMessage()]);
  const mayDelete = can(ctx.effective, "Messages.Delete.ReadWrite");
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader title={current!.title} back={back}
        lede={<>For {m.forFamily ? oneFamily(m.forFamily.name) : m.forGroups ? groupsWords(m.forGroups) : "everyone"} · Posted by {m.postedBy.name} · <LocalTime iso={m.postedAt.toISOString()} dateOnly />{earlier.length > 0 && <> · Edited <LocalTime iso={current!.savedAt.toISOString()} dateOnly /></>}{m.pinned && <> · <PinnedBadge /></>}</>}
        actions={isPoster || !m.forFamily ? (
          <>
            {!m.forFamily && <PinMessage messageId={m.id} pinned={m.pinned} other={top && top.id !== m.id ? top : null} />}
            {isPoster && <LinkButton variant={m.forFamily ? "outlined" : "text"} href={`/staff/messages/${m.id}/edit`}>Edit</LinkButton>}
          </>
        ) : undefined} />}>
      {shown ? (
        <Card title={`Version ${shown.n}`} titleId="version-h" description={<>Saved <LocalTime iso={shown.savedAt.toISOString()} dateOnly />, before it was edited. <a className="link-line" href={`/staff/messages/${m.id}`}>Read the current version</a></>}>
          <h3 className="message-title">{shown.title}</h3>
          <VersionView version={shown} filesLabel={`Files of version ${shown.n}`} />
        </Card>
      ) : (
        <Card>
          <VersionView version={current!} filesLabel="Files" />
          {!isPoster && <p className="hint">Only {m.postedBy.name}, who posted it, can edit it.</p>}
        </Card>
      )}
      {earlier.length > 0 && (
        <Card title="Earlier versions" titleId="earlier-h" description={`${m.forFamily ? "This family" : "Families"} can open each of these too.`}>
          <ul className="version-list">
            {earlier.map((v) => (
              <li key={v.id}>{shown?.n === v.n
                ? <span aria-current="page">Version {v.n} · <LocalTime iso={v.savedAt.toISOString()} dateOnly /> (shown)</span>
                : <a className="link-line" href={`/staff/messages/${m.id}?version=${v.n}`}>Version {v.n} · <LocalTime iso={v.savedAt.toISOString()} dateOnly /></a>}</li>
            ))}
          </ul>
        </Card>
      )}
      <Card title="Opened" titleId="opened-h">
        <p>{openedWords(readers)}</p>
        {readers.length > 0 && <p className="hint">A parent who read only the email isn&apos;t counted.</p>}
        {readers.length > 0 && can(ctx.effective, "Roster.Read") && <p><Link className="link-line" href={`/staff/messages/${m.id}/readers`}>See who has opened it</Link></p>}
      </Card>
      {mail.length > 0 && (
        <Card title="Email" titleId="mail-h" description="Only staff see who it went to. Each address is tried up to three times.">
          {mail.map((v) => (
            <div key={v.versionId} className="stack">
              <h3>Version {v.n}: {mailWords(v)}</h3>
              {v.failures.length > 0 && (
                <DataTable caption={`Addresses version ${v.n} couldn't be delivered to`} rows={v.failures} rowKey={(f) => f.address} columns={[
                  { key: "address", header: "Address", rowHeader: true, cell: (f) => f.address },
                  { key: "reason", header: "Why", cell: (f) => f.reason },
                ]} />
              )}
            </div>
          ))}
        </Card>
      )}
      {mayDelete && (
        <Card title="Delete" titleId="delete-h" description="For a message that must disappear, say one that held the wrong family's details.">
          <DeleteMessage messageId={m.id} toFamily={m.forFamily !== null} />
        </Card>
      )}
      </PageAnswer>
    </main>
  );
}
