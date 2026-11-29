import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { staffGroup } from "@/lib/calendar/groups";
import { BulkResults, BulkSelect, Card, DataTable, Drawer, EmptyState, Notice, PageHeader } from "@/app/components/ui";
import { addGroupStudentsAction, removeGroupStudentAction, renameGroupAction } from "../actions";
import { AddStudentsBulk, GroupNameForm, PressAnswers, RemoveStudent } from "../group-forms";

export const metadata = { title: "Group" };
export const dynamic = "force-dynamic";

/**
 * One group of students (spec section 6): the students in it, each with Remove from the group on its row, and every
 * other active student in the club, ticked to Add students many at once (BulkSelect); Rename this group in a Drawer
 * (`?rename=<id>`). Behind Roster.Read: it lists students of every family, with their families' names, as the roster
 * does, and like the roster it is not audited. A parent sees a group's name on its events, never who is in it.
 */
export default async function CalendarGroupPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireStaffPage("Roster.Read");
  const { id } = await params;
  const g = await staffGroup(id);
  if (!g) notFound();
  const mayChange = can(ctx.effective, "Calendar.Groups.ReadWrite");
  const n = g.members.length;
  const rename = mayChange ? (
    <Drawer param="rename" value={g.id} label="Rename this group" variant="outlined" description="Families see the new name on its events at once.">
      <GroupNameForm id="rename-group" initial={g.name} label="Save the name" save={renameGroupAction.bind(null, g.id)} />
    </Drawer>
  ) : undefined;
  return (
    <main className="wrap single"><BulkResults>
      <PageHeader title={g.name} back={{ href: "/staff/calendar/groups", label: "Back to Groups" }}
        lede={`${n} ${n === 1 ? "student" : "students"}. Their families see this group's events.`} actions={rename} />
      {!mayChange && <Notice tone="info" live="none">Only staff who may keep groups can change them.</Notice>}
      <Card title="In this group" titleId="members-h">
        <PressAnswers>
          {n === 0 ? <EmptyState title="No students in this group yet.">{mayChange ? "Tick students under Add students, then add them." : undefined}</EmptyState> : (
            <DataTable caption={`Students in ${g.name}, by name`} captionHidden rows={g.members} rowKey={(s) => s.id} columns={[
              { key: "student", header: "Student", rowHeader: true, sorted: "ascending", cell: (s) => s.name },
              { key: "family", header: "Family", cell: (s) => s.familyName },
              ...(mayChange ? [{ key: "remove", header: "Remove", quiet: true, cell: (s: (typeof g.members)[number]) =>
                <RemoveStudent who={s.name} act={removeGroupStudentAction.bind(null, g.id, s.id)} /> }] : []),
            ]} />
          )}
        </PressAnswers>
      </Card>
      {mayChange && (
        <Card title="Add students" titleId="add-h" description="Tick the students to add, then press Add.">
          {g.others.length === 0 ? <EmptyState title="Every active student is in this group." /> : (
            <BulkSelect pageIds={g.others.map((s) => s.id)} noun={{ one: "student", many: "students" }}
              actions={<AddStudentsBulk group={g.name} rows={g.others} act={addGroupStudentsAction.bind(null, g.id)} />}>
              <DataTable caption={`Students not in ${g.name}, by name`} captionHidden rows={g.others} rowKey={(s) => s.id} select={{ label: (s) => s.name }} columns={[
                { key: "student", header: "Student", rowHeader: true, sorted: "ascending", cell: (s) => s.name },
                { key: "family", header: "Family", cell: (s) => s.familyName },
              ]} />
            </BulkSelect>
          )}
        </Card>
      )}
    </BulkResults></main>
  );
}
