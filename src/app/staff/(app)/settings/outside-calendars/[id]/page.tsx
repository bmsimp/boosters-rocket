import { notFound } from "next/navigation";
import { requirePluginPage } from "@/lib/guards";
import { isUuid } from "@/lib/seasons/ids";
import { calendarPage, titleWords, type EventRow } from "@/plugins/outside-calendars/staff";
import { PageAnswer } from "@/app/components/page-answer";
import { Card, DataTable, EmptyState, LinkButton, LocalTime, Notice, PageHeader, StatusBadge } from "@/app/components/ui";
import { changeCalendarAction, leaveOutAction, putBackAction, readAgainAction, removeCalendarAction, showCalendarAction, stopCalendarAction } from "../actions";
import { CalendarDrawer, Press, RemoveCalendar, StopShowing } from "../forms";
import { dayWords, eventTimeWords } from "../when";

export const metadata = { title: "Outside calendar" };
export const dynamic = "force-dynamic";

/** Under an event's name: called off by whoever runs the calendar, left out by staff, or nothing. */
function noteOf(e: EventRow) {
  if (!e.cancelled && e.leftOutWith === null) return null;
  return (
    <span className="when">
      {e.cancelled && <StatusBadge tone="neutral">Cancelled</StatusBadge>}{e.cancelled && e.leftOutWith !== null && " "}
      {e.leftOutWith !== null && <StatusBadge tone="neutral">Left out</StatusBadge>}{e.leftOutWith ? ` with ${e.leftOutWith} more of the same title` : null}
    </span>
  );
}

/**
 * One outside calendar (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, section 4; the mock's screen 7):
 * its events still to come as families would see them, 50 at a time (`?page=`), each with Leave out or Put back, which
 * go by title. Not shown yet: Show to families, Change and Remove. Shown: Read it again, Change and Stop showing. Admin
 * only; no family's data, so opening it isn't audited. The calendar's words are text only, never a link or HTML.
 */
export default async function OutsideCalendarPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePluginPage("outside-calendars", "Settings.OutsideCalendars.ReadWrite");
  const { id } = await params, query = await searchParams, asked = Number(query?.page);
  const c = isUuid(id) ? await calendarPage(id, Number.isSafeInteger(asked) ? asked : 1) : null;
  if (!c) notFound();
  const here = `/staff/settings/outside-calendars/${c.id}`, shown = c.state !== "not_shown";
  const change = <CalendarDrawer change={{ name: c.name, host: c.host, shown }} save={changeCalendarAction.bind(null, c.id)} />;
  return (
    <main className="wrap single">
      <PageAnswer first={query?.was === "added" && !shown ? { ok: true, message: "Added. Look over its events, then show it to families." } : undefined} head={<PageHeader title={c.name} back={{ href: "/staff/settings/outside-calendars", label: "Outside calendars" }}
        lede={<>{c.found === 1 ? "1 event" : `${c.found.toLocaleString("en-US")} events`} from {c.host}{c.readAt && <>, read <LocalTime iso={c.readAt.toISOString()} /></>}.</>} />}>
        {(c.state === "late" || c.failing) && (
          <Notice tone={c.state === "late" ? "warning" : "info"} title={c.state === "late" ? "Can't be read" : "The last read didn't work"} titleId="failing-h" live="none">
            <p>{c.failing ?? "The portal hasn't read it for over two days."}{shown && c.readAt && <> Families still see its events as of <LocalTime iso={c.readAt.toISOString()} dateOnly />.</>}</p>
          </Notice>
        )}
        <Card title={shown ? "Shown to families" : "Not shown to families yet"} titleId="shown-h">
          <p>{shown ? "Every family sees these events." : "Every family will see these events."}</p>
          <div className="settings-open">
            {shown ? <>
              <Press label="Read it again" busy="Reading…" variant="tonal" act={readAgainAction.bind(null, c.id)} />
              {change}
              <StopShowing name={c.name} act={stopCalendarAction.bind(null, c.id)} />
            </> : <>
              <Press label="Show to families" busy="Showing…" variant="filled" size="lg" act={showCalendarAction.bind(null, c.id)} />
              {change}
              <RemoveCalendar name={c.name} act={removeCalendarAction.bind(null, c.id)} />
            </>}
          </div>
        </Card>
        <Card title="Its next events, soonest first" titleId="events-h">
          {c.leftOff > 0 && <Notice tone="info" live="none">{c.leftOff === 1 ? "1 event or date isn't here" : `${c.leftOff.toLocaleString("en-US")} events or dates aren't here`}. The portal couldn&apos;t read them, or there were too many to keep.</Notice>}
          {c.events.length > 0 && <p>Leave out hides every event with the same title.</p>}
          {c.events.length === 0 ? <EmptyState title="Nothing coming up.">This calendar has no events from today on.</EmptyState> : (
            <DataTable caption={`The next events of ${c.name}, soonest first`} captionHidden rows={c.events} rowKey={(e) => e.key} columns={[
              { key: "when", header: "When", sorted: "ascending", cell: (e) => <>{dayWords(e.startsOn)}<span className="when">{eventTimeWords(e)}</span></> },
              { key: "event", header: "Event", rowHeader: true, cell: (e) => <>{titleWords(e.title)}{noteOf(e)}</> },
              { key: "place", header: "Place", cell: (e) => e.place || "Not given" },
              { key: "change", header: "Change", quiet: true, cell: (e) => (e.leftOutWith === null
                ? <Press key="out" label="Leave out" busy="Leaving out…" context={titleWords(e.title)} variant="outlined" size="sm" act={leaveOutAction.bind(null, c.id, e.title)} />
                : <Press key="back" label="Put back" busy="Putting back…" context={titleWords(e.title)} variant="outlined" size="sm" act={putBackAction.bind(null, c.id, e.title)} />) },
            ]} />
          )}
          {c.pages > 1 && (
            <div className="row-actions box-foot">
              {c.page > 1 && <LinkButton variant="outlined" href={c.page === 2 ? here : `${here}?page=${c.page - 1}`}>Show earlier events</LinkButton>}
              {c.page < c.pages && <LinkButton variant="outlined" href={`${here}?page=${c.page + 1}`}>Show later events</LinkButton>}
            </div>
          )}
        </Card>
      </PageAnswer>
    </main>
  );
}
