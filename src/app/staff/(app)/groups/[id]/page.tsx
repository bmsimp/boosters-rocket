import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { FIND_MAX, staffGroup, stillAsksWords, type GroupUpcoming } from "@/lib/groups/groups";
import { requirementsWords } from "@/lib/groups/requirements";
import { firstName } from "@/lib/parents/first-name";
import { BulkResults, BulkSelect, CalendarDate, Card, ConfirmDialog, DataTable, Drawer, EmptyState, Notice, PageHeader, StatusBadge } from "@/app/components/ui";
import { DownloadListButton } from "../../download-list-button";
import { addGroupStudentsAction, makeGroupActiveAction, makeGroupInactiveAction, removeGroupStudentAction, renameGroupAction } from "../actions";
import { AddStudentsBulk, FindStudents, FindWhileTicking, GroupNameForm, PressAnswers, RemoveStudent } from "../group-forms";

export const metadata = { title: "Group" };
export const dynamic = "force-dynamic";

/** What making the group active again does, in one sentence: only the events still stored for it go back to its families. */
function activeWords({ upcoming }: GroupUpcoming): string {
  if (upcoming === 0) return "It's offered for new events, requirements, messages and files again.";
  return `It's offered for new events, requirements, messages and files again, and ${upcoming === 1 ? "its upcoming event goes" : `its ${upcoming} upcoming events go`} to its families again.`;
}

/** What making the group inactive does to its events and its requirements, by its button and in its dialog. */
const inactiveWords = (upcoming: GroupUpcoming, requirements: number): string =>
  [eventsWords(upcoming), ...(requirements ? [stillAsksWords(requirements)] : [])].join(" ");

/** Its events still to come, in one sentence. */
function eventsWords({ upcoming, alone }: GroupUpcoming): string {
  if (upcoming === 0) return "It won't be offered for new events, requirements, messages or files, and its past events keep it.";
  const stop = upcoming === 1 ? "Its upcoming event stops going to its families" : `Its ${upcoming} upcoming events stop going to its families`;
  if (alone === 0) return `${stop}, and its past events keep it.`;
  if (upcoming === 1) return `${stop}, and then reaches no family until you choose who it's for.`;
  if (alone === 1) return `${stop}, and 1 of them then reaches no family until you choose who it's for.`;
  return `${stop}, and ${alone === upcoming ? (alone === 2 ? "both" : "all of them") : `${alone} of them`} then reach no family until you choose who they're for.`;
}

/**
 * One group of students (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md, section 6): the students in it,
 * each with Remove from the group on its row (saying first what they stop being asked for), the requirements it is on, and every
 * other active student in the club, found by name (`?q=`, for a club with hundreds) and ticked to Add students many at
 * once (BulkSelect); Rename this group in a Drawer (`?rename=<id>`), and Make this group inactive, a ConfirmDialog
 * saying what happens to its upcoming events and its requirements. An inactive group's page lists its students and offers Make this group
 * active again. Behind Roster.Read: it lists students of every family, with their families' names, as the roster does,
 * and like the roster it is not audited. A parent sees a group's name on its events, messages and files, never who is in it.
 */
export default async function GroupPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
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
    <Drawer param="rename" value={g.id} label="Rename this group" variant="tonal" description="Families see the new name on its events, messages and files at once.">
      <GroupNameForm id="rename-group" initial={g.name} label="Save the name" save={renameGroupAction.bind(null, g.id)} />
    </Drawer>
  ) : undefined;
  const lede = g.active ? `${students}. Their families see this group's events, messages and files.`
    : <><StatusBadge tone="neutral">Inactive</StatusBadge> {students}. Inactive since <CalendarDate iso={g.inactiveSince ?? ""} />, so it isn&apos;t offered for new events, requirements, messages or files.</>;
  const consequence = inactiveWords(g.upcoming, g.requirements.length);
  const seesRequirements = can(ctx.effective, "Season.Steps.Read");
  const on = g.requirements.length;
  const then = on === 0 ? "" : ` The group's ${on === 1 ? "requirement is" : `${requirementsWords(on)} are`} then asked of each student, or of their family.`;
  const here = `/staff/groups/${g.id}`;
  return (
    <main className="wrap single"><BulkResults>
      <PageHeader title={g.name} back={{ href: "/staff/groups", label: "Back to Groups" }} lede={lede}
        actions={n > 0 || rename ? <>{rename}{n > 0 && <DownloadListButton href={`${here}/download`} variant={rename ? "text" : "outlined"} />}</> : undefined} />
      {!mayChange && <Notice tone="info" live="none">Only staff who may keep groups can change them.</Notice>}
      <Card title="In this group" titleId="members-h">
        <PressAnswers>
          {n === 0 ? <EmptyState title="No students in this group yet.">{mayChange && g.active ? "Find students under Add students, tick them, then add them." : undefined}</EmptyState> : (
            <DataTable caption={`Students in ${g.name}, by name`} captionHidden rows={g.members} rowKey={(s) => s.id} columns={[
              { key: "student", header: "Student", rowHeader: true, sorted: "ascending", cell: (s) => s.name },
              { key: "family", header: "Family", cell: (s) => s.familyName },
              ...(mayChange && g.active ? [{ key: "remove", header: "Remove", quiet: true, cell: (s: (typeof g.members)[number]) =>
                <RemoveStudent who={s.name} first={firstName(s.name) ?? s.name} group={g.name} stops={g.stops.get(s.id) ?? null} act={removeGroupStudentAction.bind(null, g.id, s.id)} /> }] : []),
            ]} />
          )}
        </PressAnswers>
      </Card>
      {on > 0 && (
        <Card title="Requirements it is on" titleId="requirements-h">
          <DataTable caption={`Requirements asked of ${g.name}`} captionHidden rows={g.requirements} rowKey={(r) => r.id} columns={[
            { key: "requirement", header: "Requirement", rowHeader: true, cell: (r) => (seesRequirements ? <Link href={`/staff/seasons/${r.seasonId}/requirements/${r.id}`}>{r.title}</Link> : r.title) },
            { key: "season", header: "Season", cell: (r) => r.seasonName },
            { key: "due", header: "Due", cell: (r) => (r.dueOn ? <CalendarDate iso={r.dueOn} /> : "No due date") },
          ]} />
        </Card>
      )}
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
                  actions={<AddStudentsBulk group={g.name} rows={g.others} then={then} act={addGroupStudentsAction.bind(null, g.id)} />}>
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
