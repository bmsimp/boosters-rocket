import { notFound } from "next/navigation";
import { requireParentPage } from "@/lib/guards";
import { myClubEvent } from "@/lib/calendar/my-calendar";
import { whenWords } from "@/lib/calendar/rules";
import { Card, KeyValue, Notice, PageHeader } from "../../../components/ui";

export const metadata = { title: "Calendar event" };
export const dynamic = "force-dynamic";

/**
 * One club event (spec section 4): what, when, where, who it's for and its details, and Cancelled with the club's
 * words. The id in the address is looked for only among the events this family may see (myClubEvent()); any other
 * id, and one that doesn't exist, is Not found, the same answer.
 */
export default async function CalendarEventPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireParentPage(`/calendar/${id}`);
  const e = await myClubEvent(ctx, id);
  if (!e) notFound();
  return (
    <main className="wrap single">
      <PageHeader title={e.title} back={{ href: "/calendar", label: "Back to Calendar" }}
        lede={`${e.kindWords} · for ${e.forWords === "Everyone" ? "everyone in the club" : e.forWords}`} />
      {e.cancelled && (
        <Notice tone="warning" live="none" title="Cancelled" titleId="cancelled-h">
          {e.cancelWords ? `The club says: “${e.cancelWords}”` : "The club has cancelled this event."}
        </Notice>
      )}
      <Card title="When and where" titleId="when-h">
        <KeyValue items={[
          { key: "when", label: "When", value: whenWords(e) },
          { key: "where", label: "Where", value: e.place || "The club hasn't said where yet." },
          { key: "for", label: "For", value: e.forWords },
        ]} />
        {e.details && <p className="calendar-details">{e.details}</p>}
      </Card>
    </main>
  );
}
