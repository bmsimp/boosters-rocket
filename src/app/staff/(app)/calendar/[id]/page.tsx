import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { familiesReached, staffClubEvent } from "@/lib/calendar/staff";
import { groupChoices } from "@/lib/calendar/groups";
import { attendanceDownload, eventAbsences, tellChoices } from "@/lib/calendar/attendance";
import { mayMark, maySay, outWords } from "@/lib/calendar/absence-rules";
import { mayBeTold, toldName } from "@/lib/calendar/absence-told";
import { eventEmailReach, lastEventMail } from "@/lib/calendar/mail";
import { mailCountWords, whenWords } from "@/lib/calendar/rules";
import { messagesEmailAllowed } from "@/lib/settings/messages";
import { getClubSettings } from "@/lib/settings/club";
import { writeAudit } from "@/lib/audit/log";
import { dateWords } from "@/lib/volunteer/clock";
import { Card, DataTable, Drawer, KeyValue, LinkButton, LocalTime, Notice, PageHeader } from "@/app/components/ui";
import { cancelClubEventAction, updateClubEventAction } from "../actions";
import { EventForm } from "../event-form";
import { CancelEvent } from "./cancel-event";

export const metadata = { title: "Calendar event" };
export const dynamic = "force-dynamic";

/**
 * One club event as staff see it (spec section 6): its facts, the note for staff, how many families it reaches, and,
 * for staff who may change events, Change this event (a Drawer, `?edit=<id>`) and Cancel this event (a ConfirmDialog,
 * with Cancel this and the later ones for a weekly series), each offering "Email the families" while the club allows
 * email, with how many addresses it goes to; once an email has been queued, how the last one has gone, in counts only
 * (lastEventMail(): sent, waiting, failed, never an address). An event that asks also has Can't make it: who is out, with their
 * families and any reason, for staff who may see it (the count alone otherwise), and Mark who came from its start until
 * 14 days after it (docs/superpowers/specs/2026-12-22-cant-make-it-design.md). A past or cancelled event can't be changed. Not audited,
 * as an event is the same for every family it reaches, but when the list shows a family's reason.
 */
export default async function StaffCalendarEventPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireStaffPage("Calendar.Event.Read");
  const { id } = await params;
  const e = await staffClubEvent(id);
  if (!e) notFound();
  const mayChange = can(ctx.effective, "Calendar.Event.ReadWrite") && !e.cancelled && !e.past;
  const mailed = await lastEventMail(e.id);
  const emailOff = mailed !== null && mailed.waiting > 0 && !(await messagesEmailAllowed());
  const f = e.facts;
  // The form says how many families each choice reaches: Everyone's count, and the groups' families.
  const [everyone, groups, reachOne, reachLater, tellable] = mayChange
    ? await Promise.all([familiesReached({ id: "", audience: "everyone" }), groupChoices(), eventEmailReach([e.id]), e.laterInSeries > 1 ? eventEmailReach(e.laterIds) : null, tellChoices()])
    : [0, [], null, null, []];
  const asks = e.asks.asksAbsence && !e.cancelled;
  const now = new Date(), zone = (await getClubSettings()).timeZone;
  const maySee = can(ctx.effective, "Calendar.Attendance.Read"), mayWrite = can(ctx.effective, "Calendar.Attendance.ReadWrite");
  const absent = asks ? await eventAbsences(e.id, now) : null;
  const upcoming = asks && maySay(f, now, zone);
  const named = upcoming && e.asks.absenceToldTo ? { person: await mayBeTold(e.asks.absenceToldTo), told: await toldName(e.asks.absenceToldTo) } : null;
  const marking = asks && mayWrite && mayMark(f, now, zone);
  // Once marking closes the list can still be downloaded, for as long as its marks are kept.
  const keptList = asks && mayWrite && !marking && (await attendanceDownload(e.id, now)) !== null;
  const reasons = maySee && absent ? absent.out.filter((s) => s.reason !== null).length : 0;
  if (reasons > 0) await writeAudit({ actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, action: "calendar.absence.read", permission: "Calendar.Attendance.Read", targetType: "club_event", targetId: e.id, ip: ctx.ip, after: { reasons } });
  const change = mayChange ? (
    <Drawer param="edit" value={e.id} label="Change this event" variant="outlined" description="Families it's for see the change on their calendar at once.">
      <EventForm id="edit-event" tellable={tellable} reach={everyone} offerEmail={reachOne !== null} groups={groups} mayAddGroup={can(ctx.effective, "Calendar.Groups.ReadWrite") && can(ctx.effective, "Roster.Read")} save={updateClubEventAction.bind(null, e.id, e.updatedAt)} initial={{
        title: f.title, kind: f.kind, startsOn: f.startsOn, endsOn: f.endsOn === f.startsOn ? "" : f.endsOn, allDay: f.allDay, startsAt: f.startsAt ?? "", endsAt: f.endsAt ?? "",
        place: f.place, details: f.details, staffNote: f.staffNote, repeatsUntil: "", audience: e.audience.audience, groupIds: e.audience.groupIds,
        asksAbsence: e.asks.asksAbsence, absenceToldTo: tellable.some((s) => s.id === e.asks.absenceToldTo) ? e.asks.absenceToldTo! : "" }} />
    </Drawer>
  ) : undefined;
  return (
    <main className="wrap single">
      <PageHeader title={e.title} back={{ href: "/staff/calendar", label: "Back to Calendar" }} lede={e.kindWords}
        actions={marking || change ? <>{marking && <LinkButton size="lg" href={`/staff/calendar/${e.id}/who-came`}>Mark who came</LinkButton>}{change}</> : undefined} />
      {e.cancelled && (
        <Notice tone="info" live="none">Cancelled by {e.cancelledBy}{e.cancelledAt && <> on <LocalTime iso={e.cancelledAt.toISOString()} dateOnly /></>}.
          {e.cancelWords ? ` Families read: “${e.cancelWords}”` : " Families see it marked Cancelled."}</Notice>
      )}
      {mailed && <Notice tone={mailed.failed > 0 ? "warning" : mailed.waiting > 0 ? "info" : "done"} live="none">{mailCountWords(mailed, { eventCancelled: e.cancelled, emailOff })}</Notice>}
      <Card title="The event" titleId="event-h">
        <KeyValue items={[
          { key: "when", label: "When", value: whenWords(f) },
          { key: "where", label: "Where", value: f.place || "No place given" },
          { key: "for", label: "For", value: e.forWords },
          e.weeklyUntil ? { key: "repeats", label: "Repeats", value: `Every week until ${dateWords(e.weeklyUntil)}` } : null,
          { key: "reach", label: "Goes to", value: `${e.reach} ${e.reach === 1 ? "family" : "families"}` },
          { key: "added", label: "Added by", value: e.addedBy },
        ]} />
        {f.details && <p className="calendar-details">{f.details}</p>}
      </Card>
      {absent && (
        <Card title="Can't make it" titleId="cant-h" description={named?.told ? `We email ${named.told} each time.` : undefined}
          actions={keptList ? <LinkButton plain variant="outlined" href={`/staff/calendar/${e.id}/who-came/download`}>Download who came</LinkButton> : undefined}>
          {named && !named.told && <Notice tone="warning" live="none">{named.person ? "No one is being emailed, because the portal's email isn't working." : `No one is being emailed.${mayChange ? " Choose someone." : ""}`}</Notice>}
          {absent.mailFailed > 0 && <Notice tone="warning" live="none">{absent.mailFailed === 1 ? "1 email about this couldn't be sent." : `${absent.mailFailed} emails about this couldn't be sent.`} The count here is right.</Notice>}
          <p>{outWords(absent.out.length, absent.of)}</p>
          {maySee && absent.out.length > 0 && (
            <DataTable caption="Students who can't make it" captionHidden rows={absent.out} rowKey={(s) => s.id} columns={[
              { key: "student", header: "Student", rowHeader: true, cell: (s) => s.name },
              { key: "family", header: "Family", cell: (s) => s.family },
              { key: "said", header: "Said", cell: (s) => <LocalTime iso={s.saidAt.toISOString()} /> },
              { key: "reason", header: "Reason", cell: (s) => s.reason ?? "None given" },
            ]} />
          )}
        </Card>
      )}
      <Card title="Note for staff" titleId="note-h" description="Families never see this.">
        <p className="calendar-details">{f.staffNote || "No note."}</p>
      </Card>
      {mayChange && (
        <Card title="Cancel" titleId="cancel-h" description="It stays on families' calendars, marked Cancelled, until its day has passed.">
          <div className="row-actions">
            <CancelEvent label="Cancel this event" cancelLabel="Keep it on" reach={reachOne || null}
              consequence="Families it's for see it marked Cancelled, with your words." act={cancelClubEventAction.bind(null, e.id, false)} />
            {e.laterInSeries > 1 && (
              <CancelEvent label="Cancel this and the later ones" cancelLabel="Keep them on" reach={reachLater || null}
                consequence={`This one and the ${e.laterInSeries - 1} after it are marked Cancelled for families, with your words.`} act={cancelClubEventAction.bind(null, e.id, true)} />
            )}
          </div>
        </Card>
      )}
      {!e.cancelled && e.past && <Notice tone="info" live="none">This event has passed, so it can&apos;t be changed or cancelled.</Notice>}
    </main>
  );
}
