import { requireStaffPage } from "@/lib/guards";
import { clubToday } from "@/lib/settings/club";
import { readerChoices } from "@/lib/student-health/readers";
import { lastDeleteDay } from "@/lib/student-health/setting";
import { healthUntil, storedHealth } from "@/lib/student-health/state";
import { daysAfter } from "@/lib/volunteer/clock";
import { CalendarDate, Card, Drawer, KeyValue, LinkButton, Notice } from "@/app/components/ui";
import { PageAnswer } from "@/app/components/page-answer";
import { SettingsHeader } from "../back-to-settings";
import { DateForm, ReadersForm, TurnOffButton, TurnOnForm } from "./forms";

export const metadata = { title: "Student health details" };
export const dynamic = "force-dynamic";

const QUESTIONS = "https://github.com/bmsimp/boosters-rocket/blob/main/docs/student-health-lawyer-questions.md";
const NAMES = new Intl.ListFormat("en-US", { style: "long", type: "conjunction" });

/**
 * The club's switch for students' health details, an Admin's alone (docs/superpowers/specs/2026-12-21-health-details-design.md,
 * section 3): off until a lawyer has answered, a delete date is picked and a reader is named. It shows no detail and
 * no count, and being able to open it lets nobody read any.
 */
export default async function StudentHealthSettingsPage() {
  const ctx = await requireStaffPage("Settings.StudentHealth.ReadWrite");
  const [until, stored, people, today] = await Promise.all([healthUntil(), storedHealth(), readerChoices(), clubToday()]);
  const days = { min: daysAfter(today, 1), max: lastDeleteDay(today) };
  const readers = people.filter((p) => p.reader).map((p) => p.name);
  return (
    <main className="wrap single">
      <PageAnswer head={<SettingsHeader effective={ctx.effective} title="Student health details" lede="Guardians add what a chaperone needs in an emergency." />}>
        {until === null ? (
          <Card title="Turn on student health details" titleId="health-on-h">
            <TurnOnForm people={people} days={days}
              questions={<p><LinkButton plain variant="outlined" href={QUESTIONS} target="_blank" rel="noreferrer">Read the questions for a lawyer</LinkButton></p>} />
          </Card>
        ) : (
          <Card title="On" titleId="health-on-h" actions={<>
            <Drawer param="readers" label="Change who can read them" variant="tonal"><ReadersForm people={people} /></Drawer>
            <Drawer param="date" label="Change the date" variant="tonal"><DateForm day={until} days={days} /></Drawer>
            <TurnOffButton />
          </>}>
            {readers.length === 0 && <Notice tone="warning" live="none">Nobody can read them now. Choose who can.</Notice>}
            <KeyValue items={[
              { key: "date", label: "Deleted on", value: <CalendarDate iso={until} /> },
              readers.length > 0 && { key: "readers", label: "Who can read them", value: NAMES.format(readers) },
              stored.lawyer && { key: "lawyer", label: "Lawyer's answers", value: <>Confirmed by {stored.lawyer.name}, <CalendarDate iso={stored.lawyer.on} /></> },
            ]} />
          </Card>
        )}
      </PageAnswer>
    </main>
  );
}
