import type { StaffCtx } from "@/lib/guards";
import { familyLent } from "./[id]/family-lent";
import { familyStoreOrders } from "./[id]/family-store";
import { can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import type { AppFamilyId } from "@/lib/families/ids";
import { familyHere, listFamilies, moveTargetsHere, type FamilyRow } from "@/lib/families/list";
import { returnWords } from "@/lib/families/active-again";
import { familySignins } from "@/lib/parents/directory";
import { PageAnswer } from "@/app/components/page-answer";
import { Button, Card, DataTable, Drawer, EmptyState, LinkButton, Notice, PageHeader, StatusBadge, TextInput, Toolbar, type Column } from "@/app/components/ui";
import { DownloadListButton } from "@/app/staff/(app)/download-list-button";
import { familyPage } from "@/app/staff/(app)/family-pages";
import { countShown, inView, type Standing } from "@/app/staff/(app)/standing";
import { MatchesElsewhere, StandingChoice } from "@/app/staff/(app)/standing-choice";
import { MakeFamilyActive, PortalChanges } from "./portal-changes";
import { HealthNote } from "./health-note";
import { LentNote } from "./lent-note";
import { DeactivateForm, MoveForm, NameForm } from "./write-forms";
import { activateStudentAction, createAction, deactivateHereAction, moveAction, renameHereAction } from "./write-actions";
import { Elsewhere, SignIns } from "./[id]/family-parts";
import { messageFamily } from "./[id]/message-family";
import { studentGroups } from "./[id]/student-groups";
import { StudentMenu } from "./[id]/student-menu";

// The Families pages with no books (stage 5's slice P2, docs/superpowers/specs/2026-11-28-accounting-plugin-design.md
// section 2): the roster and a family's page drawn from the portal's own records, with nothing from any books. Staff
// who may change families add a family, add a student, rename, move a student, make either inactive or active again, and
// add and remove guardians; each saves at once and sends nothing. The roster tag is "none": no books' company is read.
const NO_BOOKS = "none";

/** Whether a record is active, in words, as a status label. */
const Standing = ({ active }: { active: boolean }) => <StatusBadge tone={active ? "done" : "neutral"}>{active ? "Active" : "Inactive"}</StatusBadge>;

const HERE = "/staff/roster", NOUN = { one: "family", many: "families" };

/** The roster with no books: the active families, the inactive ones or all, a search, and adding a family. */
export async function FamiliesByHand({ ctx, typed, show }: { ctx: StaffCtx; typed: string; show: Standing }) {
  const q = typed.toLowerCase();
  const families = await listFamilies();
  const { rows, others } = inView(families.filter((f) => !q || f.name.toLowerCase().includes(q)), show); // a plain substring: nothing typed is a pattern
  const mayAdd = can(ctx.effective, "Roster.Family.ReadWrite");
  const columns: Column<FamilyRow>[] = [
    { key: "name", header: "Family", rowHeader: true, sorted: "ascending", cell: (r) => <a href={familyPage(r.id)}>{r.name}</a> },
    { key: "students", header: "Students", numeric: true, cell: (r) => r.students },
    { key: "guardians", header: "Guardians", numeric: true, cell: (r) => r.guardians },
    { key: "status", header: "Status", cell: (r) => <Standing active={r.active} /> },
  ];
  return (
    <main className="wrap single">
      <PageHeader title="Roster"
        actions={rows.some((r) => r.active) ? <DownloadListButton href="/staff/roster/download" find={typed} /> : undefined} />
      <Card title="Families" titleId="roster-list-h">
        {families.length > 0 && <StandingChoice here={HERE} show={show} typed={typed} />}
        {families.length > 0 && (
          <form method="get" role="search">
            {show !== "active" && <input type="hidden" name="show" value={show} />}
            <Toolbar label="Search the roster">
              <TextInput id="roster-q" label="Find a family" name="q" type="search" defaultValue={typed} autoComplete="off" />
              <Button type="submit" variant="outlined">Find</Button>
            </Toolbar>
          </form>
        )}
        {families.length === 0 ? <EmptyState title="No families yet." />
          : rows.length > 0 ? <DataTable caption={typed ? <>{countShown(rows.length, show, NOUN)} matching &quot;{typed}&quot;</> : `${countShown(rows.length, show, NOUN)}, by name`}
              columns={columns} rows={rows} rowKey={(r) => String(r.id)} />
          : !typed ? <EmptyState title={`No ${show} families.`} />
          : others === 0 && <Notice tone="info">No family matches &quot;{typed}&quot;.</Notice>}
        <MatchesElsewhere here={HERE} show={show} typed={typed} others={others} noun={NOUN} />
      </Card>
      {mayAdd && (
        <Card title="Add a family" titleId="create-h" description="Next, add its students and guardians."
          actions={<LinkButton href="/staff/roster/import" variant="outlined">Add families from a spreadsheet</LinkButton>}>
          <NameForm field="The family's name" label="Add the family" variant="filled" pendingLabel="Saving…" act={createAction.bind(null, NO_BOOKS, "family")} />
        </Card>
      )}
    </main>
  );
}

/**
 * One student's changes, opened from their row's menu (`menuId`): a Drawer with Rename,
 * Move to another family and Make inactive. Only for an active student of an active family, to staff who may change families.
 */
function StudentChanges({ menuId, id, name, families }: { menuId: string; id: string; name: string; families: { id: string; name: string }[] }) {
  return (
    <Drawer param="change-student-here" value={id} trigger={false} returnFocusId={menuId} label={`Change ${name}`}>
      <NameForm field="New name" label="Rename" pendingLabel="Renaming…" initial={name} act={renameHereAction.bind(null, NO_BOOKS, "student", id)} />
      {families.length > 0 && <>
        <h3>Move to another family</h3>
        <p className="hint">Unfinished forms start again, and places on coming shifts are given up.</p>
        <MoveForm families={families} note={<HealthNote />} act={moveAction.bind(null, NO_BOOKS, id)} />
      </>}
      <DeactivateForm answerOnPage label={`Make ${name} inactive`} warning={`${name} is no longer counted in the family's season. Their places on volunteer shifts that haven't started are freed.`} note={<><LentNote of={{ kind: "student", id }} /><HealthNote /></>}
        act={deactivateHereAction.bind(null, NO_BOOKS, "student", id)} />
    </Drawer>
  );
}

/** A family's page with no books: its students, its changes, its sign-ins and its other pages. Null for no family record. */
export async function FamilyByHand({ ctx, familyId }: { ctx: StaffCtx; familyId: AppFamilyId }) {
  const fam = await familyHere(familyId);
  if (!fam) return null;
  // A staff read of family data (spec §5): recorded before anything is shown, naming the app's family.
  await writeAudit({ actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, action: "roster.family.read", permission: "Roster.Read",
    targetType: "family", targetId: String(familyId), ip: ctx.ip });
  const mayChange = can(ctx.effective, "Roster.Family.ReadWrite"), changes = mayChange && fam.active;
  const signins = await familySignins(familyId);
  const groups = await studentGroups({ ctx, familyId }), rows = fam.students.map((s) => ({ id: String(s.id), name: s.name, active: s.active }));
  const choosing = rows.some((s) => groups.choose(s) !== null);
  const active = fam.students.filter((s) => s.active);
  // Who could sign in once something inactive here is made active again (issue #254): read only where that is offered.
  const returning = mayChange && (!fam.active || active.length < fam.students.length) ? await returnWords(familyId) : null;
  const moveTo = changes && active.length ? await moveTargetsHere(familyId) : [];
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader title={fam.name} back={{ href: "/staff/roster", label: "Back to the roster" }} lede={fam.active ? undefined : <Standing active={false} />} actions={messageFamily({ ctx, familyId, active: fam.active })} />}>
      {returning && !fam.active && <MakeFamilyActive familyId={String(familyId)} name={fam.name} noun="family" students={fam.students.map((s) => ({ id: String(s.id), name: s.name }))}
        signins={returning.family} rosterTag={NO_BOOKS} />}
      <Card title="Students" titleId="entry-students-h">
        {fam.students.length === 0 ? <EmptyState title="No students yet." />
          : <DataTable caption="Students" captionHidden rows={rows} rowKey={(s) => s.id} columns={[
              { key: "name", header: "Student", rowHeader: true, cell: (s) => s.name },
              { key: "groups", header: "Groups", cell: groups.names },
              { key: "status", header: "Status", cell: (s) => <Standing active={s.active} /> },
              ...(changes || choosing ? [{ key: "change", header: "Change", quiet: true, cell: (s: (typeof rows)[number]) => (!changes ? groups.choose(s)
                : <StudentMenu student={s} groups={groups} choosing={choosing} change={(menuId) => <StudentChanges menuId={menuId} id={s.id} name={s.name} families={moveTo} />}
                    back={active.length < fam.students.length} activate={s.active ? null : { opens: returning?.student ?? null, act: activateStudentAction.bind(null, NO_BOOKS, s.id) }} />) }] : []),
            ]} />}
      </Card>
      {changes && <PortalChanges byHand familyId={String(familyId)} name={fam.name} noun="family" unlinked addStudents students={[]} rosterTag={NO_BOOKS} />}
      <SignIns familyId={familyId} signins={signins} links={can(ctx.effective, "Parents.ReadWrite")} changes={can(ctx.effective, "Roster.Family.ReadWrite")} inQuickBooks={null}
        addable={fam.active ? null : "This family is inactive in the portal, so nobody can be added to it."} />
      <Elsewhere familyId={familyId} money={false} buyouts={false}
        season={fam.active && can(ctx.effective, "Season.Progress.Read")} credit={fam.active && can(ctx.effective, "Volunteer.Credit.ReadWrite")} />
      {await familyLent({ ctx, familyId })}
      {await familyStoreOrders({ ctx, familyId })}
      </PageAnswer>
    </main>
  );
}
