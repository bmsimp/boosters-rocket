import Link from "next/link";
import { requirePluginPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { CALENDARS_MAX } from "@/plugins/outside-calendars/limits";
import { listCalendars, shownCount, type CalendarRow } from "@/plugins/outside-calendars/staff";
import { PageAnswer } from "@/app/components/page-answer";
import { Card, DataTable, EmptyState, LocalTime, Notice, StatusBadge } from "@/app/components/ui";
import { turnOffIntegrationAction } from "../integrations/actions";
import { IntegrationHead } from "../integration-head";
import { calendarsRow } from "../statuses";
import { addCalendarAction } from "./actions";
import { CalendarDrawer, TurnOffCalendars } from "./forms";

export const metadata = { title: "Outside calendars" };
export const dynamic = "force-dynamic";

/** A calendar's state in words. One that can't be read says what families still see. */
function State({ c }: { c: CalendarRow }) {
  if (c.state === "shown") return <StatusBadge tone="done">Shown to families</StatusBadge>;
  if (c.state === "not_shown") return <StatusBadge tone="neutral">Not shown yet</StatusBadge>;
  return <><StatusBadge tone="due">Can&apos;t be read</StatusBadge>{c.readAt && <span className="when">Families still see its events as of <LocalTime iso={c.readAt.toISOString()} dateOnly />.</span>}</>;
}

/**
 * Outside calendars (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, section 4; the mock's screen 5): each
 * calendar with the host it is from, when it was last read and its state; Add a calendar in a Drawer (`?add=calendar`);
 * and Turn off, the Integrations page's own permission. Admin only. No family's data, so opening it isn't audited, and
 * no address: it is sealed, and never sent here.
 */
export default async function OutsideCalendarsPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requirePluginPage("outside-calendars", "Settings.OutsideCalendars.ReadWrite");
  const [calendars, shown, row] = await Promise.all([listCalendars(), shownCount(), calendarsRow()]);
  const removed = (await searchParams)?.was === "removed"; // said here, since the calendar's own page is gone
  const full = calendars.length >= CALENDARS_MAX;
  return (
    <main className="wrap single">
      <PageAnswer first={removed ? { ok: true, message: "The calendar is removed." } : undefined} head={<IntegrationHead of="outside-calendars" title="Outside calendars" status={row!.status} lede="Families see these beside the club's events. Each is read again every 6 hours."
        action={full ? undefined : <CalendarDrawer save={addCalendarAction} />} />}>
      {full && <Notice tone="info" live="none">The portal keeps {CALENDARS_MAX} outside calendars at most. Stop showing and remove one to add another.</Notice>}
      <Card title="Calendars" titleId="calendars-h">
        {calendars.length === 0 ? <EmptyState title="No calendars yet.">Add a school&apos;s or another public calendar.</EmptyState> : (
          <DataTable caption="Outside calendars, in the order they were added" captionHidden rows={calendars} rowKey={(c) => c.id} columns={[
            { key: "name", header: "Calendar", rowHeader: true, cell: (c) => <Link href={`/staff/settings/outside-calendars/${c.id}`}>{c.name}</Link> },
            { key: "from", header: "From", cell: (c) => c.host },
            { key: "read", header: "Last read", cell: (c) => (c.readAt ? <LocalTime iso={c.readAt.toISOString()} /> : "Not yet") },
            { key: "state", header: "State", cell: (c) => <State c={c} /> },
          ]} />
        )}
      </Card>
      <Card title="Turn off" titleId="calendars-off-h">
        <p>For a club that no longer shows calendars from outside.</p>
        {can(ctx.effective, "Settings.Integrations.ReadWrite") ? <TurnOffCalendars shown={shown} act={turnOffIntegrationAction.bind(null, "outside-calendars")} />
          : <p className="hint">Only an Admin can turn outside calendars off.</p>}
      </Card>
      </PageAnswer>
    </main>
  );
}
