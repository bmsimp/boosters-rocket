import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { groupChoices } from "@/lib/groups/groups";
import { groupsWords } from "@/lib/groups/words";
import { familiesReached } from "@/lib/messages/staff";
import { clubFilesForStaff } from "@/lib/files/club-staff";
import { usingWords } from "@/lib/files/club-rules";
import { fileSizeWords, FILE_WORDS } from "@/lib/files/types";
import { PageAnswer } from "@/app/components/page-answer";
import { RowMenu } from "@/app/components/row-menu";
import { Card, DataTable, EmptyState, LocalTime, PageHeader } from "@/app/components/ui";
import { moveFileAction, removeFileAction, renameFileAction } from "./actions";
import { AddFile, RenameFile, ReplaceFile } from "./file-forms";

export const metadata = { title: "Files" };
export const dynamic = "force-dynamic";

/**
 * Files (docs/superpowers/specs/2026-12-22-club-files-design.md, section 3): the club files families can open, in the order
 * they see them, each with who it is for. Add a file is the page's main press; each row has one menu, the same on every
 * row, that replaces its file, changes its name, moves it or removes it, and its name opens it, so staff can check what they posted. Under the list, how much of the 100 MB is
 * used. Not audited: it shows no family's data.
 */
export default async function FilesPage() {
  const ctx = await requireStaffPage("Files.Club.ReadWrite");
  const [files, families, groups] = await Promise.all([clubFilesForStaff(), familiesReached(), groupChoices()]);
  const mayAddGroup = can(ctx.effective, "Calendar.Groups.ReadWrite") && can(ctx.effective, "Roster.Read");
  const last = files.length - 1;
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader title="Files" actions={<AddFile families={families} groups={groups} mayAddGroup={mayAddGroup} />} />}>
        <Card title="Club files" titleId="files-h">
          {files.length === 0 ? <EmptyState title="No files yet.">Add the papers families look for all season, such as the handbook.</EmptyState> : (
            <DataTable caption="Club files, in the order families see them" captionHidden rows={files.map((f, at) => ({ ...f, at }))} rowKey={(f) => f.id} columns={[
              // A plain link, never Next's: it opens a file, not a page.
              { key: "file", header: "File", rowHeader: true, cell: (f) => <a href={`/staff/files/${f.id}`}>{f.name}</a> },
              { key: "for", header: "For", cell: (f) => (f.forGroups ? groupsWords(f.forGroups) : "Everyone") },
              { key: "kind", header: "Kind and size", cell: (f) => <>{FILE_WORDS[f.type]}, {fileSizeWords(f.size)}. {f.replacedAt ? "Updated" : "Added"} <span className="file-when"><LocalTime iso={(f.replacedAt ?? f.addedAt).toISOString()} dateOnly /></span></> },
              { key: "actions", header: "What you can do", quiet: true, cell: (f) => {
                const id = `file-${f.id}`, file = { id: f.id, name: f.name, revision: f.revision };
                return (
                  <RowMenu id={id} label="Change this file" context={f.name} entries={[
                    { key: "replace", label: "Replace this file", drawer: { param: "replace", value: f.id } },
                    { key: "rename", label: "Change the name", drawer: { param: "rename", value: f.id } },
                    { key: "up", label: "Move up", off: f.at === 0, quiet: true, busy: "Moving…", act: moveFileAction.bind(null, f.id, "up") },
                    { key: "down", label: "Move down", off: f.at === last, quiet: true, busy: "Moving…", act: moveFileAction.bind(null, f.id, "down") },
                    { key: "remove", label: "Remove this file", danger: true, onPage: true, act: removeFileAction.bind(null, f.id),
                      ask: { title: `Remove ${f.name}?`, cancelLabel: "Keep this file", busyLabel: "Removing…", consequence: "Families can't open it any more, and this can't be undone." } },
                  ]}>
                    <ReplaceFile file={file} menuId={id} />
                    <RenameFile file={file} menuId={id} act={renameFileAction.bind(null, f.id)} />
                  </RowMenu>
                );
              } },
            ]} />
          )}
          <p className="hint">{usingWords(files.reduce((sum, f) => sum + f.size, 0))}</p>
        </Card>
      </PageAnswer>
    </main>
  );
}
