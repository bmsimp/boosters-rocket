import { requireHealthReaderPage } from "@/lib/guards";
import { healthRoster } from "@/lib/student-health/staff";
import { lastDeleteDay } from "@/lib/student-health/setting";
import { sheetsOut, tripChoices } from "@/lib/student-health/sheets";
import { clubToday } from "@/lib/settings/club";
import { CalendarDate, Card, EmptyState, LinkButton, List, ListRow, LocalTime, PageHeader, StatusBadge } from "@/app/components/ui";
import { PageAnswer } from "@/app/components/page-answer";
import { destroyedAction } from "./actions";
import { DestroyedButton, SheetDrawer } from "./sheet-forms";

export const metadata = { title: "Students' health details" };
export const dynamic = "force-dynamic";

/**
 * Students' health details, for the readers an Admin named (docs/superpowers/specs/2026-12-21-health-details-design.md,
 * section 5): the printed trip sheets still out, and every active student with whether theirs are added and when they
 * were last checked. It never says who has an allergy, nor who has nothing to tell. While health details are off the
 * page stays only for the sheets that wait to be marked destroyed.
 */
export default async function StudentsHealthPage() {
  const ctx = await requireHealthReaderPage({ sheets: true });
  const [sheets, students, trips, today] = await Promise.all([sheetsOut(), ctx.healthOn ? healthRoster() : [], ctx.healthOn ? tripChoices() : [], clubToday()]);
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader title="Students' health details" lede={ctx.healthOn ? "The club keeps a record each time you open a student or print a sheet." : undefined}
        actions={ctx.healthOn && students.length > 0 && (
          <SheetDrawer trips={trips} students={students.map(({ id, name }) => ({ id, name }))} days={{ min: today, max: lastDeleteDay(today) }} />
        )} />}>
        {sheets.length > 0 && (
          <Card title="Printed trip sheets" titleId="sheets-h">
            <List>
              {sheets.map((s) => (
                <ListRow key={s.id} title={s.trip}
                  meta={[<span key="on">Trip on <CalendarDate iso={s.on} />{s.endsOn !== s.on && <> to <CalendarDate iso={s.endsOn} /></>}</span>,
                    !s.over && <span key="at">printed <LocalTime iso={s.printedAt} dateOnly /></span>, `${s.students} ${s.students === 1 ? "student" : "students"}`]}
                  action={s.over ? <DestroyedButton trip={s.trip} act={destroyedAction.bind(null, s.id)} />
                    : ctx.healthOn && <LinkButton variant="tonal" size="sm" href={`/staff/student-health/sheets/${s.id}`}>Open this sheet<span className="visually-hidden">: {s.trip}</span></LinkButton>} />
              ))}
            </List>
          </Card>
        )}
        {ctx.healthOn && (
          <Card title="Students" titleId="students-h">
            {students.length === 0 ? <EmptyState title="No active students yet" /> : (
              <List>
                {students.map((s) => (
                  <ListRow key={s.id} href={`/staff/student-health/${s.id}`} title={s.name}
                    meta={s.unreadable ? [<StatusBadge key="cant" tone="late">Can&apos;t be opened</StatusBadge>, "Ask the family"] : s.checkedOn ? ["Added", <span key="on">checked <CalendarDate iso={s.checkedOn} /></span>] : "Not added yet"} />
                ))}
              </List>
            )}
          </Card>
        )}
      </PageAnswer>
    </main>
  );
}
