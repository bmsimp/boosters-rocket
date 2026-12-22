import { requireStaffPage } from "@/lib/guards";
import { listRequests } from "@/lib/parents/guardian-request-answers";
import { Card, DataTable, EmptyState, LinkButton, LocalTime, PageHeader } from "@/app/components/ui";
import { guardianRequestPage } from "@/app/staff/(app)/family-pages";

export const metadata = { title: "Requests" };
export const dynamic = "force-dynamic";

/**
 * What families have asked the club for and nobody has answered, the oldest first: another guardian
 * (docs/superpowers/specs/2026-12-21-guardian-requests-design.md, section 3). A list of many families, so not audited;
 * each request's own page is.
 */
export default async function RequestsPage() {
  await requireStaffPage("Roster.Family.ReadWrite");
  const rows = await listRequests();
  return (
    <main className="wrap single">
      <PageHeader title="Requests" lede="Families asking to add a guardian." />
      <Card title="Waiting" titleId="waiting-h">
        {rows.length === 0 ? <EmptyState title="No requests waiting">When a parent asks the club to add another guardian, it&apos;s listed here.</EmptyState> : (
          <DataTable caption={`${rows.length} ${rows.length === 1 ? "request" : "requests"}, oldest first`} rows={rows} rowKey={(r) => r.id} columns={[
            { key: "asked", header: "Asked", sorted: "ascending", cell: (r) => <LocalTime iso={r.askedAt.toISOString()} dateOnly /> },
            { key: "request", header: "Request", rowHeader: true, cell: (r) => <>Another guardian<span className="when">{r.name}, for {r.familyName}</span></> },
            { key: "from", header: "From", cell: (r) => r.askerName },
            { key: "answer", header: "Answer", quiet: true, cell: (r) => (
              <LinkButton variant="tonal" size="sm" href={guardianRequestPage(r.id)}>Look at this request<span className="visually-hidden">: {r.name}, for {r.familyName}</span></LinkButton>
            ) },
          ]} />
        )}
      </Card>
    </main>
  );
}
