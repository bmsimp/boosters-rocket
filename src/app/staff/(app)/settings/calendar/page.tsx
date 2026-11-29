import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { calendarFeedsAllowed } from "@/lib/settings/calendar";
import { Card, ConfirmDialog, StateWords } from "@/app/components/ui";
import { SettingsHeader } from "../back-to-settings";
import { SwitchButton } from "../parents/forms";
import { setCalendarFeedsAction } from "./actions";

export const metadata = { title: "Calendar links" };
export const dynamic = "force-dynamic";

/**
 * The club's switch for families' private calendar links (the calendar spec, section 5): on, each guardian may add
 * their family's calendar to their phone; off, every link stops at once, and on again brings the same links back.
 * Seen with the Club's read; changed by an Admin alone (Settings.Calendar.ReadWrite), and shown to anyone else
 * read-only with the line that says who can.
 */
export default async function CalendarSettingsPage() {
  const ctx = await requireStaffPage("Settings.Club.Read");
  const on = await calendarFeedsAllowed();
  const canChange = can(ctx.effective, "Settings.Calendar.ReadWrite");
  return (
    <main className="wrap single">
      <SettingsHeader effective={ctx.effective} title="Calendar links" lede="Each parent can add their family's calendar to their phone through a private link." />
      <Card title="Families' calendar links" titleId="cal-links-h">
        <StateWords state={on ? "done" : "waived"} words={on ? "On: parents can add their family's calendar to their phone" : "Off: every link has stopped"} />
        <p>{on
          ? "Turning links off stops every one at once. Turning them on again brings the same links back."
          : "Calendars using a link stop updating. Turning links on again brings the same links back."}</p>
        {!canChange
          ? <p className="hint">Only an Admin can change this.</p>
          : on
            ? <ConfirmDialog label="Turn calendar links off" cancelLabel="Keep links on" busyLabel="Saving…"
                consequence="Every family's calendar stops updating until you turn links on again." act={setCalendarFeedsAction.bind(null, false)} />
            : <SwitchButton label="Turn calendar links on" pendingLabel="Saving…" act={setCalendarFeedsAction.bind(null, true)} />}
      </Card>
    </main>
  );
}
