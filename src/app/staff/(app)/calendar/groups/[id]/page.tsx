import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { FIND_MAX, staffGroup, type GroupUpcoming } from "@/lib/calendar/groups";
import { BulkResults, BulkSelect, CalendarDate, Card, ConfirmDialog, DataTable, Drawer, EmptyState, Notice, PageHeader, StatusBadge } from "@/app/components/ui";
import { DownloadListButton } from "../../../download-list-button";
import { addGroupStudentsAction, makeGroupActiveAction, makeGroupInactiveAction, removeGroupStudentAction, renameGroupAction } from "../actions";
import { AddStudentsBulk, FindStudents, FindWhileTicking, GroupNameForm, PressAnswers, RemoveStudent } from "../group-forms";

export const metadata = { title: "Group" };
export const dynamic = "force-dynamic";

/** What making the group active again does, in one sentence: only the events still stored for it go back to its families. */
function activeWords({ upcoming }: GroupUpcoming): string {
  if (upcoming === 0) return "It's offered for new events again.";
  return `It's offered for new events again, and ${upcoming === 1 ? "its upcoming event goes" : `its ${upcoming} upcoming events go`} to its families again.`;
}

/** What making the group inactive does to its events still to come, in one sentence, by its button and in its dialog. */
function inactiveWords({ upcoming, alone }: GroupUpcoming): string {
  if (upcoming === 0) return "It won't be offered for new events, and its past events keep it.";
  const stop = upcoming === 1 ? "Its upcoming event stops going to its families" : `Its ${upcoming} upcoming events stop going to its families`;
  if (alone === 0) return `${stop}, and its past events keep it.`;
  if (upcoming === 1) return `${stop}, and then reaches no family until you choose who it's for.`;
  if (alone === 1) return `${stop}, and 1 of them then reaches no family until you choose who it's for.`;
  return `${stop}, and ${alone === upcoming ? (alone === 2 ? "both" : "all of them") : `${alone} of them`} then reach no family until you choose who they're for.`;
}

/**
 * One group of students (spec section 6): the students in it, each with Remove from the group on its row, and every
 * other active student in the club, found by name (`?q=`, for a club with hundreds) and ticked to Add students many at
 * once (BulkSelect); Rename this group in a Drawer (`?rename=<id>`), and Make this group inactive, a ConfirmDialog
 * saying what happens to its upcoming events. An inactive group's page lists its students and offers Make this group
 * active again. Behind Roster.Read: it lists students of every family, with their families' names, as the roster does,
 * and like the roster it is not audited. A parent sees a group's name on its events, never who is in it.
 */
export default async function CalendarGroupPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireStaffPage("Roster.Read");
  const { id } = await params;
  const sp = (await searchParams) ?? {};
  const typed = (typeof sp.q === "string" ? sp.q : "").slice(0, FIND_MAX);
  const g = await staffGroup(id, { find: typed });
  if (!g) notFound();
  const mayChange = can(ctx.effective, "Calendar.Groups.ReadWrite");
  const n = g.members.length;
  const students = `${n} ${n === 1 ? "student" : "students"}`;
  const rename = mayChange && g.active ? (
    <Drawer param="rename" value={g.id} label="Rename this group" variant="tonal" description="Families see the new name on its events at once.">
      <GroupNameForm id="rename-group" initial={g.name} label="Save the name" save={renameGroupAction.bind(null, g.id)} />
    </Drawer>
  ) : undefined;
  const lede = g.active ? `${students}. Their families see this group's events.`
    : <><StatusBadge tone="neutral">Inactive</StatusBadge> {students}. Inactive since <CalendarDate iso={g.inactiveSince ?? ""} />, so it isn&apos;t offered for new events.</>;
  const consequence = inactiveWords(g.upcoming);
  const here = `/staff/calendar/groups/${g.id}`;
  return (
    <main className="wrap single"><BulkResults>
      <PageHeader title={g.name} back={{ href: "/staff/calendar/groups", label: "Back to Groups" }} lede={lede}
        actions={n > 0 || rename ? <>{rename}{n > 0 && <DownloadListButton href={`${here}/download`} variant={rename ? "text" : "outlined"} />}</> : undefined} />
      {!mayChange && <Notice tone="info" live="none">Only staff who may keep groups can change them.</Notice>}
      <Card title="In this group" titleId="members-h">
        <PressAnswers>
          {n === 0 ? <EmptyState title="No students in this group yet.">{mayChange && g.active ? "Find students under Add students, tick them, then add them." : undefined}</EmptyState> : (
            <DataTable caption={`Students in ${g.name}, by name`} captionHidden rows={g.members} rowKey={(s) => s.id} columns={[
              { key: "student", header: "Student", rowHeader: true, sorted: "ascending", cell: (s) => s.name },
              { key: "family", header: "Family", cell: (s) => s.familyName },
              ...(mayChange && g.active ? [{ key: "remove", header: "Remove", quiet: true, cell: (s: (typeof g.members)[number]) =>
                <RemoveStudent who={s.name} act={removeGroupStudentAction.bind(null, g.id, s.id)} /> }] : []),
            ]} />
          )}
        </PressAnswers>
      </Card>
      {mayChange && g.active && (
        <Card title="Add students" titleId="add-h" description="Find students by name, tick them, then press Add.">
          {g.othersInAll === 0 ? <EmptyState title="Every active student is in this group." /> : (
            <>
              {g.others.length === 0 ? (
                <>
                  <FindStudents here={here} typed={typed} max={FIND_MAX} />
                  <Notice tone="info" live="none">No student outside this group matches &ldquo;{typed.trim()}&rdquo;.</Notice>
                </>
              ) : (
                <BulkSelect pageIds={g.others.map((s) => s.id)} noun={{ one: "student", many: "students" }}
                  actions={<AddStudentsBulk group={g.name} rows={g.others} act={addGroupStudentsAction.bind(null, g.id)} />}>
                  <FindWhileTicking here={here} typed={typed} max={FIND_MAX} />
                  <DataTable caption={typed ? `Students not in ${g.name} matching ${typed.trim()}, by name` : `Students not in ${g.name}, by name`} captionHidden rows={g.others} rowKey={(s) => s.id} select={{ label: (s) => s.name }} columns={[
                    { key: "student", header: "Student", rowHeader: true, sorted: "ascending", cell: (s) => s.name },
                    { key: "family", header: "Family", cell: (s) => s.familyName },
                  ]} />
                </BulkSelect>
              )}
            </>
          )}
        </Card>
      )}
      {/* One card in one place either way, so the press's answer stays on the page as the group changes. */}
      {mayChange && (
        <Card title={g.active ? "Make inactive" : "Make active again"} titleId="active-h" description={g.active ? consequence : activeWords(g.upcoming)}>
          <div className="row-actions">
            {g.active ? (
              <ConfirmDialog label="Make this group inactive" cancelLabel="Keep it active" busyLabel="Making it inactive…"
                consequence={consequence} act={makeGroupInactiveAction.bind(null, g.id)} />
            ) : (
              <ConfirmDialog label="Make this group active again" variant="filled" cancelLabel="Keep it inactive" busyLabel="Making it active…"
                consequence={activeWords(g.upcoming)} act={makeGroupActiveAction.bind(null, g.id)} />
            )}
          </div>
        </Card>
      )}
    </BulkResults></main>
  );
}
