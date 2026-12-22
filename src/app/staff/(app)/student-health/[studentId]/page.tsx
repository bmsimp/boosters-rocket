import { notFound } from "next/navigation";
import { requireHealthReaderPage } from "@/lib/guards";
import { readHealthOf } from "@/lib/student-health/staff";
import { CalendarDate, Card, PageHeader } from "@/app/components/ui";
import { HealthFacts } from "@/app/components/health-facts";
import { CANT_OPEN } from "../words";

// The title names no student: it stays in the browser's history.
export const metadata = { title: "Health details" };
export const dynamic = "force-dynamic";

/** One student's health details, for a named reader. The audit row that says they opened it is written before anything is read. */
export default async function OneStudentHealthPage({ params }: { params: Promise<{ studentId: string }> }) {
  const ctx = await requireHealthReaderPage();
  const [s] = await readHealthOf([(await params).studentId], { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  if (!s) notFound();
  return (
    <main className="wrap single">
      <PageHeader title={s.name} back={{ href: "/staff/student-health", label: "Back to Students' health details" }} />
      {s.state === "none" ? <Card title="Not added yet" titleId="health-h"><p>Ask the family to add them on their Family page.</p></Card>
        : (
          <Card title={<>Last checked <CalendarDate iso={s.checkedOn} /></>} titleId="health-h">
            {s.state === "added" ? <HealthFacts details={s.details} /> : <p>{CANT_OPEN}</p>}
          </Card>
        )}
    </main>
  );
}
