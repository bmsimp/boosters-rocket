import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { groupChoices } from "@/lib/groups/groups";
import { groupsWords } from "@/lib/groups/words";
import { familiesReached } from "@/lib/messages/staff";
import { clubFilesForStaff } from "@/lib/files/club-staff";
import { usingWords } from "@/lib/files/club-rules";
import { fileSizeWords, FILE_WORDS } from "@/lib/files/types";
import { PageAnswer } from "@/app/components/page-answer";
import { Card, DataTable, EmptyState, LocalTime, PageHeader } from "@/app/components/ui";
import { moveFileAction, removeFileAction, renameFileAction } from "./actions";
import { AddFile, MoveFile, RemoveFile, RenameFile, ReplaceFile } from "./file-forms";

export const metadata = { title: "Files" };
export const dynamic = "force-dynamic";

/**
 * Files (docs/superpowers/specs/2026-12-22-club-files-design.md, section 3): the club files families can open, in the order
 * they see them, each with who it is for. Add a file is the page's main press; each row replaces its file, changes its name, moves it
 * or removes it, and its name opens it, so staff can check what they posted. Under the list, how much of the 100 MB is
 * used. Not audited: it shows no family's data.
 */
export default async function FilesPage() {
  const ctx = await requireStaffPage("Files.Club.ReadWrite");
  const [files, families, groups] = await Promise.all([clubFilesForStaff(), familiesReached(), groupChoices()]);
  const mayAddGroup = can(ctx.effective, "Calendar.Groups.ReadWrite") && can(ctx.effective, "Roster.Read");
  const last = files.length - 1;
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader title="Files" lede="Papers for every family, or for the groups you choose. Parents open them in the portal." actions={<AddFile families={families} groups={groups} mayAddGroup={mayAddGroup} />} />}>
        <Card title="Club files" titleId="files-h">
          {files.length === 0 ? <EmptyState title="No files yet.">Add the papers families look for all season, such as the handbook.</EmptyState> : (
            <DataTable caption="Club files, in the order families see them" captionHidden rows={files.map((f, at) => ({ ...f, at }))} rowKey={(f) => f.id} columns={[
              // A plain link, never Next's: it opens a file, not a page.
              { key: "file", header: "File", rowHeader: true, cell: (f) => <a className="link-line" href={`/staff/files/${f.id}`}>{f.name}</a> },
              { key: "for", header: "For", cell: (f) => (f.forGroups ? groupsWords(f.forGroups) : "Everyone") },
              { key: "kind", header: "Kind and size", cell: (f) => <>{FILE_WORDS[f.type]}, {fileSizeWords(f.size)}. {f.replacedAt ? "Updated" : "Added"} <span className="file-when"><LocalTime iso={(f.replacedAt ?? f.addedAt).toISOString()} dateOnly /></span></> },
              { key: "actions", header: "What you can do", quiet: true, cell: (f) => (
                <div className="row-actions file-actions">
                  <ReplaceFile file={{ id: f.id, name: f.name, revision: f.revision }} />
                  <RenameFile file={{ id: f.id, name: f.name, revision: f.revision }} act={renameFileAction.bind(null, f.id)} />
                  {last > 0 && <MoveFile name={f.name} up={f.at > 0 ? moveFileAction.bind(null, f.id, "up") : null} down={f.at < last ? moveFileAction.bind(null, f.id, "down") : null} />}
                  <RemoveFile name={f.name} act={removeFileAction.bind(null, f.id)} />
                </div>
              ) },
            ]} />
          )}
          <p className="hint">{usingWords(files.reduce((sum, f) => sum + f.size, 0))}</p>
        </Card>
      </PageAnswer>
    </main>
  );
}
