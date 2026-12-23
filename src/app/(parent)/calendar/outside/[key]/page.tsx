import { notFound } from "next/navigation";
import { requireParentPage } from "@/lib/guards";
import { CANT_SHOW, outsideEvent } from "@/lib/calendar/outside";
import { whenWords } from "@/lib/calendar/rules";
import { Card, KeyValue, LocalTime, Notice, PageHeader } from "../../../../components/ui";

export const metadata = { title: "Calendar event" };
export const dynamic = "force-dynamic";

const BACK = { href: "/calendar", label: "Back to Calendar" };

/**
 * An event of a calendar outside the portal (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, section 3;
 * the mock's screen 3), the same for every family: when, where, its details, whose calendar it is from and when that was
 * last read. Its words are someone else's, so they are drawn as text alone: no address in them can be pressed. Any key
 * that isn't an event families are shown is Not found, always the same.
 */
export default async function OutsideEventPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const ctx = await requireParentPage(`/calendar/outside/${key}`);
  const e = await outsideEvent(ctx.familyId, key);
  if (!e) notFound();
  if (e === "failed") {
    return <main className="wrap single"><PageHeader title="Calendar event" back={BACK} /><Notice tone="info" live="none">{CANT_SHOW}</Notice></main>;
  }
  return (
    <main className="wrap single">
      <PageHeader title={e.title} back={BACK} lede={`From ${e.calendar}`} />
      {e.cancelled && <Notice tone="warning" live="none" title="Cancelled" titleId="cancelled-h">This calendar says the event is cancelled.</Notice>}
      <Card title="When and where" titleId="when-h">
        <KeyValue items={[
          { key: "when", label: "When", value: whenWords(e) },
          { key: "where", label: "Where", value: e.place || "The calendar doesn't say." },
        ]} />
        {e.details && <p className="calendar-details">{e.details}</p>}
        <p className="hint calendar-read">Last read from {e.calendar} on <LocalTime iso={e.readAt.toISOString()} />.</p>
      </Card>
    </main>
  );
}
