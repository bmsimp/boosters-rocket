import Link from "next/link";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { groupUses, listGroups, listInactiveGroups, type GroupUse } from "@/lib/groups/groups";
import { requirementsWords } from "@/lib/groups/requirements";
import { CalendarDate, Card, DataTable, Drawer, EmptyState, Notice, PageHeader } from "@/app/components/ui";
import { createGroupAction } from "./actions";
import { GroupNameForm } from "./group-forms";

export const metadata = { title: "Groups" };
export const dynamic = "force-dynamic";

/** "3 events, 2 requirements": what is for the group now, or "Nothing yet". */
function usedBy({ events, requirements }: GroupUse): string {
  const parts = [...(events ? [`${events} ${events === 1 ? "event" : "events"}`] : []), ...(requirements ? [requirementsWords(requirements)] : [])];
  return parts.length ? parts.join(", ") : "Nothing yet";
}

/**
 * The club's groups of students (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md, section 6): each group
 * with how many students are in it and what uses it, Add a group in a Drawer (`?add=group`), and below them the
 * inactive groups, offered for nothing new. A row opens the group's page,
 * where its students are kept and it is made inactive or active again. Behind Roster.Read, since a group's
 * page lists every family's students; not audited, as the roster isn't.
 */
export default async function GroupsPage() {
  const ctx = await requireStaffPage("Roster.Read");
  const mayChange = can(ctx.effective, "Calendar.Groups.ReadWrite");
  const [groups, inactive, uses] = await Promise.all([listGroups(), listInactiveGroups(), groupUses()]);
  const add = mayChange ? (
    <Drawer param="add" value="group" label="Add a group" variant="filled" description="Next, add its students. Then choose it for an event, a requirement, a message or a file.">
      <GroupNameForm id="add-group" label="Add the group" save={createGroupAction} />
    </Drawer>
  ) : undefined;
  return (
    <main className="wrap single">
      <PageHeader title="Groups" lede="Choose a group for an event, a requirement, a message or a file, and only its families get it." actions={add} />
      {!mayChange && <Notice tone="info" live="none">Only staff who may keep groups can change them.</Notice>}
      <Card title="Groups" titleId="groups-h">
        {groups.length === 0 ? <EmptyState title="No groups yet.">{mayChange ? "Add one, such as Drumline or Color guard, then add its students." : undefined}</EmptyState> : (
          <DataTable caption="The club's groups, by name" captionHidden rows={groups} rowKey={(g) => g.id} columns={[
            { key: "group", header: "Group", rowHeader: true, cell: (g) => <Link href={`/staff/groups/${g.id}`}>{g.name}</Link> },
            { key: "students", header: "Students", numeric: true, cell: (g) => g.students },
            { key: "used", header: "Used by", cell: (g) => usedBy(uses(g.id)) },
          ]} />
        )}
      </Card>
      {inactive.length > 0 && (
        <Card title="Inactive groups" titleId="inactive-groups-h" description="Not offered for new events, requirements, messages or files. Open one to make it active again.">
          <DataTable caption="The club's inactive groups, by name" captionHidden rows={inactive} rowKey={(g) => g.id} columns={[
            { key: "group", header: "Group", rowHeader: true, cell: (g) => <Link href={`/staff/groups/${g.id}`}>{g.name}</Link> },
            { key: "since", header: "Inactive since", cell: (g) => <CalendarDate iso={g.inactiveSince} /> },
            { key: "students", header: "Students", numeric: true, cell: (g) => g.students },
          ]} />
        </Card>
      )}
    </main>
  );
}
