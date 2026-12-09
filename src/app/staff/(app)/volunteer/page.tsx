import Link from "next/link";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { listEvents, type EventSummary } from "@/lib/volunteer/setup";
import { getVolunteerSettings } from "@/lib/volunteer/settings";
import { dateWords } from "@/lib/volunteer/clock";
import { DataTable } from "@/app/components/data-table";
import { Drawer } from "@/app/components/ui";
import { ComingSoonLine } from "../coming-soon-line";
import { createEventAction, saveCutoffAction } from "./actions";
import { CutoffForm, EventForm } from "./forms";

export const metadata = { title: "Volunteer" };
export const dynamic = "force-dynamic";

/** Events, a row each: the event, its day, where, and how its places are filling. */
function EventList({ events, caption }: { events: EventSummary[]; caption: string }) {
  return (
    <DataTable caption={caption} captionHidden rows={events} rowKey={(e) => e.id} columns={[
      { key: "name", header: "Event", rowHeader: true, cell: (e) => <Link href={`/staff/volunteer/${e.id}`}>{e.name}</Link> },
      { key: "date", header: "Date", cell: (e) => dateWords(e.onDate) },
      { key: "where", header: "Where", cell: (e) => e.location },
      { key: "places", header: "Shifts and places", cell: (e) => (e.cancelled ? "Cancelled" : e.shifts === 0 ? "No shifts yet"
        : `${e.shifts} ${e.shifts === 1 ? "shift" : "shifts"} · ${e.filled} of ${e.places} places filled`) },
    ]} />
  );
}

/** Volunteer events, the soonest first, then earlier ones; a new event; and the cut-off for cancelling. */
export default async function VolunteerEventsPage() {
  const ctx = await requireStaffPage("Volunteer.Event.Read");
  const canChange = can(ctx.effective, "Volunteer.Event.ReadWrite");
  const canCredit = can(ctx.effective, "Volunteer.Credit.ReadWrite");
  const [{ upcoming, past }, { cutoffHours }] = await Promise.all([listEvents(), getVolunteerSettings()]);
  return (
    <main className="wrap single">
      <h1 className="page-title">Volunteer</h1>
      <p className="lede">Events with shifts families sign up for. Parents see how many places are filled, never who.</p>
      <ComingSoonLine part="volunteering" />

      <section className="box" aria-labelledby="upcoming-h"><h2 id="upcoming-h">Coming up</h2>
        {upcoming.length === 0 ? <p>No events coming up.{canChange ? " Add one below." : ""}</p> : <EventList events={upcoming} caption="Events coming up, the soonest first" />}
      </section>

      {canCredit && (
        <section className="box" aria-labelledby="credit-h"><h2 id="credit-h">Credit</h2>
          <p>Check-ins count as volunteering done. See each family&apos;s credit, and credit volunteering done outside the portal, under <Link href="/staff/volunteer/credit">Volunteer credit</Link>.</p>
        </section>
      )}

      {canChange && (
        <section className="box" aria-labelledby="new-h"><h2 id="new-h">Add an event</h2>
          <EventForm save={createEventAction} label="Add event" />
        </section>
      )}

      <section className="box" aria-labelledby="cutoff-h"><h2 id="cutoff-h">Cancelling</h2>
        <p>Guardians can cancel a sign-up up to {cutoffHours} {cutoffHours === 1 ? "hour" : "hours"} before the shift. After that, they&apos;re asked to contact the event&apos;s contact.</p>
        {canChange && <div className="row-actions"><Drawer param="cutoff" label="Change the cut-off"><CutoffForm initial={cutoffHours} save={saveCutoffAction} /></Drawer></div>}
      </section>

      {past.length > 0 && (
        <section className="box" aria-labelledby="past-h"><h2 id="past-h">Earlier events</h2><EventList events={past} caption="Earlier events, the latest first" /></section>
      )}
    </main>
  );
}
