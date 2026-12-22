import { requireStaffPage } from "@/lib/guards";
import { clubFilesForStaff } from "@/lib/files/club-staff";
import { usingWords } from "@/lib/files/club-rules";
import { fileSizeWords, FILE_WORDS } from "@/lib/files/types";
import { PageAnswer } from "@/app/components/page-answer";
import { Card, DataTable, EmptyState, LocalTime, PageHeader } from "@/app/components/ui";
import { RowPress } from "../row-press";
import { moveFileAction, removeFileAction, renameFileAction } from "./actions";
import { AddFile, RemoveFile, RenameFile, ReplaceFile } from "./file-forms";

export const metadata = { title: "Files" };
export const dynamic = "force-dynamic";

/**
 * Files (docs/superpowers/specs/2026-12-22-club-files-design.md, section 3): the club files every family can open, in the
 * order families see them. Add a file is the page's main press; each row replaces its file, changes its name, moves it
 * or removes it, and its name opens it, so staff can check what they posted. Under the list, how much of the 100 MB is
 * used. Not audited: it shows no family's data.
 */
export default async function FilesPage() {
  await requireStaffPage("Files.Club.ReadWrite");
  const files = await clubFilesForStaff();
  const last = files.length - 1;
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader title="Files" lede="Every family can open these." actions={<AddFile />} />}>
        <Card title="Club files" titleId="files-h">
          {files.length === 0 ? <EmptyState title="No files yet.">Add the papers families look for all season, such as the handbook.</EmptyState> : (
            <DataTable caption="Club files, in the order families see them" captionHidden rows={files.map((f, at) => ({ ...f, at }))} rowKey={(f) => f.id} columns={[
              // A plain link, never Next's: it opens a file, not a page.
              { key: "file", header: "File", rowHeader: true, cell: (f) => <a className="link-line" href={`/staff/files/${f.id}`}>{f.name}</a> },
              { key: "kind", header: "Kind and size", cell: (f) => <>{FILE_WORDS[f.type]}, {fileSizeWords(f.size)}. {f.replacedAt ? "Updated" : "Added"} <LocalTime iso={(f.replacedAt ?? f.addedAt).toISOString()} dateOnly /></> },
              { key: "actions", header: "What you can do", quiet: true, cell: (f) => (
                <div className="row-actions">
                  <ReplaceFile file={{ id: f.id, name: f.name, revision: f.revision }} />
                  <RenameFile file={{ id: f.id, name: f.name, revision: f.revision }} act={renameFileAction.bind(null, f.id)} />
                  {f.at > 0 && <RowPress label="Move up" busyLabel="Moving…" onPage who={f.name} act={moveFileAction.bind(null, f.id, "up")} />}
                  {f.at < last && <RowPress label="Move down" busyLabel="Moving…" onPage who={f.name} act={moveFileAction.bind(null, f.id, "down")} />}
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
