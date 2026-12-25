import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { attendanceSheet } from "@/lib/calendar/attendance";
import { monthDayWords } from "@/lib/calendar/absence-rules";
import { Card, EmptyState, LinkButton, PageHeader } from "@/app/components/ui";
import { saveAttendanceAction } from "../../actions";
import { WhoCameForm } from "./who-came-form";

export const metadata = { title: "Mark who came" };
export const dynamic = "force-dynamic";

/**
 * Mark who came (docs/superpowers/specs/2026-12-22-cant-make-it-design.md, section 4): every student an event that asks is
 * for, ticked but for those who said they can't make it, on a phone at the door; once anyone is marked, those with no mark,
 * and always those who joined after the event ended, are apart under Not marked until staff choose for them. From the event's start until 14 days
 * after it; Not found at any other time, as for an event that isn't there. It shows names and no reason, for many
 * families, so opening it isn't audited, as a group's page isn't; each save and download is. The download is of what is saved, so it is offered once something is.
 */
export default async function WhoCamePage({ params }: { params: Promise<{ id: string }> }) {
  await requireStaffPage("Calendar.Attendance.ReadWrite");
  const { id } = await params;
  const sheet = await attendanceSheet(id);
  if (!sheet) notFound();
  return (
    <main className="wrap single who-came">
      <PageHeader title="Mark who came" back={{ href: `/staff/calendar/${sheet.id}`, label: "Back to the event" }}
        lede={`${sheet.title}, ${monthDayWords(sheet.startsOn)}. This is the club's own list, not the school's attendance. Families see their own student's mark after the event.`}
        actions={sheet.marked ? <LinkButton plain variant="outlined" href={`/staff/calendar/${sheet.id}/who-came/download`}>Download this list</LinkButton> : undefined} />
      {sheet.students.length === 0
        ? <Card title="Students" titleId="students-h"><EmptyState title="No students in this event's groups." /></Card>
        : <WhoCameForm students={sheet.students} save={saveAttendanceAction.bind(null, sheet.id)} />}
    </main>
  );
}
