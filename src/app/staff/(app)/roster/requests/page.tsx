import { requireStaffPage } from "@/lib/guards";
import { listRequests } from "@/lib/parents/guardian-request-answers";
import { registrationShown } from "@/lib/registration/link-settings";
import { listRegistrations } from "@/lib/registration/staff";
import { CopyLink } from "@/app/staff/(app)/copy-link";
import { CalendarDate, Card, DataTable, EmptyState, LinkButton, LocalTime, PageHeader } from "@/app/components/ui";
import { guardianRequestPage, registrationPage } from "@/app/staff/(app)/family-pages";

export const metadata = { title: "Requests" };
export const dynamic = "force-dynamic";

/**
 * What families have asked the club for and nobody has answered, the oldest first: a new family's
 * registration (docs/superpowers/specs/2026-12-21-family-registration-design.md, section 4) and another guardian
 * (docs/superpowers/specs/2026-12-21-guardian-requests-design.md, section 3), and the club's link for new families to
 * copy while it works. A list of many families, so not audited;
 * each request's own page is.
 */
export default async function RequestsPage() {
  await requireStaffPage("Roster.Family.ReadWrite");
  const [guardians, families, link] = await Promise.all([listRequests(), listRegistrations(), registrationShown()]);
  const rows = [
    ...guardians.map((r) => ({ id: r.id, at: r.askedAt, kind: "Another guardian", about: `${r.name}, for ${r.familyName}`, from: r.askerName, href: guardianRequestPage(r.id) })),
    ...families.map((r) => ({ id: r.id, at: r.sentAt, kind: "New family", about: r.familyName, from: r.name, href: registrationPage(r.id) })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  return (
    <main className="wrap single">
      <PageHeader title="Requests" lede="Families asking to join, or to add a guardian." />
      <Card title="Waiting" titleId="waiting-h">
        {rows.length === 0 ? <EmptyState title="No requests waiting">When a new family registers, or a parent asks the club to add another guardian, it&apos;s listed here.</EmptyState> : (
          <DataTable caption={`${rows.length} ${rows.length === 1 ? "request" : "requests"}, oldest first`} rows={rows} rowKey={(r) => r.id} columns={[
            { key: "asked", header: "Asked", sorted: "ascending", cell: (r) => <LocalTime iso={r.at.toISOString()} dateOnly /> },
            { key: "request", header: "Request", rowHeader: true, cell: (r) => <>{r.kind}<span className="when">{r.about}</span></> },
            { key: "from", header: "From", cell: (r) => r.from },
            { key: "answer", header: "Answer", quiet: true, cell: (r) => (
              <LinkButton variant="tonal" size="sm" href={r.href}>Look at this request<span className="visually-hidden">: {r.kind}, {r.about}</span></LinkButton>
            ) },
          ]} />
        )}
      </Card>
      {link.on && link.works && link.address !== null && (
        <Card title="Registration link" titleId="link-h">
          <div className="stack stack-wide">
            <p>{link.full ? <>Registration is full: new families can&apos;t register until some waiting ones are answered, or a day has passed.</> : <>New families can register until <CalendarDate iso={link.until} />.</>}</p>
            <CopyLink address={link.address} />
          </div>
        </Card>
      )}
    </main>
  );
}
