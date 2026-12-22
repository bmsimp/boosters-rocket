import { notFound } from "next/navigation";
import { requireHealthReaderPage } from "@/lib/guards";
import { openSheet } from "@/lib/student-health/sheets";
import { CalendarDate, Card, LocalTime, PageHeader } from "@/app/components/ui";
import { HealthFacts } from "@/app/components/health-facts";
import { PrintButton } from "../../sheet-forms";
import { CANT_OPEN } from "../../words";

export const metadata = { title: "Trip sheet" };
export const dynamic = "force-dynamic";

/**
 * A trip sheet to print: a block for each student, those with nothing to tell or not added among them and marked so.
 * There until the trip is over. Each opening writes an audit row for every student on it, before anything is read.
 */
export default async function TripSheetPage({ params }: { params: Promise<{ sheetId: string }> }) {
  const ctx = await requireHealthReaderPage();
  const sheet = await openSheet((await params).sheetId, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  if (!sheet) notFound();
  return (
    <main className="wrap single health-sheet">
      <PageHeader title={sheet.trip} back={{ href: "/staff/student-health", label: "Back to Students' health details" }} actions={<PrintButton />}
        lede={<><CalendarDate iso={sheet.on} />{sheet.endsOn !== sheet.on && <> to <CalendarDate iso={sheet.endsOn} /></>} · printed by {sheet.by} on <LocalTime iso={sheet.at} /></>} />
      <p><strong>Destroy this after the trip.</strong></p>
      {sheet.students.map((s) => (
        <Card key={s.id} title={s.name} titleId={`s-${s.id}`}>
          {s.state === "added" ? <HealthFacts details={s.details} more={{ key: "checked", label: "Checked", value: <CalendarDate iso={s.checkedOn} /> }} />
            : <p>{s.state === "none" ? "Not added. Ask the family before the trip." : `${CANT_OPEN.slice(0, -1)} before the trip.`}</p>}
        </Card>
      ))}
    </main>
  );
}
