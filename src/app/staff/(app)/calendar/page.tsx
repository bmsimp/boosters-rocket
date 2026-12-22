import Link from "next/link";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { familiesReached, listClubEvents, SHOWS, type Show, type StaffEventRow } from "@/lib/calendar/staff";
import { groupChoices } from "@/lib/calendar/groups";
import { tellChoices } from "@/lib/calendar/attendance";
import { timeWords } from "@/lib/calendar/rules";
import { dateWords } from "@/lib/volunteer/clock";
import { Card, DataTable, Drawer, EmptyState, LinkButton, PageHeader, StatusBadge, Toolbar } from "@/app/components/ui";
import { createClubEventAction } from "./actions";
import { EventForm } from "./event-form";

export const metadata = { title: "Calendar" };
export const dynamic = "force-dynamic";

const SHOW_WORDS: Record<Show, { label: string; caption: string; none: string }> = {
  upcoming: { label: "Upcoming", caption: "Upcoming events, soonest first", none: "No events coming up." },
  past: { label: "Past", caption: "Past events, the latest first", none: "No past events yet." },
  cancelled: { label: "Cancelled", caption: "Cancelled events, soonest first", none: "No cancelled events." },
};

/** Where an event stands, in words with its icon: scheduled, on today, or cancelled. */
function State({ e }: { e: StaffEventRow }) {
  if (e.cancelled) return <StatusBadge tone="neutral">Cancelled</StatusBadge>;
  return e.today ? <StatusBadge tone="info">Today</StatusBadge> : <StatusBadge tone="neutral">Scheduled</StatusBadge>;
}

/** Upcoming, Past and Cancelled: three links in a connected group, so Back and a shared address both work. */
function ShowChoice({ show }: { show: Show }) {
  return (
    <nav className="connected" aria-label="Show">
      <div className="connected-options">
        {SHOWS.map((s) => (
          <Link key={s} className="connected-option" href={s === "upcoming" ? "/staff/calendar" : `/staff/calendar?show=${s}`} aria-current={s === show ? "page" : undefined}>{SHOW_WORDS[s].label}</Link>
        ))}
      </div>
    </nav>
  );
}

/**
 * The club's calendar for staff (spec section 6): its events in a table, by Upcoming, Past or Cancelled, and Add an
 * event in a Drawer (`?add=event`), with the way to Groups for staff who may see every family's students. A row
 * opens the event's page, where it is changed or cancelled. Not audited: it shows no one family's data.
 */
export default async function StaffCalendarPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireStaffPage("Calendar.Event.Read");
  const asked = ((await searchParams) ?? {}).show;
  const show: Show = SHOWS.find((s) => s === asked) ?? "upcoming";
  const mayChange = can(ctx.effective, "Calendar.Event.ReadWrite");
  const [rows, reach, groups, tellable] = await Promise.all([listClubEvents(show), mayChange ? familiesReached({ id: "", audience: "everyone" }) : Promise.resolve(0),
    mayChange ? groupChoices() : Promise.resolve([]), mayChange ? tellChoices() : Promise.resolve([])]);
  const add = mayChange ? (
    <Drawer param="add" value="event" label="Add an event" variant="filled" description="Families it's for see it on their calendar at once.">
      <EventForm id="add-event" tellable={tellable} reach={reach} groups={groups} mayAddGroup={can(ctx.effective, "Calendar.Groups.ReadWrite") && can(ctx.effective, "Roster.Read")} save={createClubEventAction} />
    </Drawer>
  ) : undefined;
  return (
    <main className="wrap single">
      <PageHeader title="Calendar" lede="Families' calendars also show their due dates and volunteer shifts; change those on Seasons and Volunteering." actions={add} />
      <Card title="Events" titleId="events-h">
        <Toolbar label="Which events" end={can(ctx.effective, "Roster.Read") ? <LinkButton variant="outlined" href="/staff/calendar/groups">{can(ctx.effective, "Calendar.Groups.ReadWrite") ? "Keep the groups" : "See the groups"}</LinkButton> : undefined}>
          <ShowChoice show={show} />
        </Toolbar>
        {rows.length === 0 ? <EmptyState title={SHOW_WORDS[show].none}>{show === "upcoming" && mayChange ? "Add the club's practices, games and meetings, and families see them on their calendar." : undefined}</EmptyState> : (
          <DataTable caption={SHOW_WORDS[show].caption} captionHidden rows={rows} rowKey={(e) => e.id} columns={[
            { key: "when", header: "When", cell: (e) => <>{dateWords(e.startsOn)}<span className="when">{timeWords(e)}</span></> },
            { key: "event", header: "Event", rowHeader: true, cell: (e) => <><Link href={`/staff/calendar/${e.id}`}>{e.title}</Link>
              <span className="when">{e.kindWords}{e.weeklyUntil ? ` · weekly until ${dateWords(e.weeklyUntil)}` : ""}</span></> },
            { key: "for", header: "For", cell: (e) => e.forWords },
            { key: "place", header: "Place", cell: (e) => e.place || "No place given" },
            { key: "state", header: "State", cell: (e) => <State e={e} /> },
          ]} />
        )}
      </Card>
    </main>
  );
}
