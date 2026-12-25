import { notFound } from "next/navigation";
import { requireParentPage } from "@/lib/guards";
import { standingWords } from "@/lib/calendar/absence-rules";
import { myClubEvent, myEventAnswers, myOtherFamilies, type MyAnswers, type OtherFamily } from "@/lib/calendar/my-calendar";
import { whenWords } from "@/lib/calendar/rules";
import { chooseFamilyAction } from "../../../choose-family/actions";
import { Button, Card, KeyValue, List, ListRow, Notice, PageHeader } from "../../../components/ui";
import { StudentRow } from "./answers";

export const metadata = { title: "Calendar event" };
export const dynamic = "force-dynamic";

/** What a card says of who hears it: the person emailed, or staff on the event. Nothing once the event has started. */
function Answers({ eventId, a }: { eventId: string; a: MyAnswers }) {
  if (a.card === "came") {
    return (
      <Card title="Who came" titleId="came-h">
        <List label="Your students">{a.students.map((s) => (
          <ListRow key={s.studentId} title={s.name} meta={[
            `${s.name} was marked as ${s.came ? "there" : "not there"}.`,
            s.saidOut ? `You told us ${s.name} couldn't make it.` : !s.came && a.mayCorrect ? "If that's wrong, please tell the club." : "",
          ].filter(Boolean).join(" ")} />))}</List>
      </Card>
    );
  }
  return (
    <Card title="Who can't make it" titleId="cant-h"
      description={!a.open ? undefined : a.told ? `Press a button and we'll email ${a.told}.` : "Press a button and staff will see it on the event."}>
      <List label="Your students">{a.students.map((s) => (
        <StudentRow key={s.studentId} eventId={eventId} studentId={s.studentId} name={s.name} out={s.out} reason={s.reason} emailing={s.emailing ? a.told : null}
          dayMoved={s.dayMoved} open={a.open} />))}</List>
    </Card>
  );
}

/**
 * The students of the person's other family, whom an emailed link may be about: where each stands, and one press that
 * switches to that family and comes back here, since an answer is taken only for the family showing.
 */
function InOtherFamily({ eventId, f, titleId }: { eventId: string; f: OtherFamily; titleId: string }) {
  return (
    <Card title={f.name} titleId={titleId} description="To answer for this family, switch to it."
      // Both arguments are bound, as the chooser binds them: the form's FormData comes after.
      actions={<form action={chooseFamilyAction.bind(null, f.guardianId, `/calendar/${eventId}`)}><Button type="submit">Switch to {f.name}</Button></form>}>
      <List label={`Students in ${f.name}`}>{f.students.map((s) => (
        <ListRow key={s.studentId} title={s.name} meta={standingWords(s.name, s)} status={s.out ? { tone: "done" } : undefined} />))}</List>
    </Card>
  );
}

/**
 * One club event (spec section 4): what, when, where, who it's for and its details, and Cancelled with the club's
 * words. The id in the address is looked for only among the events this person's families may see, the one showing
 * first (myClubEvent()), so an emailed link opens whichever is showing, as a message's does; any other id, and one that doesn't exist, is Not found, the same answer. An event that asks also has the family's own students:
 * who can't make it, and after the event who came (docs/superpowers/specs/2026-12-22-cant-make-it-design.md).
 */
export default async function CalendarEventPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireParentPage(`/calendar/${id}`);
  const e = await myClubEvent(ctx, id);
  if (!e) notFound();
  const [answers, others] = await Promise.all([myEventAnswers(ctx, id), myOtherFamilies(ctx, id)]);
  const cards = others.map((f, n) => ({ f, card: <InOtherFamily key={n} titleId={`other-${n}-h`} eventId={e.id} f={f} /> }));
  // A moved day asks a family again, by email: when it asks only the other family, its card is what the link is for.
  const showingAsked = answers !== null && answers.card !== "came" && answers.students.some((s) => s.dayMoved);
  const first = ({ f }: { f: OtherFamily }) => !showingAsked && f.students.some((s) => s.dayMoved);
  return (
    <main className="wrap single">
      <PageHeader title={e.title} back={{ href: "/calendar", label: "Back to Calendar" }}
        lede={e.kindWords} />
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
      {cards.filter(first).map((c) => c.card)}
      {answers && <Answers eventId={e.id} a={answers} />}
      {cards.filter((c) => !first(c)).map((c) => c.card)}
    </main>
  );
}
