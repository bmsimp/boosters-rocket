import { notFound } from "next/navigation";
import { requireParentPage } from "@/lib/guards";
import { myStudentHealth } from "@/lib/student-health/my-health";
import { HealthEditor } from "./health-editor";

// The title names no student: it stays in the browser's history.
export const metadata = { title: "Health details" };
export const dynamic = "force-dynamic";

/**
 * One student's health details, for the guardians of their family (docs/superpowers/specs/2026-12-21-health-details-design.md,
 * section 5). The id in the address is looked up within the session's family among its active students; any other, and
 * every one while the club has health details off, answers 404.
 */
export default async function StudentHealthPage({ params }: { params: Promise<{ studentId: string }> }) {
  const { studentId } = await params;
  const ctx = await requireParentPage(`/family/health/${studentId}`);
  const health = await myStudentHealth(ctx.familyId, studentId);
  if (!health) notFound();
  return <main className="wrap single family-page"><HealthEditor health={health} /></main>;
}
